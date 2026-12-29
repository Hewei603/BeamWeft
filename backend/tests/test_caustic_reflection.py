import math

import pytest

from app.physics.caustic import fit_caustic


@pytest.mark.parametrize("loss", ["radius", "squared_radius"])
def test_reflected_omissions_report_both_estimates_not_a_single_station(loss):
    result = fit_caustic([-40, -20, 0, 20, 40], [.45, .28, .2, .28, .45], 1064., loss=loss)
    ranges = result["leave_one_position_out"]
    for key, bound, stations in (
        ("waist_radius_mm", "max", [-20., 20.]),
        ("bpp_mm_mrad", "max", [-20., 20.]),
        ("divergence_half_angle_rad", "min", [-40., 40.]),
    ):
        row = ranges[key]
        assert row[f"omitted_at_{bound}_mm"] is None
        pair = row[f"reflected_omissions_at_{bound}"]
        assert [item["z_mm"] for item in pair] == stations
        assert row[bound] == (min if bound == "min" else max)(item["estimate"] for item in pair)
    assert ranges["waist_radius_mm"]["omitted_at_min_mm"] == 0.
    assert ranges["waist_z_mm"]["omitted_at_min_mm"] == -40.
    assert ranges["waist_z_mm"]["omitted_at_max_mm"] == 40.


def test_reflection_checks_all_readings_and_exact_station_coordinates():
    z = [0., 20., -20., -20., 0., 20., 40., 60., 60., 40.]
    w = [.27, .2, .44, .46, .29, .2, .29, .46, .44, .27]
    bounds = fit_caustic(z, w, 1064.)["leave_one_position_out"]
    assert [r["z_mm"] for r in bounds["waist_radius_mm"]["reflected_omissions_at_max"]] == [0., 40.]
    for positions, radii in (
        (z, [math.nextafter(w[0], 1.), *w[1:]]),
        ([math.nextafter(0., 1.) if p == 0. else p for p in z], w),
        (z[:-1], w[:-1]),
    ):
        bounds = fit_caustic(positions, radii, 1064.)["leave_one_position_out"]
        assert all(not key.startswith("reflected_") for row in bounds.values() for key in row)


def test_leverage_warning_marks_each_reflected_omission_separately():
    fit = fit_caustic([-40, -20, 0, 20, 40], [.5, .22, .2, .22, .5], 1064.)
    assert any("分别" in warning and "-20" in warning and "20 mm" in warning for warning in fit["warnings"])

