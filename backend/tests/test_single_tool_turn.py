"""Use the real task queue, HTTP request, service dispatch and SQL records. No provider account."""
import json

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import AgentToolCall
from app.workbench import service


def plan(title):
    return {"graph": {"title": title, "nodes": [
        {"uid": "g", "kind": "study", "label": "g", "method": "lookup_laser_medium",
         "inputs": {"material": "Nd:YAG"}}], "edges": []}}


@pytest.mark.parametrize("size", [1, 2])
def test_provider_response_has_one_operation(client, db, monkeypatch, size):
    names = ["save_system_chain"] * size
    expected = 1 if size == 1 else 0

    class Provider:
        count = 0

        async def agent_turn(self, instructions, messages, tools):
            self.count += 1
            if self.count == 1:
                return {"items": [], "calls": [{"id": str(i), "name": n,
                        "arguments": json.dumps(plan(f"Revision {i}"))} for i, n in enumerate(names)]}
            return {"items": [], "calls": []}

    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    provider = Provider()
    monkeypatch.setattr(service, "get_ai_provider", lambda: provider)
    cid = client.post("/api/cases", json={"title": "Dispatch scope"}).json()["id"]
    root = f"/api/cases/{cid}"
    payload = {"message": "Save this revision once."}
    submitted = client.post(root + "/workbench/runs", json=payload)
    assert submitted.status_code == 202, submitted.text
    tid = submitted.json()["task_id"]
    assert len(client.get(root + "/chains").json()["items"]) == expected
    calls = db.query(AgentToolCall).filter_by(task_id=tid, tool_name="save_system_chain").all()
    assert sum(c.status == "completed" for c in calls) == expected
    if not expected:
        assert client.get(root + f"/workbench/runs/{tid}").json()["status"] != "completed"
    if size > 1:
        assert not calls
