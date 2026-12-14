"""Independent gain ODE, asymptotic limits, energy accounting and native chain."""
import math

import numpy as np
import pytest
from pydantic import ValidationError
from scipy.integrate import solve_ivp

from app.physics.pulse_amplifier import amplify_pulse
from app.workbench.pulse_amplifier import FrantzNodvik


def waveform(peak=10000.,duration_ns=20.,phase=False):
    channel={"uid":"fundamental","wavelength_nm":1064,"power_w":[0,peak,0]}
    if phase:
        channel["phase_rad"]=[0,.4,.8]
    return {"time_ns":[0,duration_ns/2,duration_ns],"channels":[channel]}


def test_arbitrary_pulse_matches_independent_time_domain_gain_depletion_ode():
    args=FrantzNodvik(waveform=waveform(100000.,phase=True),small_signal_power_gain=5)
    result=amplify_pulse(args)
    es=6.62607015e-34*299792458/(1064e-9)*(math.pi*.3**2*1e-6)/(2.8e-19*1e-4)
    # Independent ODE: dg/dt = -(exp(g)-1) P_in(t)/E_sat. Integrate in ns.
    def rhs(t,y):
        pin=np.interp(t,[0,10,20],[0,100000,0])
        return [-(math.exp(y[0])-1)*pin/es*1e-9]
    oracle=solve_ivp(rhs,[0,20],[math.log(5)],method="DOP853",rtol=1e-11,atol=1e-12,max_step=.02,dense_output=True)
    t=np.array(result["waveform"]["time_ns"])
    expected=np.exp(oracle.sol(t)[0])*np.interp(t,[0,10,20],[0,100000,0])
    assert np.allclose(result["waveform"]["channels"][0]["power_w"],expected,rtol=2e-8,atol=1e-6)
    assert result["remaining_small_signal_gain"]==pytest.approx(math.exp(oracle.y[0,-1]),rel=1e-8)
    assert np.all(np.diff(result["profile"]["instantaneous_gain"])<=1e-12)
    assert result["waveform"]["channels"][0]["phase_rad"]==pytest.approx(t*.04)
    assert result["energy_balance"]["waveform_relative_error"]<=args.energy_tolerance
    assert result["status"]=="completed"


def test_weak_signal_gain_and_strong_saturation_stored_energy_limit():
    weak=amplify_pulse(FrantzNodvik(waveform=waveform(.001),small_signal_power_gain=5))
    assert weak["energy_gain"]==pytest.approx(5,rel=1e-7)
    # 1 J input >> 1.9 mJ saturation energy: all stored energy is extracted.
    strong=amplify_pulse(FrantzNodvik(waveform=waveform(1e8),small_signal_power_gain=3))
    assert strong["output_energy_j"]==pytest.approx(strong["input_energy_j"]+strong["initial_stored_energy_j"],rel=1e-8)
    assert strong["remaining_stored_energy_j"]<1e-12
    assert strong["remaining_small_signal_gain"]==pytest.approx(1,abs=1e-10)


def test_same_energy_different_envelope_retains_energy_but_not_pulse_shape():
    triangle=amplify_pulse(FrantzNodvik(waveform=waveform(100000)))
    rectangular=waveform(100000)
    rectangular["channels"][0]["power_w"]=[50000]*3
    flat=amplify_pulse(FrantzNodvik(waveform=rectangular))
    assert triangle["output_energy_j"]==pytest.approx(flat["output_energy_j"],rel=1e-12)
    assert triangle["peak_output_w"]!=pytest.approx(flat["peak_output_w"],rel=.01)
    assert flat["profile"]["output_power_w"][0]>flat["profile"]["output_power_w"][-1]


@pytest.mark.parametrize("tin,tout",[(.7,.8),(0,1),(1,0)])
def test_passive_losses_and_remaining_inversion_close_energy_ledger(tin,tout):
    result=amplify_pulse(FrantzNodvik(waveform=waveform(),input_transmission=tin,output_transmission=tout))
    e=result["energy_balance"]
    assert e["initial_stored_j"]+e["incident_j"]==pytest.approx(sum(e[k] for k in ["remaining_stored_j","output_j","input_loss_j","output_loss_j","omitted_tail_j"]),rel=1e-12)
    assert e["relative_residual"]<1e-12
    assert max(result["profile"]["input_power_w"])==pytest.approx(10000)
    if not tin:
        assert result["remaining_stored_energy_j"]==result["initial_stored_energy_j"]
    if not tin or not tout:
        assert result["output_energy_j"]==0
        assert result["peak_output_w"]==0


def test_zero_input_cannot_create_pulse_and_long_dark_tail_is_audited():
    zero=amplify_pulse(FrantzNodvik(waveform=waveform(0,duration_ns=100000)))
    assert zero["operating_state"]=="no_input" and zero["output_energy_j"]==0
    assert zero["remaining_stored_energy_j"]==zero["initial_stored_energy_j"]
    padded=waveform()
    padded["time_ns"]=[-100000,0,10,20,100000]
    padded["channels"][0]["power_w"]=[0,0,10000,0,0]
    cropped=amplify_pulse(FrantzNodvik(waveform=padded))
    assert cropped["pulse_duration_ns"]<20
    assert 0<cropped["energy_balance"]["omitted_tail_j"]<1e-8*cropped["input_energy_j"]


@pytest.mark.parametrize("change",[{"pump_during_pulse_w":1},
                                    {"gain_wavelength_nm":532},{"small_signal_power_gain":.5},
                                    {"area_mm2":float("nan")}])
def test_unsupported_pumping_repetition_and_invalid_contracts_are_rejected(change):
    with pytest.raises(ValidationError):
        FrantzNodvik(waveform=waveform(),**change)


def test_wavelength_channels_relaxation_and_ion_population_limits_are_not_silently_ignored():
    multi=waveform()
    multi["channels"].append({"uid":"green","wavelength_nm":532,"power_w":[0,10,0]})
    with pytest.raises(ValidationError,match="一个波长"):
        FrantzNodvik(waveform=multi)
    with pytest.raises(ValueError,match="上能级寿命"):
        amplify_pulse(FrantzNodvik(waveform=waveform(duration_ns=3000)))
    with pytest.raises(ValueError,match="下能级"):
        amplify_pulse(FrantzNodvik(waveform=waveform(duration_ns=.001)))
    with pytest.raises(ValueError,match="可用离子数"):
        amplify_pulse(FrantzNodvik(waveform=waveform(),ion_density_cm3=1e12))


def test_real_saved_q_switch_to_amplifier_to_crystal_chain(client):
    from app.workbench import tools
    case=client.post("/api/cases",json={"title":"Q oscillator to saturated amplifier to crystal"}).json()["id"]
    root=f"/api/cases/{case}/studies"
    def run(name,inputs,reference=None):
        study,provider=tools.STUDIES[name]
        response=client.post(root+"/run/"+name,json={"provider":provider,"version":study.version,
            "inputs":inputs,"connections":{"waveform":reference} if reference else {}})
        assert response.status_code==200,response.text
        return response.json()
    pulse=run("active_q_switch",{})
    amp=run("frantz_nodvik_amplifier",{}, {"run_id":pulse["study_record"]["id"],"port":"power_waveform",
        "registration":"同波长单程放大，输入为振荡器原时域记录；初始反转定义在此脉冲到达时。"})
    assert amp["status"]=="completed"
    assert amp["output_energy_j"]>amp["input_energy_j"]
    assert amp["input_energy_j"]==pytest.approx(pulse["pulse_energy_j"],rel=5e-4)
    stage={"process":"shg","material":"Synthetic phase-matched scalar chi2 validation medium",
        "parameter_basis":"Explicit synthetic oracle parameters, not actual KTP performance",
        "polarization_basis":"Scalar effective tensor projection assumed",
        "length_mm":2,"effective_area_mm2":math.pi*.3**2,"temperature_c":20,
        "valid_temperature_c":[15,25],"valid_wavelength_nm":[300,2000],
        "fundamental_nm":1064,"n_fundamental":1.8,"n_harmonic":1.8,"d_eff_pm_per_v":3}
    nonlinear=run("nonlinear_waveform_cascade",{"stages":[{"model":stage,"ports":["fundamental","harmonic"]}],
        "quasi_cw_basis":"Numerical ns envelope chain; scalar instantaneous chi2 and negligible group delay assumed."},
        {"run_id":amp["study_record"]["id"],"port":"waveform","registration":"放大器输出原通道接晶体，保留相位及迟延时间，无其他传播损耗。"})
    assert nonlinear["status"]=="completed"
    assert nonlinear["input_energy_j"]==pytest.approx(amp["output_energy_j"],rel=1e-5)
    assert nonlinear["channels"][-1]["energy_j"]>0
    assert abs(nonlinear["energy_residual_j"])/nonlinear["input_energy_j"]<1e-7
    saved=client.get(root+"/runs/"+str(amp["study_record"]["id"])).json()
    from app.workbench.nonlinear_power import PowerWaveform
    assert saved["inputs"]["waveform"]==PowerWaveform(**pulse["power_waveform"]).model_dump()
    assert saved["output"]["waveform"]==amp["waveform"]


def test_interpulse_recovery_matches_population_relaxation():
    p=FrantzNodvik(waveform=waveform(),repetition_rate_hz=10000)
    out=amplify_pulse(p)
    equilibrium=math.log(p.small_signal_power_gain)
    final=math.log(out["remaining_small_signal_gain"])
    decay=math.exp(-out["recovery_time_ns"]/(p.lifetime_us*1000))
    assert math.log(out["next_small_signal_gain"]) == pytest.approx(equilibrium+(final-equilibrium)*decay)
