"""Opt-in host registration for the installed, version-independent stdio launcher."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys


NAME = "beamweft-workbench"


def _run(*arguments):
    return subprocess.run(arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          encoding="utf8", errors="replace", timeout=30, stdin=subprocess.DEVNULL)


def register(agent, launcher):
    if agent not in {"codex", "claude"}:
        raise ValueError("Choose codex or claude.")
    cli = shutil.which(agent + ".exe" if os.name == "nt" else agent)
    if not cli:
        raise ValueError(f"Cannot find {agent}. Use BeamWeft-MCP.exe --config for manual setup.")
    if agent == "codex":
        current = _run(cli, "mcp", "get", "--json", NAME)
        if current.returncode == 0:
            entry = json.loads(current.stdout)
            server = entry["transport"]
            if (entry.get("enabled", True) and server.get("type") == "stdio"
                    and server.get("command") == launcher and not server.get("args")):
                return "Already registered."
            raise ValueError(f"An existing or disabled {NAME} server was preserved. Check Codex MCP settings.")
        if "no mcp server named" not in (current.stdout + current.stderr).lower():
            raise ValueError("Cannot inspect Codex MCP settings. Nothing was changed.")
        reply = _run(cli, "mcp", "add", NAME, "--", launcher)
    else:
        # Claude's add command refuses an existing entry. Never remove or replace it.
        reply = _run(cli, "mcp", "add", "--scope", "user", "--transport", "stdio", NAME, "--", launcher)
        if reply.returncode and "already exists" in (reply.stdout + reply.stderr).lower():
            base = os.environ.get("CLAUDE_CONFIG_DIR")
            path = (Path(base) if base else Path.home()) / ".claude.json"
            if path.is_file():
                server = json.loads(path.read_text(encoding="utf-8-sig")).get("mcpServers", {}).get(NAME, {})
                if (isinstance(server, dict) and server.get("type") == "stdio"
                        and server.get("command") == launcher and not server.get("args")):
                    return "Already registered."
            raise ValueError(f"An existing {NAME} server was preserved. Check Claude Code MCP settings.")
    if reply.returncode:
        raise ValueError(f"Could not add {NAME}. Check the host's existing MCP settings or use --config.")
    return f"Registered {NAME} in {agent}. Reopen the host to use BeamWeft."


if __name__ == "__main__":
    command = Path(__file__).resolve().parents[4] / "BeamWeft-MCP.exe"
    if not command.is_file():
        sys.exit("Run the installed BeamWeft-MCP.exe to configure a host.")
    if sys.argv[1:] == ["--config"]:
        print(json.dumps({"mcpServers": {NAME: {"command": str(command), "args": []}}}, indent=2))
    elif len(sys.argv) == 3 and sys.argv[1] == "--register":
        try:
            print(register(sys.argv[2], str(command)))
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
            sys.exit(str(exc))
    else:
        sys.exit("Usage: BeamWeft-MCP.exe [--config | --register codex | --register claude]")
