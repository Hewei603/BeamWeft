"""Repeated readings share one physical pump level and one side of threshold."""
import random
import warnings

import pytest

from app.physics.laser_metrics import fit_power_curve


def test_threshold_split_never_separates_same_power_repeats():
    # At 2 W the readings straddle 0.1 W symmetrically. The shared fit is
    # y = 0.3 x - 0.5 for x >= 2. Its only residuals are +/- 0.1 W.
    pairs = list(zip([0, 1, 2, 2, 3, 4, 5, 6], [0, 0, 0, .2, .4, .7, 1, 1.3]))
    result = fit_power_curve(*zip(*pairs))
    assert result["points_in_fit"] == 6
    assert result["slope_efficiency"] == pytest.approx(.3)
    assert result["threshold_pump"] == pytest.approx(5/3)
    rng = random.Random(20261228)
    for _ in range(32):
        rng.shuffle(pairs)
        assert fit_power_curve(*zip(*pairs)) == result


def test_repeats_preserve_equal_weight_per_reading_in_ols():
    # Every upper reading counts. Averaging repeats without weights would
    # instead give a slope of 0.5.
    fit = fit_power_curve([0, 1, 2, 2, 3, 4, 5], [0, 0, .3, .4, .8, 1.3, 1.85])
    x = [2, 2, 3, 4, 5]
    y = [.3, .4, .8, 1.3, 1.85]
    ex, ey = sum(x)/5, sum(y)/5
    slope = sum((p-ex)*(o-ey) for p, o in zip(x, y)) / sum((p-ex)**2 for p in x)
    assert fit["points_in_fit"] == len(x)
    assert fit["slope_efficiency"] == pytest.approx(slope)


def test_repeats_do_not_supply_additional_levels_for_slope_diagnostics():
    # Splitting halfway through these rows would fit a constant-x upper half.
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        fit = fit_power_curve([1, 2] + [3]*8, [.2, .4] + [.6]*8)
    assert fit["status"] == "completed"
    assert fit["points_in_fit"] == 10
    assert any("不同泵浦" in text for text in fit["warnings"])
    assert not any("双斜率" in text for text in fit["warnings"])
