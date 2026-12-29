"""An invalid intermediate FFT grid cannot prove or disprove convergence of the next pair."""
import math

import pytest

from app.workbench import chain_spatial
from app.workbench.chain_graph import SystemChain
from app.workbench.sampled_field import FieldSamplingInputError, MAX_CELLS


def _telescope(distance):
    def section(uid, elements, plane):
        return {"uid": uid, "label": uid, "kind": "layout", "project": {
            "title": uid, "system": {"mode": "single_pass", "wavelength_nm": 450,
                                     "input_radius_mm": 0.5, "elements": elements},
            "observation_planes": [plane]}}

    first = section("expand", [
        {"uid": "drift", "name": "Input", "kind": "space", "length_mm": 10},
        {"uid": "negative", "name": "L1", "kind": "lens", "focal_mm": -50},
        {"uid": "gap", "name": "Spacing", "kind": "space", "length_mm": 50},
    ], {"uid": "out", "name": "Out", "position_reference": "fixed_z", "z_mm": 60, "boundary_side": "downstream"})
    second = section("relay", [
        {"uid": "positive", "name": "L2", "kind": "lens", "focal_mm": 100},
        {"uid": "air", "name": "To screen", "kind": "space", "length_mm": distance},
    ], {"uid": "in", "name": "In", "position_reference": "fixed_z", "z_mm": 0, "boundary_side": "upstream"})
    return SystemChain.model_validate({"title": "Afocal system", "nodes": [first, second],
                                       "physical_links": [{"from": {"node": "expand", "plane_uid": "out"},
                                                           "to": {"node": "relay", "plane_uid": "in"},
                                                           "basis": "Coincident, aligned faces"}]})


def test_refinement_recovers_telescope_on_a_fresh_grid_pair():
    result, fields = chain_spatial.run_spatial_snapshot(_telescope(200), ["expand", "relay"], {})
    attempts = result["grid_attempts"]
    assert result["status"] == "completed", attempts
    assert fields and len(attempts) <= 6 and max(a["cells"] for a in attempts) <= MAX_CELLS
    assert attempts[0]["issues"][0]["code"] == FieldSamplingInputError.WINDOW
    failed, coarse, fine = attempts[-3:]
    assert failed["issues"][0]["code"] == FieldSamplingInputError.WINDOW
    assert failed["phase_alias_fraction"] > 1e-3
    assert attempts[0]["window_mm"] < coarse["window_mm"] == fine["window_mm"] < failed["window_mm"]
    assert coarse["cells"] < fine["cells"]
    assert all(not a["issues"] and not a.get("phase_alias_fraction") for a in (coarse, fine))
    convergence = result["grid_convergence"]
    assert convergence["passed"] and convergence["max_relative_change"] <= convergence["relative_tolerance"] == .02
    field = result["receivers"][0]["field"]
    # P(d) L(100) P(50) L(-50) P(10) gives A=2 and B=70+d/2 for a waist at the source.
    expected = .5 * math.hypot(2, (70 + 200 / 2) * .00045 / (math.pi * .5**2))
    assert field["edge_fraction"] < 1e-3
    assert field["power_w"] == pytest.approx(1, rel=1e-6)
    for radius in field["radii_mm"].values():
        assert radius == pytest.approx(expected, rel=1e-4)


def test_clean_pitch_and_fresh_grid_pair_for_diverging_output():
    graph = _telescope(200)
    graph.nodes[1].project.system.elements[0].focal_mm = 115
    result, fields = chain_spatial.run_spatial_snapshot(graph, ["expand", "relay"], {})
    assert result["status"] == "completed" and fields
    attempts = result["grid_attempts"]
    assert len(attempts) <= 6 and max(a["cells"] for a in attempts) <= MAX_CELLS
    anchor, coarse, fine = attempts[-3:]
    assert all(not a["issues"] and not a.get("phase_alias_fraction") for a in attempts[-3:])
    assert anchor["window_mm"] > coarse["window_mm"] == fine["window_mm"]
    assert anchor["window_mm"] / anchor["cells"] == pytest.approx(coarse["window_mm"] / coarse["cells"])
    grid = result["grid_convergence"]
    assert grid["window_check"]["passed"] and grid["passed"] and grid["relative_tolerance"] <= .01
    # Independent ABCD multiplication with L2 detuned from afocality.
    a = 2 + 200 * (1/50 - 2/115)
    b = 70 + 200 * (1.2 - 70/115)
    expected = .5 * math.hypot(a, b * .00045 / (math.pi * .5**2))
    field = result["receivers"][0]["field"]
    assert field["power_w"] == pytest.approx(1, rel=1e-6)
    for radius in field["radii_mm"].values():
        assert radius == pytest.approx(expected, rel=5e-4)


def test_two_aliased_grids_can_agree_but_must_keep_refining():
    graph = _telescope(200)
    graph.nodes[1].project.system.elements[0].focal_mm = 120
    result, fields = chain_spatial.run_spatial_snapshot(graph, ["expand", "relay"], {})
    assert result["status"] == "completed" and fields
    attempts = result["grid_attempts"]
    assert all(a.get("phase_alias_fraction") for a in attempts[-3:-1])
    assert not attempts[-1].get("phase_alias_fraction")
    expected = .5 * math.hypot(2 + 200 * (1/50 - 2/120), (70 + 200 * (1.2 - 70/120)) * .00045 / (math.pi * .5**2))
    for radius in result["receivers"][0]["field"]["radii_mm"].values():
        assert radius == pytest.approx(expected, rel=1e-3)


@pytest.mark.parametrize("failure", ["coverage", "grid", "alias", "stop"])
def test_short_step_cannot_bypass_edge_alias_cancellation_or_stricter_tolerance(monkeypatch, failure):
    active = True

    def snapshot(graph, order, records, cells, spacing, running):
        nonlocal active
        state = chain_spatial.RegisteredSnapshot(graph, records, cells, spacing)
        width = cells * spacing
        if width == 3.2:
            state.record_issue("path", FieldSamplingInputError(FieldSamplingInputError.WINDOW, "edge"))
            return state
        if width == 6.4 and cells < 512 or width < 6.4 and failure == "alias":
            state.sampling_diagnostics["phase_alias_fraction"] = .01
        radius = 1. if width < 6.4 or cells == 512 else 1.3
        if width < 6.4:
            if failure == "coverage":
                radius = 1.05
            if cells == 512 and failure == "grid":
                radius = 1.015
            if failure == "stop":
                active = False
        state.receivers = [{"uid": "screen", "wavelength_nm": 450,
                            "field": {"power_w": 1., "radii_mm": {"tangential": radius}}}]
        state.saved_fields = {"screen": object()}
        return state

    monkeypatch.setattr(chain_spatial, "_snapshot", snapshot)
    result, fields = chain_spatial.run_spatial_snapshot(_telescope(200), ["expand", "relay"], {}, lambda: active)
    assert result["status"] == "blocked" and not fields and not result["receivers"]
    assert len(result["grid_attempts"]) == (6 if failure == "grid" else 5)
    if failure == "stop":
        assert "已停止" in result["issues"][-1]["message"]


@pytest.mark.parametrize("failure", ["true_edge", "still_aliased", "cancel", "cancel_fine", "clean"])
def test_bracket_does_not_override_failed_sampling_or_cancellation(monkeypatch, failure):
    active = True
    graph = _telescope(200)

    def snapshot(graph, order, records, cells, spacing, running):
        nonlocal active
        state = chain_spatial.RegisteredSnapshot(graph, records, cells, spacing)
        width = cells * spacing
        if width == 3.2 or (width == 6.4 and cells == 384):
            if width == 6.4 and failure != "true_edge":
                state.sampling_diagnostics["phase_alias_fraction"] = .01
            state.record_issue("path", FieldSamplingInputError(FieldSamplingInputError.WINDOW, "edge"))
            return state
        if width < 6.4:
            if failure == "cancel" or (failure == "cancel_fine" and cells == MAX_CELLS):
                active = False
            if failure == "still_aliased":
                state.sampling_diagnostics["phase_alias_fraction"] = .01
        radius = 1.5 if cells == 192 else 1.
        state.receivers = [{"uid": "screen", "wavelength_nm": 450,
                            "field": {"power_w": 1., "radii_mm": {"tangential": radius}}}]
        state.saved_fields = {"screen": object()}
        return state

    monkeypatch.setattr(chain_spatial, "_snapshot", snapshot)
    result, fields = chain_spatial.run_spatial_snapshot(graph, [], {}, lambda: active)
    if failure == "clean":
        assert result["grid_convergence"]["passed"] and fields
    else:
        assert result["status"] == "blocked" and not fields and not result["receivers"]
        assert len(result["grid_attempts"]) == {"true_edge": 4, "cancel_fine": 6}.get(failure, 5)
        if failure.startswith("cancel"):
            assert "已停止" in result["issues"][-1]["message"]


def test_undersampled_intermediate_grid_requires_two_new_clean_grids(monkeypatch):
    graph = _telescope(200)
    graph.nodes[0].stage_type = "delivery_and_receiver_stage"

    def snapshot(graph, order, records, cells, spacing, running):
        state = chain_spatial.RegisteredSnapshot(graph, records, cells, spacing)
        if cells == 256:
            state.record_issue("path", FieldSamplingInputError(FieldSamplingInputError.PROPAGATION, "undersampled"))
        else:
            state.receivers = [{"uid": "screen", "wavelength_nm": 450,
                                "field": {"power_w": 2. if cells == 128 else 1., "radii_mm": None}}]
            state.saved_fields = {"screen": object()}
        return state

    monkeypatch.setattr(chain_spatial, "_snapshot", snapshot)
    result, fields = chain_spatial.run_spatial_snapshot(graph, [], {})
    assert [a["cells"] for a in result["grid_attempts"]] == [192, 128, 256, 384, 512]
    assert fields and result["grid_convergence"]["passed"]
    assert result["grid_convergence"]["coarse_cells"] == 384
