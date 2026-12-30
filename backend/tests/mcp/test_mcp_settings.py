"""Local settings may display launch paths but never workspace credentials."""
import os
from pathlib import Path
import sys

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api import settings
from app.auth.security import Principal, get_current_principal


@pytest.fixture
def install(tmp_path, monkeypatch):
    home = tmp_path / "custom install"
    root = home / "versions" / "test"
    for name in ("runtime/python.exe", "backend/scripts/beamweft_mcp.py"):
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.touch()
    (home / "BeamWeft-MCP.exe").touch()
    (home / "mcp-version.txt").write_text(root.name)
    monkeypatch.setattr(settings, "__file__", str(root / "backend/app/api/settings.py"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setenv("BEAMWEFT_DATA_DIR", str(tmp_path / "BeamWeft/Library"))
    monkeypatch.delenv("BEAMWEFT_MCP_DIR", raising=False)
    return home


def local_app():
    app = FastAPI()
    app.include_router(settings.router, prefix="/api/settings")
    app.dependency_overrides[get_current_principal] = lambda: Principal(actor="desktop", role="user")
    app.state.mcp_token = "temporary-secret"
    app.state.mcp_port = 41320
    return app


def test_installed_launch_path_depends_on_the_actual_payload(install, monkeypatch):
    app = local_app()
    with TestClient(app, base_url="http://127.0.0.1:41320", client=("127.0.0.1", 1001)) as client:
        response = client.get("/api/settings/mcp")
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"enabled": True, "installed": True, "windows": os.name == "nt",
                                   "command": str(install / "BeamWeft-MCP.exe"), "args": [], "env": {}}
        monkeypatch.setenv("BEAMWEFT_MCP_DIR", str(install / "custom-discovery"))
        monkeypatch.setenv("BEAMWEFT_DATA_DIR", str(install / "custom-library"))
        monkeypatch.setenv("BEAMWEFT_SHELL_CAPABILITY", "window-secret")
        result = client.get("/api/settings/mcp")
        assert result.json()["env"] == {"BEAMWEFT_DATA_DIR": str(install / "custom-library"),
                                        "BEAMWEFT_MCP_DIR": str(install / "custom-discovery")}
        assert "secret" not in result.text
        (install / "BeamWeft-MCP.exe").unlink()
        assert client.get("/api/settings/mcp").json() == {"enabled": False, "reason": "missing"}


def test_source_connection_names_the_running_interpreter_and_script(tmp_path, monkeypatch):
    source = tmp_path / "source"
    script = source / "backend/scripts/beamweft_mcp.py"
    script.parent.mkdir(parents=True)
    script.touch()
    data = settings._mcp_launcher(source)
    assert not data["installed"] and data["command"] == str(Path(sys.executable))
    assert data["args"] == [str(script)]
    monkeypatch.setattr(settings, "find_spec", lambda _: None)
    assert settings._mcp_launcher(source) == {"enabled": False, "reason": "missing"}


def test_no_paths_for_unavailable_or_non_local_clients(install):
    app = local_app()
    blocked = {"enabled": False, "reason": "disabled"}
    url = "http://127.0.0.1:41320"
    with TestClient(app, base_url=url, client=("192.0.2.1", 1234)) as client:
        assert client.get("/api/settings/mcp").json() == blocked
    with TestClient(app, base_url=url, client=("127.0.0.1", 1234)) as client:
        for headers in ({"host": "external.invalid"}, {"origin": "https://external.invalid"},
                        {"x-forwarded-for": "127.0.0.1"}):
            assert client.get("/api/settings/mcp", headers=headers).json() == blocked
        app.state.mcp_server = object()
        assert client.get("/api/settings/mcp").json() == blocked
        app.state.mcp_server = app.state.mcp_token = None
        assert client.get("/api/settings/mcp").json() == blocked
