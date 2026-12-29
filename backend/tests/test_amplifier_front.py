"""Leading-edge saturation must be resolved before offering a detector waveform."""
import math

import numpy as np
import pytest

from app.physics.pulse_amplifier import amplify_pulse
from app.study_api import PublishedPort
from app.workbench.chain_adapters import RECEIVER
from app.workbench.pulse_amplifier import AMPLIFIER_STUDY as study
from app.workbench.studies import _available


@pytest.mark.parametrize(("gain", "fluence"), [(1000., 1.5), (10000., 3.), (100., .8), (370., 1.08)])
@pytest.mark.parametrize("final_fraction", [1., .62])
@pytest.mark.parametrize("knots", [2, 19])
def test_depleting_front_resolves_detector_and_continuous_envelope(gain, fluence, final_fraction, knots):
    # F = Ein / Es including the full linearly falling incident envelope.
    es = 6.62607015e-34 * 299792458 / 1064e-9 * .002e-2 / 3e-19
    peak_in = 2. * fluence * es / ((1. + final_fraction) * 1e-7)
    channel = dict(uid="probe", wavelength_nm=1064.,
                   power_w=np.linspace(peak_in, final_fraction*peak_in, knots).tolist())
    inputs = study.inputs.model_validate(dict(
        small_signal_power_gain=gain, area_mm2=.002, emission_cm2=3e-19, gain_length_mm=10.,
        ion_density_cm3=2e20, lifetime_us=230., lower_state_relaxation_ns=.001, energy_tolerance=1e-5,
        waveform=dict(time_ns=np.linspace(0., 100., knots).tolist(), channels=[channel])))
    result = amplify_pulse(inputs)
    assert result["status"] == "completed" and result["converged"]
    assert result["energy_balance"]["waveform_relative_error"] < inputs.energy_tolerance
    assert len(result["convergence_log"]) <= 12
    wave = result["waveform"]
    t = np.array(wave["time_ns"]) / 100.
    power = np.array(wave["channels"][0]["power_w"])
    assert 2 <= len(t) <= 4097 and np.all(np.diff(t) > 0)
    # Invert the analytic cumulative fluence at the retained left edge.
    slope = final_fraction - 1.
    q = .5 * (1 + final_fraction) * 1e-8 / gain
    start = 2*q / (1. + math.sqrt(1. + 2*slope*q))
    peak = gain * peak_in * (1. + slope*start)
    x = fluence * (1. - 2e-8/gain)
    energy = es * math.log(1. + gain*math.expm1(x))
    assert abs(result["output_energy_j"] - energy) <= 1e-16 + 4e-8*energy
    assert abs(result["peak_output_w"] - peak) <= 2e-6 + .002*peak
    s = np.unique(np.r_[np.linspace(start, 1., 1001), np.geomspace(start, 1., 5000)])
    y = (s + .5*slope*s*s - q) * peak_in*1e-7 / es
    exact = peak_in * (1. + slope*s) / (1. - (1. - 1./gain)*np.exp(-y))
    error = abs(np.interp(s,t,power)-exact)
    assert error.max() <= .02*peak
    assert np.trapezoid(error, s) * 1e-7 <= .005*energy
    published = PublishedPort.model_validate(_available(study, result)["waveform"])
    delivered = published.value_for(RECEIVER.input_ports["waveform"], wave, "exit plane")
    receiver = RECEIVER.inputs.model_validate(dict(waveform=delivered, channel_uid="probe", receiver_label="sample",
                                                   wavelength_nm=1064., registration="exit plane"))
    observed = RECEIVER.compute(receiver)
    assert abs(observed["peak_power_w"] - peak) <= 2e-6 + .002*peak
    assert abs(observed["energy_j"] - energy) <= inputs.energy_tolerance*energy
