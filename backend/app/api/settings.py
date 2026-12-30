"""Homepage model configuration; credentials are write-only through this API."""
from importlib.util import find_spec
import json
import os
from pathlib import Path
import sys
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationInfo, field_validator

from ..agent.settings import (
    COMPATIBLE_PROVIDERS, MODEL_SUGGESTIONS, PROVIDERS, REASONING_EFFORTS, SETTINGS_LOCK,
    read_overrides, write_overrides,
)
from ..auth.security import Principal, get_current_principal
from ..config import get_settings
from ..providers import provider_status
from ..storage_paths import library_data_root
from .desktop_documents import local_browser_origin

router = APIRouter()


def _probe_api_provider(payload):
    """Use unsaved form values, preserving the running application configuration."""
    current = get_settings()
    name = payload.provider
    key = payload.api_key.get_secret_value().strip() if payload.api_key else ""
    key = key or getattr(current, f"{name}_api_key", "")
    if not payload.model or not key:
        raise HTTPException(422, "请填写模型 ID 和所选服务商的 API Key；已保存密钥可以留空沿用。")
    if len(key) > 8192 or any(char.isspace() for char in key):
        raise HTTPException(422, "API Key 不能包含空白字符，且长度不能超过 8192。")
    if name == "anthropic":
        from ..providers.anthropic import AnthropicProvider
        return AnthropicProvider(api_key=key, model=payload.model)
    from ..providers.openai import OpenAIProvider
    settings = current.model_copy(update={"ai_provider":name,
        **({f"{name}_reasoning_effort":payload.reasoning_effort} if payload.reasoning_effort else {})})
    return OpenAIProvider(api_key=key, model=payload.model,
        base_url=payload.base_url or getattr(current, f"{name}_base_url", None), settings=settings)


class AgentSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: Literal["mock", "openai", "anthropic", "deepseek", "qwen", "zhipu", "moonshot"]
    model: str = Field(default="", max_length=200)
    api_key: SecretStr | None = None  # omitted/blank means preserve the current key
    base_url: str | None = Field(default=None, max_length=2048)
    reasoning_effort: str | None = None

    @field_validator("reasoning_effort")
    @classmethod
    def supported_effort(cls, value, info: ValidationInfo):
        if value is not None and value not in REASONING_EFFORTS.get(info.data.get("provider"), ()):
            raise ValueError("所选接口不支持这个推理档位，请重新选择。")
        return value

    @field_validator("model")
    @classmethod
    def clean_model(cls, value):
        return value.strip()

    @field_validator("base_url")
    @classmethod
    def validate_url(cls, value):
        if value is None or not value.strip():
            return None  # use the current endpoint, including .env customizations
        value = value.strip().rstrip("/")
        try:
            parsed = urlsplit(value)
            if (
                parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username or parsed.password or parsed.query or parsed.fragment
                or any(char.isspace() for char in value)
            ):
                raise ValueError
            _ = parsed.port
        except ValueError:
            raise ValueError("Base URL 必须是有效的 HTTP(S) 接口地址") from None
        return value


def _check_access(principal: Principal):
    if get_settings().require_auth and principal.role != "admin":
        raise HTTPException(403, "Admin role required to configure the AI provider")


def _snapshot():
    settings = get_settings()
    providers = []
    for name, label in PROVIDERS.items():
        model = getattr(settings, f"{name}_model", "")
        providers.append({
            "id": name,
            "label": label,
            "model": model,
            "models": list(dict.fromkeys([model, *MODEL_SUGGESTIONS.get(name, [])])) if model else [],
            "api_key_configured": bool(getattr(settings, f"{name}_api_key", None)),
            "base_url": (
                getattr(settings, f"{name}_base_url", None) or "https://api.openai.com/v1"
            ) if name in COMPATIBLE_PROVIDERS else None,
            **({"reasoning_efforts": REASONING_EFFORTS[name],
                "reasoning_effort": getattr(settings, f"{name}_reasoning_effort")}
               if name in REASONING_EFFORTS else {}),
        })
    return {"provider": settings.ai_provider.lower(), "providers": providers, "status": provider_status()}


@router.get("/agent")
def get_agent_settings(principal: Principal = Depends(get_current_principal)):
    _check_access(principal)
    return _snapshot()


def _mcp_launcher(root):
    """Return only non-secret stdio launch settings. Never start or register a host here."""
    script = root / "backend/scripts/beamweft_mcp.py"
    if not script.is_file() or find_spec("mcp") is None:
        return {"enabled": False, "reason": "missing"}
    installed = root.parent.name == "versions"
    if installed:
        home = root.parent.parent
        command = home / "BeamWeft-MCP.exe"
        try:
            active = (home / "mcp-version.txt").read_text(encoding="utf-8-sig").strip()
        except (OSError, UnicodeError):
            active = None
        if not command.is_file() or active != root.name or not (root / "runtime/python.exe").is_file():
            return {"enabled": False, "reason": "missing"}
        args = []
    else:
        # Keep the virtual environment's interpreter path, including symlinks.
        command = Path(sys.executable)
        if not command.is_file():
            return {"enabled": False, "reason": "missing"}
        args = [str(script)]
    env = {}
    data = library_data_root()
    if installed:
        default = Path(os.environ.get("LOCALAPPDATA", "")) / "BeamWeft/Library"
        if data != default.resolve():
            env["BEAMWEFT_DATA_DIR"] = str(data)
    elif os.environ.get("BEAMWEFT_DATA_DIR") or os.environ.get("LASERCLAW_DATA_DIR"):
        env["BEAMWEFT_DATA_DIR"] = str(data)
    if custom := os.environ.get("BEAMWEFT_MCP_DIR"):
        env["BEAMWEFT_MCP_DIR"] = str(Path(custom).resolve())
    return {"enabled": True, "installed": installed, "windows": os.name == "nt",
            "command": str(command), "args": args, "env": env}


@router.get("/mcp", include_in_schema=False)
def get_mcp_settings(request: Request, response: Response, principal: Principal = Depends(get_current_principal)):
    response.headers["Cache-Control"] = "no-store"
    state = request.app.state
    if (not getattr(state, "mcp_token", None) or getattr(state, "mcp_server", None) is not None
            or get_settings().require_auth or not request.client or request.client.host != "127.0.0.1"
            or request.url.hostname not in {"127.0.0.1", "localhost"} or request.url.port != state.mcp_port
            or "x-forwarded-for" in request.headers
            or ("origin" in request.headers and not local_browser_origin(request))):
        return {"enabled": False, "reason": "disabled"}
    return _mcp_launcher(Path(__file__).resolve().parents[3])


@router.put("/agent")
def save_agent_settings(payload: AgentSettingsUpdate, principal: Principal = Depends(get_current_principal)):
    _check_access(principal)
    with SETTINGS_LOCK:
        settings = get_settings()
        overrides = read_overrides(settings)
        if payload.provider != "mock":
            if not payload.model:
                raise HTTPException(422, "请填写模型 ID")
            key = payload.api_key.get_secret_value().strip() if payload.api_key else ""
            if not key and not getattr(settings, f"{payload.provider}_api_key", None):
                raise HTTPException(422, "请填写所选服务商的 API Key")
            if key:
                if len(key) > 8192 or any(char.isspace() for char in key):
                    raise HTTPException(422, "API Key 不能包含空白字符，且长度不能超过 8192")
                overrides[f"{payload.provider}_api_key"] = key
            overrides[f"{payload.provider}_model"] = payload.model
            if payload.base_url is not None and payload.provider in COMPATIBLE_PROVIDERS:
                overrides[f"{payload.provider}_base_url"] = payload.base_url
        if payload.reasoning_effort is not None:
            overrides[f"{payload.provider}_reasoning_effort"] = payload.reasoning_effort
        overrides["ai_provider"] = payload.provider
        try:
            write_overrides(settings, overrides)
        except OSError:
            raise HTTPException(500, "无法保存 Agent 配置，请检查数据目录是否可写") from None
        get_settings.cache_clear()
        return _snapshot()


@router.post("/agent/test")
async def test_api_connection(payload: AgentSettingsUpdate, principal: Principal = Depends(get_current_principal)):
    _check_access(principal)
    if payload.provider == "mock":
        raise HTTPException(422, "请选择 API 服务商再测试连接。")
    from ..agent.handoff import exception_cause
    try:
        provider = _probe_api_provider(payload)
        result = await provider.agent_turn("Connection test only. Call connection_ok with ok=true. Do not access files or perform work.",
            [{"role":"user", "content":"Test the configured model and tool-call protocol."}],
            [{"name":"connection_ok", "description":"Confirm the test connection. No side effects.",
              "parameters":{"type":"object", "properties":{"ok":{"type":"boolean"}}, "required":["ok"], "additionalProperties":False}}])
        calls = result.get("calls") or []
        if (len(calls) != 1 or calls[0].get("name") != "connection_ok"
                or json.loads(calls[0].get("arguments", "{}")) != {"ok": True}):
            raise ValueError("tool protocol")
    except HTTPException:
        raise
    except Exception as exc:
        cause = exception_cause(exc)
        if isinstance(exc, (ValueError, ImportError)) or type(exc).__name__ == "ModelTurnError":
            detail = "连接测试未取得预期工具调用。请核对模型是否支持 Agent 工具协议及服务端依赖。"
        else:
            detail = cause.reason + " " + cause.action
        # Provider exception bodies may contain credentials or request data. Never echo them.
        raise HTTPException(502, detail) from None
    return {"ok":True,"provider":payload.provider,"model":provider.model,
            "message":"已完成真实模型及工具协议调用；测试未保存配置。"}


class McpClientAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    client: Literal["antigravity", "claude-code", "claude-desktop", "cursor", "windsurf", "all"] = "all"
    with_viewer: bool = False
    server_name: str = Field(default="beamweft", min_length=1, max_length=64)


@router.get("/mcp-clients")
async def list_mcp_clients(principal: Principal = Depends(get_current_principal)):
    _check_access(principal)
    from beamweft.mcp_install import detect_clients

    rows = [{**row, "id": row["client"]} for row in detect_clients()]
    return {"clients": rows}


@router.post("/mcp-clients/install")
async def install_mcp_client(payload: McpClientAction, principal: Principal = Depends(get_current_principal)):
    _check_access(principal)
    from beamweft.mcp_install import install_mcp

    res = install_mcp(clients=[payload.client], server_name=payload.server_name, with_viewer=payload.with_viewer)
    first = (res.get("results") or [{}])[0]
    return {**res, "backup": first.get("backup")}


@router.post("/mcp-clients/uninstall")
async def uninstall_mcp_client(payload: McpClientAction, principal: Principal = Depends(get_current_principal)):
    _check_access(principal)
    from beamweft.mcp_install import uninstall_mcp

    return uninstall_mcp(clients=[payload.client], server_name=payload.server_name)
