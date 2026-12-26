"""A card selected in one entry point must describe the same medium everywhere."""
import pytest

from app.physics.gain_medium import PRESET_TO_THERMAL_FIELDS, resolve_medium_preset
from app.workbench.chain_adapters import BoundThermalCavity, scan_bound_cavity
from app.workbench.chain_builder import DETECT, OSC, compile_laser_chain
from app.workbench.laser_target_search import LaserTargets, search_laser_targets
from app.workbench.saved_thermal_cavity import SavedCavityStudy, scan_saved_cavity
from app.workbench.thermo_laser_study import CoupledLaserScan, run_coupled_scan


@pytest.mark.parametrize("name", ["Yb:YAG", "Nd:YVO4", "Ti:Al2O3", "Ho:YAG"])
def test_search_uses_requested_medium_and_replays_actual_candidate(name):
    canonical, card = resolve_medium_preset(name)
    search = LaserTargets(design={"medium_preset": name, "operation": "cw"}, target_output_w=1,
                          target_kind="minimum", max_evaluations_per_candidate=3)
    for key, field in PRESET_TO_THERMAL_FIELDS.items():
        assert getattr(search.design, field) == card[key]
    result = search_laser_targets(search)
    assert result["medium_preset"] == canonical
    assert result["medium_preset_applied"]["fields_overridden"] == []
    assert result["wavelength_nm"] == card["signal_nm"]
    assert "885 nm" not in result["assumptions"][0]
    if name == "Yb:YAG":
        assert result["winner"] is not None
    if result["winner"]:
        replay = run_coupled_scan(CoupledLaserScan.model_validate(result["verified_input"]))
        assert replay["resolved_material"]["constants_used"] == result["resolved_material"]["constants_used"]
        assert replay["rows"][0]["output_w"] == pytest.approx(result["winner"]["output_w"])
    else:
        assert result["verified_input"] is None


def test_search_respects_explicit_values_even_if_equal_to_another_cards_defaults():
    design = {"operation": "cw", "medium_preset": "Yb:YAG", "pump_nm": 940, "lifetime_us": 230,
              "basis": "measured lifetime", "pump_radius_mm": .42}
    args = LaserTargets(design=design)
    assert args.design.signal_nm == 1030 and args.design.emission_cm2 == 2.1e-20
    assert all(getattr(args.design, k) == v for k, v in design.items())
    assert set(args.design._preset_meta["fields_overridden"]) == {"pump_nm", "lifetime_us"}


@pytest.mark.parametrize("name", ["Yb:YAG", "Nd:YLF", "Ti:Sapphire"])
def test_generated_layout_saved_bound_and_direct_use_same_card(name):
    _, card = resolve_medium_preset(name)
    graph = compile_laser_chain({"stages": [{"type": OSC, "inputs": {"medium_preset": name}}, {"type": DETECT}]})
    layout = graph.nodes[0].project
    assert layout.system.wavelength_nm == card["signal_nm"]
    assert next(el for el in layout.system.elements if el.uid == "gain").n == card["crystal_index"]
    assert all(n.project.system.wavelength_nm == card["signal_nm"] for n in graph.nodes if n.kind == "layout")
    # The measured pump, rod and lifetime take precedence over the nominal card.
    layout.system.elements[2].n = card["crystal_index"] + .001
    layout.system.wavelength_nm += .5
    pump = dict(pump_nm=card["pump_nm"]+1, pump_powers_w=[12], pump_radius_mm=.3, absorption_fraction=.83)
    conditions = dict(operation="cw", medium_preset=name, lifetime_us=card["lifetime_us"]*.97)
    bound = BoundThermalCavity(layout=layout, gain_uid="gain", conditions=conditions,
                               pump=dict(**pump, revision="#3", path_uid="pump", scope="host", element_uid="gain",
                                         length_mm=8, pump_power_w=12, assumptions=[]))
    assert bound.conditions.emission_cm2 == card["emission_cm2"]
    bound_result = scan_bound_cavity(bound)
    saved = scan_saved_cavity(SavedCavityStudy(layout=layout, gain_uid="gain", conditions={**conditions, **pump}))
    direct = run_coupled_scan(CoupledLaserScan(**conditions, **pump, **saved["resolved_geometry"]))
    for actual in (saved, bound_result):
        assert actual["resolved_material"]["constants_used"] == direct["resolved_material"]["constants_used"]
        assert actual["rows"][0].get("output_w") == direct["rows"][0].get("output_w")
        assert actual["defaults_used"] == direct["defaults_used"]
        sources = actual["resolved_material"]["field_sources"]
        assert sources["signal_nm"] == sources["crystal_index"] == "layout"
        assert sources["emission_cm2"] == "preset" and sources["lifetime_us"] == "explicit"
    assert bound_result["resolved_material"]["field_sources"]["pump_nm"] == "pump_budget"
    assert bound_result["resolved_conditions"]["pump_nm"] == pump["pump_nm"]
    assert bound_result["resolved_conditions"]["lifetime_us"] == conditions["lifetime_us"]
    assert saved["resolved_geometry"]["signal_nm"] == card["signal_nm"] + .5


def test_cache_distinguishes_measured_and_card_values(client):
    cid = client.post("/api/cases", json={"title": "Card provenance"}).json()["id"]
    path = f"/api/cases/{cid}/studies/run/coupled_laser_scan"

    def solve(**extra):
        inputs = dict(operation="cw", medium_preset="Nd:YVO4", pump_powers_w=[5], **extra)
        response = client.post(path, json={"provider": "BeamWeft", "version": "1", "inputs": inputs})
        assert response.status_code == 200, response.text
        return response.json()

    preset = solve()
    override = solve(lifetime_us=90)
    assert preset["resolved_material"]["field_sources"]["lifetime_us"] == "preset"
    assert override["resolved_material"]["field_sources"]["lifetime_us"] == "explicit"
    assert override["study_record"]["id"] != preset["study_record"]["id"]
    assert solve()["study_record"]["id"] == preset["study_record"]["id"]
    for record, expected in [(preset, "材料预设"), (override, "本次提供")]:
        summary = record["study_record"]["input_summary"]
        assert next(row["origin"] for row in summary if row["field"] == "lifetime_us") == expected


def test_replay_keeps_nested_card_and_allows_sweeping_a_material_field(client):
    from copy import deepcopy
    from app.workbench.studies import recorded_study_inputs
    cid = client.post("/api/cases", json={"title": "Search replay"}).json()["id"]
    root = f"/api/cases/{cid}/studies"
    path = root + "/run/search_coupled_laser_targets"
    design = dict(operation="cw", medium_preset="Yb:YAG", pump_nm=940)
    body = {"provider": "BeamWeft", "version": "1",
            "inputs": dict(design=design, max_evaluations_per_candidate=3, target_kind="minimum", target_output_w=1)}
    response = client.post(path, json=body)
    assert response.status_code == 200, response.text
    rid = response.json()["study_record"]["id"]
    record = client.get(f"{root}/runs/{rid}").json()
    manual = recorded_study_inputs(record)
    assert manual["design"]["pump_nm"] == 940 and "lifetime_us" not in manual["design"]
    varied = deepcopy(record["inputs"])
    varied["design"]["lifetime_us"] = 900
    override = recorded_study_inputs(record, resolved=varied, varied=["design"])
    assert override["design"]["lifetime_us"] == 900
    assert record["inputs"]["design"]["lifetime_us"] == 950
    replay = client.post(path, json={**body, "inputs": {}, "reuse_inputs_from": rid})
    assert replay.status_code == 200, replay.text
    assert replay.json()["study_record"]["id"] == rid


@pytest.mark.parametrize("method, raw", [
    ("coupled_laser_scan", {"operation": "cw", "medium_preset": "Nd:YLF", "lifetime_us": 480}),
    ("cw_saturated_output", {"medium_preset": "Nd:YVO4", "lifetime_us": 90}),
    ("search_coupled_laser_targets", {"design": {"operation": "cw", "medium_preset": "Yb:YAG", "pump_nm": 940},
                                      "target_kind": "minimum", "target_output_w": 1,
                                      "max_evaluations_per_candidate": 3}),
])
def test_agent_typed_and_raw_inputs_produce_identical_material_evidence(client, db, method, raw):
    from app.workbench.studies import run_study
    from app.workbench.tools import REGISTRY, STUDIES

    typed = REGISTRY[method][0].model_validate(raw)
    assert typed.model_dump(exclude_unset=True) == raw
    a, b = [client.post("/api/cases", json={"title": title}).json()["id"] for title in ("Agent", "manual")]
    agent = run_study(db.get_bind(), a, *STUDIES[method], typed)
    manual = run_study(db.get_bind(), b, *STUDIES[method], raw)
    assert agent["medium_preset_applied"]["fields_applied"]
    assert agent["medium_preset_applied"] == manual["medium_preset_applied"]
    assert agent["resolved_material"] == manual["resolved_material"]
    assert agent["study_record"]["input_summary"] == manual["study_record"]["input_summary"]


def test_changed_signal_with_unconfirmed_cross_section_is_trial_only():
    design = {"operation": "cw", "medium_preset": "Yb:YAG", "signal_nm": 1064}
    limits = dict(target_output_w=.1, target_kind="minimum", max_evaluations_per_candidate=3)
    trial = search_laser_targets(LaserTargets(design=design, **limits))
    assert any(step.get("output_w", 0) > .1 for row in trial["candidate_history"] for step in row["iterations"])
    assert trial["status"] == "partial" and trial["matching_candidates"] == 0
    assert trial["winner"] is trial["verified_input"] is trial["cw_output_w"] is None
    assert "emission_cm2" in trial["warnings"][0] and "1030" in trial["warnings"][0]
    assert all(not row["meets_targets"] for row in trial["rows"])
    updated = search_laser_targets(LaserTargets(design={**design, "emission_cm2": 2e-20}, **limits))
    assert updated["winner"] and updated["verified_input"]["signal_nm"] == 1064
    assert updated["resolved_material"]["field_sources"]["emission_cm2"] == "explicit"
