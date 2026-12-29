"""Harness policy only. Scripted reviewers and synthetic scores are not scientific acceptance."""
import asyncio
import json

import pytest

from app.providers.codex_exec import _failure
from app.workbench.chain_builder import OSC, compile_laser_chain
from app.workbench.continuation import bound_design_history, context_result
from app.workbench.design_harness import CompareDesigns, DesignSession, ReviewDesign, _physical
from app.workbench.service import validate_finish
from app.workbench.tools import compact


def record(session, key, length, width, status="completed"):
    session.runs[key] = {"chain_id": 100 + key, "id": 200 + key, "status": status,
                         "metrics": {"spot": {"value": width, "unit": "mm", "quantity": "width"}}}
    session.graphs[key] = _physical({"nodes": [{"uid": f"node{key}", "label": str(key), "kind": "layout",
        "position": {"x": key}, "project": {"assumptions": [str(key)], "system": {
            "elements": [{"uid": f"glass{key}", "kind": "space", "length_mm": length, "name": str(key)}]}}}]})


def test_compare_real_changes_only_and_expire_on_save():
    session = DesignSession("整机优化，独立复核")
    assert session.outstanding([])
    args = CompareDesigns(metric="spot", direction="min", threshold=.032)
    record(session, 1, 16, .05)
    record(session, 2, 16, .01)
    record(session, 3, 14, .02, status="partial")
    with pytest.raises(ValueError):
        session._compare(args, 4)
    record(session, 5, 19, .04)
    session.runs[5]["metrics"]["spot"]["unit"] = "m"
    with pytest.raises(ValueError):
        session._compare(args, 6)
    session.runs[5]["metrics"]["spot"]["unit"] = "mm"
    comparison = session._compare(args, 7)
    assert comparison["best_call_id"] == 5 and comparison["target_met"] is False
    assert [r["eligible"] for r in comparison["rows"]] == [True, False, False, True]
    assert session.outstanding([1, 5, 7])
    session.review = {"verdict": "accepted"}
    session.observe("save_system_chain", {"id": 106}, 9, None, None)
    assert session.comparison is None and session.review is None


def test_fixed_inputs_rank_only_variants_with_the_same_actual_operating_point():
    session = DesignSession("keep operating point fixed")
    for key, width, drive in [(1, .5, 1), (2, .1, 2), (3, .2, None), (4, .4, 1)]:
        record(session, key, key + 1, width)
        if drive is not None:
            session.graphs[key]["nodes"].append({"uid": "driver", "inputs": {"drive": drive}})
    fixed = ["nodes", "driver", "inputs", "drive"]
    options = CompareDesigns(metric="spot", direction="min", fixed_paths=[fixed])
    comparison = session._compare(options, 5)
    assert comparison["best_call_id"] == 4
    assert comparison["fixed_inputs"] == [{"path": fixed, "value": 1}]
    assert [row["violations"][0]["actual"] for row in comparison["rows"][1:3]] == [2, None]
    with pytest.raises(ValueError, match="resolve"):
        session._compare(CompareDesigns(metric="spot", direction="min", fixed_paths=[
            ["nodes", -1, "inputs", "drive"]]), 6)


def test_parameter_edits_keep_the_original_for_replay():
    session = DesignSession("edit")
    session.sources[8] = {"stages": [{"elements": [{"focal_mm": 40}]}]}
    edit = {"path": ["stages", 0, "elements", 0, "focal_mm"], "value": -75}
    edited = session.expand({"parent_id": 8, "edits": [edit]})
    assert edited["graph"]["stages"][0]["elements"][0]["focal_mm"] == -75
    assert session.sources[8]["stages"][0]["elements"][0]["focal_mm"] == 40
    with pytest.raises(ValueError):
        session.expand({"parent_id": 900, "edits": [edit]})
    with pytest.raises(ValueError):
        session.expand({"parent_id": 8, "edits": [{"path": ["stages", -1], "value": None}]})


class Reviewer:
    def __init__(self, broken=False):
        self.prompts = []
        self.broken = broken

    async def agent_turn(self, instructions, messages, tools):
        assert [tool["name"] for tool in tools] == ["submit_review"]
        assert len(messages) == 1
        payload = json.loads(messages[0]["content"])
        self.prompts.append(payload)
        assert "designer_private" not in str(payload)
        assert payload["run"]["id"] == 201
        if self.broken and "Check each user requirement" in instructions:
            return {"calls": [{"name": "save_system_chain", "arguments": "{}"}]}
        report = {"verdict": "accepted", "issues": [], "summary": "Reviewed."}
        return {"calls": [{"name": "submit_review", "arguments": json.dumps(report)}], "_usage": {"input_tokens": 33}}


@pytest.mark.parametrize("broken", [False, True])
def test_isolate_reviews_select_earlier_winner_and_fail_closed(broken, monkeypatch):
    session = DesignSession("整机优化并独立复核")
    session.plan = {"objective": "designer_private"}
    record(session, 1, 40, .02)
    record(session, 2, 60, .03)
    session._compare(CompareDesigns(metric="spot", direction="min"), 3)
    def saved(db, case_id, chain_id, run_id):
        assert (case_id, chain_id, run_id) == (17, 101, 201)
        return session.runs[1]

    monkeypatch.setattr("app.workbench.design_harness.read_run", saved)
    monkeypatch.setattr("app.workbench.design_harness.chain_snapshot", dict)
    provider = Reviewer(broken)
    usage = {"input_tokens": 0, "output_tokens": 0}
    for invalid in (2, 201, 999):
        with pytest.raises(ValueError):
            asyncio.run(session.execute("review_design", ReviewDesign(run_call_id=invalid), 4, provider, usage))
    review = asyncio.run(session.execute("review_design", ReviewDesign(run_call_id=1), 4, provider, usage, case_id=17))
    assert len(provider.prompts) == 2 and provider.prompts[0] == provider.prompts[1]
    assert provider.prompts[0]["comparison"]["rows"][1]["changes"]
    assert provider.prompts[0]["design_proofs"] == review["design_proofs"]
    assert review["verdict"] == ("limited" if broken else "accepted")
    assert bool(session.outstanding([1, 2, 3, 4])) is broken
    assert session.outstanding([3, 4])
    assert usage["input_tokens"] == (33 if broken else 66)
    if not broken:
        session._compare(CompareDesigns(metric="spot", direction="min"), 5)
        assert session.review == review
        with pytest.raises(ValueError, match="already performed"):
            asyncio.run(session.execute("review_design", ReviewDesign(run_call_id=1), 6, provider, usage))
        result = validate_finish({"status": "completed", "summary": "verified", "evidence_tool_call_ids": [1, 3, 4]},
                                 {i: "completed" for i in [1, 2, 3, 4]}, reviewed_call_id=1,
                                 tools={1:"run_system_chain", 2:"run_system_chain", 3:"compare_designs", 4:"review_design"})
        assert result.status == "completed"


def test_retry_requires_uncompleted_transport_and_no_auth_or_quota_failure():
    def retry(text, completed=False):
        return _failure(text, 1, completed=completed, reported_error=True).retryable
    assert retry("stream disconnected") and retry("unknown interruption")
    assert not retry("stream disconnected", True)
    assert not retry("quota exceeded") and not retry("unauthorized")


def test_standalone_source_does_not_create_a_laser_cavity():
    graph = compile_laser_chain({"wavelength_nm": 980.25, "stages": [
        {"type": OSC, "operation": "injected", "input_radius_mm": .72, "inputs": {"power_w": 3.2}}]})
    graph = graph.model_dump(mode="json")
    system = graph["nodes"][0]["project"]["system"]
    assert system["mode"] == "single_pass" and system["wavelength_nm"] == 980.25
    assert [el["kind"] for el in system["elements"]] == ["space"]
    assert graph["nodes"][1]["inputs"]["power_w"] == 3.2


def test_large_history_keeps_original_ids_metrics_and_latest_result():
    records = [{"role":"tool", "call_id":f"call_{i}", "content":json.dumps({"tool_call_id":i,
        "result":{"chain_id":i, "status":"completed", "id":i+10, "details":"abc"*21000,
                  "metrics":{"energy":{"value":1e-5, "unit":"J"}}}})} for i in (1,2)]
    latest = records[1].copy()
    bound_design_history(records)
    assert records[1] == latest and records[0]["call_id"] == "call_1"
    previous = json.loads(records[0]["content"])["result"]
    assert previous["read_full"] == {"tool_call_id":1} and previous["id"] == 11
    assert previous["metrics"]["energy"] == 1e-5 and "details" not in previous


def test_full_inspection_reread_does_not_replay_schema_or_modify_receipt():
    source = {"name":"inspect_tool", "source_tool_call_id":5, "output":{
        "name":"save_system_chain", "parameters":{"type":"object"}, "description":"A graph"}}
    result = context_result("read_tool_result", source, 7, compact)
    assert "parameters" not in result["output"] and result["schema_path"] == ["parameters"]
    assert source["output"]["parameters"]["type"] == "object"
    targeted = {**source, "output": source["output"]["parameters"]}
    assert context_result("read_tool_result", targeted, 8, compact)["output"] == {"type":"object"}
