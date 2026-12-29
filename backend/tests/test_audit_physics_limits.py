"""Adversarial physical limits, independent of the BeamWeft numerical outputs."""
import math

import pytest

from app.physics.coating_tool import evaluate_coating
from app.physics.cw_gain import four_level_gain
from app.physics.laser_dynamics import active_q_switch, saturated_cw
from app.physics.passive_q import passive_q_switch
from app.physics.tmm import Stack, solve_stack
from app.physics.ultrafast import compress, propagate_pulse
from app.workbench.gain_studies import FourLevel
from app.workbench.laser_dynamics_studies import SaturatedCW, ActiveQSwitch
from app.workbench.passive_q import PassiveQSwitch
from app.workbench.ultrafast import PulsePropagation, Compressor


@pytest.mark.parametrize("mode", ["shg", "sfg"])
def test_rk_alias_of_phase_mismatch_cannot_mimic_perfect_conversion(mode):
    # For a weak, undepleted pump the normalized power is sinc²(Δk L/2).
    # The RK4 nodes at 0, h/2 and h all see the same phase here.
    p = PulsePropagation(mode=mode, steps=1, delta_k_per_mm=4 * math.pi,
                         coupling_per_sqrt_w_mm=1e-5, samples=512)
    coarse = propagate_pulse(p)
    assert coarse["status"] == "partial", (coarse["harmonic"]["peak_power_w"], coarse["energy_balance"])
    assert "steps" in coarse["message"] and "失配" in coarse["message"]
    fine = propagate_pulse(p.model_copy(update={"steps": 128}))
    assert fine["status"] == "completed"
    peak_w = 2 * math.sqrt(math.log(2) / math.pi) * 1e-9 / 100e-15
    phase_matched = (1e-5 * peak_w)**2
    assert fine["harmonic"]["peak_power_w"] / phase_matched < 1e-12


@pytest.mark.parametrize("solver,parameters", [(compress, Compressor), (propagate_pulse, PulsePropagation)])
def test_a_dark_fft_boundary_does_not_guarantee_the_whole_input_was_sampled(solver, parameters):
    # Two disjoint triangular pulses, each 100 fs * 10 kW = 1 nJ.
    waveform = {"time_ns": [x * 1e-6 for x in (-1000, -100, 0, 100, 600, 700, 800, 1000)],
                "channels": [{"uid": "seed", "wavelength_nm": 800,
                              "power_w": [0, 0, 10000, 0, 0, 10000, 0, 0]}]}
    p = parameters(waveform=waveform, samples=2048, window_fs=800)
    cropped = solver(p)
    assert cropped["status"] == "partial", cropped["pulse_energy_j"]
    assert "能量" in cropped["message"] and "window_fs" in cropped["message"]
    full = solver(p.model_copy(update={"window_fs": 3200}))
    assert full["status"] == "completed"
    assert full["pulse_energy_j"] == pytest.approx(2e-9, rel=1e-12, abs=0)


def test_vanishingly_small_coating_fractions_are_preserved():
    # Bare, lossless, normal-incidence interface. A 0.1% index contrast
    # produces R near 0.25 ppm. The same criterion applies to curve interpolation.
    n = 1.001
    expected = ((n - 1) / (n + 1))**2
    for model in ({"stack": {"incident": 1, "substrate": n, "layers": []}},
                  {"vendor_curve": {"wl_nm": [500, 700], "R": [.5 * expected, 1.5 * expected]}}):
        row = evaluate_coating({"query_wavelengths_nm": [600], **model})["query_results"][0]
        assert row["R"] == pytest.approx(expected, rel=2e-12, abs=0)


@pytest.mark.parametrize("pol", ["s", "p"])
@pytest.mark.parametrize("angle", [89.9999999, 90])
def test_grazing_limit_of_a_homogeneous_medium_is_the_identity(pol, angle):
    row = solve_stack(Stack(incident=1, substrate=1), 532, angle, pol)
    assert row["R"] == pytest.approx(0., abs=1e-14)
    assert row["T"] == pytest.approx(1., abs=1e-14)


@pytest.mark.parametrize("pol", ["s", "p"])
def test_fresnel_small_transmission_near_grazing_is_resolved(pol):
    theta, n = 89.9999999, 1.5
    # The input is a binary64 angle in degrees. Converting it to an
    # absolute radian angle first loses significant digits near pi/2.
    # This difference is exact by Sterbenz's lemma. The cubic correction
    # puts the next term below 2e-46 for this angular separation.
    gap = (90. - theta) * (math.pi / 180.)
    ci = gap - gap**3 / 6
    ct = math.sqrt(1 - (math.sin(math.radians(theta)) / n)**2)
    denominator = ci + n * ct if pol == "s" else n * ci + ct
    expected = 4 * n * ci * ct / denominator**2
    row = solve_stack(Stack(incident=1, substrate=n), 532, theta, pol)
    assert row["T"] == pytest.approx(expected, rel=2e-12, abs=0)


def test_four_level_log_gain_cannot_exceed_full_inversion():
    # Even at full inversion, ln(G) <= σ_emission N_ions L (in cm).
    p = FourLevel(pump_nm=808, signal_nm=1064, emission_cm2=2.8e-19, lifetime_us=220,
                  pump_yield=1, area_mm2=.01, max_absorbed_w=10, gain_length_mm=1, ion_density_cm3=1e20)
    with pytest.raises(ValueError, match="离子"):
        four_level_gain(p)
    valid = four_level_gain(p.model_copy(update={"max_absorbed_w": .1}))
    assert 0 < valid["curve"]["log_gain"][1] < 2.8


@pytest.mark.parametrize("solver,parameters", [(saturated_cw, SaturatedCW), (active_q_switch, ActiveQSwitch)])
def test_cannot_publish_a_finite_pump_threshold_for_impossible_gain(solver, parameters):
    # At zero pump, actual inversion is zero. Even a fully inverted rod
    # cannot overcome the mirror loss at this ion density.
    p = parameters(ion_density_cm3=1e15, pump_power_w=0)
    result = solver(p)
    assert result["output_power_w"] == 0
    assert result["threshold_pump_w"] is None, result["threshold_pump_w"]
    assert result["threshold_absorbed_w"] is None
    assert any("离子" in warning for warning in result["warnings"])
    if solver is saturated_cw:
        assert result["slope_efficiency"] == 0


@pytest.mark.parametrize("pump", [1., 30.])
def test_passive_q_cannot_store_more_excitations_than_available_ions(pump):
    with pytest.raises(ValueError, match="离子"):
        passive_q_switch(PassiveQSwitch(pump_power_w=pump, ion_density_cm3=1e15))


def _amplifier(gain, peak=10000, duration_ns=20., **changes):
    from app.physics.pulse_amplifier import amplify_pulse
    from app.workbench.pulse_amplifier import FrantzNodvik

    waveform = {"time_ns": [0., duration_ns / 2, duration_ns], "channels": [
        {"uid": "seed", "wavelength_nm": 1064, "power_w": [0., peak, 0.]}]}
    return amplify_pulse(FrantzNodvik(waveform=waveform, small_signal_power_gain=gain, **changes))


def test_unity_gain_stage_cannot_extract_or_destroy_stored_energy():
    result = _amplifier(1.)
    assert result["status"] == "completed"
    assert result["initial_stored_energy_j"] == result["extracted_energy_j"] == 0
    assert result["remaining_stored_energy_j"] == 0
    assert all(value == 1. for value in result["profile"]["instantaneous_gain"])


@pytest.mark.parametrize("peak", [.01, 1., 1e5, 1e9])
def test_passive_tail_truncation_does_not_compress_the_physical_pulse(peak):
    # E/Pmax = base / 2 for a triangle with any uniform attenuation.
    losses = dict(input_transmission=.8, output_transmission=.75, lower_state_relaxation_ns=.2)
    with pytest.raises(ValueError, match="下能级"):
        _amplifier(1., peak, 3.99999999, **losses)
    for duration in (4., 4.00000001):
        result = _amplifier(1., peak, duration, **losses)
        assert result["status"] == "completed"
        assert result["equivalent_duration_ns"] == pytest.approx(duration / 2, rel=1e-14)
        assert result["peak_output_w"] == pytest.approx(.6 * peak, rel=1e-14)
        assert result["output_equivalent_duration_ns"] == pytest.approx(
            1e9 * result["output_energy_j"] / result["peak_output_w"], rel=1e-14)


def test_weak_gain_and_strong_saturation_resolve_the_small_extracted_energy():
    # At 10 J in a 1.9 mJ saturation medium the unextracted fraction is
    # exponentially negligible. Subtracting nearly equal 10 J totals loses it.
    gain = 1. + 1e-12
    result = _amplifier(gain, peak=1e9)
    stored = 6.62607015e-34 * 299792458 / 1064e-9 * math.pi * .3e-3**2 / 2.8e-23 * math.log(gain)
    assert result["extracted_energy_j"] == pytest.approx(stored, rel=1e-12, abs=0)
    assert result["remaining_stored_energy_j"] < 1e-25


def test_restored_gain_is_limited_by_dopant_availability_too():
    # Peak inversion gives G <= exp(0.28) < 1.33, even after complete recovery.
    with pytest.raises(ValueError, match="离子"):
        _amplifier(1., peak=1., ion_density_cm3=1e18, equilibrium_power_gain=5, repetition_rate_hz=10)


@pytest.mark.parametrize("spec", [dict(crystal="bbo", angle_deg=0), dict(crystal="ppln", poling_period_um=10)])
def test_specified_detuned_crystal_cannot_publish_a_matched_wavelength(client, spec):
    cid = client.post("/api/cases", json={"title": "Check real mismatch"}).json()["id"]
    response = client.post(f"/api/cases/{cid}/studies/run/compute_phase_match", json={
        "provider": "BeamWeft", "version": "2", "inputs": {"lambda1_nm": 1064, **spec}})
    assert response.status_code == 200, response.text
    out = response.json()
    # A mismatch of hundreds of radians over 1 mm is not a numerical root.
    mismatch = out["solutions"][0]["phase_mismatch_per_mm"]
    assert abs(mismatch) > 100
    assert out["matched"] == 0, (mismatch, out["matched_wavelength_nm"])
    assert "matched_wavelength_nm" not in out
    assert "matched_wavelength_nm" not in out["study_record"]["available_outputs"]
    assert "tuning" in out and any("失配" in msg for msg in out["warnings"])


def test_out_of_band_negative_phase_search_is_not_a_validated_exclusion():
    from app.physics.toolkit import run_phase_match
    # The 175 nm harmonic lies outside the BBO data range (189 nm minimum).
    out = run_phase_match({"crystal": "bbo", "lambda1_nm": 350})
    assert out["matched"] == 0
    assert out["status"] == "partial"
    assert any("175" in msg and "色散" in msg for msg in out["warnings"])
