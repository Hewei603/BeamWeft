"""Model configuration must reach real provider calls and survive reloads."""
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.agent.settings import PROVIDERS
from app.config import get_settings
from app.providers import get_ai_provider

URL = "/api/settings/agent"


@pytest.fixture(autouse=True)
def isolated_provider_clients(monkeypatch):
    import openai

    calls = []

    class FakeOpenAI:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

        def create(self, **kwargs):
            calls.append({**self.kwargs, **kwargs})
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(
                content='{"title": "Configured provider was called"}',
            ))])

    monkeypatch.setattr(openai, "OpenAI", FakeOpenAI)
    monkeypatch.setattr("app.providers.anthropic.Anthropic", lambda **kwargs: SimpleNamespace(kwargs=kwargs))
    for provider in PROVIDERS:
        monkeypatch.delenv(f"{provider.upper()}_API_KEY", raising=False)
    get_settings.cache_clear()
    return calls


def test_legacy_plaintext_key_storage_migrates_and_survives_reopen(tmp_path):
    import json
    import os
    from types import SimpleNamespace
    from app.agent.settings import read_overrides

    path = tmp_path / ".agent-settings.json"
    settings = SimpleNamespace(agent_settings_file=str(path))
    legacy = {"ai_provider": "openai", "openai_api_key": "synthetic-roundtrip-api-key"}
    path.write_text(json.dumps(legacy), encoding="utf8")
    assert read_overrides(settings) == legacy
    assert read_overrides(settings) == legacy
    if os.name == "nt":
        assert legacy["openai_api_key"] not in path.read_text(encoding="utf8")
        assert json.loads(path.read_text(encoding="utf8"))["openai_api_key"].startswith("dpapi:v1:")
    else:
        assert path.stat().st_mode & 0o777 == 0o600


def test_settings_read_existing_env_without_revealing_key(client, monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "secret-env-value")
    monkeypatch.setenv("OPENAI_MODEL", "my-deployment")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://custom.example/v1")
    get_settings.cache_clear()
    response = client.get(URL)
    assert response.status_code == 200
    assert "secret-env-value" not in response.text
    data = response.json()
    assert data["provider"] == "openai"
    option = next(item for item in data["providers"] if item["id"] == "openai")
    assert option["api_key_configured"] is True
    assert option["model"] == "my-deployment"
    assert option["base_url"] == "https://custom.example/v1"


@pytest.mark.parametrize("provider", [name for name in PROVIDERS if name != "mock"])
def test_save_reaches_factory_and_survives_reload(client, provider):
    response = client.put(URL, json={"provider": provider, "model": "custom-model", "api_key": "secret-saved-value"})
    assert response.status_code == 200, response.text
    assert "secret-saved-value" not in response.text
    assert response.json()["status"]["effective_provider"] == provider
    get_settings.cache_clear()  # fresh settings load, as on backend restart
    instance = get_ai_provider()
    assert instance.api_key == "secret-saved-value"
    assert instance.model == "custom-model"
    assert "secret-saved-value" not in client.get(URL).text


def test_new_config_used_by_next_generation_request(client, isolated_provider_clients):
    response = client.put(URL, json={
        "provider": "openai", "model": "custom-deployment", "api_key": "work-key",
        "base_url": "https://custom.example/v1/",
    })
    assert response.status_code == 200
    cid = client.post("/api/cases", json={"title": "Settings", "goal": "test", "cavity_type": "linear"}).json()["id"]
    result = client.post(f"/api/cases/{cid}/generate-report", json={"use_rag": False})
    assert result.status_code == 200, result.text
    assert result.json()["content"]["title"] == "Configured provider was called"
    call = isolated_provider_clients[-1]
    assert (call["api_key"], call["model"], call["base_url"]) == (
        "work-key", "custom-deployment", "https://custom.example/v1",
    )
    assert client.get("/health").json()["provider"]["is_mock"] is False


def test_switching_providers_and_blank_key_preserve_each_profile(client):
    for provider in ("openai", "deepseek"):
        assert client.put(URL, json={
            "provider": provider, "model": f"{provider}-deployment", "api_key": f"{provider}-key",
        }).status_code == 200
    assert client.put(URL, json={"provider": "mock"}).status_code == 200
    assert client.get("/health").json()["provider"]["is_mock"] is True
    assert client.put(URL, json={"provider": "openai", "model": "updated-model", "api_key": "  "}).status_code == 200
    settings = get_settings()
    assert settings.openai_api_key == "openai-key"
    assert settings.deepseek_api_key == "deepseek-key"
    assert settings.deepseek_model == "deepseek-deployment"
    assert settings.openai_model == "updated-model"
    # A key replacement takes effect immediately too.
    client.put(URL, json={"provider": "openai", "model": "updated-model", "api_key": "replacement-key"})
    assert get_ai_provider().api_key == "replacement-key"


def test_reasoning_settings_preserve_profiles_and_legacy_clients(client):
    def options(data):
        return {p["id"]: p for p in data["providers"] if "reasoning_efforts" in p}

    initial = options(client.get(URL).json())
    assert set(initial) == {"openai"}
    assert initial["openai"]["reasoning_effort"] == "auto"
    assert "none" in initial["openai"]["reasoning_efforts"] and "ultra" not in initial["openai"]["reasoning_efforts"]
    profile = {"provider": "openai", "model": "custom-deployment", "api_key": "test-key", "reasoning_effort": "high"}
    assert client.put(URL, json=profile).status_code == 200
    selected = get_ai_provider()
    assert selected.reasoning_effort == "high"
    assert client.put(URL, json={"provider": "deepseek", "model": "other", "api_key": "other-key"}).status_code == 200
    assert get_ai_provider().reasoning_effort is None and get_ai_provider().compatible_tools
    assert selected.reasoning_effort == "high" and not selected.compatible_tools
    for bad in [{**profile, "reasoning_effort": "ultra"}, {**profile, "provider": "deepseek"}]:
        assert client.put(URL, json=bad).status_code == 422
    assert client.put(URL, json={"provider": "openai", "model": "changed-model"}).status_code == 200
    get_settings.cache_clear()
    assert options(client.get(URL).json())["openai"]["reasoning_effort"] == "high"
    assert client.put(URL, json={**profile, "reasoning_effort": "auto"}).status_code == 200
    assert get_ai_provider().reasoning_effort is None


def test_explicit_openai_effort_is_used_by_chat_generation(client, isolated_provider_clients):
    profile = {"provider": "openai", "model": "custom-deployment", "api_key": "test-key", "reasoning_effort": "none"}
    client.put(URL, json=profile).raise_for_status()
    cid = client.post("/api/cases", json={"title": "Synthetic effort fixture"}).json()["id"]
    client.post(f"/api/cases/{cid}/generate-report", json={"use_rag": False}).raise_for_status()
    assert isolated_provider_clients[-1]["reasoning_effort"] == "none"


@pytest.mark.parametrize("patch", [
    {"model": " "}, {"api_key": ""}, {"api_key": "has spaces"},
    {"base_url": "not-a-url"}, {"base_url": "https://example.test:wrong/v1"},
    {"provider": "unknown"},
])
def test_invalid_update_keeps_previous_configuration(client, patch):
    client.put(URL, json={"provider": "mock"})
    before = Path(get_settings().agent_settings_file).read_bytes()
    payload = {"provider": "openai", "model": "my-model", "api_key": "test-key", **patch}
    response = client.put(URL, json=payload)
    assert response.status_code == 422
    assert get_settings().ai_provider == "mock"
    assert Path(get_settings().agent_settings_file).read_bytes() == before


def test_failed_disk_write_preserves_previous_settings(client, monkeypatch):
    client.put(URL, json={"provider": "openai", "model": "original-model", "api_key": "original-key"})
    path = Path(get_settings().agent_settings_file)
    before = path.read_bytes()

    def fail_replace(*args):
        raise PermissionError("synthetic write failure")

    monkeypatch.setattr("app.agent.settings.os.replace", fail_replace)
    response = client.put(URL, json={"provider": "openai", "model": "new-model", "api_key": "new-key"})
    assert response.status_code == 500
    assert path.read_bytes() == before
    assert get_ai_provider().model == "original-model"
    assert not list(path.parent.glob(".agent-settings-*.tmp"))


def test_settings_endpoint_uses_existing_auth_rules(client, monkeypatch):
    monkeypatch.setenv("REQUIRE_AUTH", "true")
    monkeypatch.setenv("API_KEY", "application-key")
    get_settings.cache_clear()
    assert client.get(URL).status_code == 401
    assert client.put(URL, json={"provider": "mock"}).status_code == 401
    assert client.get(URL, headers={"X-BeamWeft-API-Key": "application-key"}).status_code == 403
    assert client.get(URL, headers={"X-LaserClaw-API-Key": "application-key"}).status_code == 403
    assert client.get(URL, headers={"X-BeamWeft-API-Key": "incorrect", "X-LaserClaw-API-Key": "application-key"}).status_code == 401


def test_only_model_overrides_persist_and_environment_defaults_stay_intact(client, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "env-key")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://existing.example/v1")
    get_settings.cache_clear()
    assert client.put(URL, json={"provider": "openai", "model": "replacement"}).status_code == 200
    settings = get_settings()
    assert settings.openai_api_key == "env-key"
    assert settings.openai_base_url == "https://existing.example/v1"
    stored = json.loads(Path(settings.agent_settings_file).read_text())
    assert stored == {"ai_provider": "openai", "openai_model": "replacement"}


@pytest.mark.parametrize("failure, expected_status, detail", [
    (RuntimeError("API key 无效或无权限"), 502, "API key 无效或无权限"),
    (ValueError("unexpected internal failure"), 500, "Internal server error"),
])
def test_generation_errors_remain_readable_in_browser(client, monkeypatch, failure, expected_status, detail):
    case_id = client.post("/api/cases", json={"title": "Generation error"}).json()["id"]

    class BrokenProvider:
        async def generate_plan(self, case_data):
            raise failure

    def provider():
        if isinstance(failure, ValueError):
            raise failure  # Unexpected initialization failure goes through the global handler.
        return BrokenProvider()

    monkeypatch.setattr("app.api.generation.get_ai_provider", provider)
    response = client.post(f"/api/cases/{case_id}/generate-plan", json={"use_rag": False},
                           headers={"Origin": "http://localhost:5173"})
    assert response.status_code == expected_status
    assert response.json()["detail"] == (f"Failed to generate plan: {detail}" if expected_status == 502 else detail)
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "x-request-id" in response.headers or expected_status == 500


@pytest.mark.parametrize("provider", ["openai", "deepseek", "anthropic"])
def test_unsaved_api_probe_checks_tool_contract_without_changing_settings(client, monkeypatch, provider):
    client.put(URL, json={"provider":"mock"}).raise_for_status()
    path=Path(get_settings().agent_settings_file)
    before=path.read_bytes()
    seen=[]
    async def turn(self, instructions, messages, tools):
        seen.append((self.api_key,self.model,instructions,messages,tools))
        return {"calls":[{"name":"connection_ok","arguments":'{"ok":true}'}]}
    target="app.providers.anthropic.AnthropicProvider" if provider=="anthropic" else "app.providers.openai.OpenAIProvider"
    monkeypatch.setattr(target+".agent_turn",turn)
    response=client.post(URL+"/test",json={"provider":provider,"model":"unsaved-model","api_key":"synthetic-secret"})
    assert response.status_code==200,response.text
    assert seen[0][:2]==("synthetic-secret","unsaved-model")
    assert [x["name"] for x in seen[0][4]]==["connection_ok"]
    assert "synthetic-secret" not in response.text
    assert path.read_bytes()==before and get_settings().ai_provider=="mock"


def test_api_probe_auth_failure_is_sanitized_and_does_not_save(client,monkeypatch):
    import httpx
    import openai
    async def turn(*args):
        raise openai.AuthenticationError("rejected synthetic-secret", response=httpx.Response(401,request=httpx.Request("POST","https://example.invalid")),body={"error":{"message":"synthetic-secret"}})
    monkeypatch.setattr("app.providers.openai.OpenAIProvider.agent_turn",turn)
    response=client.post(URL+"/test",json={"provider":"openai","model":"m","api_key":"synthetic-secret"})
    assert response.status_code==502 and "401" in response.text
    assert "synthetic-secret" not in response.text
    assert not Path(get_settings().agent_settings_file).exists()


@pytest.mark.parametrize("calls", [
    [],
    [{"name": "connection_ok", "arguments": '{"ok":false}'}],
    [{"name": "other", "arguments": '{}'}],
    [{"name": "connection_ok", "arguments": 'invalid synthetic-secret'}],
    [{"name": "connection_ok", "arguments": '{"ok":true}'}] * 2,
])
def test_api_probe_rejects_wrong_tool_protocol(client,monkeypatch,calls):
    async def turn(*args):return {"calls":calls}
    monkeypatch.setattr("app.providers.openai.OpenAIProvider.agent_turn",turn)
    response=client.post(URL+"/test",json={"provider":"openai","model":"m","api_key":"synthetic-secret"})
    assert response.status_code==502 and "工具" in response.text
    assert "synthetic-secret" not in response.text


def test_api_probe_requires_same_configuration_access(client,monkeypatch):
    monkeypatch.setenv("REQUIRE_AUTH","true")
    monkeypatch.setenv("API_KEY","app-key")
    get_settings.cache_clear()
    payload={"provider":"openai","model":"m","api_key":"synthetic-secret"}
    assert client.post(URL+"/test",json=payload).status_code==401
    assert client.post(URL+"/test",json=payload,headers={"X-BeamWeft-API-Key":"app-key"}).status_code==403


@pytest.mark.parametrize("source", ["saved", "environment", "inactive"])
def test_retired_connection_requires_explicit_selection_and_keeps_api_profiles(client, monkeypatch, source):
    from app.providers.base import ProviderNotConfigured

    path = Path(get_settings().agent_settings_file)
    legacy = {
        "openai_model": "saved-model", "openai_base_url": "https://saved.example/v1",
        "openai_api_key": "synthetic-openai", "openai_reasoning_effort": "high",
        "qwen_model": "saved-qwen", "qwen_api_key": "synthetic-qwen",
        "codex_exec_path": "private/old.exe", "codex_exec_model": "old-model",
        "codex_exec_timeout_seconds": 300, "codex_exec_reasoning_effort": "ultra",
    }
    monkeypatch.setenv("AI_PROVIDER", "openai" if source == "saved" else "codex_exec")
    if source != "environment":
        legacy["ai_provider"] = "openai" if source == "inactive" else "codex_exec"
    path.write_text(json.dumps(legacy), encoding="utf8")
    get_settings.cache_clear()
    response = client.get(URL)
    assert response.status_code == 200
    assert all(token not in response.text for token in ("private/", "synthetic-", "codex_exec", "old-model"))
    data = response.json()
    if source == "inactive":
        assert data["provider"] == "openai" and get_ai_provider().model == "saved-model"
    else:
        assert not data["provider"] and data["status"]["effective_provider"] is None
        assert "API" in data["status"]["error"] and data["status"]["is_mock"] is False
        with pytest.raises(ProviderNotConfigured):
            get_ai_provider()
        case = client.post("/api/cases", json={"title": "Old configuration"}).json()
        report = client.post(f"/api/cases/{case['id']}/generate-report", json={"use_rag": False})
        assert report.status_code == 503 and "模型设置" in report.json()["detail"]
    assert client.put(URL, json={"provider": "openai", "model": "restored"}).status_code == 200
    assert "codex_exec" not in path.read_text(encoding="utf8")
    get_settings.cache_clear()
    api = get_ai_provider()
    assert api.api_key == "synthetic-openai" and api.reasoning_effort == "high"
    assert api.base_url == "https://saved.example/v1" and api.model == "restored"
    assert get_settings().qwen_api_key == "synthetic-qwen" and get_settings().qwen_model == "saved-qwen"


def test_retired_connection_cannot_be_selected_or_probed(client):
    assert client.get(URL + "/codex/status").status_code == 404
    assert client.post(URL + "/codex/test", json={}).status_code == 404
    for params in ({"provider": "codex_exec"}, {"provider": "openai", "executable_path": "missing"},
                   {"provider": "openai", "timeout_seconds": 300}):
        assert client.put(URL, json=params).status_code == 422
        assert client.post(URL + "/test", json=params).status_code == 422
    assert not Path(get_settings().agent_settings_file).exists()


def test_old_run_retains_its_original_model_through_api_switch(client, db):
    from app.models import AgentTask, AgentToolCall

    case_id = client.post("/api/cases", json={"title": "Archived task"}).json()["id"]
    profile = {"provider": "codex_exec", "model": "old-deployment", "reasoning_effort": "ultra"}
    task = AgentTask(case_id=case_id, mode="workbench", status="completed", goal="Original run")
    task.tool_calls.append(AgentToolCall(tool_name="workbench_request", status="completed",
                                        input_json={"agent_profile": profile}, output_json={}))
    db.add(task)
    db.commit()
    path = f"/api/cases/{case_id}/workbench/runs/{task.id}"
    assert client.get(path).json()["agent_profile"] == profile
    client.put(URL, json={"provider": "openai", "model": "new-model", "api_key": "synthetic-key"}).raise_for_status()
    assert client.get(path).json()["agent_profile"] == profile
