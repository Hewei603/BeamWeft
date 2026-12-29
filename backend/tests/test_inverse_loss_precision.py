"""Check unrounded pump calibration inputs and physical loss limits."""
import math
from fractions import Fraction

import pytest

from app.physics.laser_metrics import caird, findlay_clay
from app.workbench.alignment_study import Slopes, Thresholds, caird_loss, findlay


@pytest.mark.parametrize("origin,spacing", [(10., 48), (5., 64), (1., 512)])
@pytest.mark.parametrize("fit", [findlay_clay, caird])
def test_reciprocal_and_percent_scaling_do_not_erase_small_transmission_changes(origin, spacing, fit):
    levels = [origin + i * spacing * math.ulp(origin) for i in range(3)]
    points = [dict(output_coupler_T_pct=t, threshold_pump=t+1,
                   slope_efficiency=.73*t/(t+1)) for t in levels]
    # OLS normal equations in exact rationals, from the supplied input floats.
    x = [Fraction(t) for t in levels]
    y = [Fraction(row["threshold_pump"]) for row in points]
    if fit == caird:
        x = [1/t for t in x]
        y = [1/Fraction(row["slope_efficiency"]) for row in points]
    a = (3*sum(u*v for u, v in zip(x, y)) - sum(x)*sum(y)) / (3*sum(u*u for u in x) - sum(x)**2)
    b = (sum(y) - a * sum(x)) / 3
    loss_pct = float(a/b if fit == caird else b/a)
    for rows in (points, points[::-1]):
        result = fit(rows)
        assert result["applicable"]
        assert result["round_trip_loss_pct"] == pytest.approx(loss_pct, abs=1e-10, rel=1e-10)
        assert result["warning"]


@pytest.mark.parametrize("loss_pct", [100., 102., 130.])
@pytest.mark.parametrize("method", ["findlay", "caird"])
def test_complete_or_excess_loss_is_not_a_physical_passive_fraction(loss_pct, method):
    levels = [1., 3., 5., 7.]
    if method == "findlay":
        output = findlay(Thresholds(series=[
            dict(output_coupler_T_pct=t, threshold_pump=t+loss_pct) for t in levels]))
    else:
        output = caird_loss(Slopes(series=[
            dict(output_coupler_T_pct=t, slope_efficiency=.66*t/(t+loss_pct)) for t in levels]))
    assert output["status"] == "partial"
    assert output["applicable"] is False
    assert "损耗" in output["note"]
    assert output["round_trip_loss_pct"] == pytest.approx(loss_pct)
    assert output["r_squared"] == pytest.approx(1.)
