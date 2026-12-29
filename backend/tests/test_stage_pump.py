"""The compact editor must retain the physical path into an arbitrary hot cavity."""
import math

import pytest

from app.workbench.chain_agent import compact_stage_contract
from app.workbench.chain_builder import OSC, DETECT, compile_laser_chain


def source():
    return {"type": OSC, "uid":"laser", "operation":"cw",
            "pump":{"wavelength_nm":809, "target_n":1.83, "power_w":12, "radius_mm":.32,
                    "alpha_per_mm":.2, "retained":[1.,.9,1.],
                    "elements":[{"name":"source arm","kind":"space","length_mm":20},
                                {"name":"pump lens","kind":"lens","focal_mm":75},
                                {"name":"exit arm","kind":"space","length_mm":8}]}}


def test_agent_contract_distinguishes_derived_fields_from_free_thermal_inputs():
    from app.workbench.chain_adapters import BoundRodConditions
    from app.workbench.saved_thermal_cavity import RodLaserConditions
    from app.workbench.thermo_laser_study import CoupledLaserScan

    sources = compact_stage_contract()[OSC]["thermal_input_sources"]
    assert set(sources["from_layout_never_put_in_inputs"]) == (
        CoupledLaserScan.model_fields.keys() - RodLaserConditions.model_fields.keys())
    assert set(sources["from_stage_pump_omit_when_bound"]) == (
        RodLaserConditions.model_fields.keys() - BoundRodConditions.model_fields.keys())


def test_bound_pump_readout_and_monitor(client):
    spec = {"stages":[source(), {"type":DETECT, "uid":"monitor", "monitor_only":True},
                      {"type":DETECT, "uid":"screen"}]}
    graph = compile_laser_chain(spec)
    assert {e.from_node for e in graph.edges if e.to_input=="waveform"} == {"laser-source"}
    assert graph.nodes[0].project.incident_paths[0].elements[1].focal_mm == 75
    case = client.post("/api/cases",json={"title":"CW budget branch"}).json()["id"]
    root = f"/api/cases/{case}"
    saved = client.post(root+"/chains", json={"graph":spec})
    assert saved.status_code == 200, saved.text[:1200]
    reply = client.post(f"{root}/chains/{saved.json()['id']}/run")
    assert reply.status_code == 200, reply.text[:1200]
    run = reply.json()
    assert run["status"] == "completed", ([(n["uid"],n.get("message"),n.get("blocked_by")) for n in run["nodes"]
                                           if n["status"]!="completed"],run.get("spatial",{}).get("issues"))
    thermal = next(n for n in run["nodes"] if n["uid"]=="laser-thermal")
    result = client.get(f"{root}/studies/runs/{thermal['study_run_id']}").json()["output"]["resolved_conditions"]
    assert result["pump_powers_w"] == pytest.approx([12*.9])
    assert result["pump_nm"] == 809
    assert result["absorption_fraction"] == pytest.approx(1-math.exp(-.2*8))
    assert 0 < result["pump_radius_mm"] < .32
    assert len(run["spatial"]["receivers"]) == 2


def test_contract_matches_required_pump_fields_and_rejects_conflicting_inputs():
    assert set(compact_stage_contract()[OSC]["pump"]["required"]) == source()["pump"].keys() - {"elements","retained"}
    for change in ({"thermal":False},{"inputs":{"pump_radius_mm":1}},{"pump_row":1},
                   {"pump":{**source()["pump"], "retained":[.9]}}, {"pump":{**source()["pump"], "m2":2}}):
        with pytest.raises(ValueError):
            compile_laser_chain({"stages":[{**source(),**change}]})
