import pytest
from app.workbench.laser_target_search import CavityCandidate, LaserTargets, search_laser_targets, initial_design
from app.workbench.thermo_laser_study import CoupledLaserScan,run_coupled_scan


def test_partial_design_overrides_use_the_published_search_start():
    published = LaserTargets.model_json_schema()["properties"]["design"]["default"]
    params = LaserTargets.model_validate({"design": {"operation": "cw"}})
    assert params.design.model_dump() == {**published, "operation": "cw"}
    assert params.design.pump_nm == 885
    assert LaserTargets(design={"pump_nm": 808}).design.pump_nm == 808


def test_target_search_replays_recommended_inputs_and_compares_geometries():
    params = LaserTargets(design=initial_design().model_copy(update={"operation":"cw"}))
    result = search_laser_targets(params)
    assert result["matching_candidates"] > 0 and len(result["rows"]) == 3
    assert len({(r["cavity_length_mm"],r["output_transmission"],r["pump_radius_mm"]) for r in result["rows"]}) == 3
    assert result["evaluations"] <= 3*params.max_evaluations_per_candidate
    point = run_coupled_scan(CoupledLaserScan.model_validate(result["verified_input"]))["rows"][0]
    assert point["output_w"] == pytest.approx(result["winner"]["output_w"])
    assert abs(point["output_w"]/params.target_output_w-1) <= params.power_tolerance
    assert point["output_m2"] <= params.max_m2


def test_unstable_candidate_does_not_satisfy_target():
    geometry = CavityCandidate(cavity_length_mm=500,output_radius_mm=50,output_transmission=.2,pump_radius_mm=.4)
    result = search_laser_targets(LaserTargets(design=initial_design().model_copy(update={"operation":"cw"}),
                  candidates=[geometry],max_evaluations_per_candidate=3))
    assert result["status"] == "partial" and result["winner"] is None and result["verified_input"] is None
    assert all(x["status"]=="unstable" for x in result["candidate_history"][0]["iterations"])


def test_minimum_accepts_verified_output_above_the_nominal_band():
    result = search_laser_targets(LaserTargets(design={"operation":"cw"}, target_kind="minimum", target_output_w=.1,
                                pump_min_w=30, pump_max_w=35, max_m2=2))
    assert result["winner"]["pump_w"] == 30
    assert result["winner"]["output_w"] > 1
