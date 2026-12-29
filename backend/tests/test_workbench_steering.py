"""Exercise the actual HTTP route, persisted messages, and dispatch gate without a subscription."""
import json
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import sessionmaker

from app.run_ownership import RunLease
from app.providers.codex_exec import CodexExecProvider
from app.providers.tool_calling import anthropic_turn, compatible_turn, openai_turn
from app.workbench import run_progress, service
from app.workbench.design_harness import DesignSession


def test_partial_study_step_names_the_affected_output_in_compact_history():
    output = {"status": "partial",
              "study_record": {"output_ports": {"efficiency": {"label": "Efficiency"}}},
              "output_assessments": {"radius": {"state": "available"},
                                     "efficiency": {"state": "needs_input", "message": "Supply input power."}}}
    assert service._step_summary(output) == "Efficiency · Supply input power."
    assert service._step_summary({**output, "summary": "Specific result"}) == "Specific result"
    assert service._step_summary({"status": "partial"}) == "partial"


def decision(key, tool="finish", **args):
    return {"items": [{"name": tool}], "calls": [{"id": key, "name": tool, "arguments": json.dumps(args or {
        "status": "completed", "summary": "已按补充要求解释。", "explanation_only": True})}]}


@pytest.fixture
def pending(client, db, monkeypatch):
    queued = []
    original = RunLease.execute

    async def hold(lease, action, task_id):
        queued.append((lease, action, task_id))

    monkeypatch.setattr(RunLease, "execute", hold)
    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind()))
    cid = client.post("/api/cases", json={"title": "Steering"}).json()["id"]
    root = f"/api/cases/{cid}/workbench"
    result = client.post(root + "/runs", json={"message": "解释现有光路", "tool_access": "inspect"})
    assert result.status_code == 202, result.text
    lease, action, tid = queued[0]
    url = root + f"/runs/{tid}"

    async def run(choose):
        class Model:
            async def agent_turn(self, instructions, messages, tools):
                return choose(messages)
        monkeypatch.setattr(service, "get_ai_provider", Model)
        await original(lease, action, tid)
        db.expire_all()
        return client.get(root).json()

    try:
        yield url, run, run_progress.current(tid)
    finally:
        run_progress.finish(tid)
        service.ACTIVE_RUNS.discard(tid)
        lease.close(remove=True)


@pytest.mark.asyncio
async def test_update_preempts_decision_and_late_retry_is_idempotent(client, pending):
    url, run, _ = pending
    post = url + "/steer"
    first = {"client_id": "a", "message": "用中文回答"}
    second = {"client_id": "b", "message": "只讨论输入光源"}
    response = client.post(post, json=first)
    assert response.status_code == 200, response.text
    assert response.json()["metadata"]["steering"] == "queued"
    assert client.post(post, json=first).json() == response.json()
    assert client.post(post, json={**first, "message": "another"}).status_code == 409
    turns = []

    def choose(messages):
        turns.append(json.loads(json.dumps(messages)))
        if len(turns) == 1:
            turns.append(client.post(post, json=second).json())
            return decision("stale", "save_system_chain")
        return decision("new")

    data = await run(choose)
    assert len(turns) == 3
    assert first["message"] not in turns[0][0]["content"]
    assert json.loads(turns[0][-1]["content"])["user_updates"] == [first["message"]]
    assert json.loads(turns[-1][-1]["content"])["user_updates"] == [second["message"]]
    assert all(m["role"] == "user" for m in turns[-1])
    assert [s["title"] for s in data["runs"][0]["steps"]] == ["finish"]
    assert data["runs"][0]["status"] == "completed"
    assert [m["metadata"].get("steering") for m in data["messages"]] == [None, "delivered", "delivered", None]
    assert client.post(post, json=second).json()["metadata"]["steering"] == "delivered"
    assert client.post(post, json={"client_id": "c", "message": "too late"}).status_code == 409


@pytest.mark.asyncio
async def test_unacknowledged_update_survives_disconnect(client, pending):
    url, run, _ = pending
    def choose(messages):
        raise RuntimeError("disconnected")

    assert client.post(url + "/steer", json={"client_id": "a", "message": "只读"}).status_code == 200
    data = await run(choose)
    assert data["runs"][0]["status"] == "failed"
    assert data["messages"][1]["metadata"]["steering"] == "queued"


@pytest.mark.asyncio
async def test_started_tool_finishes_once_and_update_cannot_grant_permissions(client, pending, monkeypatch):
    url, run, _ = pending
    original = service.execute
    observed, prompts = [], []

    async def running(name, args, **kwargs):
        observed.append(name)
        observed.append(client.post(url + "/steer", json={"client_id": "edit", "message": "请改名保存"}).status_code)
        return await original(name, args, **kwargs)

    def choose(messages):
        prompts.append(json.loads(json.dumps(messages)))
        if len(prompts) == 1:
            return decision("inspect", "inspect_tool", name="save_system_chain")
        if len(prompts) == 2:
            return decision("write", "edit_project_details", changes={"title": "unexpected"}, expected={"title": "Steering"})
        return decision("done")

    monkeypatch.setattr(service, "execute", running)
    data = await run(choose)
    assert observed == ["inspect_tool", 200]
    assert [m["role"] for m in prompts[1]] == ["user", "assistant", "tool", "user"]
    assert data["messages"][1]["metadata"]["step_index"] == 2
    assert data["runs"][0]["tools"][1]["output"]["failure_code"] == "task_scope"
    assert data["runs"][0]["latest_steering_step"] == 2
    light = client.get(url.split("/runs")[0], params={"include_latest_tools": False, "message_limit": 1}).json()
    assert light["runs"][0]["latest_steering_step"] == 2
    assert light["runs"][0]["steps"][1]["step_index"] == 2
    full = client.get(url).json()
    assert full["latest_steering_step"] == 2
    assert full["tools"][1]["step_index"] == 2


@pytest.mark.asyncio
async def test_stop_before_delivery_leaves_message_unread(client, pending):
    url, run, _ = pending
    assert client.post(url + "/steer", json={"client_id": "halt", "message": "重新估计"}).status_code == 200

    def choose(messages):
        client.post(url + "/stop")
        return decision("too-late")

    data = await run(choose)
    assert data["runs"][0]["status"] == "cancelled"
    assert data["messages"][1]["metadata"]["steering"] == "queued"
    assert client.post(url + "/steer", json={"client_id": "late", "message": "late"}).status_code == 409


def test_dispatch_gate_limits_and_identity(client, pending):
    url, _, progress = pending
    post = url + "/steer"
    body = {"client_id": "id", "message": "hello"}
    assert client.post(post, json=body, headers={"X-User-Email": "other"}).status_code == 403
    for invalid in ({"message": " "}, {"message": "x" * 2001}, {"attachment_ids": [1]}, {"tool_access": "execute"}):
        assert client.post(post, json={**body, **invalid}).status_code == 422
    assert progress.claim_decision(0, final=True)
    assert client.post(post, json=body).status_code == 409
    progress.seal(False)
    for i in range(run_progress.MAX_STEERING):
        assert client.post(post, json={**body, "client_id": str(i)}).status_code == 200
    assert not progress.claim_decision(0, final=True)
    assert client.post(post, json=body).status_code == 409


def test_new_request_expires_prior_review_but_preserves_solver_evidence():
    session = DesignSession("独立复核整机")
    session.runs[1] = {"id": 8}
    session.review_count = 1
    session.plan = session.comparison = session.review = {"old": True}
    session.steer("固定输入功率")
    assert session.plan is session.comparison is session.review is None
    assert "固定输入功率" in session.goal
    assert session.review_count == 1 and session.runs[1]["id"] == 8
    assert "review_design" in session.outstanding([])
    session.steer("无需独立复核，优化输出")
    assert session.optimize and not session.require_review
    session.steer("skip optimization")
    assert not session.optimize and session.system_requested


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["codex", "responses", "anthropic", "compatible"])
async def test_adapter_keeps_update_after_tool_result(transport):
    captured = []
    messages = [{"role": "user", "content": "original"}, {"role": "assistant", "items": []},
                {"role": "tool", "call_id": "t", "content": "solver_receipt"},
                {"role": "user", "content": json.dumps({"user_updates": ["changed_goal"]})}]

    async def complete(prompt, **kwargs):
        captured.append(prompt)
        return {"calls": [{"name": "finish", "arguments": "{}"}], "_usage": {}}

    def create(**kwargs):
        captured.append(json.dumps(kwargs.get("input") or kwargs.get("messages")))
        message = SimpleNamespace(tool_calls=[], model_dump=lambda **kw: {})
        usage = SimpleNamespace(input_tokens=1, output_tokens=1, model_dump=lambda: {})
        return SimpleNamespace(choices=[SimpleNamespace(finish_reason="stop", message=message)], usage=usage,
                               output=[], content=[], status="completed", stop_reason="end_turn")

    endpoint = SimpleNamespace(create=create)
    api = SimpleNamespace(responses=endpoint, messages=endpoint, chat=SimpleNamespace(completions=endpoint))
    provider = SimpleNamespace(client=api, model="test", _complete=complete)
    adapter = {"codex": CodexExecProvider.agent_turn, "responses": openai_turn,
               "anthropic": anthropic_turn, "compatible": compatible_turn}[transport]
    await adapter(provider, "system", messages, [{"name": "finish", "description": "finish", "parameters": {}}])
    assert captured[0].index("solver_receipt") < captured[0].index("changed_goal")
