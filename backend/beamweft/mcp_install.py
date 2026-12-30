"""One-click safe MCP client installer (``beamweft mcp install``).

Detects Antigravity, Claude Code, Claude Desktop, Cursor, and Windsurf configs,
creates timestamped ``.bak`` backups before every write, parses and validates JSON
round-trip, and writes atomically so users never corrupt commas by hand.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import NamedTemporaryFile
from typing import Any


@dataclass(frozen=True)
class ClientTarget:
    key: str
    label: str
    config_path: Path
    root_key: str = "mcpServers"


def client_targets(*, home: Path | None = None, appdata: Path | None = None) -> list[ClientTarget]:
    """Return known MCP client config paths for the current OS."""
    h = home or Path.home()
    if sys.platform == "win32":
        ad = appdata or Path(os.environ.get("APPDATA") or (h / "AppData" / "Roaming"))
        claude_desktop = ad / "Claude" / "claude_desktop_config.json"
    elif sys.platform == "darwin":
        claude_desktop = h / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json"
    else:
        claude_desktop = h / ".config" / "Claude" / "claude_desktop_config.json"

    return [
        ClientTarget("antigravity", "Antigravity", h / ".gemini" / "config" / "mcp_config.json"),
        ClientTarget("claude-code", "Claude Code", h / ".claude.json"),
        ClientTarget("claude-desktop", "Claude Desktop", claude_desktop),
        ClientTarget("cursor", "Cursor", h / ".cursor" / "mcp.json"),
        ClientTarget("windsurf", "Windsurf", h / ".codeium" / "windsurf" / "mcp_config.json"),
    ]


def build_server_entry(*, python_executable: str | None = None, with_viewer: bool = False,
                       bench_file: str | None = None) -> dict[str, Any]:
    """Build a portable stdio MCP server definition pointing at ``beamweft mcp serve``."""
    py = python_executable or sys.executable
    args = ["-m", "beamweft", "mcp", "serve"]
    if with_viewer:
        args.append("--viewer")
    if bench_file:
        args.extend(["--bench", bench_file])
    return {"command": py, "args": args}


def detect_clients(*, home: Path | None = None, appdata: Path | None = None,
                   server_name: str = "beamweft") -> list[dict[str, Any]]:
    """Inspect all supported clients without modifying any file."""
    rows = []
    for target in client_targets(home=home, appdata=appdata):
        exists = target.config_path.is_file()
        parent_exists = target.config_path.parent.is_dir()
        installed = False
        parse_error = None
        current_entry = None
        if exists:
            try:
                raw = json.loads(target.config_path.read_text(encoding="utf-8-sig"))
                if isinstance(raw, dict):
                    servers = raw.get(target.root_key)
                    if isinstance(servers, dict) and server_name in servers:
                        installed = True
                        current_entry = servers[server_name]
            except (OSError, ValueError) as exc:
                parse_error = str(exc)
        rows.append({
            "client": target.key,
            "label": target.label,
            "config_path": str(target.config_path),
            "detected": exists or parent_exists,
            "config_exists": exists,
            "installed": installed,
            "current_entry": current_entry,
            "parse_error": parse_error,
        })
    return rows


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    serialized = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    # Validate round-trip before touching the destination file.
    parsed = json.loads(serialized)
    if not isinstance(parsed, dict):
        raise ValueError("Serialized config is not a JSON object.")
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, prefix=".beamweft-mcp-", suffix=".tmp", delete=False) as tmp:
        tmp.write(serialized)
        tmp_path = Path(tmp.name)
    try:
        os.replace(tmp_path, path)
    finally:
        tmp_path.unlink(missing_ok=True)


def install_mcp(
    *,
    clients: list[str] | None = None,
    server_name: str = "beamweft",
    with_viewer: bool = False,
    bench_file: str | None = None,
    dry_run: bool = False,
    home: Path | None = None,
    appdata: Path | None = None,
    python_executable: str | None = None,
) -> dict[str, Any]:
    """Safely register BeamWeft's Headless MCP server in one or more detected clients."""
    all_targets = {t.key: t for t in client_targets(home=home, appdata=appdata)}
    if clients and "all" not in clients:
        unknown = [c for c in clients if c not in all_targets]
        if unknown:
            raise ValueError(f"Unknown client(s): {', '.join(unknown)}. Supported: {', '.join(all_targets)}")
        chosen = [all_targets[c] for c in clients]
    else:
        chosen = [
            t for t in all_targets.values()
            if t.config_path.is_file() or t.config_path.parent.is_dir()
        ]
        if not chosen:
            chosen = [all_targets["antigravity"], all_targets["claude-code"]]

    entry = build_server_entry(python_executable=python_executable, with_viewer=with_viewer, bench_file=bench_file)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    results = []

    for target in chosen:
        backup_path = None
        if target.config_path.is_file():
            try:
                data = json.loads(target.config_path.read_text(encoding="utf-8-sig"))
            except ValueError as exc:
                results.append({
                    "client": target.key,
                    "label": target.label,
                    "config_path": str(target.config_path),
                    "status": "error",
                    "error": f"Existing JSON is malformed ({exc}); refused to overwrite.",
                })
                continue
            if not isinstance(data, dict):
                results.append({
                    "client": target.key,
                    "label": target.label,
                    "config_path": str(target.config_path),
                    "status": "error",
                    "error": "Existing config root is not a JSON object; refused to overwrite.",
                })
                continue
        else:
            data = {}

        servers = data.get(target.root_key)
        if servers is None:
            servers = {}
            data[target.root_key] = servers
        if not isinstance(servers, dict):
            results.append({
                "client": target.key,
                "label": target.label,
                "config_path": str(target.config_path),
                "status": "error",
                "error": f"Existing '{target.root_key}' field is not a JSON object.",
            })
            continue

        already_same = servers.get(server_name) == entry
        servers[server_name] = entry

        if not dry_run and not already_same:
            if target.config_path.is_file():
                backup_path = target.config_path.with_suffix(target.config_path.suffix + f".{stamp}.bak")
                shutil.copy2(target.config_path, backup_path)
            _atomic_write_json(target.config_path, data)

        results.append({
            "client": target.key,
            "label": target.label,
            "config_path": str(target.config_path),
            "status": "dry_run" if dry_run else ("unchanged" if already_same else "installed"),
            "backup_path": str(backup_path) if backup_path else None,
            "server_name": server_name,
            "entry": entry,
        })

    return {"server_name": server_name, "dry_run": dry_run, "results": results}


def uninstall_mcp(
    *,
    clients: list[str] | None = None,
    server_name: str = "beamweft",
    dry_run: bool = False,
    home: Path | None = None,
    appdata: Path | None = None,
) -> dict[str, Any]:
    """Safely remove BeamWeft's MCP server entry while preserving every other MCP server."""
    all_targets = {t.key: t for t in client_targets(home=home, appdata=appdata)}
    chosen = (
        [all_targets[c] for c in clients if c in all_targets]
        if clients and "all" not in clients
        else list(all_targets.values())
    )
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    results = []
    for target in chosen:
        if not target.config_path.is_file():
            continue
        try:
            data = json.loads(target.config_path.read_text(encoding="utf-8-sig"))
        except ValueError:
            continue
        servers = data.get(target.root_key) if isinstance(data, dict) else None
        if not isinstance(servers, dict) or server_name not in servers:
            continue
        backup_path = None
        if not dry_run:
            backup_path = target.config_path.with_suffix(target.config_path.suffix + f".{stamp}.bak")
            shutil.copy2(target.config_path, backup_path)
            del servers[server_name]
            _atomic_write_json(target.config_path, data)
        results.append({
            "client": target.key,
            "label": target.label,
            "config_path": str(target.config_path),
            "status": "dry_run" if dry_run else "removed",
            "backup_path": str(backup_path) if backup_path else None,
        })
    return {"server_name": server_name, "dry_run": dry_run, "results": results}
