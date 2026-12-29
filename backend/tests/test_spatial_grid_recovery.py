"""Exercise adaptive sampling against independent single-pass Gaussian propagation."""
import math

import pytest

from app.physics.nonlinear_field import NonlinearFieldSamplingError
from app.study_api import MissingStudyInput
from app.workbench import chain_spatial
from app.workbench.chain_graph import SystemChain
from app.workbench.sampled_field import FieldSamplingInputError


def test_compare_field_against_same_detector_sample_only():
    measured = {"uid": "r", "channel_uid": "b", "wavelength_nm": 765., "time_ns": 2., "field": {"power_w": 3.}}
    data = {"status": "completed", "channel_uid": "b", "wavelength_nm": 765.,
            "time_ns": [-1., 2., 4.], "power_w": [0., 4., 7.]}
    for changed in ({"channel_uid": "a"}, {"wavelength_nm": 765.1}, {"time_ns": [-1., 2.01, 4.]}):
        chain_spatial._receiver_crosscheck(measured, {"r": {"output": {**data, **changed}}})
        assert "power_comparison" not in measured
    chain_spatial._receiver_crosscheck(measured, {"r": {"output": data}})
    assert measured["power_comparison"] == {"sample_index": 1, "waveform_w": 4., "field_w": 3.,
                                            "relative_difference": -.25}


def _optics(radius, distance, focus=None, quality=1):
    elements = [{"kind": "space", "name": "Air", "uid": "air", "length_mm": distance}]
    if focus is not None:
        elements.insert(0, {"kind": "lens", "name": "Lens", "uid": "lens", "focal_mm": focus})
    return SystemChain.model_validate({"title": "Single pass", "nodes": [{
        "uid": "path", "kind": "layout", "label": "Path", "stage_type": "delivery_and_receiver_stage",
        "project": {"title": "Beam", "system": {"mode": "single_pass", "wavelength_nm": 780,
                    "input_radius_mm": radius, "beam_quality_m2": quality, "elements": elements}},
    }]})


@pytest.mark.parametrize("radius,distance,focus", [(.92, 40., None), (.036, 1.5, None), (.12, 10., 10.)])
def test_failed_initial_sampling_recovers_with_independent_grid_pair(radius, distance, focus):
    graph = _optics(radius, distance, focus)
    result, fields = chain_spatial.run_spatial_snapshot(graph, ["path"], {})
    attempts = result["grid_attempts"]
    assert attempts[0]["issues"], attempts
    assert attempts[0]["issues"][0]["code"] in {
        FieldSamplingInputError.WINDOW, FieldSamplingInputError.SOURCE, FieldSamplingInputError.PROPAGATION}
    assert 3 <= len(attempts) <= 7
    assert result["status"] == "completed", attempts
    assert result["grid_convergence"]["passed"]
    assert result["grid_convergence"]["relative_tolerance"] == .02
    assert attempts[-2]["window_mm"] == attempts[-1]["window_mm"] == result["window_mm"]
    assert result["cells"] * result["spacing_mm"] == pytest.approx(result["window_mm"])
    assert attempts[-2]["cells"] != attempts[-1]["cells"]
    assert fields
    expected = math.hypot(radius * (1 - distance / focus if focus else 1), distance * .00078 / (math.pi * radius))
    for measured in result["receivers"][0]["field"]["radii_mm"].values():
        assert measured == pytest.approx(expected, rel=.005)


def test_sampling_limit_and_invalid_source_never_publish_incomplete_results():
    wide, fields = chain_spatial.run_spatial_snapshot(_optics(4., 50), ["path"], {})
    assert len(wide["grid_attempts"]) == 3
    assert wide["issues"] and not wide["receivers"] and not fields
    invalid, fields = chain_spatial.run_spatial_snapshot(_optics(.2, 25, quality=2), ["path"], {})
    assert len(invalid["grid_attempts"]) == 1
    assert invalid["issues"] and not invalid["receivers"] and not fields


def test_cancel_before_grid_check_does_not_publish_receiver(monkeypatch):
    initial = chain_spatial._snapshot
    active = True

    def stop_after_first(*args):
        nonlocal active
        result = initial(*args)
        assert result.receivers
        active = False
        return result

    monkeypatch.setattr(chain_spatial, "_snapshot", stop_after_first)
    result, fields = chain_spatial.run_spatial_snapshot(_optics(.22, 50), ["path"], {}, lambda: active)
    assert len(result["grid_attempts"]) == 1
    assert result["status"] == "blocked" and not result["receivers"] and not fields


@pytest.mark.parametrize("exc,expected", [
    (FieldSamplingInputError(FieldSamplingInputError.WINDOW, "translated"), (6.4, 192)),
    (FieldSamplingInputError(FieldSamplingInputError.SOURCE, "translated"), (1.6, 192)),
    (FieldSamplingInputError(FieldSamplingInputError.PROPAGATION, "translated"), (3.52, 256)),
    (NonlinearFieldSamplingError("translated"), (3.52, 256)),
    (MissingStudyInput("横向计算窗口未包含完整束宽。请增大窗口或提高采样数。"), None),
    (ValueError("横向场抵达网格边缘或高频超出采样/近轴范围，请扩大视场并提高采样后复算。"), None),
])
def test_recovery_uses_error_identity_and_never_uses_message_text(exc, expected):
    state = chain_spatial.RegisteredSnapshot(_optics(.22, 50), {}, 192, 3.2/192)
    state.record_issue("path", exc)
    assert state.issues[0]["message"] == str(exc)
    retry = chain_spatial._sampling_retry(state)
    if expected is None:
        assert retry is None and "code" not in state.issues[0]
    else:
        assert retry == pytest.approx(expected)
        state.record_issue("other", ValueError("unrelated optics error"))
        assert chain_spatial._sampling_retry(state) is None
