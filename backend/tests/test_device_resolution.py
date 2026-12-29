"""Exact repetition arithmetic and representable signed lens coefficients."""
import math

import pytest

from app.workbench.resonator_devices import GateSnapshot, time_gate
from app.workbench.standard_devices import AstigmaticPower, axis_lens


@pytest.mark.parametrize("time_ns", [2.5, 1_000_000_000_002.5, -999_999_999_997.5])
def test_switch_half_open_after_an_integral_number_of_cycles(time_ns):
    # 1000 s at 3 MHz = exactly 3,000,000,000 periods.
    result = time_gate(GateSnapshot(time_ns=time_ns, repetition_rate_hz=3_000_000,
                                    q_opening_ns=5., q_hold_open_ns=100., q_closing_ns=5.,
                                    q_open_loss=.19, q_closed_loss=.99, passes=2))
    # Half open is the geometric mean of round-trip power retentions.
    assert result["roundtrip_loss"] == pytest.approx(.91, rel=0, abs=2e-15)
    assert result["transmission"] == pytest.approx(.3, rel=0, abs=2e-15)


@pytest.mark.parametrize("axis", ["tangential_dpt", "sagittal_dpt"])
@pytest.mark.parametrize("sign", [-1., 1.])
def test_axis_power_is_not_rounded_to_an_identity(axis, sign):
    with pytest.raises(ValueError):
        axis_lens(AstigmaticPower.model_validate({"wavelength_nm": 405., axis: sign * math.ulp(0.)}))
    result = axis_lens(AstigmaticPower(wavelength_nm=405., tangential_dpt=0, sagittal_dpt=0))
    assert result["transfer"]["matrix_t"] == result["transfer"]["matrix_s"] == [1, 0, 0, 1]

