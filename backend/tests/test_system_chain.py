import copy

import pytest


def layout(distance=105):
    return {"uid": "bench", "kind": "layout", "label": "Reference path", "project": {
        "title": "Reference path", "system": {"mode": "single_pass", "wavelength_nm": 1064,
            "input_radius_mm": 0.3, "elements": [
                {"uid": "air", "kind": "space", "name": "Free space", "length_mm": distance},
            ]},
        "observation_planes": [{"uid": "end", "name": "Exit", "target_uid": "air", "depth_mm": distance}],
    }}


def graph(distance=105):
    return {"title": "Connected bench", "nodes": [
        {"uid": "field", "kind": "study", "label": "Detector field", "section": "bench",
         "method": "propagate_coherent_field", "inputs": {"samples": 128, "plane_uid": "end"}},
        layout(distance),
    ], "edges": [{"from_node": "bench", "from_port": "v1/layout", "to_node": "field",
                   "to_input": "layout", "registration": "Same center axis and receiver plane"}]}


def case_url(client):
    case_id = client.post("/api/cases", json={"title": "System chain"}).json()["id"]
    return f"/api/cases/{case_id}/chains"


def post(client, path, data):
    result = client.post(path, json=data)
    assert result.status_code == 200, result.text
    return result.json()


def test_chain_stores_physical_sections_and_replays_with_the_edited_path(client):
    base = case_url(client)
    assert "v1/layout" in post(client, f"{base}/layout-ports", layout()["project"])["outputs"]
    first = post(client, base, {"graph": graph()})
    assert first["graph"]["nodes"][0]["version"] == "2"
    assert post(client, base, {"graph": graph()})["id"] == first["id"]
    a = post(client, f"{base}/{first['id']}/run", {})
    assert a["status"] == "completed", a
    optical, field = a["nodes"]
    assert field["connections"]["layout"]["revision_id"] == optical["revision_id"]
    record = client.get(f"{base.removesuffix('/chains')}/studies/runs/{field['study_run_id']}").json()
    assert record["output"]["z_mm"] == pytest.approx(105)
    b = post(client, f"{base}/{first['id']}/run", {})
    assert b["id"] == a["id"] and b["nodes"][1]["execution"] == "reused"
    second = post(client, base, {"graph": graph(210), "parent_id": first["id"]})
    revised = post(client, f"{base}/{second['id']}/run", {})
    assert revised["nodes"][0]["revision_id"] != optical["revision_id"]
    assert revised["nodes"][1]["study_run_id"] != field["study_run_id"]
    changed = client.get(f"{base.removesuffix('/chains')}/studies/runs/{revised['nodes'][1]['study_run_id']}").json()
    assert changed["output"]["z_mm"] == pytest.approx(210)
    assert client.get(f"{base}/{first['id']}/runs/{a['id']}").json()["nodes"][1]["study_run_id"] == field["study_run_id"]
    other = case_url(client)
    assert client.get(f"{other}/{first['id']}").status_code == 404


def test_chain_rejects_ambiguous_or_cyclic_connections(client):
    base = case_url(client)
    duplicate = graph()
    duplicate["edges"] *= 2
    assert client.post(base, json={"graph": duplicate}).status_code == 422
    cyclic = graph()
    new_study = copy.deepcopy(cyclic["nodes"][0])
    new_study["uid"] = "next"
    cyclic["nodes"].append(new_study)
    cyclic["edges"] = [
        {"from_node": "field", "from_port": "output_field", "to_node": "next", "to_input": "input_field"},
        {"from_node": "next", "from_port": "output_field", "to_node": "field", "to_input": "input_field"},
    ]
    assert client.post(base, json={"graph": cyclic}).status_code == 422


def test_unpublished_source_blocks_only_its_dependents(client):
    base = case_url(client)
    invalid = graph()
    invalid["edges"][0]["from_port"] = "v1/missing"
    valid = {**invalid["nodes"][0], "uid": "valid"}
    invalid["nodes"].append(valid)
    invalid["edges"].append({**graph()["edges"][0], "to_node": "valid"})
    stored = post(client, base, {"graph": invalid})
    receipt = post(client, f"{base}/{stored['id']}/run", {})
    assert receipt["status"] == "partial"
    by_uid = {entry["uid"]: entry for entry in receipt["nodes"]}
    assert by_uid["field"]["status"] == "blocked"
    assert by_uid["field"]["blocked_by"] == [{"node": "bench", "port": "v1/missing", "input": "layout"}]
    assert by_uid["valid"]["study_run_id"] > 0


def test_physical_links_keep_actual_plane_and_wavelength_separate_from_study_edges(client):
    base = case_url(client)
    first, second = layout(), layout()
    second["uid"] = "receiver"
    chain = {"title": "Registered reference planes", "nodes": [first, second], "physical_links": [{
        "from": {"node": "bench", "plane_uid": "end"},
        "to": {"node": "receiver", "plane_uid": "end"},
        "basis": "The exit reference is registered to the same beam in the receiver model.",
    }]}
    saved = post(client, base, {"graph": chain})
    assert saved["graph"]["physical_links"][0]["from"]["path_uid"] == "primary"
    assert not saved["graph"]["edges"]
    assert post(client, f"{base}/{saved['id']}/run", {})["status"] == "completed"
    second["project"]["system"]["wavelength_nm"] = 532
    assert client.post(base, json={"graph": chain}).status_code == 422
    second["project"]["system"]["wavelength_nm"] = 1064
    chain["physical_links"][0]["to"]["plane_uid"] = "absent"
    assert client.post(base, json={"graph": chain}).status_code == 422
