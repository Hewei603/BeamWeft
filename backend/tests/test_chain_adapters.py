"""Saved physical budgets/planes drive generic chain adapters through normal study records."""
import math

import pytest
from pydantic import ValidationError

from app.workbench.chain_adapters import (PumpBudgetAdapter,adapt_pump_budget,BoundThermalCavity,
    scan_bound_cavity,WaveformReceiver,receiver_readout)
from app.workbench.chain_ports import frozen_pump_sample


def budget(incident=(20.,20.),absorption=(.8,.8)):
    return dict(revision="#1",path_uid="pump",scope="host",element_uid="rod",wavelength_nm=808,
        length_mm=8,incident_w=incident,absorbed_w=[incident[0]*absorption[0],incident[1]*absorption[1]],
        local_absorbed_fraction=absorption)


def cavity():
    return {"system":{"mode":"standing_wave","wavelength_nm":1064,"elements":[
        {"uid":"rear","kind":"mirror","name":"HR"},{"uid":"a","kind":"space","name":"air","length_mm":2},
        {"uid":"rod","kind":"space","name":"rod","n":1.82,"length_mm":8,"medium_role":"gain"},
        {"uid":"gap","kind":"space","name":"air","length_mm":40},
        {"uid":"out","kind":"mirror","name":"OC","radius_mm":250}]}}


def receiver_layout(transmission=.4,wavelength=780):
    return {"system":{"mode":"single_pass","wavelength_nm":wavelength,"elements":[
        {"uid":"slab","kind":"space","name":"receiver medium","length_mm":10,"n":1.5}]},
        "observation_planes":[{"uid":"meter","name":"measurement face","target_uid":"slab","depth_mm":5}],
        "single_pass_power":{"wavelength_nm":wavelength,"input_w":{"low":99},"stages":[
            {"scope":"host","element_uid":"slab","law":{"mode":"bulk","entry":{"low":.8},"exit":{"low":1},
                "alpha_per_mm":{"low":-math.log(transmission/.8)/5}}}]}}


def wave():
    return {"time_ns":[0,5,10],"channels":[
        {"uid":"selected","wavelength_nm":780,"power_w":[0,20,0]},
        {"uid":"orthogonal","wavelength_nm":780,"power_w":[50,50,50]},
        {"uid":"other_frequency","wavelength_nm":1064,"power_w":[100,100,100]}]}


def test_pump_nominal_relative_scan_absorption_and_no_implicit_radius():
    result=adapt_pump_budget(PumpBudgetAdapter(budget=budget(),relative_factors=[.5,1,2],scan_basis="Fixed measured optical train"))
    assert result["pump_powers_w"]==[10,20,40]
    assert result["absorption_fraction"]==.8
    assert result["pump_radius_mm"] is None
    with pytest.raises(ValueError,match="名义"):
        adapt_pump_budget(PumpBudgetAdapter(budget=budget((10,30))))
    selected=adapt_pump_budget(PumpBudgetAdapter(budget=budget((10,30)),nominal_power_w=23,nominal_basis="Measured operating setpoint"))
    assert selected["pump_power_w"]==23
    with pytest.raises(ValueError,match="范围"):
        adapt_pump_budget(PumpBudgetAdapter(budget=budget((10,30)),nominal_power_w=31,nominal_basis="outside"))
    with pytest.raises(ValueError,match="体吸收"):
        adapt_pump_budget(PumpBudgetAdapter(budget=budget(absorption=(.7,.9))))
    with pytest.raises(ValidationError,match="保持不变"):
        PumpBudgetAdapter(budget=budget(),relative_factors=[1,2])


def test_absorption_uses_entry_and_bulk_not_net_or_exit_loss():
    b={"path_uid":"pump","wavelength_nm":808}
    row={"scope":"host","uid":"rod","length_mm":8,"law":{"mode":"bulk","entry":{"low":.8},
         "exit":{"low":.2},"alpha_per_mm":{"low":math.log(5)/8}},"incoming":{"watts":[20,20]}}
    sample=frozen_pump_sample(b,row,1,[])
    assert sample["local_absorbed_fraction"]==pytest.approx([.64,.64])
    row["law"]={"mode":"net","retained":{"low":.1}}
    assert frozen_pump_sample(b,row,1,[])["local_absorbed_fraction"] is None


def test_pump_beam_requires_gaussian_circular_same_wavelength_and_registration():
    beam={"frame":"medium.aligned-forward-ts.v3","medium_n":1.82,"wavelength_nm":808,
        "tangential":{"radius_mm":.3,"m2":1},"sagittal":{"radius_mm":.3,"m2":1}}
    inputs=dict(budget=budget(),beam=beam,beam_registration="Registered at rod center; longitudinal pump radius change neglected with evidence")
    assert adapt_pump_budget(PumpBudgetAdapter(**inputs))["pump_radius_mm"]==.3
    beam["sagittal"]["radius_mm"]=.31
    with pytest.raises(ValueError,match="椭圆"):
        adapt_pump_budget(PumpBudgetAdapter(**inputs))
    beam["sagittal"]["radius_mm"]=.3
    beam["wavelength_nm"]=1064
    with pytest.raises(ValueError,match="波长"):
        adapt_pump_budget(PumpBudgetAdapter(**inputs))
    beam["wavelength_nm"]=808
    beam["tangential"]["m2"]=beam["sagittal"]["m2"]=35
    with pytest.raises(ValueError,match="等效"):
        adapt_pump_budget(PumpBudgetAdapter(**inputs))
    equivalent=adapt_pump_budget(PumpBudgetAdapter(**inputs,beam_radius_model="calibrated_gaussian_equivalent",
        equivalent_radius_basis="Conditional calibrated Gaussian heat profile at the measured second-moment radius"))
    assert equivalent["pump_radius_mm"]==.3
    assert any("近似" in note for note in equivalent["assumptions"])


def test_bound_cavity_requires_real_gain_identity_and_labeled_radius():
    pump=adapt_pump_budget(PumpBudgetAdapter(budget=budget()))["pump"]
    p=BoundThermalCavity(layout=cavity(),gain_uid="rod",pump=pump,conditions={"operation":"cw"})
    with pytest.raises(ValueError,match="备用半径"):
        scan_bound_cavity(p)
    p=p.model_copy(update={"fallback_pump_radius_mm":.3,"fallback_radius_basis":"Explicit conditional pump size"})
    out=scan_bound_cavity(p)
    assert out["resolved_conditions"]["pump_powers_w"]==[20]
    assert out["resolved_conditions"]["absorption_fraction"]==.8
    assert out["rows"][0]["output_w"]>0
    with pytest.raises(ValidationError):
        BoundThermalCavity(layout=cavity(),gain_uid="rod",pump=pump,conditions={"pump_powers_w":[100]})
    pump["element_uid"]="unrelated"
    with pytest.raises(ValueError,match="实体段"):
        scan_bound_cavity(p.model_copy(update={"pump":type(p.pump).model_validate(pump)}))


def test_receiver_keeps_polarizations_separate_and_uses_actual_registered_loss():
    inputs=dict(waveform=wave(),channel_uid="selected",wavelength_nm=780,layout=receiver_layout(),plane_uid="meter",
        registration="Selected polarization at this actual sampling plane",full_period_ns=10)
    direct=receiver_readout(WaveformReceiver(**inputs))
    assert direct["energy_j"]==pytest.approx(1e-7)
    assert direct["average_power_w"]==pytest.approx(10)
    assert direct["location"]["z_mm"]==5
    delivered=receiver_readout(WaveformReceiver(**inputs,transfer="passive_path"))
    assert delivered["retained_fraction"]==pytest.approx(.4)
    assert delivered["energy_j"]==pytest.approx(4e-8)
    assert delivered["removed_from_path_energy_j"]==pytest.approx(6e-8)
    assert delivered["power_w"]==pytest.approx([0,8,0])
    assert "waveform" not in delivered  # A power-only path cannot invent transported optical phase.
    with pytest.raises(ValueError,match="实际工程路径"):
        receiver_readout(WaveformReceiver(**{**inputs,"layout":receiver_layout(wavelength=800)}))
    with pytest.raises(ValueError,match="观察面"):
        receiver_readout(WaveformReceiver(**{**inputs,"plane_uid":"not_in_project"}))
    with pytest.raises(ValueError,match="完整重复周期"):
        receiver_readout(WaveformReceiver(**{**inputs,"full_period_ns":11}))


def test_saved_budget_to_bound_cavity_and_receiver_use_normal_study_connections(client):
    cid=client.post("/api/cases",json={"title":"generic physical chain adapters"}).json()["id"]
    root=f"/api/cases/{cid}"
    project=cavity()
    project["title"]="saved pump and resonator"
    project["observation_planes"]=[{"uid":"rod_center","name":"rod center","target_uid":"rod","depth_mm":4}]
    project["incident_paths"]=[{"uid":"pump","name":"pump","target_uid":"rod","wavelength_nm":808,"target_n":1.82,
        "tangential":{"radius_mm":.3,"m2":1,"wavefront":"waist"},"power_budget":{"wavelength_nm":808,"input_w":{"low":20},
        "stages":[{"scope":"host","element_uid":"rod","law":{"mode":"bulk","entry":{"low":1},"exit":{"low":1},
            "alpha_per_mm":{"low":math.log(5)/8}}}]}}]
    saved=client.post(root+"/optical-project",json={"project":project,"change_note":"Full same-revision evidence"})
    assert saved.status_code==200,saved.text
    rid=saved.json()["revision_id"]
    adapted=client.post(root+"/studies/run/pump_budget_operating_points",json={"provider":"BeamWeft","version":"1","inputs":{},
        "connections":{"budget":{"revision_id":rid,"port":"v1/pump/host/rod/pump_budget","registration":"same host rod external entrance"}}})
    assert adapted.status_code==200,adapted.text
    pump_run=adapted.json()["study_record"]["id"]
    linked=client.post(root+"/studies/run/scan_bound_thermal_cavity",json={"provider":"BeamWeft","version":"1",
        "inputs":{"gain_uid":"rod","conditions":{"operation":"cw"},"fallback_pump_radius_mm":.3,"fallback_radius_basis":"Conditional fixed pump size"},
        "connections":{"layout":{"revision_id":rid,"port":"v1/layout","registration":"same saved cavity"},
            "pump":{"run_id":pump_run,"port":"pump","registration":"same rod, reference plane, and revision"}}})
    assert linked.status_code==200,linked.text
    assert linked.json()["resolved_conditions"]["pump_powers_w"]==[20]
    assert linked.json()["resolved_conditions"]["absorption_fraction"]==pytest.approx(.8)
    automatic=client.post(root+"/studies/run/pump_budget_operating_points",json={"provider":"BeamWeft","version":"1",
        "inputs":{"beam_registration":"Same rod center; Gaussian radius used for longitudinally averaged heat profile"},
        "connections":{"budget":{"revision_id":rid,"port":"v1/pump/host/rod/pump_budget","registration":"same rod external entrance"},
            "beam":{"revision_id":rid,"port":"station-v3/rod_center/pump/beam","registration_from":"beam_registration"}}})
    assert automatic.status_code==200,automatic.text
    assert automatic.json()["pump_radius_mm"]>.3
    supplied=client.post(root+"/studies/run/scan_bound_thermal_cavity",json={"provider":"BeamWeft","version":"1",
        "inputs":{"gain_uid":"rod","conditions":{"operation":"cw"}},
        "connections":{"layout":{"revision_id":rid,"port":"v1/layout","registration":"same saved cavity"},
            "pump":{"run_id":automatic.json()["study_record"]["id"],"port":"pump","registration":"same rod center geometry"}}})
    assert supplied.status_code==200,supplied.text
    assert supplied.json()["resolved_conditions"]["pump_radius_mm"]==automatic.json()["pump_radius_mm"]


def test_receiver_saved_waveform_and_plane_links_keep_actual_location_and_do_not_double_count(client):
    cid=client.post("/api/cases",json={"title":"receiver registered to frozen optical layout"}).json()["id"]
    root=f"/api/cases/{cid}"
    saved=client.post(root+"/optical-project",json={"project":{"title":"receiver",**receiver_layout()},"change_note":"registered attenuation"})
    assert saved.status_code==200,saved.text
    rid=saved.json()["revision_id"]
    crystal={"process":"shg","material":"uncoupled synthetic calibration","parameter_basis":"d=0 path identity",
        "polarization_basis":"selected scalar channel","length_mm":1,"effective_area_mm2":1,
        "temperature_c":20,"valid_temperature_c":[20,20],"valid_wavelength_nm":[390,780],
        "fundamental_nm":780,"n_fundamental":1.5,"n_harmonic":1.5,"d_eff_pm_per_v":0}
    source=client.post(root+"/studies/run/nonlinear_waveform_cascade",json={"provider":"BeamWeft","version":"1",
        "inputs":{"waveform":wave(),"stages":[{"model":crystal,"ports":["selected","zero_harmonic"]}],"quasi_cw_basis":"Explicit calibration trace"}})
    assert source.status_code==200,source.text
    response=client.post(root+"/studies/run/waveform_receiver_readout",json={"provider":"BeamWeft","version":"1",
        "inputs":{"channel_uid":"selected","wavelength_nm":780,"plane_uid":"meter","registration":"Input trace at this path source; selected polarization only",
                  "transfer":"passive_path","full_period_ns":10},
        "connections":{"layout":{"revision_id":rid,"port":"v1/layout","registration":"same saved optical path"},
            "waveform":{"run_id":source.json()["study_record"]["id"],"port":"waveform","registration":"same selected source channel"}}})
    assert response.status_code==200,response.text
    result=response.json()
    assert result["location"]["plane_uid"]=="meter"
    assert result["location"]["z_mm"]==5
    assert result["energy_j"]==pytest.approx(4e-8)
    assert result["study_record"]["connections"]["layout"]["revision_id"]==rid


def test_explicit_zero_absorption_and_lossless_receiver_are_valid():
    assert adapt_pump_budget(PumpBudgetAdapter(budget=budget(absorption=(0.,0.))))["absorption_fraction"]==0
    layout=receiver_layout()
    layout["single_pass_power"]["stages"][0]["law"]={"mode":"bulk","entry":{"low":1},"exit":{"low":1},"alpha_per_mm":{"low":0}}
    out=receiver_readout(WaveformReceiver(waveform=wave(),channel_uid="selected",wavelength_nm=780,
        layout=layout,plane_uid="meter",registration="Explicit registered lossless path",transfer="passive_path"))
    assert out["retained_fraction"]==1
    assert out["removed_from_path_energy_j"]==0
