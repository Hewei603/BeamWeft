"""Independent analytic limits, Manley–Rowe, heat, phase and sampled-pulse tests."""
import math

import numpy as np
import pytest
from pydantic import ValidationError

from app.physics.nonlinear_power import single_pass
from app.workbench.nonlinear_power import (
    NonlinearCascade, PowerWaveform, RamanInput, SFGInput, SHGInput, nonlinear_cascade,
)


def material(**changes):
    return {"material": "Synthetic constant-index validation medium", "parameter_basis": "Explicit synthetic oracle parameters, not vendor data",
            "polarization_basis": "Specified scalar tensor projection; distinct modes for SFG", "length_mm": 20.,
            "effective_area_mm2": .01, "temperature_c": 20., "valid_temperature_c": [15., 25.],
            "valid_wavelength_nm": [300., 2000.], **changes}


def shg(**changes):
    return SHGInput(**{**material(), "fundamental_nm": 1064., "n_fundamental": 1.8, "n_harmonic": 1.8,
                      "d_eff_pm_per_v": 3., "fundamental_w": 10000., **changes})


def sfg(**changes):
    return SFGInput(**{**material(), "first_nm": 1064., "second_nm": 1550., "n_first": 1.8, "n_second": 1.8,
                      "n_sum": 1.8, "d_eff_pm_per_v": 3., "first_w": 10000., "second_w": 5000., **changes})


def raman(**changes):
    return RamanInput(**{**material(length_mm=100), "pump_nm": 1064., "raman_shift_cm1": 901.,
                        "gain_m_per_w": 1e-10, "pump_w": 10000., "stokes_seed_w": 10., **changes})


def shg_small_signal_per_w2(p):
    # Electric-field plane-wave solution: I2=2 omega^2 d^2 L^2 I1^2/(eps0*c^3*n1^2*n2).
    omega = 2 * math.pi * 299792458 / (p.fundamental_nm * 1e-9)
    return 2 * omega**2 * (p.d_eff_pm_per_v * 1e-12)**2 * (p.length_mm * .001)**2 / (
        8.8541878128e-12 * 299792458**3 * p.n_fundamental**2 * p.n_harmonic * p.effective_area_mm2 * 1e-6)


def test_depleted_shg_matches_closed_form_tanh_over_six_decades():
    for power in [0., .01, 1., 100., 10000., 100000.]:
        p = shg(fundamental_w=power)
        result = single_pass(p)
        expected = power * math.tanh(math.sqrt(shg_small_signal_per_w2(p) * power))**2
        assert result["harmonic_output_w"] == pytest.approx(expected, rel=2e-7, abs=1e-10)
        assert result["fundamental_output_w"] + result["harmonic_output_w"] == pytest.approx(power, rel=1e-8, abs=1e-10)
        assert result["convergence"]["converged"]
        assert len(result["convergence"]["runs"]) == 2


def test_small_signal_square_law_is_power_not_efficiency():
    results = [single_pass(shg(fundamental_w=p)) for p in (.01, .02, .04)]
    assert results[1]["converted_power_w"] / results[0]["converted_power_w"] == pytest.approx(4, rel=.001)
    assert results[2]["converted_power_w"] / results[0]["converted_power_w"] == pytest.approx(16, rel=.001)
    assert results[1]["conversion_efficiency"] / results[0]["conversion_efficiency"] == pytest.approx(2, rel=.001)


def test_weak_conversion_phase_mismatch_matches_sinc_squared():
    p = shg(fundamental_w=.0001, qpm_wavevector_per_mm=.13)
    result = single_pass(p)
    x = .13 * p.length_mm / 2
    expected = shg_small_signal_per_w2(p) * .0001**2 * (math.sin(x) / x)**2
    assert result["harmonic_output_w"] == pytest.approx(expected, rel=1e-5)


def test_seed_phase_changes_energy_flow_and_loss_is_in_budget():
    amplifying = single_pass(shg(harmonic_seed_w=1000, harmonic_phase_rad=-math.pi/2))
    reverse = single_pass(shg(harmonic_seed_w=1000, harmonic_phase_rad=math.pi/2))
    assert amplifying["harmonic_output_w"] > reverse["harmonic_output_w"]
    result = single_pass(shg(fundamental_loss_per_mm=.02, harmonic_loss_per_mm=.05))
    assert result["absorbed_power_w"] > 0
    assert abs(result["energy_residual_w"]) < 1e-4
    zero_coupling = single_pass(shg(d_eff_pm_per_v=0, fundamental_loss_per_mm=.02))
    assert zero_coupling["fundamental_output_w"] == pytest.approx(10000*math.exp(-.02*20), rel=1e-9)
    assert zero_coupling["absorbed_power_w"] == pytest.approx(10000*(1-math.exp(-.02*20)), rel=1e-9)


def test_sfg_depletion_obeys_individual_photon_number_relations():
    p = sfg()
    result = single_pass(p)
    third = 1 / (1/p.first_nm + 1/p.second_nm)
    # Photon flow is proportional to P*lambda. One photon from each input makes one sum photon.
    produced = result["sum_output_w"] * third
    assert (p.first_w-result["first_output_w"])*p.first_nm == pytest.approx(produced, rel=1e-8)
    assert (p.second_w-result["second_output_w"])*p.second_nm == pytest.approx(produced, rel=1e-8)
    assert abs(result["energy_residual_w"]) < 1e-4
    assert result["sum_output_w"] > 100


def test_sfg_undepleted_absolute_normalization_and_degenerate_modes():
    p = sfg(first_w=.001, second_w=.002)
    result = single_pass(p)
    wavelength = 1 / (1/p.first_nm + 1/p.second_nm)
    omega = 2*math.pi*299792458/(wavelength*1e-9)
    expected = 2*omega**2*(3e-12)**2*(.02)**2*.001*.002/(8.8541878128e-12*299792458**3*1.8**3*.01e-6)
    assert result["sum_output_w"] == pytest.approx(expected, rel=1e-5)
    # Two equally populated independent degenerate modes and single-mode SHG have matching
    # total conversion with identical d. Catches the missing factor-of-two amplitude convention.
    two_modes = single_pass(sfg(second_nm=1064, first_w=5000, second_w=5000))
    assert two_modes["sum_output_w"] == pytest.approx(single_pass(shg())["harmonic_output_w"], rel=1e-8)


def test_raman_matches_independent_logistic_solution_and_phonon_heat():
    p = raman()
    result = single_pass(p)
    lambda_s = 1e7/(1e7/p.pump_nm-p.raman_shift_cm1)
    ratio = lambda_s/p.pump_nm
    invariant = p.pump_w + ratio*p.stokes_seed_w
    gamma = p.gain_m_per_w/(p.effective_area_mm2*1e-6)
    stokes = invariant/(ratio+(invariant/p.stokes_seed_w-ratio)*math.exp(-gamma*invariant*p.length_mm*.001))
    assert result["stokes_output_w"] == pytest.approx(stokes, rel=2e-7)
    assert result["pump_output_w"] == pytest.approx(invariant-ratio*stokes, rel=2e-7)
    assert result["phonon_heat_w"] == pytest.approx((ratio-1)*(stokes-p.stokes_seed_w), rel=2e-7)
    assert abs(result["energy_residual_w"]) < 1e-4
    no_seed = single_pass(raman(stokes_seed_w=0))
    assert no_seed["stokes_output_w"] == 0 and no_seed["pump_output_w"] == pytest.approx(10000)


def test_raman_absorption_is_separate_from_phonon_heat():
    result = single_pass(raman(pump_loss_per_mm=.001, stokes_loss_per_mm=.002))
    assert result["absorbed_power_w"] > 0 and result["phonon_heat_w"] > 0
    assert abs(result["energy_residual_w"]) < 1e-4
    assert result["total_heat_w"] == pytest.approx(result["absorbed_power_w"]+result["phonon_heat_w"])
    assert result["input_power_w"] == pytest.approx(result["output_power_w"]+result["total_heat_w"], rel=1e-8)


def test_seed_survival_is_not_counted_as_net_conversion():
    for p in [shg(d_eff_pm_per_v=0, harmonic_seed_w=100, harmonic_loss_per_mm=.01),
              sfg(d_eff_pm_per_v=0, sum_seed_w=100, sum_loss_per_mm=.01),
              raman(gain_m_per_w=0, stokes_seed_w=100, stokes_loss_per_mm=.01)]:
        result = single_pass(p)
        assert result["converted_power_w"] > 0  # Actual target output, including a surviving seed.
        assert result["output_fraction_including_seed"] > 0
        assert result["net_generated_power_w"] == pytest.approx(0, abs=1e-8)
        assert result["net_conversion_efficiency"] == pytest.approx(0, abs=1e-10)
    reverse = single_pass(shg(length_mm=1, harmonic_seed_w=1000, harmonic_phase_rad=math.pi/2))
    assert reverse["net_generated_power_w"] < 0 and reverse["net_conversion_efficiency"] < 0


@pytest.mark.parametrize("changes", [{"fundamental_w": -1}, {"effective_area_mm2": 0}, {"temperature_c": 40},
    {"valid_wavelength_nm": [600, 1200]}, {"n_harmonic": 0}, {"parameter_basis": " "},
    {"fundamental_nm": float("nan")}, {"fundamental_loss_per_mm": -1}])
def test_invalid_or_outside_material_domain_rejected(changes):
    with pytest.raises(ValidationError):
        shg(**changes)


def test_impossible_stokes_shift_and_excessive_work_refused():
    with pytest.raises(ValidationError, match="Stokes频率"):
        raman(raman_shift_cm1=10000)
    with pytest.raises(ValueError, match="积分范围"):
        single_pass(shg(qpm_wavevector_per_mm=1e8))


def pulse_model(p):
    # Only material/geometry parameters are retained; powers come from the actual waveform.
    from app.workbench.nonlinear_power import SHGParameters, SFGParameters, RamanParameters
    cls = {"shg": SHGParameters, "sfg": SFGParameters, "raman": RamanParameters}[p.process]
    return {name: getattr(p, name) for name in cls.model_fields}


def test_pulse_conversion_integrates_instantaneous_power_not_average():
    t = np.linspace(-50, 50, 401)
    power = .1*np.exp(-.5*(t/5)**2)
    inp = {"time_ns": t.tolist(), "channels": [{"uid": "fundamental", "wavelength_nm": 1064, "power_w": power.tolist()}]}
    args = NonlinearCascade(waveform=inp, stages=[{"model": pulse_model(shg()), "ports": ["fundamental", "green"]}],
                            quasi_cw_basis="Synthetic long pulse: group delay and material response assumed negligible versus 5 ns.")
    result = nonlinear_cascade(args)
    assert len(result["waveform"]["time_ns"]) == 401
    energy = next(c["energy_j"] for c in result["channels"] if c["uid"] == "green")
    avg = result["input_energy_j"]/(100e-9)
    average_shortcut = single_pass(shg(fundamental_w=avg))["harmonic_output_w"]*100e-9
    assert energy/average_shortcut == pytest.approx(100/(2*math.sqrt(math.pi)*5), rel=.002)
    assert abs(result["energy_residual_j"])/result["input_energy_j"] < 1e-8


def test_actual_depleted_waveform_and_phase_feed_following_sfg():
    inp = {"time_ns": [0, 1, 2, 3, 4], "channels": [{"uid": "ir", "wavelength_nm": 1064, "power_w": [0, 10000, 20000, 10000, 0]}]}
    stages = [{"model": pulse_model(shg()), "ports": ["ir", "green"]},
              {"model": pulse_model(sfg(first_nm=1064, second_nm=532)), "ports": ["ir", "green", "uv"]}]
    together = nonlinear_cascade(NonlinearCascade(waveform=inp, stages=stages, quasi_cw_basis="Synthetic quasi-CW envelope"))
    first = nonlinear_cascade(NonlinearCascade(waveform=inp, stages=stages[:1], quasi_cw_basis="Synthetic quasi-CW envelope"))
    second = nonlinear_cascade(NonlinearCascade(waveform=first["waveform"], stages=stages[1:], quasi_cw_basis="Synthetic quasi-CW envelope"))
    assert together["waveform"] == second["waveform"]
    assert together["channels"][-1]["energy_j"] > 0
    assert abs(together["energy_residual_j"])/together["input_energy_j"] < 1e-8
    assert together["stages"][1]["input_energy_j"] == pytest.approx(first["output_energy_j"])


def test_waveform_shape_and_routing_errors_are_explicit():
    with pytest.raises(ValidationError, match="严格递增"):
        PowerWaveform(time_ns=[0, 0], channels=[{"uid":"a", "wavelength_nm":1064, "power_w":[1,1]}])
    bad = NonlinearCascade(waveform={"time_ns":[0,1], "channels":[{"uid":"a", "wavelength_nm":780, "power_w":[1,1]}]},
                           stages=[{"model":pulse_model(shg()), "ports":["a","b"]}], quasi_cw_basis="Synthetic assumption")
    with pytest.raises(ValueError, match="波长"):
        nonlinear_cascade(bad)


def test_all_nonlinear_studies_discoverable_with_serializable_schemas():
    import json
    from app.workbench.studies import discover_studies
    registry, _ = discover_studies()
    for name in ("single_pass_shg", "single_pass_sfg", "single_pass_raman", "nonlinear_waveform_cascade"):
        study, provider = registry[name]
        json.dumps(study.describe(provider), allow_nan=False)
        if name != "nonlinear_waveform_cascade":
            assert study.output_ports["total_heat_w"].quantity == "thermal.deposited-power"
            assert study.output_ports["total_heat_w"].unit == "W"
    assert registry["nonlinear_waveform_cascade"][0].input_ports["waveform"].quantity == "laser.power-waveform"


def test_zero_total_input_has_no_defined_efficiency_or_heat():
    result = single_pass(shg(fundamental_w=0, harmonic_seed_w=0))
    assert result["conversion_efficiency"] is None
    assert result["output_fraction_including_seed"] is None
    assert result["net_conversion_efficiency"] is None
    assert result["total_heat_w"] == 0


def test_material_reference_preserves_missing_conditions_and_raman_regime():
    from app.workbench.nonlinear_power import CrystalReference, crystal_reference
    ktp = crystal_reference(CrystalReference(reference="ktp_1064_type_ii"))
    assert ktp["published_parameters"]["d15_abs_pm_per_v"] == 1.95
    assert not ktp["solver_ready"] and ktp["required_inputs"]
    barium = crystal_reference(CrystalReference(reference="barium_nitrate_532_steady"))
    assert barium["published_parameters"]["gain_m_per_w"] == 47e-11
    assert barium["published_parameters"]["pump_nm"] == 532
    kgw = crystal_reference(CrystalReference(reference="kgw_1064_901_transient"))
    assert "gain_m_per_w" not in kgw["published_parameters"]
    assert kgw["published_parameters"]["transient_gain_m_per_w"] == 3e-11


def test_cascade_uses_saved_upstream_state_without_retyping_waveform(client):
    from app.workbench import tools
    cid = client.post("/api/cases", json={"title":"Nonlinear waveform record connections"}).json()["id"]
    root = f"/api/cases/{cid}/studies"
    study, provider = tools.STUDIES["nonlinear_waveform_cascade"]
    stage = {"model":pulse_model(shg(fundamental_loss_per_mm=.001)), "ports":["ir","green"]}
    inputs = {"waveform":{"time_ns":[0,1,2,3,4],"channels":[{"uid":"ir","wavelength_nm":1064,"power_w":[0,100,200,100,0]}]},
              "stages":[stage],"quasi_cw_basis":"Synthetic fixed-mode nanosecond validation waveform"}
    first = client.post(root+"/run/nonlinear_waveform_cascade",json={"version":study.version,"provider":provider,"inputs":inputs})
    assert first.status_code == 200, first.text
    record_id = first.json()["study_record"]["id"]
    following = {"stages":[{"model":pulse_model(sfg(first_nm=1064,second_nm=532)),"ports":["ir","green","uv"]}],
                 "quasi_cw_basis":"Same original upstream time samples and retained amplitudes"}
    second = client.post(root+"/run/nonlinear_waveform_cascade",json={"version":study.version,"provider":provider,"inputs":following,
        "connections":{"waveform":{"run_id":record_id,"port":"waveform",
                                     "registration":"原样保留上游时间与ir/green通道；直接进入第二块晶体，无额外传播损耗或延迟。"}}})
    assert second.status_code == 200, second.text
    assert second.json()["input_energy_j"] == pytest.approx(first.json()["output_energy_j"])
    assert second.json()["channels"][-1]["energy_j"] > 0
    saved = client.get(root+"/runs/"+str(second.json()["study_record"]["id"])).json()
    assert saved["inputs"]["waveform"] == first.json()["waveform"]


def test_q_switch_record_connects_directly_to_crystal_cascade(client):
    from app.workbench import tools
    cid = client.post("/api/cases", json={"title":"Actual active-Q to nonlinear crystal"}).json()["id"]
    root = f"/api/cases/{cid}/studies"
    q, qp = tools.STUDIES["active_q_switch"]
    response = client.post(root+"/run/active_q_switch",json={"provider":qp,"version":q.version,"inputs":{}})
    assert response.status_code == 200, response.text
    upstream = response.json()
    assert upstream["status"] == "completed"
    nl, provider = tools.STUDIES["nonlinear_waveform_cascade"]
    inputs = {"stages":[{"model":pulse_model(shg()),"ports":["fundamental","harmonic"]}],
              "quasi_cw_basis":"Numerical chain test: scalar instantaneous chi2, nanosecond pulse, negligible group-delay mismatch assumed."}
    response = client.post(root+"/run/nonlinear_waveform_cascade",json={"provider":provider,"version":nl.version,"inputs":inputs,
        "connections":{"waveform":{"run_id":upstream["study_record"]["id"],"port":"power_waveform",
                                      "registration":"原Q输出端直接接晶体输入，保留时间和fundamental通道，不增加未建模传播。"}}})
    assert response.status_code == 200, response.text
    out = response.json()
    assert out["waveform"]["time_ns"] == upstream["power_waveform"]["time_ns"]
    assert len(out["waveform"]["time_ns"]) > 1000
    assert out["input_energy_j"] == pytest.approx(upstream["pulse_energy_j"], rel=5e-4)
    assert abs(out["energy_residual_j"])/out["input_energy_j"] < 1e-7
