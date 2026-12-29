"""Regression checks for temporary chain calculations and their evidence boundary."""
from copy import deepcopy

import pytest

from app.models import GeneratedContent
from app.study_compat import MODEL_REVISION
from app.workbench.chain_builder import chain_examples
from app.workbench.chain_graph import SystemChain
from app.workbench.chain_preview import _edited_graph, _preview_response


def _fixture():
    return {
        "title": "Optical relay",
        "nodes": [
            {"uid": "bench", "label": "Bench", "kind": "layout", "project": {
                "title": "Relay", "system": {"mode": "single_pass", "wavelength_nm": 1064,
                                             "input_radius_mm": .3, "elements": [
                    {"uid": "gap", "name": "Air", "kind": "space", "length_mm": 100}]}}},
            {"uid": "source", "label": "CW", "kind": "study",
             "method": "continuous_power_waveform", "inputs": {"power_w": 3.0}},
        ],
    }


def test_preview_only_accepts_layout_edits_and_keeps_typed_operating_point():
    original = _fixture()
    draft = deepcopy(original)
    draft["nodes"][0]["project"]["system"]["elements"][0]["length_mm"] = 110
    draft["nodes"][1]["inputs"]["power_w"] = 3
    base = SystemChain.model_validate(original)
    edited = _edited_graph(base, SystemChain.model_validate(draft))
    assert edited.nodes[0].project.system.elements[0].length_mm == 110
    assert base.nodes[0].project.system.elements[0].length_mm == 100
    assert edited.nodes[1] is base.nodes[1]
    draft["nodes"][1]["inputs"]["power_w"] = 9
    with pytest.raises(ValueError, match="工况"):
        _edited_graph(base, SystemChain.model_validate(draft))
    draft["nodes"].pop()
    with pytest.raises(ValueError, match="阶段"):
        _edited_graph(base, SystemChain.model_validate(draft))


def test_preview_omits_scratch_identifiers_but_retains_measured_values_and_failures():
    result = {"nodes": [
        {"uid": "a", "revision_id": 2, "outputs": {
            "v1/layout": {"port": {"condition_values": {MODEL_REVISION: "#2"}}}}},
        {"uid": "b", "study_run_id": 3, "connections": {"layout": {"revision_id": 2}},
         "outputs": {"power": {"port": {"condition_values": {"wavelength": 1064}}, "value": 9}}},
        {"uid": "c", "status": "blocked", "blocked_by": [{"node": "b", "port": "waveform"}]},
    ], "status": "partial"}
    response = _preview_response(8, result, {})
    assert response["base_id"] == 8 and response["preview"]
    assert response["receiver_intensities"] == {}
    first, second, blocked = response["nodes"]
    assert "revision_id" not in first and "connections" not in second and "study_run_id" not in second
    assert first["outputs"]["v1/layout"]["port"]["condition_values"] == {}
    assert second["outputs"]["power"] == {"port": {"condition_values": {"wavelength": 1064}}, "value": 9}
    assert blocked["status"] == "blocked" and blocked["blocked_by"][0]["port"] == "waveform"


def test_live_folded_chain_matches_normal_run_without_saving(client, db):
    cid = client.post("/api/cases", json={"title": "Transient preview"}).json()["id"]
    root = f"/api/cases/{cid}/chains"
    base = client.post(root, json={"graph": chain_examples()["folded_cw"]}).json()
    payload = {"base_id": base["id"], "graph": deepcopy(base["graph"])}
    path = payload["graph"]["nodes"][0]["project"]["system"]["elements"]
    next(item for item in path if item["uid"] == "a")["length_mm"] += 1
    next(item for item in path if item["uid"] == "b")["length_mm"] -= 1
    assert client.post(root + "/preview", json=payload).status_code == 422
    original = client.post(f"{root}/{base['id']}/run").json()
    other = client.post("/api/cases", json={"title": "Other"}).json()["id"]
    assert client.post(f"/api/cases/{other}/chains/preview", json=payload).status_code == 404
    count = db.query(GeneratedContent).count()
    response = client.post(root + "/preview", json=payload)
    assert response.status_code == 200, response.text
    live = response.json()
    assert db.query(GeneratedContent).count() == count
    assert client.get(f"{root}/{base['id']}").json()["last_run"]["id"] == original["id"]
    assert "id" not in live and "chain_id" not in live and "field_record_id" not in live["spatial"]
    assert all("revision_id" not in node and "study_run_id" not in node for node in live["nodes"])
    saved = client.post(root, json={"graph": payload["graph"], "parent_id": base["id"]}).json()
    normal = client.post(f"{root}/{saved['id']}/run").json()
    assert normal["status"] == live["status"] == "completed"
    receiver = normal["spatial"]["receivers"][0]
    assert live["spatial"]["receivers"][0]["field"]["radii_mm"] == pytest.approx(receiver["field"]["radii_mm"])
    raster = live["receiver_intensities"][receiver["uid"]]["intensity"]
    dx = raster["edges_mm"][1] - raster["edges_mm"][0]
    assert sum(sum(row) for row in raster["density_w_per_mm2"]) * dx**2 == pytest.approx(
        receiver["field"]["power_w"], rel=1e-6)
