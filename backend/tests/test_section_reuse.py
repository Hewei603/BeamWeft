"""An incremental field must match the independent full solve, including phase."""
from copy import deepcopy
import math
import time

import pytest

from app.models import GeneratedContent
from app.workbench import section_cache
from app.workbench.chain_builder import chain_examples
from app.workbench.chain_graph import SPATIAL_FIELDS


def run(client, url, payload=None):
    reply = client.post(url, json=payload or {})
    assert reply.status_code in {200, 201}, reply.text[:500]
    return reply.json()


def path(uid, length=15):
    return {"uid": uid, "label": uid, "kind": "layout", "project": {
        "title": uid, "system": {"mode": "single_pass", "wavelength_nm": 780,
                                 "input_radius_mm": .25, "elements": [
            {"kind": "space", "name": "Drift", "length_mm": length, "uid": "drift"},
        ]}, "observation_planes": [
            {"uid": "entry", "name": "in", "position_reference": "fixed_z", "z_mm": 0},
            {"uid": "exit", "name": "out", "target_uid": "drift", "depth_mm": length},
        ]}}


def register(left, right):
    return {"from": {"node": left, "plane_uid": "exit"},
            "to": {"node": right, "plane_uid": "entry"}, "basis": "Common axis"}


def setup(client):
    cid = run(client, "/api/cases", {"title": "Independent propagation"})["id"]
    return f"/api/cases/{cid}/chains"


def change_length(node, length):
    node["project"]["system"]["elements"][-1]["length_mm"] = length
    plane = node["project"]["observation_planes"][-1]
    plane["z_mm" if plane["position_reference"] == "fixed_z" else "depth_mm"] = length


def assert_equal_fields(db, a, b):
    a, b = deepcopy(a["spatial"]), deepcopy(b["spatial"])
    fields = [db.query(GeneratedContent).filter_by(id=r.pop("field_record_id"), content_type=SPATIAL_FIELDS)
              .one().content["fields"] for r in (a, b)]
    assert fields[0] and fields[0] == fields[1]
    assert a == b
    assert a["grid_convergence"]["passed"]


def timed(label, client, url, payload=None):
    begin = time.perf_counter()
    response = run(client, url, payload)
    print(label, f"{time.perf_counter() - begin:.3f}s", response.get("section_grids"))
    return response


def test_spatial_reuse_preserves_independent_branches_and_phase(client, db, monkeypatch):
    monkeypatch.setattr(section_cache, "_store", section_cache._Store())
    base = setup(client)
    graph = {"title": "Two detectors", "nodes": [path(x) for x in ("source", "middle", "left", "right")],
             "physical_links": [register("source", "middle"), register("middle", "left"),
                                register("middle", "right")]}
    initial = run(client, base, {"graph": graph})
    original = timed("branch initial", client, f"{base}/{initial['id']}/run")
    assert original["status"] == "completed", original["spatial"]["issues"]
    assert all(not x["reused"] for x in original["section_grids"].values())
    # A terminal edit cannot change the sibling path. Check preview against
    # both the saved child and a solve that bypasses *all* reuse.
    edited = deepcopy(initial["graph"])
    change_length(edited["nodes"][2], 51)
    before = db.query(GeneratedContent).count()
    preview = timed("branch live", client, base + "/preview", {"base_id": initial["id"], "graph": edited})
    assert db.query(GeneratedContent).count() == before
    for uid, grids in preview["section_grids"].items():
        assert grids["computed" if uid == "left" else "reused"] >= 2
        assert grids["reused" if uid == "left" else "computed"] == 0
    child = run(client, base, {"graph": edited, "parent_id": initial["id"]})
    url = f"{base}/{child['id']}/run"
    incremental = timed("branch save", client, url)
    assert all(row["computed"] == 0 for row in incremental["section_grids"].values())
    assert incremental["spatial"]["receivers"] == preview["spatial"]["receivers"]
    checks = timed("branch full", client, url + "?recompute=true")
    assert checks["solve_mode"] == "full" and checks["id"] != incremental["id"]
    assert all(row["reused"] == 0 for row in checks["section_grids"].values())
    assert_equal_fields(db, checks, incremental)
    next_run = run(client, url)
    assert next_run["id"] > checks["id"]
    assert next_run["solve_mode"] == "incremental"
    assert all(row["execution"] == "reused" for row in next_run["nodes"])
    assert next_run["id"] == run(client, url)["id"]
    # Paraxial Gaussian width at 15 + 15 + 51 mm, independent of FFT.
    radius = .25 * math.hypot(1, 81 * .00078 / (math.pi * .25**2))
    first = next(row for row in checks["spatial"]["receivers"] if row["node_uid"] == "left")
    assert first["field"]["radii_mm"]["tangential"] == pytest.approx(radius, rel=2e-5)
    # Physical registration edits invalidate the edited interface and every
    # transfer that uses it even if the geometry has not moved.
    edited["physical_links"][0]["basis"] = "Recalibrated axis"
    next_id = run(client, base, {"graph": edited, "parent_id": child["id"]})["id"]
    changed = run(client, f"{base}/{next_id}/run")
    assert changed["section_grids"]["source"]["computed"] == 0
    assert all(not changed["section_grids"][uid]["reused"] for uid in ("middle", "left", "right"))
    # Equal UIDs, inputs, solver and case type in another case are not evidence there.
    other = setup(client)
    second = run(client, other, {"graph": edited})
    independent = run(client, f"{other}/{second['id']}/run")
    assert all(not item["reused"] for item in independent["section_grids"].values())


def test_coupled_hot_cavity_checks_through_detector_motion(client, db, monkeypatch):
    monkeypatch.setattr(section_cache, "_store", section_cache._Store())
    base = setup(client)
    original = run(client, base, {"graph": chain_examples()["folded_cw"]})
    first = timed("thermal initial", client, f"{base}/{original['id']}/run")
    graph = original["graph"]
    change_length(next(n for n in graph["nodes"] if n["uid"] == "stage02"), 21)
    child = run(client, base, {"graph": graph, "parent_id": original["id"]})
    url = f"{base}/{child['id']}/run"
    moved = timed("thermal detector edit", client, url)
    assert first["status"] == moved["status"] == "completed"
    assert moved["section_grids"]["stage01"]["computed"] == 0
    assert moved["section_grids"]["stage02"]["reused"] == 0
    assert all(n["execution"] == "reused" for n in moved["nodes"] if n["uid"].startswith("stage01"))
    check = timed("thermal full", client, url + "?recompute=true")
    assert all(n["execution"] == "computed" for n in check["nodes"])
    assert_equal_fields(db, moved, check)
    preview = deepcopy(graph)
    change_length(next(n for n in preview["nodes"] if n["uid"] == "stage02"), 23)
    live = timed("thermal live after check", client, base + "/preview", {"base_id": child["id"], "graph": preview})
    assert live["section_grids"]["stage01"]["computed"] == 0
    assert live["section_grids"]["stage02"]["reused"] == 0
    assert all(n["execution"] == "reused" for n in live["nodes"] if n["uid"].startswith("stage01"))
    assert live["spatial"]["receivers"][0]["field"]["plane"]["z_mm"] == 23
    # A thermal input edit changes the entire resonator unit, even with
    # unchanged mirror geometry and an unchanged detector.
    pump = next(n for n in graph["nodes"] if n["uid"] == "stage01-thermal")
    pump["inputs"]["conditions"]["pump_powers_w"] = [31.]
    hot = run(client, base, {"graph": graph, "parent_id": child["id"]})
    updated = run(client, f"{base}/{hot['id']}/run")
    assert updated["status"] == "completed"
    assert all(not item["reused"] for item in updated["section_grids"].values())


def test_store_is_bounded_and_eviction_respects_recent_use():
    memory = section_cache._Store(capacity=5)
    memory.put("a", 1, 2)
    memory.put("b", 2, 3)
    assert memory.get("a") == 1
    memory.put("c", 3, 2)
    memory.put("d", 4, 6)
    assert memory.size == 4 and set(memory.entries) == {"a", "c"}


def test_cancelled_or_unresolved_grids_never_publish_from_memory(client, db, monkeypatch):
    from app.workbench.chain_graph import SystemChain
    from app.workbench.chain_spatial import run_spatial_snapshot
    monkeypatch.setattr(section_cache, "_store", section_cache._Store())
    stages = [path("seed"), path("screen")]
    graph = SystemChain.model_validate({"title": "grid safeguards", "nodes": stages,
                                        "physical_links": [register("seed", "screen")]})
    def solve(active):
        cache = section_cache.SectionCheckpoints(db.get_bind(), 1)
        result, fields = run_spatial_snapshot(graph, ["seed", "screen"], {}, lambda: active, checkpoints=cache)
        return result, fields, cache.report()

    first, fields, _ = solve(True)
    assert first["status"] == "completed" and fields
    # The returned object is not the stored checkpoint.
    first["segments"][0]["samples"][0]["system_z_mm"] = -999
    first["receivers"][0]["field"]["power_w"] = 999
    repeated, packed, report = solve(True)
    assert all(row["computed"] == 0 for row in report.values())
    assert repeated["receivers"][0]["field"]["power_w"] == pytest.approx(1, rel=1e-5)
    assert repeated["segments"][0]["samples"][0]["system_z_mm"] == 0 and fields == packed
    stopped, packed, _ = solve(False)
    assert stopped["status"] == "blocked" and not packed and not stopped["receivers"]
    graph.nodes[0].project.system.input_radius_mm = 4.
    blocked, packed, _ = solve(True)
    assert blocked["status"] != "completed" and not packed and not blocked["receivers"]
