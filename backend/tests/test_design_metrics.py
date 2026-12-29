import json

from app.workbench.chain_builder import DETECT, OSC
from app.workbench.design_metrics import chain_metrics, chain_snapshot
from app.workbench.project_outputs import VACUUM_NM


def test_real_continuous_chain_preserves_typed_receipts_and_receiver_axes(client):
    case = client.post("/api/cases", json={"title": "Single color CW delivery"}).json()
    root = f"/api/cases/{case['id']}/chains"
    spec = {"stages": [{"type": OSC, "operation": "cw"}, {"type": DETECT, "uid": "meter"}]}
    chain = client.post(root, json={"graph": spec}).json()
    receipt = client.post(f"{root}/{chain['id']}/run", json={}).json()
    assert receipt["status"] == "completed", receipt.get("warnings")
    view = chain_snapshot(receipt)
    assert view["id"] == receipt["id"] and view["chain_id"] == chain["id"]
    assert view["spatial"]["grid_passed"]
    assert "segments" not in view["spatial"]
    assert view["metrics"] == chain_metrics(receipt)
    receiver = receipt["spatial"]["receivers"][0]
    study = next(n for n in receipt["nodes"] if n["uid"] == receiver["uid"])
    suffix = f"@{receiver['wavelength_nm']:g}nm#{receiver['channel_uid']}"
    for name in ("energy_j", "peak_power_w"):
        metric = view["metrics"][study["uid"] + "/" + name + suffix]
        assert metric["value"] == study["outputs"][name]["value"]
        assert metric["unit"] == study["outputs"][name]["port"]["unit"]
    for axis in ("tangential", "sagittal"):
        radius = view["metrics"][f"{study['uid']}/radius_{axis[0]}_mm{suffix}"]
        assert radius["value"] == receiver["field"]["radii_mm"][axis]
        assert radius["time_ns"] == receiver["time_ns"]


def test_unverified_fields_and_numeric_inputs_never_become_results():
    port = {"quantity": "optics.power", "shape": "scalar", "unit": "W", "condition_values": {VACUUM_NM: 780}}
    outputs = {"rows.0.cw_output_w": {"port": port, "value": 0.0},
               "raw": {"port": port, "value": float("nan")},
               "waveform": {"port": {**port, "shape": "state"}, "value": 15},
               "flag": {"port": port, "value": True}}
    data = {"status": "partial", "incomplete_endpoints": ["blocked"], "nodes": [
        {"uid": "source", "status": "partial", "inputs": {"energy_j": 27}, "outputs": outputs},
        {"uid": "blocked", "status": "blocked", "message": "Missing input", "outputs": outputs}],
        "spatial": {"status": "completed", "grid_convergence": {"passed": False},
                    "receivers": [{"uid": "source", "channel_uid": "stale", "field": {"power_w": 15}}]}}
    view = chain_snapshot(data)
    assert list(view["metrics"]) == ["source/rows.0.cw_output_w@780nm"]
    assert view["metrics"]["source/rows.0.cw_output_w@780nm"]["value"] == 0
    assert view["nodes"][1]["message"] == "Missing input"
    assert view["spatial"]["receivers"] == []
    json.dumps(view, allow_nan=False)


def test_bounded_scan_retains_receiver_evidence_and_never_promotes_relative_power():
    port = {"quantity": "optics.power", "shape": "scalar", "unit": "W", "condition_values": {VACUUM_NM: 780}}
    data = {"nodes": [
        {"uid": "scan", "status": "completed",
         "outputs": {f"rows.{i}.power_w": {"port": port, "value": i} for i in range(150)}},
        {"uid": "meter", "status": "completed", "outputs": {"peak_power_w": {"port": port, "value": 15}}}],
        "spatial": {"status": "completed", "grid_convergence": {"passed": True}, "unit_power_sources": ["other"],
                    "receivers": [{"uid": "meter", "channel_uid": "red", "wavelength_nm": 780,
                                   "field": {"power_w": 1, "radii_mm": {"tangential": 0.3}}}]}}
    view = chain_snapshot(data)
    assert view["metrics_omitted"] + len(view["metrics"]) == 152
    assert view["metrics"]["meter/peak_power_w@780nm#red"]["value"] == 15
    assert view["metrics"]["meter/radius_t_mm@780nm#red"]["value"] == 0.3
    assert "meter/snapshot_power_w@780nm#red" not in view["metrics"]
