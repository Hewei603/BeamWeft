import math
import pytest

from app.workbench.chain_builder import AMP, DETECT, OSC, append_chain_stage, chain_examples, compile_laser_chain
from app.workbench.chain_graph import ChainSubmission, SystemChain
from app.workbench.studies import BUILTINS, static_study_outputs
from app.workbench.project_outputs import static_layout_outputs


@pytest.mark.parametrize("side, optic", [
    ("entry", {"kind":"mirror", "radius_mm":100.}),
    ("exit", {"kind":"lens", "focal_mm":50.}),
])
def test_single_pass_boundary_optic_is_applied_once_unless_explicitly_bypassed(client, side, optic):
    # The same thin focusing power at either end of the junction must give the
    # same Gaussian spot. An explicit after/before plane excludes that optic.
    lens = {"uid":"focus", "name":"focus", **optic}
    before = [{"uid":"in", "kind":"space", "name":"in", "length_mm":10.}]
    after = [{"uid":"out", "kind":"space", "name":"out", "length_mm":25.}]
    if side == "entry":
        after.insert(0, lens)
    else:
        before.append(lens)
    stages = [{"type":OSC, "uid":"source", "operation":"injected", "wavelength_nm":1064.,
               "input_radius_mm":.18, "inputs":{"power_w":.5}, "elements":before},
              {"type":DETECT, "uid":"detector", "elements":after}]
    case = client.post("/api/cases", json={"title":"stage boundary"}).json()["id"]
    root = f"/api/cases/{case}/chains"

    def spot(graph):
        saved = client.post(root, json={"graph":graph})
        assert saved.status_code == 200, saved.text[:500]
        result = client.post(f"{root}/{saved.json()['id']}/run").json()
        assert result["status"] == "completed", result.get("spatial",{}).get("issues")
        return result["spatial"]["receivers"][0]["field"]["radii_mm"]["tangential"]

    # ABCD propagation from the waist through 10 mm, f = 50 mm and 25 mm.
    rayleigh = math.pi * .18**2 / .001064
    assert spot({"stages":stages}) == pytest.approx(.18 * math.hypot(.5, 30/rayleigh), rel=1e-5)
    compiled = compile_laser_chain({"stages":stages}).model_dump(mode="json", by_alias=True)
    index = 1 if side == "entry" else 0
    project = [n["project"] for n in compiled["nodes"] if n["kind"] == "layout"][index]
    plane = next(p for p in project["observation_planes"] if p["uid"].endswith("-"+side))
    plane["boundary_side"] = "downstream" if side == "entry" else "upstream"
    assert spot(compiled) == pytest.approx(.18 * math.hypot(1, 35/rayleigh), rel=1e-5)
    stages[index]["project"] = project
    del stages[index]["elements"]
    assert compile_laser_chain({"stages":stages}).model_dump(mode="json", by_alias=True) == compiled


def test_stage_compilation_roundtrips_and_advertises_ports_before_any_run():
    spec = {"title": "可复算试验", "stages":[{"type":OSC,"thermal":False},
                                            {"type":AMP,"operation":"cw"},{"type":DETECT}]}
    compiled = compile_laser_chain(spec)
    first = compile_laser_chain({**spec,"stages":spec["stages"][:1]})
    appended = append_chain_stage(append_chain_stage(first,spec["stages"][1]),spec["stages"][2])
    assert compiled == appended == compile_laser_chain(spec)
    assert ChainSubmission.model_validate({"graph":spec}).graph == compiled
    assert compile_laser_chain(compiled.model_dump(by_alias=True)) == compiled
    assert all(not n.project.incident_paths for n in compiled.nodes if n.kind == "layout")
    assert {"v1/layout","v1/primary/wavelength"} <= static_layout_outputs(first.nodes[0].project).keys()
    installed = {study.name:study for study in BUILTINS}
    offers = static_study_outputs(installed["scan_saved_thermal_cavity"],{"conditions":{"pump_powers_w":[3,5,7]}})
    assert "rows.2.cw_output_w" in offers and "rows.3.cw_output_w" not in offers
    assert "rows.0.power_waveform" in static_study_outputs(installed["scan_bound_thermal_cavity"],{})
    assert "stages.2.mean_deposited_heat_w" in static_study_outputs(installed["nonlinear_waveform_cascade"],{"stages":[{}, {}, {}]})
    assert "ports.4.outgoing_w" in static_study_outputs(installed["solve_port_network"],{
        "components":[{"model":{"kind":"coupler"}},{"model":{"kind":"reflector"}}]})


def test_auto_stage_ids_skip_existing_layouts_and_study_namespaces():
    stages = [{"type": OSC, "uid": "stage02"}, {"type": DETECT, "uid": "stage04"},
              {"type": DETECT}, {"type": DETECT}]
    graph = compile_laser_chain({"stages": stages[:2]})
    for stage in stages[2:]:
        graph = append_chain_stage(graph, stage)
    assert graph == compile_laser_chain({"stages": stages})
    assert [n.uid for n in graph.nodes if n.kind == "layout"] == ["stage02", "stage04", "stage03", "stage05"]
    edited = graph.model_dump(mode="json", by_alias=True)
    edited["nodes"].append({"kind": "study", "uid": "stage06-source", "label": "独立光源",
                            "method": "continuous_power_waveform", "inputs": {"power_w": 1}})
    extended = append_chain_stage(edited, {"type": DETECT})
    assert [n.uid for n in extended.nodes] == [n["uid"] for n in edited["nodes"]] + ["stage07", "stage07-receiver"]


def test_draft_promotes_without_losing_parts_or_creating_empty_paths(client):
    case_id = client.post("/api/cases",json={"title":"草稿级联"}).json()["id"]
    root = f"/api/cases/{case_id}"
    project = compile_laser_chain({"stages":[{"type":OSC}]}).nodes[0].project.model_dump(mode="json")
    project.update(notes="实际光路",component_context={"origin":"instrument"})
    reply = client.post(root+"/optical-project/promote-to-chain",json={"project":project})
    assert reply.status_code == 200,reply.text
    assert reply.json()["chain"]["nodes"][0]["project"] == project
    chain = reply.json()["chain"]
    reply = client.post(root+"/system-chains/append-stage",json={"chain":chain,"stage":{"type":DETECT}})
    assert reply.status_code == 200,reply.text
    assert len(SystemChain.model_validate(reply.json()["chain"]).physical_links) == 1
    ports = client.post(root+"/system-chains/ports",json=chain["nodes"][0])
    assert ports.status_code==200 and "v1/primary/wavelength" in ports.json()["outputs"]
    thermal = next(n for n in chain["nodes"] if n.get("method")=="scan_saved_thermal_cavity")
    ports = client.post(root+"/system-chains/ports",json=thermal)
    assert ports.status_code==200 and "rows.0.power_waveform" in ports.json()["outputs"]


@pytest.mark.parametrize("example",list(chain_examples()))
def test_every_standard_chain_produces_connected_profile_and_receiver(client,example):
    spec = chain_examples()[example]
    graph = compile_laser_chain(spec)
    root = "/api/cases/"+str(client.post("/api/cases",json={"title":spec["title"]}).json()["id"])+"/chains"
    saved = client.post(root,json={"graph":spec})
    assert saved.status_code == 200,saved.text
    reply = client.post(f"{root}/{saved.json()['id']}/run")
    assert reply.status_code == 200,reply.text
    run = reply.json()
    assert run["status"] == "completed", ([(n["uid"],n.get("message"),n.get("blocked_by")) for n in run["nodes"]
                                          if n["status"]!="completed"],run.get("spatial",{}).get("issues"))
    spatial = run["spatial"]
    assert spatial["status"] == "completed" and spatial["grid_convergence"]["passed"]
    assert spatial["interfaces"]
    origins = spatial["section_origins_mm"]
    for link in spatial["interfaces"]:
        assert link["incident_w"] == pytest.approx(link["delivered_w"],rel=1e-10)
        assert origins[link["from_node"]] + link["from_z_mm"] == pytest.approx(origins[link["to_node"]] + link["to_z_mm"])
    assert {n.uid for n in graph.nodes if n.kind=="layout"} <= {s["node_uid"] for s in spatial["segments"]}
    for segment in spatial["segments"]:
        assert all(all(math.isfinite(v) for v in (sample["radii_mm"] or {}).values()) for sample in segment["samples"])
        assert all(sample["system_z_mm"] == pytest.approx(origins[segment["node_uid"]]+sample["z_mm"]) for sample in segment["samples"])
    receiver = spatial["receivers"][-1]
    raster = client.get(f"{root}/{saved.json()['id']}/runs/{run['id']}/receivers/{receiver['uid']}/intensity").json()["intensity"]
    dx = raster["edges_mm"][1] - raster["edges_mm"][0]
    assert sum(sum(row) for row in raster["density_w_per_mm2"])*dx**2 == pytest.approx(receiver["field"]["power_w"], rel=1e-6)
    if example == "grating_cpa":
        def record(uid):
            key = next(n["study_run_id"] for n in run["nodes"] if n["uid"]==uid)
            return client.get(root.removesuffix("/chains")+f"/studies/runs/{key}").json()["output"]
        stretch = record("stage02-dispersion")
        amplifier = record("stage03-amp1")
        compressed = record("stage04-dispersion")
        assert stretch["pulse_fwhm_fs"] > 15*spec["stages"][0]["inputs"]["fwhm_fs"]
        wave = amplifier["waveform"]["channels"][0]
        threshold = max(wave["power_w"])/3
        bright = [p for p,w in zip(wave["phase_rad"],wave["power_w"]) if w>threshold]
        assert max(bright)-min(bright)>1
        assert compressed["pulse_fwhm_fs"] == pytest.approx(120,rel=.015)
        assert compressed["pulse_energy_j"] == pytest.approx(3e-9,rel=.001)
        assert compressed["gdd_fs2"] == pytest.approx(-stretch["gdd_fs2"])


def test_tensor_azimuth_walkoff_and_fixed_period_thermal_detuning():
    from app.physics.crystal_orientation import phase_matched_coefficients
    for crystal,d36 in (("KDP",.43),("DKDP",.4)):
        solution = phase_matched_coefficients(crystal,1030.,phi_deg=45)
        assert abs(solution["d_eff_pm_per_v"]) == pytest.approx(d36*math.sin(math.radians(solution["theta_deg"])),rel=1e-9)
        assert abs(solution["phase_mismatch_per_mm"]) < 1e-8
    bibo = phase_matched_coefficients("BiBO",1064.,plane="yz")
    assert bibo["point_group"]=="2"
    assert max(map(abs,bibo["walkoff_xy_mrad"][0]))>1
    assert bibo["walkoff_xy_mrad"][2] == pytest.approx([0,0],abs=1e-8)
    pump,seed = 1064.,1550.
    idler = pump*seed/(seed-pump)
    matched = phase_matched_coefficients("MgO:PPLN",seed,idler,65,plane="qpm")
    detuned = phase_matched_coefficients("MgO:PPLN",seed,idler,90,plane="qpm",poling_period_um=matched["poling_period_um"])
    assert 10 < matched["poling_period_um"] < 60
    assert matched["phase_mismatch_per_mm"] == pytest.approx(0,abs=1e-9)
    phase = detuned["phase_mismatch_per_mm"]*10/2
    assert (math.sin(phase)/phase)**2 < .1


def test_ring_roundtrip_and_thermal_mode_use_one_gain_pass():
    from app.workbench.saved_thermal_cavity import SavedCavityStudy,resolve_cavity,scan_saved_cavity
    from app.workbench.thermo_laser_study import evaluate_rates
    project = compile_laser_chain({"stages":[{"type":OSC,"mode":"ring"}]}).nodes[0].project
    args = SavedCavityStudy(layout=project,gain_uid="gain",conditions={"operation":"cw","pump_powers_w":[4.]})
    params = resolve_cavity(args)
    rates = evaluate_rates(params,4.,.08,.8)
    assert rates["roundtrip_time_ns"] == pytest.approx(params._optical_length/299.792458)
    result = scan_saved_cavity(args)
    assert result["status"]=="completed"
    assert result["rows"][0]["thermal_power_dioptres"] > 0


def test_pulsed_sro_stage_publishes_idler_at_receiver(client):
    from app.workbench.chain_builder import CONVERT
    spec = {"stages":[{"type":OSC,"operation":"ultrafast","inputs":{"energy_j":.0003,"fwhm_fs":8e6}},
                      {"type":CONVERT,"operation":"opo","second_nm":1550,
                       "crystal":{"material":"MgO:PPLN","plane":"qpm","length_mm":8}},{"type":DETECT}]}
    case = client.post("/api/cases",json={"title":"单谐振参量振荡"}).json()["id"]
    base = f"/api/cases/{case}/chains"
    saved = client.post(base,json={"graph":spec})
    assert saved.status_code==200,saved.text
    run = client.post(f"{base}/{saved.json()['id']}/run").json()
    assert run["status"]=="completed",(run["nodes"],run.get("spatial",{}).get("issues"))
    received = run["spatial"]["receivers"][0]
    assert received["wavelength_nm"] == pytest.approx(1064*1550/(1550-1064))
    assert received["field"]["power_w"]>0
