"""Ideal inversion-map predictor and mandatory independent full-physics correction."""
import math

import pytest

from app.physics.laser_dynamics import ideal_q_thermal_predictor
from app.physics.thermo_resonator import solve_operating_point,thermal_power
from app.workbench.laser_dynamics_studies import ActiveQSwitch
from app.workbench.thermo_laser_study import CoupledLaserScan,evaluate_rates


def test_ideal_predictor_satisfies_depletion_recovery_and_energy_budget():
    p=ActiveQSwitch(pump_power_w=30)
    result=ideal_q_thermal_predictor(p)
    state=result["prediction"]
    ni,nf=state["inversion_before_over_threshold"],state["inversion_after_over_threshold"]
    assert 0<nf<1<ni
    assert ni-nf==pytest.approx(math.log(ni/nf),rel=1e-11)
    h,c=6.62607015e-34,299792458
    photon=h*c/(p.signal_nm*1e-9)
    pump_photon=h*c/(p.pump_nm*1e-9)
    loss=-math.log((1-p.output_coupler_transmission)*(1-p.roundtrip_passive_loss)*(1-p.q_open_loss))
    n_threshold=loss*p.area_mm2*1e-6/(2*p.emission_cm2*1e-4)
    rp=p.pump_power_w*p.absorption_fraction*p.pump_mode_fraction*p.pump_yield/pump_photon
    period=1/p.repetition_rate_hz
    steady=rp*p.lifetime_us*1e-6/n_threshold
    decay=math.exp(-period/(p.lifetime_us*1e-6))
    assert ni==pytest.approx(steady*(1-decay)+nf*decay,rel=1e-12)
    stim=(ni-nf)*n_threshold*photon/period
    e=result["energy_balance"]
    assert e["stimulated_optical_power_w"]==pytest.approx(stim,rel=1e-12)
    assert e["excitation_power_w"]==pytest.approx(rp*photon)
    assert stim+e["fluorescence_power_w"]==pytest.approx(rp*photon)
    assert result["status"]=="prediction"
    assert result["fwhm_ns"] is None and result["pulse_energy_j"] is None
    assert "waveform" not in result and not result["numerical_convergence"]["verified"]


@pytest.mark.parametrize("changes",[{"pump_power_w":0},{"pump_power_w":.01},
                                   {"spontaneous_beta":0,"seed_photons":0}])
def test_predictor_does_not_invent_extraction_below_threshold_or_without_start_source(changes):
    result=ideal_q_thermal_predictor(ActiveQSwitch(**changes))
    assert result["energy_balance"]["stimulated_optical_power_w"]==0
    assert result["output_power_w"]==0


def test_refinement_changes_root_and_never_accepts_only_predicted_balance():
    p=CoupledLaserScan(cavity_length_mm=150,output_radius_mm=350,pump_radius_mm=.57,
                       crystal_start_mm=2,rod_radius_mm=2,pump_nm=885,pump_yield=.99)
    calls=[]
    def deliberately_biased_predictor(p,pump,area,fraction,refined):
        excited=pump*p.absorption_fraction*p.pump_yield*p.pump_nm/p.signal_nm
        # A material difference between prediction and actual physics forces
        # a second thermal root solve; no carry-over predictor secants allowed.
        stimulated=excited*(.8 if refined else .1)
        calls.append(refined)
        return {"converged":True,"stimulated_w":stimulated,"output_w":stimulated*.8,
                "status":"completed" if refined else "prediction","operating_state":"single_pulse",
                "numerical_convergence":{"verified":refined}}
    out=solve_operating_point(p,30,deliberately_biased_predictor)
    assert out["status"]=="ok" and out["publishable"]
    assert False in calls and calls.count(True)>=2
    first_full=next(row for row in out["iteration_log"] if row["final_rate_precision"])
    assert first_full["relative_residual"]>p.relative_tolerance
    assert out["iteration_log"][-1]["stage"]=="final_physics_correction"
    assert out["rate_numerical_convergence"]["verified"]
    assert abs(thermal_power(p,out["heat_w"],out["mode_radius_mm"])-out["thermal_power_dioptres"])/max(1,abs(out["thermal_power_dioptres"]))<7e-4
    # One predictor evaluation cannot publish a completed operating point.
    limited=solve_operating_point(p.model_copy(update={"max_iterations":1}),30,deliberately_biased_predictor)
    assert not limited["converged"] and not limited.get("publishable")


def test_real_final_period_is_verified_after_predictor_and_residual_recheck():
    p=CoupledLaserScan(cavity_length_mm=150,output_radius_mm=350,pump_radius_mm=.57,
                       crystal_start_mm=2,rod_radius_mm=2,pump_nm=885,pump_yield=.99,
                       fluorescence_escape_fraction=.95)
    out=solve_operating_point(p,30,evaluate_rates)
    assert out["status"]=="ok" and out["publishable"]
    assert out["prediction_evaluations"]>0 and out["final_rate_evaluations"]>=1
    assert out["rate_numerical_convergence"]["verified"]
    assert max(out["rate_numerical_convergence"]["relative_changes"].values())<.005
    assert out["energy_balance"]["relative_residual"]<1e-6
    assert out["residual"]<p.relative_tolerance
    assert out["iteration_log"][-1]["rate_method"]=="finite_switch_periodic_radau_verified"
    assert out["power_waveform"]["channels"][0]["power_w"]


def test_long_open_duty_window_preserves_finite_switch_intermediate_solver(monkeypatch):
    from app.physics import laser_dynamics
    calls=[]
    def finite(parameters):
        calls.append(parameters)
        return {"converged":True,"energy_balance":{"stimulated_optical_power_w":0},"average_power_w":0}
    monkeypatch.setattr(laser_dynamics,"active_q_switch",finite)
    p=CoupledLaserScan(repetition_rate_hz=100000)
    result=evaluate_rates(p,30,.3,.8,False)
    assert result["rate_method"]=="finite_switch_periodic_coarse"
    assert len(calls)==1 and calls[0].max_step_ns==12 and not calls[0].verify_numerics
