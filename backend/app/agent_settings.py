"""Persist UI model settings alongside the application's durable upload data."""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from .local_secrets import PREFIX, protect, unprotect
from threading import RLock
from typing import Literal, get_args

# Suggestions start with the models already supported by the application.
# The UI also accepts an arbitrary model ID for compatible endpoints.
PROVIDERS = {
    "mock": "Mock",
    "codex_exec": "Codex exec · ChatGPT 订阅",
    "deepseek": "DeepSeek",
    "qwen": "Qwen · 通义千问",
    "zhipu": "GLM · 智谱",
    "moonshot": "Kimi · Moonshot",
    "openai": "OpenAI / Compatible API",
    "anthropic": "Anthropic · Claude",
}
COMPATIBLE_PROVIDERS = {"openai", "deepseek", "qwen", "zhipu", "moonshot"}
OpenAIReasoningEffort = Literal["auto", "none", "minimal", "low", "medium", "high", "xhigh"]
REASONING_EFFORTS = {
    "openai": get_args(OpenAIReasoningEffort),
    "codex_exec": ("low", "medium", "high", "xhigh", "max", "ultra"),
}
MODEL_SUGGESTIONS = {
    "codex_exec": ["gpt-6.1-sol"],
    "deepseek": ["deepseek-flash", "deepseek-v4-pro"],
    "qwen": ["qwen-plus", "qwen-turbo"],
    "zhipu": ["glm-5.3-flash"],
    "moonshot": ["kimi-k3.1-pro"],
    "openai": ["gpt-6.1-sol", "gpt-4o-mini", "gpt-4o"],
    "anthropic": ["claude-sonnet-5-5"],
}
ALLOWED_FIELDS = {"ai_provider"} | {
    f"{provider}_{field}"
    for provider in PROVIDERS if provider not in {"mock", "codex_exec"}
    for field in ("api_key", "model")
} | {f"{provider}_base_url" for provider in COMPATIBLE_PROVIDERS} | {
    "codex_exec_model", "codex_exec_path", "codex_exec_timeout_seconds", "codex_exec_reasoning_effort",
    "openai_reasoning_effort",
}
SETTINGS_LOCK = RLock()


def settings_path(settings) -> Path:
    return (
        Path(settings.agent_settings_file)
        if settings.agent_settings_file
        else Path(settings.upload_dir) / ".agent-settings.json"
    )


def read_overrides(settings) -> dict:
    with SETTINGS_LOCK:
        return _read_overrides(settings)


def _read_overrides(settings) -> dict:
    path = settings_path(settings)
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or any(
            key not in ALLOWED_FIELDS or (
                not (type(value) is int and 30 <= value <= 1800)
                if key == "codex_exec_timeout_seconds" else not isinstance(value, str)
            )
            for key, value in data.items()
        ):
            raise ValueError("Invalid settings document")
        if data.get("ai_provider", "mock") not in PROVIDERS:
            raise ValueError("Unknown provider")
        if "openai_reasoning_effort" in data and data["openai_reasoning_effort"] not in REASONING_EFFORTS["openai"]:
            raise ValueError("Invalid OpenAI reasoning effort")
        if os.name == "nt":
            migrate = False
            for key, value in data.items():
                if key.endswith("_api_key") and value:
                    if value.startswith(PREFIX):
                        data[key] = unprotect(value)
                    else:
                        migrate = True
            if migrate:
                write_overrides(settings, data)
        else:
            path.chmod(0o600)
        return data
    except (ValueError, OSError) as exc:
        # Never include file contents (which contain credentials) in errors.
        raise RuntimeError(f"Cannot read Agent settings: {path}") from exc


def write_overrides(settings, data: dict) -> None:
    """Atomic replacement: failed writes leave the previous configuration intact."""
    path = settings_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent,
            prefix=".agent-settings-", suffix=".tmp", delete=False,
        ) as handle:
            temporary = Path(handle.name)
            stored = {k: protect(v) if os.name == "nt" and k.endswith("_api_key") and v else v
                      for k, v in data.items()}
            json.dump(stored, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
