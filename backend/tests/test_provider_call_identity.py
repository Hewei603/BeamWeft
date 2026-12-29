"""A provider call identifier must identify just one operation in a workbench run."""
import json

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import AgentToolCall, GeneratedContent
from app.workbench import service


def _save(call_id, title):
    graph = {"title": title, "nodes": [
        {"uid": "M", "kind": "study", "label": "Material", "method": "lookup_laser_medium",
         "inputs": {"material": "Nd:YAG"}}], "edges": []}
    return {"id": call_id, "name": "save_system_chain", "arguments": json.dumps({"graph": graph})}


@pytest.fixture
def dispatch(client, db, monkeypatch):
    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    case_id = client.post("/api/cases", json={"title": "Optical design alternatives"}).json()["id"]
    root = f"/api/cases/{case_id}"

    def run(calls):
        pending = iter(calls)

        class Provider:
            async def agent_turn(self, instructions, messages, tools):
                item = next(pending, None)
                return {"items": [], "calls": [item] if item else []}

        monkeypatch.setattr(service, "get_ai_provider", Provider)
        submitted = client.post(root + "/workbench/runs", json={"message": "Save the requested optical alternatives."})
        assert submitted.status_code == 202, submitted.text
        task_id = submitted.json()["task_id"]
        result = client.get(root + f"/workbench/runs/{task_id}").json()
        assert result["status"] == "failed"  # No final answer, even on a valid save.
        rows = db.query(GeneratedContent).filter_by(case_id=case_id, content_type="system_chain").all()
        reopened = {client.get(root + f"/chains/{r.id}").json()["graph"]["title"] for r in rows}
        assert len(rows) == len(reopened)
        effects = db.query(AgentToolCall).filter_by(task_id=task_id, tool_name="save_system_chain").all()
        assert all(r.status == "completed" for r in effects)
        return reopened, len(effects), result

    return run


@pytest.mark.parametrize("call_id", [None, "", "   ", 17, False, [], {}])
def test_bad_identity_never_dispatches(dispatch, call_id):
    titles, count, _ = dispatch([_save(call_id, "A")])
    assert titles == set()
    assert count == 0


@pytest.mark.parametrize("middle", [False, True])
@pytest.mark.parametrize("second", ["A", "B"])
def test_call_identity_is_single_use(dispatch, middle, second):
    calls = [_save("a", "A")]
    if middle:
        calls.append({"id": "b", "name": "inspect_tool", "arguments": '{"name":"save_system_chain"}'})
    titles, count, receipt = dispatch([*calls, _save("a", second)])
    assert titles == {"A"}
    assert count == 1
    assert "重复" in json.dumps(receipt, ensure_ascii=False)


def test_distinct_calls_and_another_run_are_independent(dispatch):
    assert dispatch([_save("a", "A"), _save("b", "B")])[:2] == ({"A", "B"}, 2)
    assert dispatch([_save("a", "C")])[:2] == ({"A", "B", "C"}, 1)

