import json

import pytest

from app.models import GeneratedContent
from app.workbench.chain_builder import chain_examples
from app.workbench.design_proofs import design_proofs


def test_frozen_cw_thermal_and_receiver_proofs(db, client):
    case = client.post("/api/cases", json={"title": "CW readout"}).json()["id"]
    root = f"/api/cases/{case}/chains"
    saved = client.post(root, json={"graph": chain_examples()["folded_cw"]}).json()
    run = client.post(f"{root}/{saved['id']}/run").json()
    assert run["status"] == "completed"
    before = db.query(GeneratedContent).count()
    proof = design_proofs(db, case, run)
    assert not proof["omitted"] and not proof["missing"]
    assert len(proof["studies"]) == sum("study_run_id" in node for node in run["nodes"])
    row = next(item for item in proof["studies"] if item.get("rows"))["rows"][0]
    assert row["both_axes_stable"] and row["heat_w"] > 0
    assert abs(row["crystal_energy_balance"]["balance_residual_w"]) < 1e-10
    receiver = proof["studies"][-1]
    assert receiver["output_window"]["samples"] == 2
    assert receiver["output_window"]["integral_minus_report_j"] == pytest.approx(0, abs=1e-20)
    assert "pulse_energy_j" not in receiver
    assert db.query(GeneratedContent).count() == before and not db.dirty
    other = design_proofs(db, case + 1, run)
    assert len(other["missing"]) == len(proof["studies"]) and not other["studies"]


def _record(db, output, inputs=None):
    study = GeneratedContent(case_id=1, content_type="scientific_study", content={
        "definition": {"name": "sample"}, "inputs": inputs or {}, "output": output})
    db.add(study)
    db.flush()
    return {"uid": str(study.id), "study_run_id": study.id}


def test_irregular_grid_tail_and_failed_rate_evidence(db):
    wave = {"time_ns": [-1, 0, 9], "channels": [
        {"uid": "ramp", "wavelength_nm": 901, "power_w": [0, 1, 10]},
        {"uid": "empty", "wavelength_nm": 902, "power_w": [0, 0, 0]}]}
    rows = [{"status": "ok"} for _ in range(5)] + [{
        "half_trace_by_axis": {"tangential": .7, "sagittal": -1},
        "rate_convergence_log": [{"period": 2}, {"period": 3, "energy_relative_residual": .5}],
        "rate_numerical_convergence": {"verified": False}, "rate_warnings": ["unverified"],
        "power_waveform": wave}]
    first = _record(db, {"status": "partial", "rows": rows})
    second = _record(db, {"energy_j": 1.1, "temporal_quadrature": {
        "continuous_time_convergence_verified": False}}, {"waveform": wave})
    second["connections"] = {"waveform": {"run_id": first["study_run_id"], "port": "rows.5.power_waveform"}}
    proof = design_proofs(db, 1, {"nodes": [first, second]})
    row = proof["studies"][0]["rows"][0]
    assert row["index"] == 5 and not row["both_axes_stable"]
    assert row["rate_convergence_log_last"]["period"] == 3
    assert not row["rate_numerical_convergence"]["verified"] and row["rate_warnings"]
    downstream = proof["studies"][1]
    assert row["output_window"] == downstream["input_window"]
    ramp, empty = row["output_window"]["channels"]
    assert ramp["window_energy_j"] == pytest.approx(50e-9)
    assert ramp["peak_sample_ns"] == 9 and ramp["end_sample_w"] == 10
    assert ramp["last_5pct_time_energy_fraction"] == pytest.approx(1-.95**2)
    assert empty["last_5pct_time_energy_fraction"] is None
    assert downstream["output_window"]["status"] == "waveform_unavailable"
    assert not downstream["temporal_quadrature"]["continuous_time_convergence_verified"]


def test_window_differs_from_report_and_refinement_scope(db):
    wave = {"time_ns": [20, 200], "channels": [
        {"uid": "a", "power_w": [1., 1.]}, {"uid": "b", "power_w": [0., 1.]}]}
    node = _record(db, {
        "waveform": wave, "pulse_energy_mj": .001, "warnings": ["convergence uncertain"],
        "stages": [{"ports": ["a", "b"], "convergence": {"converged": True}}],
        "temporal_quadrature": {"continuous_time_convergence_verified": False}
    }, {"full_period_ns": 200, "waveform": wave})
    proof = design_proofs(db, 1, {"nodes": [node]})
    item = proof["studies"][0]
    assert item["declared_input"]["full_period_ns"] == 200
    assert item["output_window"]["window_ns"] == [20, 200]
    assert item["output_window"]["integral_minus_pulse_energy_j"] == pytest.approx(-730e-9)
    assert item["stages"][0]["convergence"]["converged"]
    assert item["stages"][0]["ports"] == ["a", "b"]
    assert not item["temporal_quadrature"]["continuous_time_convergence_verified"]


def test_bound_and_invalid_samples(db):
    node = _record(db, {"warnings": ["a" * 800], "waveform": {"time_ns": [0, 0], "power_w": [1, 1]}})
    proof = design_proofs(db, 1, {"nodes": [node] * 200})
    assert proof["studies"][0]["output_window"]["status"] == "invalid_time_grid"
    assert proof["omitted"] and len(json.dumps(proof, allow_nan=False)) < 10240


def test_window_reference_requires_matching_summary_and_preserves_published_row(db):
    wave = {"time_ns": [0., 1., 3.], "channels": [
        {"uid": f"ch{i}", "wavelength_nm": 600+i, "power_w": [0., 1., 0.]} for i in range(10)]}
    other = {**wave, "time_ns": [2., 3., 5.]}
    source = _record(db, {"status": "completed", "rows": [
        {"cycle_average_w": 5., "power_waveform": wave, "status": "ok"}]})
    source["outputs"] = {"rows.0.cycle_average_w": {"value": 5., "port": {"shape": "scalar", "unit": "W"}}}
    nodes = [source]
    for incoming in (wave, other, wave):
        node = _record(db, {"status": "completed", "waveform": wave}, {"waveform": incoming})
        node["connections"] = {"waveform": {"run_id": source["study_run_id"], "port": "rows.0.power_waveform"}}
        nodes.append(node)
    evidence = design_proofs(db, 1, {"nodes": nodes})
    first, duplicate, different, _ = evidence["studies"]
    assert first["rows"][0]["cycle_average_w"] == 5.
    assert duplicate["input_window_source"] == {"study_run_id": source["study_run_id"], "port": "rows.0.power_waveform"}
    assert "input_window_source" not in different
    assert len(json.dumps(evidence, ensure_ascii=False)) <= 10000


@pytest.mark.parametrize("channels", [4, 10])
def test_long_multichannel_chain_reserves_observations_before_diagnostics(db, channels):
    """Two monitoring points, including a non-terminal one, in arbitrary node order."""
    t = [-1., 0., 4., 7.]
    wave = {"time_ns": t, "channels": [
        {"uid": f"branch{i}", "wavelength_nm": 400.+13*i, "power_w": [0., 10.+i, 1., 0.]}
        for i in range(channels)]}
    study_nodes = []
    for i in range(6):
        readings = i in (2, 5)
        if readings:
            p = wave["channels"][i % channels]
            output = {"status": "completed", "channel_uid": p["uid"], "wavelength_nm": p["wavelength_nm"],
                      "time_ns": t, "power_w": p["power_w"], "peak_power_w": max(p["power_w"]),
                      "energy_j": (5*max(p["power_w"]) + 7)*.5e-9}
        else:
            output = {"status": "completed", "waveform": wave, "energy_residual_j": 1e-18,
                      "temporal_quadrature": {"continuous_time_convergence_verified": False},
                      "stages": [{"process": "mixing", "convergence": {"converged": True},
                                  "warnings": ["detailed diagnostic " * 7] * 3} for _ in range(3)]}
        node = _record(db, output, {"waveform": wave} if i else {})
        if i:
            node["connections"] = {"waveform": {"run_id": study_nodes[-1]["study_run_id"], "port": "waveform"}}
        if readings:
            node["outputs"] = {k: {"value": output[k], "port": {"shape": "scalar", "unit": unit}}
                               for k, unit in (("energy_j", "J"), ("peak_power_w", "W"))}
        study_nodes.append(node)
    graph_nodes = [{"uid": f"layout{i}", "revision_id": i} for i in range(4)]
    for order in (study_nodes, list(reversed(study_nodes))):
        proof = design_proofs(db, 1, {"nodes": graph_nodes + order})
        assert not proof["omitted"] and len(json.dumps(proof, ensure_ascii=False)) <= 10000
        assert [s["uid"] for s in proof["studies"]] == [n["uid"] for n in order]
        reports = {s["uid"]: s for s in proof["studies"]}
        assert any(s.get("abridged") for s in reports.values())
        for index in (2, 5):
            obs = reports[study_nodes[index]["uid"]]
            assert not obs.get("details_omitted")
            assert obs["energy_j"] == study_nodes[index]["outputs"]["energy_j"]["value"]
            window = obs["output_window"]
            assert window["window_ns"] == [-1., 7.] and window["samples"] == 4
            assert window["sum_window_energy_j"] == pytest.approx(obs["energy_j"], abs=1e-20)
            channel, = window["channels"]
            assert channel["peak_sample_ns"] == 0. and channel["peak_sample_w"] == obs["peak_power_w"]
            assert channel["end_sample_w"] == 0. and channel["last_5pct_time_energy_fraction"] > 0
        assert all("energy_residual_j" in reports[study_nodes[i]["uid"]] for i in (0, 1, 3, 4))
