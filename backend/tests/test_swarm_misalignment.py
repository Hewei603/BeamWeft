"""Analytical closed rays and invariants for the public misalignment study."""

import math

import pytest

from app.physics.misalignment import cavity_misalignment
from app.workbench.alignment_study import Alignment


def optic(uid, kind, **kwargs):
    return {"uid": uid, "name": uid, "kind": kind, **kwargs}


HR = optic("hr", "mirror")
OC = optic("oc", "mirror", radius_mm=180)
GAP = optic("gap", "space", length_mm=60)
FRONT = optic("front", "space", length_mm=20)
REAR = optic("rear", "space", length_mm=30)


def solve(elements, errors, probes=(), mode="standing_wave", **extra):
    return cavity_misalignment(Alignment(
        system={"mode": mode, "wavelength_nm": 1030, "elements": elements},
        errors=errors, probe_positions_mm=list(probes), **extra,
    ))


def test_repeated_errors_add_in_both_axes_and_units_independent_of_order():
    errors = [{"uid": "hr", "tilt_t_mrad": 0.3}, {"uid": "hr", "tilt_s_urad": 100},
              {"uid": "hr", "tilt_t_urad": -50}]
    for rows in (errors, errors[::-1], [{"uid": "hr", "tilt_t_urad": 250, "tilt_s_urad": 100}]):
        out = solve([HR, GAP, OC], rows, probes=[0, 30, 60])
        # The closed axis passes through the centre of curvature at z = L - R.
        assert [p["offset_t_um"] for p in out["probes"]] == pytest.approx([30, 37.5, 45])
        assert [p["offset_s_um"] for p in out["probes"]] == pytest.approx([12, 15, 18])
        # The axial probe precedes reflection. The element's output follows reflection.
        assert out["probes"][-1]["angle_t_mrad"] == pytest.approx(0.25)
        assert out["output"]["angle_t_mrad"] == pytest.approx(-0.25)


@pytest.mark.parametrize("radius", [180, 320])
def test_curved_mirror_translation_moves_the_axis_and_combines_with_tilt(radius):
    errors = [{"uid": "oc", "decenter_t_um": 18, "decenter_s_um": -7},
              {"uid": "oc", "tilt_s_mrad": 0.1}]
    out = solve([HR, GAP, {**OC, "radius_mm": radius}], errors)
    for point in out["trajectory"]:
        assert point["offset_t_um"] == pytest.approx(18)
        assert point["offset_s_um"] == pytest.approx(-7 + radius * 0.1)
    # Sensitivities remain derivatives per unit mirror tilt, independent of the applied shift.
    slope = next(s for s in out["sensitivity"] if s["uid"] == "oc" and s["axis"] == "t")
    assert slope["offset_mm_per_unit"] == pytest.approx(radius * 1e-6)


def test_four_mirror_ring_probes_are_invariant_to_moving_the_origin_mirror_across_the_seam():
    # 20 x 30 mm rectangular ring. Only OC has power. The first flat fold gets the kick.
    ring = [FRONT, {**HR, "aoi_deg": 45}, REAR, optic("m3", "mirror", aoi_deg=45),
            {**FRONT, "uid": "g3"}, optic("m4", "mirror", aoi_deg=45),
            {**REAR, "uid": "g4"}, {**OC, "aoi_deg": 45}]
    z = [0, 10, 20]
    for path in (ring, ring[-1:] + ring[:-1]):
        out = solve(path, [{"uid": "hr", "tilt_t_urad": 250, "tilt_s_urad": 100}], z, "ring")
        # At OC the net kick is zero. The two drift slopes have a length-weighted mean of zero.
        c = math.cos(math.pi / 4)
        assert [p["offset_t_um"] for p in out["probes"]] == pytest.approx(
            [180 * c * 0.25 - 2 * 0.25 * 0.8 * s for s in z])
        assert [p["offset_s_um"] for p in out["probes"]] == pytest.approx(
            [180 * 0.1 - 2 * 0.1 * c * 0.8 * s for s in z])


def test_decentered_thick_lens_probes_include_only_the_interfaces_already_crossed():
    lens = optic("lens", "thick_lens", length_mm=10, n=1.5, front_radius_mm=100, back_radius_mm=-100)
    out = solve([HR, FRONT, lens, REAR, OC], [{"uid": "lens", "decenter_t_um": 100}], [20, 25, 30, 31])
    # Flat HR implies zero incoming slope. Each surface adds k*(d-x) to reduced slope.
    # The outgoing slope equals x_exit / (R_oc - rear_gap) for normal incidence at OC.
    k, b = 0.5 / 100, 10 / 1.5
    delta = 100 / (1 - b * k + (180 - 30) * k * (2 - b * k))
    x0, p1 = 100 - delta, k * delta
    x2, p2 = x0 + b * p1, (2 - b * k) * p1
    assert [p["offset_t_um"] for p in out["probes"]] == pytest.approx([x0, x0 + b * p1 / 2, x2, x2 + p2])
    assert [p["angle_t_mrad"] for p in out["probes"]] == pytest.approx([0, p1, p2, p2])
    assert out["trajectory"][2]["offset_t_um"] == pytest.approx(x2)


def test_grin_probes_follow_the_displaced_optical_axis():
    rod = optic("rod", "grin", n=1.5, gradient_per_mm=0.012, length_mm=10)
    out = solve([HR, FRONT, rod, REAR, OC], [{"uid": "rod", "decenter_t_um": 125}], [20, 25, 30])
    # The flat mirror makes the incident ray parallel to the GRIN axis.
    x0 = out["trajectory"][1]["offset_t_um"]
    assert [p["offset_t_um"] for p in out["probes"]] == pytest.approx(
        [125 + (x0 - 125) * math.cos(0.012 * s) for s in (0, 5, 10)])


def test_thermal_lens_injection_matches_explicit_split_rod():
    rod = optic("rod", "space", medium_role="gain", length_mm=10, n=1.82)
    lens = optic("thermal_lens", "lens", focal_mm=600)
    errors = [{"uid": "hr", "tilt_t_urad": 250}, {"uid": "thermal_lens", "decenter_s_um": 40}]
    probes = [0, 22, 25, 28, 60]
    hot = solve([HR, FRONT, rod, REAR, OC], errors, probes, thermal_focal_mm=600)
    split = solve([HR, FRONT, {**rod, "uid": "rod1", "length_mm": 5}, lens,
                   {**rod, "uid": "rod2", "length_mm": 5}, REAR, OC], errors, probes)
    assert hot["status"] == split["status"] == "completed"
    for actual, expected in zip(hot["probes"], split["probes"], strict=True):
        assert actual == pytest.approx(expected)


def test_ambiguous_uid_references_and_unsupported_tilts_are_not_silent():
    duplicate = [HR, GAP, {**OC, "uid": "hr"}]
    with pytest.raises(ValueError, match="hr"):
        solve(duplicate, [{"uid": "hr", "tilt_t_mrad": 0.1}])
    with pytest.raises(ValueError, match="hr"):
        solve(duplicate, [], output_uid="hr")
    lens = optic("lens", "lens", focal_mm=300)
    with pytest.raises(ValueError, match="lens"):
        solve([HR, FRONT, lens, REAR, OC], [{"uid": "lens", "tilt_t_mrad": 0.1}])


def test_only_end_faces_are_known_for_a_registered_transfer(monkeypatch):
    from app.study_api import ElementLaw, StrictInput, Study
    from app.workbench import tools

    class Settings(StrictInput):
        wavelength: float
        distance: float = 60

    def transfer(_):
        return {"mapping": {"matrix_t": [1, 60, 0, 1], "matrix_s": [1, 60, 0, 1]}}

    law = ElementLaw(representation="ray_matrix", wavelength_input="wavelength",
                     length_input="distance", output="mapping")
    study = Study("black_box", "Black box", "1", "Boundary map", Settings, transfer, element_law=law)
    monkeypatch.setitem(tools.STUDIES, study.name, (study, "test-lab"))
    matrix = optic("black_box", "registered", length_mm=60,
                   prescription={"study": study.name, "provider": "test-lab", "version": "1"})
    errors = [{"uid": "hr", "tilt_t_urad": 250}]
    assert solve([HR, matrix, OC], errors, [60])["probes"][0]["offset_t_um"] == pytest.approx(45)
    with pytest.raises(ValueError, match="black_box"):
        solve([HR, matrix, OC], errors, [30])
