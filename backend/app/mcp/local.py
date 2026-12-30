"""Private rendezvous between the stdio adapter and a local BeamWeft workspace.

Keep client imports independent of the ORM. Only the workspace process owns
the database. Neither the shell secret nor model/provider settings are used.
"""
import asyncio
from contextlib import asynccontextmanager, closing, nullcontext
import hashlib
import hmac
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
from tempfile import NamedTemporaryFile
import time

from ..storage_paths import library_data_root


PREFIX = "/api/mcp"
HEADER = "X-BeamWeft-MCP"
LOOPBACK = "127.0.0.1"


def _registry():
    custom = os.environ.get("BEAMWEFT_MCP_DIR")
    return Path(custom).resolve() if custom else library_data_root() / "mcp"


def _workspace_id(root, kind):
    key = os.fsencode(os.path.normcase(str(Path(root).resolve())))
    return kind + "-" + hashlib.sha256(key).hexdigest()[:32]


def _proof(token):
    # A stale port can be reallocated. Never send the workspace secret to a
    # listener until it has proved possession using a discovery-only value.
    return hmac.digest(token.encode("ascii"), b"BeamWeft discovery", "sha256").hex()


def _request(record, *, retire=False):
    port = record["port"]
    if type(port) is not int or not 0 < port < 65536:
        raise ValueError("Invalid local port")
    with closing(HTTPConnection(LOOPBACK, port, timeout=1)) as conn:
        conn.request("POST" if retire else "GET", PREFIX + ("/_retire" if retire else "/_identify"),
                     headers={HEADER: record["token"] if retire else _proof(record["token"])})
        reply = conn.getresponse()
        return reply.status, reply.read(256)


def _probe(path):
    try:
        record = json.loads(path.read_text(encoding="utf8"))
        token, workspace = record["token"], record["workspace_id"]
        if (not isinstance(token, str) or len(token) != 64 or not token.isascii()
                or path.name != workspace + ".json" or record["kind"] not in {"library", "document"}):
            return None
        status, response = _request(record)
        expected = hmac.digest(token.encode("ascii"), b"BeamWeft workspace", "sha256").hex().encode()
        if status == 200 and hmac.compare_digest(response, expected):
            return {key: record[key] for key in ("workspace_id", "kind", "label", "case_id", "headless", "port", "token")}
    except (OSError, HTTPException, TypeError, ValueError, KeyError):
        pass
    return None


def _owner_alive(path):
    """An unclean exit can leave a stale JSON file, never a live SQLite lease."""
    lease = path.with_suffix(".owner.db")
    if not lease.is_file():
        return False
    try:
        with closing(sqlite3.connect(lease, timeout=0)) as lock:
            lock.execute("BEGIN IMMEDIATE")
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", 0) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            return True
        raise
    return False


def _client(record):
    public = dict(record)
    public["origin"] = f"http://{LOOPBACK}:{public.pop('port')}"
    return public


def discover():
    """Return live local connections. Never include token or origin in tool results."""
    if os.environ.get("BEAMWEFT_MCP_ENABLED") == "0":
        return []
    return [_client(record) for pattern in ("library-*.json", "document-*.json")
            for path in sorted(_registry().glob(pattern)) if _owner_alive(path) and (record := _probe(path))]


def ensure(workspace_id=None):
    """Resolve an exact workspace, or start the selected library on demand."""
    if os.environ.get("BEAMWEFT_MCP_ENABLED") == "0":
        raise RuntimeError("此进程已停用本机 MCP。")
    root = library_data_root()
    library = _workspace_id(root, "library")
    if workspace_id is not None and workspace_id != library:
        for target in discover():
            if target["workspace_id"] == workspace_id:
                return target
        raise ValueError("指定的工作区已关闭或不可用。请重新打开原工程并刷新工作区列表。")
    directory = _registry()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / (library + ".json")
    # Different stdio hosts may simultaneously make their first tool call.
    with closing(sqlite3.connect(directory / (library + ".launch.db"), timeout=100)) as lock:
        lock.execute("BEGIN IMMEDIATE")
        if _owner_alive(path):
            if record := _probe(path):
                return _client(record)
            if _owner_alive(path):
                raise RuntimeError("工作台正忙或正在关闭。请稍后刷新工作区列表。")
        script = Path(__file__).resolve().parents[2] / "scripts" / "native_library.py"
        env = {**os.environ, "BEAMWEFT_NO_DOTENV": "1", "BEAMWEFT_DATA_DIR": str(root)}
        for name in ("BEAMWEFT_SHELL_DIRECTORY", "BEAMWEFT_SHELL_CAPABILITY", "BEAMWEFT_MCP_PORT"):
            env.pop(name, None)
        process = subprocess.Popen([sys.executable, "-I", "-X", "utf8", str(script), "--headless"],
                                   cwd=script.parent, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            if _owner_alive(path) and (record := _probe(path)):
                return _client(record)
            if process.poll() is not None:
                break
            time.sleep(.12)
        raise RuntimeError("本机工程库未能启动。请检查工作区目录权限及安装文件，或打开 BeamWeft 后重试。")


def configure(app, port, *, folder=None, case_id=None, label=None, server=None):
    """Called only by a local launcher, after it binds the actual loopback port."""
    kind = "document" if case_id is not None else "library"
    app.state.mcp_workspace = {
        "workspace_id": _workspace_id(folder or library_data_root(), kind), "kind": kind,
        "case_id": case_id, "label": label or ("工程库" if kind == "library" else "独立工程"),
        "headless": server is not None,
    }
    app.state.mcp_port = port
    app.state.mcp_server = server


def enabled():
    if os.environ.get("BEAMWEFT_MCP_ENABLED") == "0":
        return False
    return bool((os.environ.get("BEAMWEFT_SHELL_DIRECTORY") and os.environ.get("BEAMWEFT_SHELL_CAPABILITY"))
                or os.environ.get("BEAMWEFT_MCP_ENABLED") == "1" or os.environ.get("BEAMWEFT_MCP_PORT"))


def _retire_headless(path):
    record = _probe(path)
    if not record or not record["headless"]:
        return
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            status, _ = _request(record, retire=True)
        except (OSError, HTTPException):
            return
        if status != 409:
            return
        time.sleep(.25)
    raise RuntimeError("外部 Agent 正在处理工程。请在运行完成后重新打开工作台。")


async def _idle_shutdown(state):
    try:
        timeout = max(1, int(os.environ.get("BEAMWEFT_MCP_IDLE_SECONDS", "600")))
    except ValueError:
        timeout = 600
    while not state.mcp_server.should_exit:
        await asyncio.sleep(min(2, timeout))
        if not state.mcp_active and time.monotonic() - state.mcp_last_call >= timeout:
            state.mcp_server.should_exit = True


@asynccontextmanager
async def lifespan(app):
    state = app.state
    if not hasattr(state, "mcp_workspace") and enabled() and os.environ.get("BEAMWEFT_MCP_PORT"):
        configure(app, int(os.environ["BEAMWEFT_MCP_PORT"]))
    if not hasattr(state, "mcp_workspace"):
        yield
        return
    meta = state.mcp_workspace
    directory = _registry()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / (meta["workspace_id"] + ".json")
    # Never let two publishers claim the same work area. SQLite releases
    # this lease on a crash, and the next launch atomically replaces the file.
    with closing(sqlite3.connect(path.with_suffix(".owner.db"), timeout=5)) as lock:
        desktop = not meta["headless"] and meta["kind"] == "library"
        # Serialize the handoff with ensure(). A headless child never waits
        # for this lock, since its parent already holds it during startup.
        with (closing(sqlite3.connect(path.with_suffix(".launch.db"), timeout=95))
              if desktop else nullcontext()) as handoff:
            if desktop:
                handoff.execute("BEGIN IMMEDIATE")
                if _owner_alive(path):
                    await asyncio.to_thread(_retire_headless, path)
            lock.execute("BEGIN IMMEDIATE")
            state.mcp_token = secrets.token_hex(32)
            state.mcp_active = state.mcp_writing = 0
            state.mcp_last_call = time.monotonic()
            with NamedTemporaryFile("w", dir=directory, encoding="utf8", delete=False) as stream:
                json.dump({**meta, "port": state.mcp_port, "token": state.mcp_token}, stream)
            os.replace(stream.name, path)
        idle = asyncio.create_task(_idle_shutdown(state)) if meta["headless"] else None
        try:
            yield
        finally:
            state.mcp_token = None
            if idle:
                idle.cancel()
            path.unlink(missing_ok=True)


def is_mcp(path):
    return path == PREFIX or path.startswith(PREFIX + "/")


async def guard(request, call_next):
    from starlette.responses import PlainTextResponse

    state = request.app.state
    path = request.url.path
    if not is_mcp(path):
        if getattr(state, "mcp_server", None) is not None:
            return PlainTextResponse("This service only accepts local MCP requests.", status_code=403)
        return await call_next(request)
    token = getattr(state, "mcp_token", None)
    probe = path == PREFIX + "/_identify" and request.method == "GET"
    supplied = request.headers.get(HEADER, "")
    if (not token or not request.client or request.client.host != LOOPBACK
            or request.headers.get("host") != f"{LOOPBACK}:{state.mcp_port}"
            or "origin" in request.headers or "x-forwarded-for" in request.headers
            or not supplied.isascii() or not hmac.compare_digest(supplied, _proof(token) if probe else token)):
        return PlainTextResponse("Local MCP authorization required.", status_code=403)
    if state.mcp_server is not None and state.mcp_server.should_exit:
        return PlainTextResponse("Reconnecting", status_code=503)
    if probe:
        return PlainTextResponse(hmac.digest(token.encode("ascii"), b"BeamWeft workspace", "sha256").hex(),
                                 headers={"Cache-Control": "no-store"})
    if state.mcp_server is not None:
        if path == PREFIX + "/_retire" and request.method == "POST":
            if state.mcp_active:
                return PlainTextResponse("Busy", status_code=409)
            state.mcp_server.should_exit = True
            return PlainTextResponse("Closing")
    shell = getattr(state, "mcp_shell", None)
    marker = shell / f"mcp-active-{state.mcp_port}" if shell and request.method == "POST" else None
    if marker:
        marker.touch()
        state.mcp_writing += 1
    state.mcp_active += 1
    try:
        if shell and any((shell / name).exists() for name in
                         ("closing", f"closing-{state.mcp_port}", f"draining-{state.mcp_port}")):
            return PlainTextResponse("Workspace closing", status_code=503)
        return await call_next(request)
    finally:
        state.mcp_active -= 1
        state.mcp_last_call = time.monotonic()
        if marker:
            state.mcp_writing -= 1
            if not state.mcp_writing:
                marker.unlink(missing_ok=True)
