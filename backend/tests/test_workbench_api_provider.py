"""Public task flow with a local Responses double, real tools and an isolated DB."""
import json
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import sessionmaker

from app.config import get_settings
from app.workbench import service


@pytest.fixture
def runs(client, db, monkeypatch):
    import openai

    requests = []

    def respond(**kwargs):
        requests.append(kwargs)
        assert kwargs["model"] == "test-model" and kwargs["tool_choice"] == "required"
        assert kwargs["parallel_tool_calls"] is False
        receipts = [json.loads(m["output"]) for m in kwargs["input"] if m.get("type") == "function_call_output"]
        name, args = decide({t["name"] for t in kwargs["tools"]}, receipts)
        data = {"type": "function_call", "name": name, "arguments": json.dumps(args),
                "call_id": f"call-{len(requests)}"}
        item = SimpleNamespace(**data, model_dump=lambda **kw: data)
        return SimpleNamespace(status="completed", output=[item], usage=None)

    def run(choose):
        nonlocal decide
        decide = choose
        response = client.post(root, json={"message": "计算稳定腔"})
        assert response.status_code == 202, response.text
        return client.get(f"{root}/{response.json()['task_id']}").json()

    decide = None
    fake = SimpleNamespace(responses=SimpleNamespace(create=respond))
    monkeypatch.setattr(openai, "OpenAI", lambda **kw: fake)
    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    client.put("/api/settings/agent", json={
        "provider": "openai", "model": "test-model", "api_key": "synthetic-only",
    }).raise_for_status()
    case = client.post("/api/cases", json={"title": "API 工具验收"}).json()
    root = f"/api/cases/{case['id']}/workbench/runs"
    return run, requests


def test_public_run_uses_real_calculation_and_evidence(runs):
    run, requests = runs

    def choose(offered, outputs):
        if not outputs:
            assert "analyze_optical_system" not in offered
            return "search_capabilities", {"query": "近轴 腔模", "kind": "study"}
        if len(outputs) == 1:
            assert "analyze_optical_system" in offered
            return "analyze_optical_system", {"mode": "standing_wave", "wavelength_nm": 1064, "elements": [
                {"name": "M1", "kind": "mirror"}, {"name": "air", "kind": "space", "length_mm": 50},
                {"name": "M2", "kind": "mirror", "radius_mm": 100}]}
        assert outputs[-1]["result"]["stable_both_planes"] is True
        return "finish", {"status": "completed", "summary": "已读取真实稳定腔计算。",
                          "evidence_tool_call_ids": [outputs[-1]["tool_call_id"]]}

    result = run(choose)
    assert result["status"] == "completed", result
    optical = next(t for t in result["tools"] if t["name"] == "analyze_optical_system")
    assert optical["output"]["planes"]["tangential"]["input"]["radius_mm"] == pytest.approx(0.130131, rel=1e-5)
    assert result["result"]["evidence_tool_call_ids"] == [optical["id"]]
    assert result["agent_profile"]["provider"] == "openai" and len(requests) == 3


def test_interrupted_run_preserves_completed_read_without_provider_body(runs):
    run, requests = runs

    def choose(_offered, outputs):
        if not outputs:
            return "read_optical_project", {}
        error = RuntimeError("private-sample-file")
        error.status_code = 401
        raise error

    result = run(choose)
    assert result["status"] == "failed" and result["result_origin"] == "system_receipt"
    read = next(call for call in result["tools"] if call["name"] == "read_optical_project")
    assert read["status"] == "completed" and len(requests) == 2
    assert "认证失败" in result["result"]["summary"]
    assert "private-sample-file" not in json.dumps(result, ensure_ascii=False)


def test_retired_profile_requires_configuration_and_never_calls_saved_api(runs):
    from pathlib import Path
    from app.agent_settings import read_overrides, write_overrides

    run, requests = runs
    settings = get_settings()
    assert Path(settings.agent_settings_file).exists()
    write_overrides(settings, {**read_overrides(settings), "ai_provider": "codex_exec"})
    get_settings.cache_clear()
    result = run(lambda *_: pytest.fail("No API call should be made"))
    assert not requests and result["result_origin"] == "system_receipt"
    receipt = result["result"]["failure_handoff"]
    assert receipt["category"] == "configuration"
    assert receipt["next_steps"][0]["kind"] == "review_settings"
