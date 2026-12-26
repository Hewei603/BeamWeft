"""Independent paths through the optical layout must describe the same physical planes."""
import math

import numpy as np
import pytest

from app.physics import beam, thermal_transverse_mode
from app.physics.misalignment import _inject_thermal_lens
from app.physics.thermo_resonator import cavity_transfer, intracavity_probes
from app.workbench.optics import _matrix
from app.workbench.saved_thermal_cavity import SavedCavityStudy, resolve_cavity
from app.workbench.thermo_laser_study import CoupledLaserScan, run_coupled_scan


def space(uid, length, n=1):
    return dict(uid=uid, kind="space", length_mm=length, n=n)


def resolve(path, mode="standing_wave", **conditions):
    layout = {"system": {"mode": mode, "wavelength_nm": 1047,
                         "elements": [dict(name=e["uid"], **e) for e in path]}}
    return resolve_cavity(SavedCavityStudy(layout=layout, gain_uid="rod",
                                          conditions=dict(operation="cw", pump_powers_w=[9], **conditions)))


def ring():
    return [dict(uid="first", kind="lens", focal_mm=600), space("a", 31), space("rod", 10, 1.45),
            space("b", 15), dict(uid="fold", kind="mirror"), space("c", 34),
            dict(uid="oc", kind="mirror", radius_mm=320, aoi_deg=11), space("d", 41)]


def standing():
    return [dict(uid="hr", kind="mirror"), space("x", 12), space("rod", 10, 1.45), space("y", 48),
            dict(uid="le", kind="lens", focal_mm=500), space("z", 27),
            dict(uid="oc", kind="mirror", radius_mm=460)]


def test_ring_probes_follow_forward_ray_even_before_gain_and_across_origin():
    path = ring()
    # Move the start past the gain. The same four planes now straddle the closure.
    p = resolve(path, "ring", probe_positions_mm=[0, 20, 36, 70, 131])
    rotated = resolve(path[4:] + path[:4], "ring", probe_positions_mm=[75, 95, 111, 14])
    original = intracavity_probes(p, .25, 2.)
    shifted = intracavity_probes(rotated, .25, 2.)
    for axis, key in [("tangential", "w_t_mm"), ("sagittal", "w_s_mm")]:
        widths = [pt[key] for pt in original]
        assert widths[0] == pytest.approx(widths[-1], rel=1e-11)
        assert widths[:-1] == pytest.approx([pt[key] for pt in shifted], rel=1e-11)
        # Independent ordered product, starting immediately upstream of the first lens.
        prefix = beam.free_space(31 + 5/1.45) @ beam.thin_lens(600, 0, axis)
        trip = (beam.free_space(41) @ beam.mirror_curved(320, 11, axis) @ beam.free_space(49 + 5/1.45)
                @ beam.matrix(1., 0., -.00025, 1.) @ prefix)
        assert widths[0] == pytest.approx(beam.w_from_q(beam.cavity_mode_q(trip), 1047), rel=1e-11)
    assert original[0]["power_time_basis"] == "cw"
    assert original[0]["circulating_power_two_way_w"] == original[0]["circulating_power_one_way_w"]


@pytest.mark.parametrize("feedback", [False, True])
def test_saved_and_explicit_stop_share_both_passes_and_are_idempotent(feedback):
    path = standing()
    conditions = dict(medium_preset="Nd:YLF", apply_aperture_loss_to_power=feedback)
    iris = [dict(z_mm=70, diameter_mm=.9)]
    def solve(stops):
        row = run_coupled_scan(resolve(path, intracavity_apertures=stops, **conditions))["rows"][0]
        sel = row["aperture_mode_selection"]
        assert sel["converged"] and sel["applied_to_power_balance"] == feedback
        assert len(sel["apertures"]) == 1
        assert sel["apertures"][0]["crossings_per_roundtrip"] == 2
        return row["output_w"], row["output_m2"], sel["tem00_roundtrip_diffraction_loss"]

    plain = run_coupled_scan(resolve(path, **conditions))["rows"][0]
    explicit = solve(iris)
    assert explicit[1] is not None and abs(explicit[1] - plain["output_m2"]) > 1e-5
    assert (explicit[0] < plain["output_w"]) == feedback
    path[4]["clear_aperture"] = dict(shape="ellipse", width_mm=.9)
    assert solve([]) == pytest.approx(explicit, rel=1e-10)
    assert solve(iris) == pytest.approx(explicit, rel=1e-10)
    path[4]["clear_aperture"] = dict(shape="rectangle", width_mm=1.2, height_mm=.9)
    assert solve([]) == pytest.approx(explicit, rel=1e-10)


def test_multiple_ring_masks_have_one_crossing_each_and_match_probes():
    path = ring()
    path[2]["clear_aperture"] = dict(shape="ellipse", width_mm=1.2)
    p = resolve(path, "ring", probe_positions_mm=[0, 31, 85],
                intracavity_apertures=[dict(z_mm=z, diameter_mm=1.5) for z in (0, 85, 131)])
    events, apertures = thermal_transverse_mode._trace_aperture_roundtrip(p, .25)
    assert [kind for kind, _ in events].count("pupil") == 3
    assert [ap["z_mm"] for ap in apertures] == [0, 31, 85]
    for ap, probe in zip(apertures, intracavity_probes(p, .25, 2.)):
        assert ap["crossings_per_roundtrip"] == 1
        assert ap["w_t_mm"] == pytest.approx(probe["w_t_mm"], rel=1e-11)
        assert ap["w_s_mm"] == pytest.approx(probe["w_s_mm"], rel=1e-11)


def test_cutting_a_thick_lens_at_a_probe_does_not_duplicate_its_surfaces():
    path = standing()
    path[4] = dict(uid="le", kind="thick_lens", n=1.6, length_mm=8, front_radius_mm=90, back_radius_mm=-80)
    p = resolve(path)
    for plane in ("tangential", "sagittal"):
        full = _matrix(p._layout_elements[0][4], plane, p.signal_nm)
        split = cavity_transfer(p, plane, 73, 78) @ cavity_transfer(p, plane, 70, 73)
        np.testing.assert_allclose(split, full, atol=1e-12)


def test_exporting_the_hot_layout_keeps_only_the_original_rod_entrance_stop():
    path = standing()
    path[2]["clear_aperture"] = dict(shape="ellipse", width_mm=1.2)
    layout = {"system": {"mode": "standing_wave", "wavelength_nm": 1047,
                         "elements": [dict(name=e["uid"], **e) for e in path]}}
    system = SavedCavityStudy(layout=layout, gain_uid="rod").layout.system
    hot = _inject_thermal_lens(system, 1000, "rod")
    assert [e.uid for e in hot.elements if e.clear_aperture] == ["rod_front"]


def test_invalid_aperture_feedback_does_not_publish_unverified_power(monkeypatch):
    path = standing()
    path[4]["clear_aperture"] = dict(shape="ellipse", width_mm=.95, center_t_mm=.1)
    failed = run_coupled_scan(resolve(path, apply_aperture_loss_to_power=True))
    assert failed["status"] == "partial" and failed["rows"][0]["status"] == "outside_model"
    monkeypatch.setattr(thermal_transverse_mode, "aperture_diffraction_discrimination",
                        lambda *_: {"converged": False, "tem00_roundtrip_diffraction_loss": .1})
    p = resolve(standing(), apply_aperture_loss_to_power=True,
                intracavity_apertures=[dict(z_mm=20, diameter_mm=2)])
    row = run_coupled_scan(p)["rows"][0]
    assert row["status"] == "aperture_loss_unavailable"
    assert not row["publishable"] and row.get("output_w") is None


def test_q_switched_probe_uses_average_power_for_spatial_peak():
    p = CoupledLaserScan(operation="active_q", pump_powers_w=[15], probe_positions_mm=[20])
    row = run_coupled_scan(p)["rows"][0]
    probe = row["probes"][0]
    assert probe["power_time_basis"] == "cycle_average"
    power = row["cycle_average_w"] / p.output_transmission
    assert row["peak_power_w"] > row["cycle_average_w"]
    assert probe["circulating_power_one_way_w"] == pytest.approx(power)
    assert probe["peak_irradiance_one_way_kw_cm2"] == pytest.approx(
        .2 * power / (math.pi * probe["w_t_mm"] * probe["w_s_mm"]))
