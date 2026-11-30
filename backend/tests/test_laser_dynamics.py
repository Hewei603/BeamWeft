"""Independent physical invariants and public Study contracts for laser dynamics."""
import math
import numpy as np
import pytest
from pydantic import ValidationError

from app.physics.laser_dynamics import active_q_switch, saturated_cw
from app.workbench.laser_dynamics_studies import ActiveQSwitch, SaturatedCW


@pytest.fixture(scope="module")
def pulse():
    return active_q_switch(ActiveQSwitch())


def test_cw_matches_independent_threshold_and_energy_partition():
    args=SaturatedCW(pump_power_w=20,absorption_fraction=.73,pump_mode_fraction=.8,
                     area_mm2=.2,emission_cm2=3.1e-19,lifetime_us=200,
                     output_coupler_transmission=.15,roundtrip_passive_loss=.03)
    result=saturated_cw(args)
    photon=6.62607015e-34*299792458/(808e-9)
    loss=-math.log(.85*.97)
    nth=loss*.2e-6/(2*3.1e-23)
    threshold=nth*photon/(200e-6*.73*.8)
    slope=.73*.8*(808/1064)*(-math.log(.85))/loss
    assert result["threshold_pump_w"]==pytest.approx(threshold,rel=1e-12)
    assert result["output_power_w"]==pytest.approx(slope*(20-threshold),rel=1e-12)
    assert result["inversion_count"]==pytest.approx(nth)
    e=result["energy_balance"]
    assert sum(e[k] for k in ("quantum_defect_power_w","fluorescence_power_w","passive_loss_power_w","output_power_w"))==pytest.approx(20*.73*.8)
    assert e["unmodeled_absorbed_power_w"]==pytest.approx(20*.73*.2)
    assert e["relative_residual"]<1e-12


def test_cw_below_threshold_zero_yield_and_area_threshold_trend():
    assert saturated_cw(SaturatedCW(pump_power_w=.01))["output_power_w"]==0
    empty=saturated_cw(SaturatedCW(pump_yield=0))
    assert empty["output_power_w"]==0 and empty["threshold_pump_w"] is None
    a=saturated_cw(SaturatedCW(area_mm2=.1))
    b=saturated_cw(SaturatedCW(area_mm2=.2))
    assert b["threshold_pump_w"]==pytest.approx(2*a["threshold_pump_w"])
    assert b["output_power_w"]<a["output_power_w"]


def test_periodic_q_switch_waveform_energy_and_half_maximum(pulse):
    assert pulse["status"]=="completed",pulse["warnings"]
    assert pulse["converged"] and 3<=pulse["periods"]<60
    assert pulse["numerical_convergence"]["verified"]
    assert pulse["operating_state"]=="single_pulse"
    assert 1e-4<pulse["pulse_energy_j"]<2e-3
    assert 5<pulse["fwhm_ns"]<40
    assert pulse["peak_power_w"]>1000
    w=pulse["waveform"]
    t=np.array(w["time_ns"])*1e-9
    power=np.array(w["power_w"])
    assert np.all(np.diff(t)>0)
    energy=float(np.trapezoid(power,t))
    assert energy==pytest.approx(pulse["pulse_energy_j"],rel=5e-4)
    assert energy*1e4==pytest.approx(pulse["average_power_w"],rel=5e-4)
    # Independently interpolate half-height crossings directly from exported data.
    above=np.flatnonzero(power>=power.max()/2)
    i,j=above[0],above[-1]
    half=power.max()/2
    left=t[i-1]+(t[i]-t[i-1])*(half-power[i-1])/(power[i]-power[i-1])
    right=t[j]+(t[j+1]-t[j])*(half-power[j])/(power[j+1]-power[j])
    assert (right-left)*1e9==pytest.approx(pulse["fwhm_ns"],rel=.003)
    e=pulse["energy_balance"]
    outgoing=sum(e[k] for k in ("output_power_w","passive_loss_power_w","q_switch_loss_power_w","fluorescence_power_w","quantum_defect_power_w"))
    assert outgoing+e["stored_energy_change_j"]*1e4==pytest.approx(24,rel=1e-7)
    assert e["relative_residual"]<1e-7
    assert pulse["pulse_energy_j"] < 30*.8*(808/1064)/1e4
    assert max(pulse["numerical_convergence"]["relative_changes"].values())<.005
    assert pulse["power_waveform"]["channels"][0]["power_w"]==w["power_w"]


def test_stored_energy_extraction_matches_independent_q_switch_depletion_root():
    from scipy.optimize import brentq
    from app.physics.laser_dynamics import _one_period, _parameters
    # A separately prepared inversion, then no pump and a very long lifetime,
    # approaches n_i-n_f = ln(n_i/n_f). Find the nontrivial root independently.
    args=ActiveQSwitch(pump_power_w=0,lifetime_us=1e7,repetition_rate_hz=1e6,
                      q_opening_ns=.1,q_hold_open_ns=500,q_closing_ns=.1,
                      spontaneous_beta=0,seed_photons=1e6)
    parameters=_parameters(args,args.q_open_loss)
    result=_one_period(args,parameters,np.array([10.,0.]))
    expected=brentq(lambda n:10-n-math.log(10/n),1e-6,1)
    assert result["end"][0]==pytest.approx(expected,rel=2e-5)
    assert result["pulse_count"]==1
    assert result["energy_balance"]["relative_residual"]<1e-6


def test_zero_photon_model_cannot_self_start():
    result=active_q_switch(ActiveQSwitch(spontaneous_beta=0,seed_photons=0))
    assert result["operating_state"]=="no_start"
    assert result["pulse_energy_j"] is None and result["fwhm_ns"] is None
    assert result["peak_power_w"]==result["average_power_w"]==0
    assert result["numerical_convergence"]["verified"]
    assert result["energy_balance"]["fluorescence_power_w"]==pytest.approx(30*.8*808/1064)


def test_injected_seed_is_accounted_and_period_limit_does_not_claim_success():
    result=active_q_switch(ActiveQSwitch(spontaneous_beta=0,seed_photons=1e6,max_periods=2,verify_numerics=False))
    assert not result["converged"] and result["status"]=="partial"
    assert result["periods"]==2
    assert result["energy_balance"]["seed_energy_j"]==pytest.approx(1e6*6.62607015e-34*299792458/(1064e-9))
    assert result["energy_balance"]["relative_residual"]<1e-6


@pytest.mark.parametrize("bad",[
    {"pump_power_w":-1},{"lifetime_us":0},{"output_coupler_transmission":1},
    {"q_open_loss":.9,"q_closed_loss":.1},{"q_hold_open_ns":100000},
    {"pump_nm":1064,"signal_nm":532},{"max_step_ns":float("nan")},
])
def test_invalid_physical_inputs_fail_before_solver(bad):
    with pytest.raises(ValidationError):
        ActiveQSwitch(**bad)


def test_q_closed_state_must_hold_off_gain():
    with pytest.raises(ValueError,match="闭态 Q 开关损耗不足"):
        active_q_switch(ActiveQSwitch(q_closed_loss=.02,q_open_loss=.01))


def test_available_ion_population_is_not_exceeded():
    with pytest.raises(ValueError,match="可用离子数"):
        saturated_cw(SaturatedCW(ion_density_cm3=1e12))


def test_studies_are_registered_and_waveform_is_reusable():
    from app.workbench.studies import BUILTINS
    by_name={s.name:s for s in BUILTINS}
    assert by_name["active_q_switch"].inputs is ActiveQSwitch
    assert by_name["cw_saturated_output"].inputs is SaturatedCW
    port=by_name["active_q_switch"].output_ports["power_waveform"]
    assert (port.quantity,port.shape,port.unit)==("laser.power-waveform","state","W")
    from app.workbench.project_outputs import OUTGOING_POWER, VACUUM_NM
    cw_port=by_name["cw_saturated_output"].output_ports["output_power_w"]
    assert cw_port.quantity==OUTGOING_POWER.quantity
    assert cw_port.conditions[VACUUM_NM].path=="signal_nm"
    assert by_name["active_q_switch"].output_ports["average_power_w"].quantity!=OUTGOING_POWER.quantity
    assert by_name["active_q_switch"].presentation("BeamWeft")["chart"]


def test_public_study_history_waveform_and_time_average_type_safety(client,monkeypatch):
    from app.workbench import tools
    from app.study_api import StrictInput,Study
    from app.workbench.project_outputs import OUTGOING_POWER,at_wavelength
    class CWConsumer(StrictInput):
        power_w:float
        wavelength_nm:float
    consumer=Study("test_cw_power_consumer","CW consumer","1","Explicit continuous input",CWConsumer,
                   lambda a:{"received_w":a.power_w},input_ports={"power_w":at_wavelength(OUTGOING_POWER)})
    monkeypatch.setitem(tools.STUDIES,consumer.name,(consumer,"test"))
    case=client.post("/api/cases",json={"title":"Rate equations acceptance"}).json()["id"]
    root=f"/api/cases/{case}/studies"
    def run(name,inputs,connections=None):
        study,provider=tools.STUDIES[name]
        return client.post(root+"/run/"+name,json={"version":study.version,"provider":provider,
                                                  "inputs":inputs,"connections":connections or {}})
    cw=run("cw_saturated_output",{})
    assert cw.status_code==200,cw.text
    cwout=cw.json()
    ref={"run_id":cwout["study_record"]["id"],"port":"output_power_w"}
    assert run(consumer.name,{"wavelength_nm":1064},{"power_w":ref}).json()["received_w"]==pytest.approx(cwout["output_power_w"])
    assert run(consumer.name,{"wavelength_nm":532},{"power_w":ref}).status_code==422
    pulse=run("active_q_switch",{})
    assert pulse.status_code==200,pulse.text
    pout=pulse.json()
    record=pout["study_record"]
    assert record["available_outputs"]["power_waveform"]["shape"]=="state"
    assert record["available_outputs"]["average_power_w"]["quantity"]=="laser.time-averaged-output-power"
    bad={"run_id":record["id"],"port":"average_power_w"}
    assert run(consumer.name,{"wavelength_nm":1064},{"power_w":bad}).status_code==422
    saved=client.get(root+f"/runs/{record['id']}").json()
    assert saved["inputs"]["q_closed_loss"]==.9
    assert saved["output"]["power_waveform"]==pout["power_waveform"]
    assert run("active_q_switch",{}).json()["study_record"]["execution"]=="reused"
