"""Peak power is usable for instantaneous coupling, not for stationary pumping."""
from types import SimpleNamespace

import pytest

from app.models import GeneratedContent
from app.workbench.handoff import _progress


def _receiver(peak=30.):
    return dict(waveform=dict(time_ns=[0, .5, 1, 12], channels=[dict(
        uid="amber", wavelength_nm=808., power_w=[0, peak, 0, 0])]),
        channel_uid="amber", wavelength_nm=808., full_period_ns=12.,
        receiver_label="Sensor Ψ", registration="registered after filter")


def _stage(uid, method, inputs):
    return dict(uid=uid, label="Repeated title", kind="study", method=method, inputs=inputs)


def _edge(src, port, dst, field):
    return dict(from_node=src, from_port=port, to_node=dst, to_input=field, registration="same plane")


def _run(client, base, graph):
    saved = client.post(base + "/chains", json={"graph": graph})
    assert saved.status_code == 200, saved.text[:400]
    run = client.post(f"{base}/chains/{saved.json()['id']}/run", json={})
    assert run.status_code == 200, run.text[:400]
    return {v["uid"]: v for v in run.json()["nodes"]}


@pytest.mark.parametrize("sink,via_fiber", [
    ("cw_saturated_output", False), ("active_q_switch", False),
    ("continuous_power_waveform", False), ("cw_saturated_output", True),
])
def test_receiver_peak_never_becomes_steady_power(client, db, sink, via_fiber):
    case = client.post("/api/cases", json={"title": "Time basis"}).json()["id"]
    base = f"/api/cases/{case}"
    steady = sink == "continuous_power_waveform"
    field = "power_w" if steady else "pump_power_w"
    inputs = {"wavelength_nm": 808.} if steady else {"pump_nm": 808., "area_mm2": .1}
    nodes = [_stage("R", "waveform_receiver_readout", _receiver()), _stage("C", sink, inputs)]
    edges = [_edge("R", "peak_power_w", "C", field)]
    if via_fiber:
        nodes.append(_stage("F", "gaussian_fiber_injection", {
            "wavelength_nm": 808., "incident_radius_um": 3., "mode_field_diameter_um": 6.}))
        edges = [_edge("R", "peak_power_w", "F", "incident_w"), _edge("F", "guided_w", "C", field)]
    stages = _run(client, base, dict(title="Time bases", nodes=nodes, edges=edges))
    r = client.get(f"{base}/studies/runs/{stages['R']['study_run_id']}").json()
    assert r["output"]["peak_power_w"] == 30.
    assert r["output"]["average_power_w"] == pytest.approx(1.25)
    if via_fiber:
        assert stages["F"]["status"] == "completed"
        assert client.get(f"{base}/studies/runs/{stages['F']['study_run_id']}").json()["output"]["guided_w"] > 0
    assert stages["C"]["status"] == "failed", stages["C"]["status"]
    assert "峰值" in stages["C"]["message"] and "稳态" in stages["C"]["message"]
    assert not stages["C"].get("study_run_id")
    # Older snapshots have no explicit time basis, including after a passive stage.
    for uid, port in ([("R", "peak_power_w"), ("F", "guided_w")] if via_fiber else [("R", "peak_power_w")]):
        row = db.get(GeneratedContent, stages[uid]["study_run_id"])
        raw = dict(row.content)
        offer = dict(raw["available_outputs"][port])
        offer.pop("power_basis", None)
        offer["condition_values"] = {"optics.vacuum-wavelength.nm": 808.}
        offer["label"] = "沿光路传播的功率"
        row.content = {**raw, "available_outputs": {**raw["available_outputs"], port: offer}}
    db.commit()
    source = stages["F" if via_fiber else "R"]["study_run_id"]
    node = {**nodes[1], "connections": {field: {"run_id": source, "port": edges[-1]["from_port"]}}}
    check = _run(client, base, dict(title="Saved references", nodes=[node], edges=[]))
    assert check["C"]["status"] == "failed" and "峰值" in check["C"]["message"]
    control = _stage("C", sink, {**inputs, field: 30.})
    ordinary = _run(client, base, dict(title="Explicit pump", nodes=[control], edges=[]))["C"]
    if sink == "active_q_switch":
        # The 0.1 mm² geometry also fails the independent preswitch gain bound at 30 W.
        assert ordinary["status"] == "failed" and "闭态" in ordinary["message"]
        control["inputs"]["area_mm2"] = .2827433388230814
        ordinary = _run(client, base, dict(title="Larger mode", nodes=[control], edges=[]))["C"]
    assert ordinary["status"] == "completed"


def test_handoff_identifies_the_quantity_at_the_receiver():
    result = {"peak_power_w": 30., "average_power_w": 1.25, "wavelength_nm": 808.,
              "channel_uid": "amber", "location": {"label": "Sensor Ψ"},
              "study_record": {"id": 7, "title": "Receiver",
                               "available_outputs": {"peak_power_w": {
                                   "label": "沿光路传播的功率", "shape": "scalar", "unit": "W"}}}}
    call = SimpleNamespace(id=1, tool_name="waveform_receiver_readout", output_json=result, status="completed")
    text = _progress(call)["summary"]
    assert all(s in text for s in ["峰值功率", "30 W", "808", "amber", "Sensor Ψ"])

