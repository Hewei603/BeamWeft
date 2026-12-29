"""Do not certify an unresolved saturated pulse with one trapezoid."""
import math

import numpy as np
import pytest
from scipy.integrate import solve_ivp
from scipy.optimize import minimize_scalar

from app.physics.pulse_amplifier import amplify_pulse
from app.workbench.pulse_amplifier import FrantzNodvik


def _ramp(knots=2, *, gain=1e4, lower_ns=.001, transmission=1.):
    # These endpoints make a single trapezoid integrate the *untrimmed*
    # amplified energy exactly. The waveform still has a strong early spike.
    return FrantzNodvik(
        small_signal_power_gain=gain, lower_state_relaxation_ns=lower_ns,
        emission_cm2=3e-19, area_mm2=.002, gain_length_mm=10.,
        ion_density_cm3=2e20, lifetime_us=230., input_transmission=transmission,
        waveform=dict(time_ns=np.linspace(0., 100., knots).tolist(), channels=[dict(
            wavelength_nm=1064., uid="ramp",
            power_w=np.linspace(.2241112536387622, 746.5600455692668, knots).tolist())]))


def test_rising_input_hidden_peak_agrees_with_independent_depletion_ode():
    p = _ramp()
    result = amplify_pulse(p)
    t = np.array(result["waveform"]["time_ns"])
    density = np.array(result["waveform"]["channels"][0]["power_w"])
    es = 6.62607015e-34 * 299792458 / 1064e-9 * .002e-6 / 3e-23
    def incident(x):
        return np.interp(x, p.waveform.time_ns, p.waveform.channels[0].power_w)
    def rate(x, y):
        return [-math.expm1(y[0]) * incident(x) * 1e-9 / es]
    ode = solve_ivp(rate, (t[0], t[-1]), [math.log(1e4)], method="DOP853",
                    max_step=.2, rtol=1e-11, atol=1e-13, dense_output=True)
    assert ode.success
    def output(x):
        return incident(x) * np.exp(ode.sol(x)[0])
    peak = -minimize_scalar(lambda x: -output(x), bounds=(0., 2.), method="bounded").fun
    assert peak > 2e4
    assert result["status"] == "completed"
    assert result["peak_output_w"] == pytest.approx(peak, rel=1e-6)
    assert max(density) == result["peak_output_w"]
    dense = np.linspace(t[0], t[-1], 20001)
    assert np.max(abs(np.interp(dense, t, density) - output(dense))) < .002 * peak
    split = amplify_pulse(_ramp(17))
    assert split["status"] == "completed"
    assert split["peak_output_w"] == pytest.approx(peak, rel=1e-6)


def test_short_output_gate_uses_actual_peak_not_endpoint_average():
    # True E/Pmax ~7 ns, whereas the endpoint-only result gives ~68 ns.
    with pytest.raises(ValueError, match="放大后等效脉宽"):
        amplify_pulse(_ramp(lower_ns=1.))


def test_ramp_controls_no_amplification_or_no_injection():
    unity = amplify_pulse(_ramp(gain=1.))
    assert unity["status"] == "completed"
    assert unity["peak_output_w"] == pytest.approx(746.5600455692668)
    blocked = amplify_pulse(_ramp(transmission=0.))
    assert blocked["status"] == "completed"
    assert blocked["peak_output_w"] == 0.
