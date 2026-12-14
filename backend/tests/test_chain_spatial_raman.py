import copy
import math

import pytest

from app.physics.nonlinear_power import wavelengths
from app.study_api import MissingStudyInput
from app.workbench.beam_source import BeamSource, SourceAxis
from app.workbench.chain_graph import SystemChain
from app.workbench.chain_spatial import RegisteredSnapshot, run_spatial_snapshot
from app.workbench.chain_spatial_raman import run_raman_snapshot
from app.workbench.crystal_drive import CrystalDrive, prepare_drive
from app.workbench.nonlinear_power import RamanParameters
from app.workbench.sampled_field import SampledPlane, gaussian_source_field


def space(uid, length, n=1.):
    return {"uid": uid, "name": uid, "kind": "space", "length_mm": length, "n": n}


def observation(uid, element_uid, depth):
    return {"uid": uid, "name": uid, "target_uid": element_uid, "depth_mm": depth}


def layout(uid, wavelength, elements, planes, *, mode="single_pass", arms=()):
    return {"uid": uid, "kind": "layout", "label": uid,
            "project": {"title": uid, "system": {"mode": mode, "wavelength_nm": wavelength, "elements": elements},
                        "observation_planes": planes, "incident_paths": arms}}


def study(uid, method, **extra):
    return {"uid": uid, "kind": "study", "label": uid, "method": method, **extra}


def edge(source, port, target, arg):
    return {"from_node": source, "from_port": port, "to_node": target, "to_input": arg}


def test_each_crystal_input_propagates_via_its_own_same_wavelength_reference():
    color = {"uid": "produced", "name": "Computed secondary wavelength", "target_uid": "air",
             "through_uid": "air", "wavelength_nm": 532.}
    source = layout("first", 1064., [space("air", 12.)], [observation("out", "air", 12.)], arms=[color])
    target = layout("next", 1064., [space("air", 6.)], [observation("in", "air", 0.)], arms=[color])
    links = [{"from": {"node": "first", "plane_uid": "out", "path_uid": path},
              "to": {"node": "next", "plane_uid": "in", "path_uid": path}, "basis": "Collinear across reference planes"}
             for path in ("primary", "produced")]
    graph = SystemChain.model_validate({"title": "Separate sections", "nodes": [source, target], "physical_links": links})
    state = RegisteredSnapshot(graph, {}, 96, .02)
    plane = SampledPlane(layout_uid="first", z_mm=0., element_uid="air", face="entrance")
    launch = BeamSource(tangential=SourceAxis(radius_mm=.19, wavefront="waist", m2=1.))
    field = gaussian_source_field(launch, 532., 1., cells=96, spacing_mm=.02, plane=plane)
    transferred = state.transfer(field, state.nodes["next"], "generated", 4.)
    assert transferred.plane.path_uid == "produced"
    assert transferred.plane.z_mm == 0.
    assert transferred.measurement()["power_w"] == pytest.approx(1., rel=1e-6)
    assert transferred.measurement()["radii_mm"]["tangential"] > .19
    assert state.segments[-1]["path_uid"] == "produced"


def fixture(*, arm_offset=0., train=False, fake_amplifier=False):
    model = RamanParameters(
        material="Raman test medium", parameter_basis="Explicit test coefficient", polarization_basis="Known axes",
        length_mm=10., effective_area_mm2=.2, temperature_c=20., valid_temperature_c=(18., 22.),
        valid_wavelength_nm=(1000., 1300.), pump_nm=1064., raman_shift_cm1=901., gain_m_per_w=7e-11,
        pump_loss_per_mm=.0005, stokes_loss_per_mm=.001,
    )
    pump_nm, stokes_nm = wavelengths(model)
    seed_w = 10.
    arm = {"uid": "external", "name": "Independent Stokes oscillator", "target_uid": "material",
           "target_n": 1.89, "wavelength_nm": stokes_nm, "launch_ray": {"t_offset_mm": arm_offset},
           "tangential": {"radius_mm": .14, "wavefront": "waist", "m2": 1.}}
    if train:
        arm.update(elements=[space("seed-relay", 12.)],
                   power_budget={"wavelength_nm": stokes_nm, "input_w": {"low": seed_w}})
    cavity = layout("oscillator", pump_nm, [
        {"uid": "hr", "kind": "mirror", "name": "HR"}, space("front", 10.),
        space("rod", 12., 1.82), space("rear", 58.), {"uid": "oc", "kind": "mirror", "name": "OC", "radius_mm": 200.},
    ], [observation("emission", "oc", 0.)], mode="standing_wave")
    crystal = layout("bench", pump_nm, [space("relay", 20.), space("material", 10., 1.91), space("after", 15.)],
                     [observation("port", "relay", 0.)], arms=[arm])
    bound = study("raman", "nonlinear_waveform_cascade", field_binding={
        "layout_uid": "bench", "element_uid": "material", "stokes_path_uid": "external",
        "pump_index": 1.91, "stokes_index": 1.89, "index_basis": "Independently specified test index, collinear axes",
    })
    graph = {"title": "Hot oscillator drives seeded Raman stage",
             "nodes": [cavity, crystal, study("thermal", "pulse_amplifier" if fake_amplifier else "scan_bound_thermal_cavity"),
                       study("drive", "prepare_crystal_drive"), bound],
             "edges": [edge("oscillator", "v1/layout", "thermal", "layout"),
                       edge("thermal", "rows.0.power_waveform", "drive", "waveform"),
                       edge("drive", "waveform", "raman", "waveform")],
             "physical_links": [{"from": {"node": "oscillator", "plane_uid": "emission"},
                                 "to": {"node": "bench", "plane_uid": "port"}, "basis": "Same plane and axes"}]}
    raw_wave = {"time_ns": [0., 6., 18.],
                "channels": [{"uid": "laser", "wavelength_nm": pump_nm,
                              "power_w": [1., 50000., 2.], "phase_rad": [.1, .2, .3]}]}
    drive = CrystalDrive.model_validate({"waveform": raw_wave, "basis": "Continuous Stokes in the declared arm",
                                        "seeds": [{"uid": "trial", "wavelength_nm": stokes_nm,
                                                   "power_w": seed_w, "phase_rad": .11}]})
    prepared = prepare_drive(drive)
    records = {
        "thermal": {"inputs": {"gain_uid": "rod"}, "output": {"status": "completed", "rows": [
            {"publishable": True, "converged": True, "thermal_power_dioptres": 2., "power_waveform": raw_wave}]}},
        "drive": {"inputs": drive.model_dump(), "output": prepared},
        "raman": {"inputs": {"stages": [{"model": model.model_dump(), "ports": ["laser", "trial"]}],
                             "waveform": copy.deepcopy(prepared["waveform"])},
                  "output": {"status": "completed"}},
    }
    return graph, records


def run(graph, records):
    state = RegisteredSnapshot(SystemChain.model_validate(graph), records, 128, .02)
    run_raman_snapshot(state, "raman")
    return state


def test_seed_from_actual_arm_gains_power_and_broadens_through_real_private_optics():
    graph, records = fixture(train=True)
    state = run(graph, records)
    result, = state.conversions
    power_in = result["input_pump_w"] + result["input_seed_w"]
    frame = state.fields["raman"]
    pump, stokes = frame.fields["laser"], frame.fields["trial"]
    assert frame.time_ns == 6.
    assert pump.plane.z_mm == stokes.plane.z_mm == 30.
    assert pump.plane.element_uid == stokes.plane.element_uid == "material"
    assert pump.medium_n == 1.91 and stokes.medium_n == 1.89
    assert stokes.wavelength_nm == pytest.approx(1e7 / (1e7 / 1064. - 901.))
    assert result["input_seed_w"] == pytest.approx(10.)
    assert stokes.measurement()["power_w"] > 10.
    assert pump.measurement()["power_w"] < 50000.
    assert result["net_generated_w"] > 0.
    assert result["phonon_heat_w"] == pytest.approx(result["net_generated_w"] * (stokes.wavelength_nm / 1064. - 1.), rel=2e-5)
    assert power_in == pytest.approx(pump.measurement()["power_w"] + stokes.measurement()["power_w"]
                                    + result["absorbed_w"] + result["phonon_heat_w"], rel=1e-5)
    assert result["convergence"]["converged"]
    incoming, = (segment for segment in state.segments if segment["path_uid"] == "external")
    assert incoming["samples"][0]["z_mm"] == 8.
    assert incoming["samples"][-1]["z_mm"] == 20.
    expected_radius = .14 * math.sqrt(1. + (12. * stokes.wavelength_nm * 1e-6 / (math.pi * .14 ** 2)) ** 2)
    assert incoming["samples"][-1]["radii_mm"]["tangential"] == pytest.approx(expected_radius, rel=2e-5)
    internal, = (segment for segment in state.segments if segment["node_uid"] == "bench"
                 and segment["channel_uid"] == "trial" and segment["path_uid"] == "primary")
    assert len(internal["samples"]) == 9
    assert internal["samples"][0]["z_mm"] == 20.
    assert internal["samples"][-1]["z_mm"] == 30.


def test_seed_misregistration_reduces_stimulated_conversion_from_sampled_overlap():
    aligned = run(*fixture()).conversions[0]
    offset = run(*fixture(arm_offset=.45)).conversions[0]
    assert offset["field"]["centers_mm"]["tangential"] > .4
    assert offset["net_generated_w"] < .02 * aligned["net_generated_w"]


@pytest.mark.parametrize("condition, message", [
    ("unbound", "缺少实际晶体"),
    ("missing_seed_path", "已登记 Stokes 种子入射支路"),
    ("no_seed", "唯一、独立的连续 Stokes 种子通道"),
    ("zero_seed", "Stokes 种子需要正值功率"),
    ("non_gaussian", "无法确定复振幅"),
    ("frequency", "实体 Stokes 种子波长"),
    ("unresolved_power", "晶体入口功率与已登记种子功率不符"),
    ("wrong_index", "支路折射率与登记不符"),
    ("altered_pump", "原始通道身份"),
])
def test_raman_refuses_missing_or_inconsistent_physical_inputs(condition, message):
    graph, records = fixture(train=condition == "unresolved_power")
    arm = graph["nodes"][1]["project"]["incident_paths"][0]
    binding = graph["nodes"][-1]["field_binding"]
    if condition == "unbound":
        graph["nodes"][-1].pop("field_binding")
    elif condition == "missing_seed_path":
        binding["stokes_path_uid"] = "other"
    elif condition == "no_seed":
        records["drive"]["inputs"]["seeds"] = []
    elif condition == "zero_seed":
        records["drive"]["inputs"]["seeds"][0]["power_w"] = 0.
    elif condition == "non_gaussian":
        arm["tangential"]["m2"] = 1.5
    elif condition == "frequency":
        arm["wavelength_nm"] += 5.
    elif condition == "unresolved_power":
        arm["power_budget"]["input_w"]["low"] *= 2.
    elif condition == "wrong_index":
        binding["stokes_index"] -= .2
    else:
        records["thermal"]["output"]["rows"][0]["power_waveform"]["channels"][0]["power_w"][1] *= 1.1
    with pytest.raises((MissingStudyInput, ValueError), match=message):
        run(graph, records)


def test_power_only_amplifier_cannot_be_used_as_raman_pump_field():
    with pytest.raises(MissingStudyInput, match="只有标量放大"):
        run(*fixture(fake_amplifier=True))


def test_zero_raman_gain_transmits_the_real_seed_without_generating_stokes():
    graph, records = fixture()
    records["raman"]["inputs"]["stages"][0]["model"]["gain_m_per_w"] = 0.
    result = run(graph, records).conversions[0]
    assert result["field"]["power_w"] == pytest.approx(10. * math.exp(-.001 * 10.), rel=1e-6)
    assert result["net_generated_w"] == pytest.approx(0., abs=1e-6)
    assert result["phonon_heat_w"] == 0.


def receiver_fixture():
    graph, records = fixture(train=True)
    wave = records["raman"]["inputs"]["waveform"]
    stokes_nm = wave["channels"][1]["wavelength_nm"]
    crystal = graph["nodes"][1]["project"]
    crystal["incident_paths"].append({"uid": "output", "name": "Stokes reference",
                                     "target_uid": "after", "target_n": 1., "wavelength_nm": stokes_nm})
    crystal["observation_planes"].append(observation("out", "after", 15.))
    graph["nodes"].extend([
        layout("imager", stokes_nm, [space("arm", 50.)], [observation("in", "arm", 0.),
                                                         observation("detector", "arm", 50.)]),
        study("receiver", "waveform_receiver_readout"),
    ])
    graph["edges"].extend([edge("raman", "waveform", "receiver", "waveform"),
                           edge("imager", "v1/layout", "receiver", "layout")])
    graph["physical_links"].append({"from": {"node": "bench", "path_uid": "output", "plane_uid": "out"},
                                    "to": {"node": "imager", "plane_uid": "in"}, "basis": "Collinear Stokes path"})
    records["receiver"] = {"output": {"status": "completed", "channel_uid": "trial", "wavelength_nm": stokes_nm,
                                      "retained_fraction": 1.,
                                      "location": {"path_uid": "primary", "z_mm": 50., "plane_uid": "detector"}}}
    return graph, records


def test_raman_receiver_reads_the_same_solved_stokes_through_registered_output():
    graph, records = receiver_fixture()
    spatial, fields = run_spatial_snapshot(SystemChain.model_validate(graph),
                                          ["thermal", "drive", "raman", "receiver"], records)
    assert spatial["status"] == "completed", spatial["issues"]
    assert spatial["grid_convergence"]["passed"]
    received, = spatial["receivers"]
    converted, = spatial["conversions"]
    stokes_nm = records["receiver"]["output"]["wavelength_nm"]
    assert received["wavelength_nm"] == pytest.approx(stokes_nm)
    assert received["field"]["power_w"] == pytest.approx(converted["field"]["power_w"], rel=2e-7)
    assert received["field"]["radii_mm"]["tangential"] > converted["field"]["radii_mm"]["tangential"] * 1.1
    assert fields["receiver"]["plane"]["plane_uid"] == "detector"


def test_unbound_scalar_raman_returns_explicit_blocked_spatial_result():
    graph, records = receiver_fixture()
    study = next(node for node in graph["nodes"] if node["uid"] == "raman")
    study.pop("field_binding")
    study["inputs"] = {"stages": records["raman"]["inputs"]["stages"]}
    spatial, fields = run_spatial_snapshot(SystemChain.model_validate(graph),
                                          ["thermal", "drive", "raman", "receiver"], records)
    assert spatial["status"] == "blocked"
    assert "缺少实际晶体" in spatial["issues"][0]["message"]
    assert not spatial["segments"] and not spatial["conversions"] and not spatial["receivers"] and not fields


def browser_case():
    graph, records = receiver_fixture()
    graph["title"] = "验收 · 热腔调 Q 振荡器 → 有种子受激拉曼 → Stokes 接收"
    stages = copy.deepcopy(records["raman"]["inputs"]["stages"])
    stages[0]["ports"][0] = "fundamental"
    nodes = {node["uid"]: node for node in graph["nodes"]}
    nodes["thermal"]["method"] = "scan_saved_thermal_cavity"
    nodes["thermal"]["inputs"] = {"gain_uid": "rod", "conditions": {"operation": "active_q", "pump_powers_w": [38.]}}
    nodes["drive"]["inputs"] = {key: value for key, value in records["drive"]["inputs"].items() if key != "waveform"}
    nodes["raman"]["inputs"] = {"stages": stages, "quasi_cw_basis": "纳秒包络，10 mm 材料内相对群延迟远小于包络变化时间。"}
    nodes["receiver"]["inputs"] = {"channel_uid": "trial", "wavelength_nm": records["receiver"]["output"]["wavelength_nm"],
                                  "plane_uid": "detector", "registration": "Stokes 晶体出射一路至该同轴接收面。"}
    for relation in graph["edges"]:
        relation["registration"] = "同一试验工程已登记参考面、轴向与波形通道。"
    return graph


def test_raman_system_run_recomputes_hot_cavity_and_stores_the_receiver_grid(client):
    response = client.post("/api/cases", json={"title": "Seeded Raman transverse workflow"})
    assert response.status_code == 201, response.text
    root = f"/api/cases/{response.json()['id']}/chains"
    response = client.post(root, json={"graph": browser_case()})
    assert response.status_code == 200, response.text
    response = client.post(f"{root}/{response.json()['id']}/run", json={})
    assert response.status_code == 200, response.text
    result = response.json()
    # These legacy layouts deliberately omit their independent launch widths.
    # Their linked field can converge while the standalone layout is partial.
    assert result["status"] == "partial", result
    assert any(n.get("model_status") == "partial" for n in result["nodes"])
    spatial = result["spatial"]
    assert spatial["grid_convergence"]["passed"]
    assert spatial["field_record_id"] > 0
    receiver, = spatial["receivers"]
    assert receiver["field"]["power_w"] > 10.
    path = f"{root}/{result['chain_id']}/runs/{result['id']}/receivers/{receiver['uid']}/intensity"
    response = client.get(path)
    assert response.status_code == 200, response.text
    measured = response.json()
    raster = measured["intensity"]
    cell_width = raster["edges_mm"][1] - raster["edges_mm"][0]
    power_from_raster = sum(map(sum, raster["density_w_per_mm2"])) * cell_width ** 2
    assert power_from_raster == pytest.approx(receiver["field"]["power_w"], rel=1e-7)
    assert client.get(path.replace(f"/{receiver['uid']}/", "/unrelated-receiver/")).status_code == 404
