"""Desktop discovery, transport isolation and packaging independent of user data."""
from concurrent.futures import ThreadPoolExecutor
import json
from threading import Event
import time
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from app import mcp_local as local
from app.desktop_session import bind_shell
from scripts import connect_mcp
from scripts.build_desktop_trial import runtime_sources


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    for name in ("BEAMWEFT_MCP_ENABLED", "BEAMWEFT_MCP_PORT", "BEAMWEFT_SHELL_CAPABILITY", "BEAMWEFT_SHELL_DIRECTORY"):
        monkeypatch.delenv(name, raising=False)
    registry = tmp_path / "registry"
    monkeypatch.setenv("BEAMWEFT_DATA_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("BEAMWEFT_MCP_DIR", str(registry))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "private"))
    monkeypatch.setenv("BEAMWEFT_MCP_IDLE_SECONDS", "15")
    return registry


def _app():
    app = FastAPI(lifespan=local.lifespan)
    app.middleware("http")(local.guard)

    @app.get("/api/mcp/cases")
    @app.get("/api/mcp-other")
    @app.get("/api/private")
    def cases():
        return {"ok": True}
    return app


def _client(app):
    return TestClient(app, base_url="http://127.0.0.1:42110", client=("127.0.0.1", 44123))


def test_route_disabled_without_explicit_launch(isolated):
    with _client(_app()) as client:
        assert client.get("/api/mcp/cases").status_code == 403
        assert client.get("/api/private").status_code == 200
    assert not isolated.exists()


def test_local_opt_out_prevents_implicit_reactivation(isolated, monkeypatch):
    monkeypatch.setenv("BEAMWEFT_MCP_PORT", "42110")
    monkeypatch.setenv("BEAMWEFT_MCP_ENABLED", "0")
    assert not local.enabled()
    with _client(_app()) as client:
        assert client.get("/api/mcp/cases").status_code == 403
    with pytest.raises(RuntimeError):
        local.ensure()
    assert not isolated.exists()


def test_window_and_mcp_capabilities_are_not_interchangeable(isolated, tmp_path, monkeypatch):
    monkeypatch.setenv("BEAMWEFT_SHELL_CAPABILITY", "window")
    monkeypatch.setenv("BEAMWEFT_SHELL_DIRECTORY", str(tmp_path))
    app = _app()
    local.configure(app, 42110, folder=tmp_path / "work", label="实验.beamweft", case_id=7)
    bind_shell(app, 42110, tmp_path / "实验.beamweft")
    with _client(app) as client:
        path, = isolated.glob("document-*.json")
        record = json.loads(path.read_text(encoding="utf8"))
        assert record["case_id"] == 7 and record["label"] == "实验.beamweft"
        assert "token" not in app.state.mcp_workspace
        window = {"X-BeamWeft-Window": "window"}
        auth = {local.HEADER: record["token"]}
        assert client.get("/api/private", headers=window).status_code == 200
        assert client.get("/api/mcp/cases", headers=window).status_code == 403
        assert client.get("/api/private", headers=auth).status_code == 403
        assert client.get("/api/mcp-other", headers=auth).status_code == 403
        assert client.get("/api/mcp/cases", headers=auth).status_code == 200
        for other in ({"Origin": "http://127.0.0.1:42110"}, {"Host": "example.invalid"},
                      {"X-Forwarded-For": "127.0.0.1"}, {local.HEADER: "window"}):
            assert client.get("/api/mcp/cases", headers={**auth, **other}).status_code == 403
    assert not path.exists()
    with _client(app) as client:
        assert client.get("/api/mcp/cases", headers=auth).status_code == 403


def test_unknown_document_does_not_open_another_workspace(isolated):
    isolated.mkdir()
    (isolated / "document-closed.json").write_text("{}", encoding="utf8")
    assert local.discover() == []
    with pytest.raises(ValueError):
        local.ensure("document-closed")
    assert not local.library_data_root().exists()


def test_crashed_owner_is_not_contacted_at_reused_port(isolated, monkeypatch):
    isolated.mkdir()
    owner = isolated / "library-abandoned.owner.db"
    owner.touch()
    record = dict(kind="library", workspace_id="library-abandoned", token="a" * 64, port=42110,
                  case_id=None, headless=True, label="closed library")
    (isolated / "library-abandoned.json").write_text(json.dumps(record))
    monkeypatch.setattr(local, "_request", lambda *args: pytest.fail("Contacted an abandoned port"))
    assert local.discover() == []


def test_native_post_blocks_close_and_rejects_late_requests(isolated, tmp_path, monkeypatch):
    monkeypatch.setenv("BEAMWEFT_SHELL_CAPABILITY", "window")
    monkeypatch.setenv("BEAMWEFT_SHELL_DIRECTORY", str(tmp_path))
    app = _app()
    local.configure(app, 42110)
    bind_shell(app, 42110)
    started, finish = Event(), Event()

    @app.post("/api/mcp/work")
    def work():
        started.set()
        assert finish.wait(5)
        return {"ok": True}

    with _client(app) as client, ThreadPoolExecutor(1) as thread:
        marker = tmp_path / "mcp-active-42110"
        auth = {local.HEADER: app.state.mcp_token}
        running = thread.submit(client.post, "/api/mcp/work", headers=auth)
        try:
            assert started.wait(5) and marker.is_file()
            (tmp_path / "draining-42110").touch()
            assert client.post("/api/mcp/work", headers=auth).status_code == 503
            assert marker.is_file()
        finally:
            finish.set()
        assert running.result(timeout=5).status_code == 200
        assert not marker.exists()


def test_headless_handoff_waits_for_the_running_solver(isolated):
    server = SimpleNamespace(should_exit=False)
    app = _app()
    local.configure(app, 42110, server=server)
    started, finish = Event(), Event()

    @app.post("/api/mcp/work")
    def work():
        started.set()
        assert finish.wait(5)
        return {"ok": True}

    with _client(app) as client, ThreadPoolExecutor(1) as thread:
        auth = {local.HEADER: app.state.mcp_token}
        running = thread.submit(client.post, "/api/mcp/work", headers=auth)
        try:
            assert started.wait(5)
            assert client.post("/api/mcp/_retire", headers=auth).status_code == 409
            assert not server.should_exit
        finally:
            finish.set()
        assert running.result(timeout=5).status_code == 200
        assert client.post("/api/mcp/_retire", headers=auth).status_code == 200
        assert server.should_exit
        assert client.post("/api/mcp/work", headers=auth).status_code == 503


def test_headless_single_owner_declines_browser_and_hands_over(isolated):
    with ThreadPoolExecutor(2) as pool:
        first, other = pool.map(lambda _: local.ensure(), range(2))
    with httpx.Client(base_url=first["origin"], headers={local.HEADER: first["token"]}, trust_env=False) as client:
        try:
            assert first == other and first["headless"]
            assert local.ensure(first["workspace_id"]) == first
            assert client.get("/health").status_code == 403
            assert client.get("/api/cases").status_code == 403
            assert client.get("/api/mcp/cases", headers={local.HEADER: "wrong"}).status_code == 403
            assert client.get("/api/mcp/cases").status_code == 200
            desktop = _app()
            local.configure(desktop, 42110)
            with _client(desktop):
                assert desktop.state.mcp_workspace["workspace_id"] == first["workspace_id"]
                assert desktop.state.mcp_token != first["token"]
        finally:
            if first in local.discover():
                client.post("/api/mcp/_retire")
    for _ in range(30):
        if not list(isolated.glob("*.json")):
            break
        time.sleep(.1)
    assert not list(isolated.glob("*.json"))


def test_packaging_includes_stdio_and_headless_runtime():
    sources = {p.name: p for p in runtime_sources()}
    for name in ("beamweft_mcp.py", "connect_mcp.py", "native_library.py", "mcp_local.py", "mcp_workbench.py",
                 "MCP.md", "beamweft.py", "batch_tools.py", "visualizer.py", "schema_helpers.py", "profile_plot.py",
                 "Yb-YAG-1030.beamweft", "Ti-Sapphire-800.beamweft"):
        assert sources[name].is_file()
    assert "mcp>=" in sources["requirements-desktop.txt"].read_text(encoding="utf8")


def test_existing_codex_server_is_not_replaced(monkeypatch):
    invocations = []

    def existing(*args):
        invocations.append(args)
        current = {"transport": {"type": "stdio", "command": "old.exe", "args": []}}
        return SimpleNamespace(returncode=0, stdout=json.dumps(current))

    monkeypatch.setattr(connect_mcp.shutil, "which", lambda name: "codex.exe")
    monkeypatch.setattr(connect_mcp, "_run", existing)
    with pytest.raises(ValueError, match="preserved"):
        connect_mcp.register("codex", "other.exe")
    assert connect_mcp.register("codex", "old.exe") == "Already registered."
    assert invocations == [("codex.exe", "mcp", "get", "--json", "beamweft-workbench")] * 2
