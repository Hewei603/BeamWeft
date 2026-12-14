"""Published examples, independent dielectric projection, phase mismatch and saved UI entry."""
import math
import numpy as np
import pytest
from pydantic import ValidationError

from app.physics.materials import load_materials,n_real
from app.physics.crystal_orientation import orientation_coefficients,resolve_orientation
from app.workbench.crystal_orientation import DirectionalCrystal,directional_conversion
from app.workbench.nonlinear_power import NonlinearCascade,nonlinear_cascade


@pytest.mark.parametrize("configuration",["ktp_1064_type_ii","lbo_1064_532_type_ii"])
@pytest.mark.parametrize("angle",[0,17,45,90])
def test_directional_index_matches_dielectric_inverse_tensor_projection(configuration,angle):
    result=orientation_coefficients(configuration,angle)
    a=math.radians(angle)
    for row in result["waves"]:
        if configuration.startswith("ktp"):
            d=np.array([-math.sin(a),math.cos(a),0.])
        else:
            d=np.array([0.,math.cos(a),-math.sin(a)])
        if "沿 z" in row["polarization"]:
            d=np.array([0.,0.,1.])
        if "沿 x" in row["polarization"]:
            d=np.array([1.,0.,0.])
        dielectric_inverse=np.diag([row["nx"]**-2,row["ny"]**-2,row["nz"]**-2])
        expected=1/math.sqrt(float(d@dielectric_inverse@d))
        assert row["effective_index"]==pytest.approx(expected,rel=1e-14)


def test_sourced_snapshots_preserve_legacy_fits_and_include_lbo_lambda_six_term():
    data=load_materials()
    assert data["ktp_x"]["D"]==.01327
    assert data["lbo_x"]["A"]==2.45414
    assert n_real("ktp_x",1064)!=pytest.approx(n_real("ktp_eksma2022_x",1064),abs=1e-5)
    for wl in [354.6666666666667,532,1064]:
        x=(wl/1000)**2
        expected=math.sqrt(2.5390+.01277/(x-.01189)-.01849*x+4.3025e-5*x**2-2.9131e-5*x**3)
        assert n_real("lbo_eksma2022_y",wl)==pytest.approx(expected,rel=1e-14)
    assert "eksmaoptics.com" in data["lbo_eksma2022_y"]["source_url"]


def test_automatic_angles_and_coefficients_reproduce_source_conditioned_examples():
    ktp=resolve_orientation("ktp_1064_type_ii")
    assert ktp["phi_deg"]==pytest.approx(23.439820736410642,abs=1e-8)
    assert ktp["theta_deg"]==90 and ktp["plane"]=="xy"
    assert ktp["d_eff_pm_per_v"]==pytest.approx(3.591444844877905,rel=1e-12)
    lbo=resolve_orientation("lbo_1064_532_type_ii")
    assert lbo["theta_deg"]==pytest.approx(42.23215560644457,abs=1e-8)
    assert lbo["phi_deg"]==90 and lbo["plane"]=="yz"
    assert lbo["d_eff_pm_per_v"]==pytest.approx(.7774488705924757,rel=1e-12)
    for result in [ktp,lbo]:
        assert abs(result["phase_mismatch_per_mm"])<1e-8
        assert result["validity"]["temperature_c"]==[20,20]


def independent_small_signal(args,result):
    omega=2*math.pi*299792458/(result["sum_nm"]*1e-9)
    peak=2*omega**2*(result["d_eff_pm_per_v"]*1e-12)**2*(args.length_mm*.001)**2*args.first_w*args.second_w/(
        8.8541878128e-12*299792458**3*result["n_first"]*result["n_second"]*result["n_sum"]*args.effective_area_mm2*1e-6)
    phase=result["phase_mismatch_per_mm"]*args.length_mm/2
    return peak*(math.sin(phase)/phase)**2 if phase else peak


@pytest.mark.parametrize("configuration",["ktp_1064_type_ii","lbo_1064_532_type_ii"])
def test_actual_power_matches_independent_weak_mixing_and_detuning_sinc(configuration):
    args=DirectionalCrystal(configuration=configuration,first_w=.01,second_w=.01)
    matched=directional_conversion(args)
    assert matched["status"]=="completed"
    assert matched["converted_power_w"]==pytest.approx(independent_small_signal(args,matched),rel=1e-6)
    offset=matched["angle_deg"]+.1
    detuned_args=args.model_copy(update={"angle_deg":offset})
    detuned=directional_conversion(detuned_args)
    assert detuned["angle_mode"]=="specified_angle" and detuned["angle_deg"]==offset
    assert abs(detuned["phase_mismatch_per_mm"])>.01
    assert detuned["converted_power_w"]<matched["converted_power_w"]
    assert detuned["converted_power_w"]==pytest.approx(independent_small_signal(detuned_args,detuned),rel=1e-6)


def test_arbitrary_temperature_and_wavelength_keep_angle_and_power_validation():
    result = directional_conversion(DirectionalCrystal(temperature_c=27.3, first_nm=1030, second_nm=1040))
    assert abs(result["phase_mismatch_per_mm"]) < 1e-8
    assert result["validity"]["temperature_c"] == [27.3,27.3]
    for changes in [{"angle_deg":91},{"angle_deg":-1},{"first_w":-1}]:
        with pytest.raises(ValidationError):
            DirectionalCrystal(**changes)
    assert DirectionalCrystal(configuration="lbo_1064_532_type_ii").second_nm==532
    assert "n_first" not in DirectionalCrystal.model_json_schema()["properties"]
    assert "d_eff_pm_per_v" not in DirectionalCrystal.model_json_schema()["properties"]


def test_losses_seed_phase_and_resolved_parameters_are_real_engine_inputs():
    p=DirectionalCrystal(first_w=1000,second_w=500,sum_seed_w=100,
                        first_loss_per_mm=.001,second_loss_per_mm=.002,sum_loss_per_mm=.003)
    a=directional_conversion(p.model_copy(update={"sum_phase_rad":-math.pi/2}))
    b=directional_conversion(p.model_copy(update={"sum_phase_rad":math.pi/2}))
    assert a["converted_power_w"]>b["converted_power_w"]
    assert a["total_heat_w"]>0
    assert a["output_power_w"]+a["total_heat_w"]==pytest.approx(1600,rel=1e-9)
    assert a["convergence"]["converged"]
    wave={"time_ns":[0,10,20],"channels":[
        {"uid":"a","wavelength_nm":1064,"power_w":[1000]*3},
        {"uid":"b","wavelength_nm":1064,"power_w":[500]*3},
        {"uid":"c","wavelength_nm":532,"power_w":[100]*3,"phase_rad":[-math.pi/2]*3}]}
    chain=nonlinear_cascade(NonlinearCascade(waveform=wave,stages=[{"model":a["resolved_model"],"ports":["a","b","c"]}],
        quasi_cw_basis="Independent adapter reuse: identical constant source powers, phase and all material parameters."))
    assert chain["channels"][-1]["energy_j"]==pytest.approx(a["converted_power_w"]*20e-9,rel=1e-10)


def test_public_workbench_catalog_frozen_inputs_and_sources(client):
    cid=client.post("/api/cases",json={"title":"Direction-dependent crystal coefficient and power study"}).json()["id"]
    root=f"/api/cases/{cid}/studies"
    definition=client.get(root+"/catalog/crystal_directional_conversion").json()
    outputs=[]
    for config in ["ktp_1064_type_ii","lbo_1064_532_type_ii"]:
        response=client.post(root+"/run/crystal_directional_conversion",json={"version":definition["version"],
            "provider":definition["provider"],"inputs":{"configuration":config}})
        assert response.status_code==200,response.text
        output=response.json()
        outputs.append(output)
        assert output["status"]=="completed"
        assert output["study_record"]["available_outputs"]["resolved_model"]["shape"]=="state"
        saved=client.get(root+"/runs/"+str(output["study_record"]["id"])).json()
        assert saved["inputs"]["second_nm"]==(1064 if config.startswith("ktp") else 532)
        assert saved["output"]["resolved_model"]==output["resolved_model"]
        assert "EKSMA" in output["resolved_model"]["parameter_basis"]
        assert output["source_url"].endswith("Crystals.pdf")
    ktp=outputs[0]
    def ref(port):
        return {"run_id":ktp["study_record"]["id"],"port":port}
    coupled=client.post(root+"/run/crystal_directional_conversion",json={"version":definition["version"],
        "provider":definition["provider"],"inputs":{"configuration":"lbo_1064_532_type_ii"},
        "connections":{"first_w":ref("first_output_w"),"second_w":ref("converted_power_w")}})
    assert coupled.status_code==200,coupled.text
    result=coupled.json()
    assert result["converted_power_w"]>0
    frozen=client.get(root+"/runs/"+str(result["study_record"]["id"])).json()
    assert frozen["inputs"]["first_w"]==ktp["first_output_w"]
    assert frozen["inputs"]["second_w"]==ktp["converted_power_w"]


def test_real_q_waveform_and_material_records_connect_without_retyping_coefficients(client):
    from app.workbench import tools
    cid=client.post("/api/cases",json={"title":"Q and sourced material records to pulse crystals"}).json()["id"]
    root=f"/api/cases/{cid}/studies"
    def run(name,inputs,connections=None):
        study,provider=tools.STUDIES[name]
        response=client.post(root+"/run/"+name,json={"version":study.version,"provider":provider,
            "inputs":inputs,"connections":connections or {}})
        assert response.status_code==200,response.text
        return response.json()
    def reference(result,port):
        return {"run_id":result["study_record"]["id"],"port":port,
                "registration":"原时间坐标及相位不变，通道依本次声明理想配准到晶体本征偏振，无附加未建模损耗。"}
    q=run("active_q_switch",{})
    drive=run("prepare_crystal_drive",{"projection":{"angle_deg":45,"x_channel":"ir_o","y_channel":"ir_e"},
        "basis":"Numerical chain: source linear polarization at45deg to two KTP crystal eigenmodes."},
        {"waveform":reference(q,"power_waveform")})
    ktp=run("crystal_directional_conversion",{"first_loss_per_mm":.001,"second_loss_per_mm":.001,"sum_loss_per_mm":.001})
    lbo=run("crystal_directional_conversion",{"configuration":"lbo_1064_532_type_ii"})
    basis="Nanosecond Q envelope; ideal collinear relays with negligible delay and walkoff; ir_o maps to first crystal eigenmode."
    first=run("resolved_crystal_pulse",{"ports":["ir_o","ir_e","green"],"quasi_cw_basis":basis,"full_period_ns":100000},
        {"waveform":reference(drive,"waveform"),"resolved_model":reference(ktp,"resolved_model")})
    second=run("resolved_crystal_pulse",{"ports":["ir_o","green","uv"],"quasi_cw_basis":basis,"full_period_ns":100000},
        {"waveform":reference(first,"waveform"),"resolved_model":reference(lbo,"resolved_model")})
    assert first["status"]==second["status"]=="completed"
    assert second["waveform"]["time_ns"]==q["power_waveform"]["time_ns"]
    assert first["stages"][0]["mean_deposited_heat_w"]>0
    assert second["stages"][0]["mean_deposited_heat_w"]==0
    assert "EKSMA" in first["material_basis"]
    assert first["stages"][0]["parameters"]==ktp["resolved_model"]
    assert second["stages"][0]["parameters"]==lbo["resolved_model"]
    assert any("mean_deposited_heat_w" in key for key in first["study_record"]["available_outputs"])
    for result,material in [(first,ktp),(second,lbo)]:
        saved=client.get(root+"/runs/"+str(result["study_record"]["id"])).json()
        assert saved["inputs"]["resolved_model"]==material["resolved_model"]
        assert saved["output"]["resolved_model"]==material["resolved_model"]
    together=nonlinear_cascade(NonlinearCascade(waveform=drive["waveform"],quasi_cw_basis=basis,full_period_ns=100000,
        stages=[{"model":ktp["resolved_model"],"ports":["ir_o","ir_e","green"]},
                {"model":lbo["resolved_model"],"ports":["ir_o","green","uv"]}]))
    assert second["output_energy_j"]==pytest.approx(together["output_energy_j"],rel=1e-12)
    assert first["total_heat_j"]+second["total_heat_j"]==pytest.approx(together["total_heat_j"],rel=1e-12)
    assert second["channels"][-1]["energy_j"]==pytest.approx(together["channels"][-1]["energy_j"],rel=1e-12)


def test_resolved_pulse_scope_and_port_order_are_validated():
    from app.workbench.crystal_orientation import ResolvedCrystalPulse
    model=directional_conversion(DirectionalCrystal())["resolved_model"]
    wave={"time_ns":[0,10,20],"channels":[{"uid":"a","wavelength_nm":1064,"power_w":[0,1,0]},
                                         {"uid":"b","wavelength_nm":1064,"power_w":[0,1,0]}]}
    for changes in [{"ports":["a","a","out"]},{"ports":["a","b"]},{"full_period_ns":100000}]:
        inputs={"waveform":wave,"resolved_model":model,"ports":["a","b","out"],
                "quasi_cw_basis":"Explicit scope test",**changes}
        with pytest.raises(ValidationError):
            ResolvedCrystalPulse(**inputs)
