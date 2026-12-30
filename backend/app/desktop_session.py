"""Authorize requests from the WebView that owns a packaged desktop session."""
import hmac
import os
from pathlib import Path
from threading import Event, Thread

from starlette.responses import PlainTextResponse
from .mcp import local as mcp_local


def bind_shell(app, port, document=None):
    capability = os.environ.get("BEAMWEFT_SHELL_CAPABILITY")
    session = os.environ.get("BEAMWEFT_SHELL_DIRECTORY")
    if not capability or not session:
        return

    @app.middleware("http")
    async def shell_only(request, call_next):
        if mcp_local.is_mcp(request.url.path) and getattr(app.state, "mcp_token", None):
            # The MCP middleware verifies the independent token even when
            # the caller holds this window's capability.
            return await call_next(request)
        # The native document registry checks this one read-only identity endpoint.
        if request.url.path != "/.well-known/beamweft-case" and not hmac.compare_digest(
            request.headers.get("x-beamweft-window", ""), capability
        ):
            return PlainTextResponse("Open this project in its BeamWeft window.", status_code=403)
        return await call_next(request)

    workspace = Path(session)
    for name in ("closing", "draining", "mcp-active"):
        (workspace / f"{name}-{port}").unlink(missing_ok=True)
    app.state.mcp_shell = workspace
    record = workspace / f"{port}.document"
    if document is not None:
        record.write_text(str(document), encoding="utf-8")
    else:
        record.unlink(missing_ok=True)
    (workspace / str(port)).write_text(str(os.getpid()), encoding="ascii")


def watch_shell(server, port):
    """Allow SQLite and running request handlers to close before the host job ends."""
    directory = os.environ.get("BEAMWEFT_SHELL_DIRECTORY")
    if not directory:
        return
    session = Path(directory)
    def watch():
        tick = Event()
        while not server.should_exit:
            if (session / "closing").exists() or (session / f"closing-{port}").exists():
                (session / str(port)).unlink(missing_ok=True)
                server.should_exit = True
                return
            tick.wait(.25)
    Thread(target=watch, daemon=True).start()
