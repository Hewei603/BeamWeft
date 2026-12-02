"""Serve the installed workbench and its API on one private loopback socket."""
import asyncio
import os
from pathlib import Path
import socket
import sys

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "backend"))
from app.storage_paths import database_path, library_data_root


def main():
    import uvicorn
    from starlette.middleware.trustedhost import TrustedHostMiddleware
    from starlette.responses import PlainTextResponse
    from app.desktop_session import bind_shell, watch_shell
    from app.desktop_ui import DesktopFrontend, desktop_assets

    root = library_data_root()
    root.mkdir(parents=True, exist_ok=True)
    os.environ.update(DATABASE_URL="sqlite:///" + database_path(root).as_posix(),
                      UPLOAD_DIR=str(root / "uploads"), VECTOR_STORE_DIR=str(root / "vector_store"),
                      MIGRATE_LEGACY_ON_START="false", AUTO_CREATE_TABLES="true", REQUIRE_AUTH="false",
                      RETRIEVAL_BACKEND="sql_json", CORS_ORIGINS="[]", BEAMWEFT_DESKTOP_UI="1")
    from app.main import app

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        origin = f"http://127.0.0.1:{port}"
        ui = DesktopFrontend(desktop_assets(root), f'<meta name="beamweft-api-origin" content="{origin}">')

        @app.middleware("http")
        async def library(request, call_next):
            if request.headers.get("origin") not in (None, origin):
                return PlainTextResponse("Open this library in BeamWeft.", status_code=403)
            path = request.url.path
            if request.method in {"GET", "HEAD"} and not (path == "/api" or path.startswith("/api/") or path == "/health"):
                return await ui.response(request)
            return await call_next(request)

        app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])
        bind_shell(app, port)
        sock.listen(64)
        print(origin + "/", flush=True)
        server = uvicorn.Server(uvicorn.Config(app, proxy_headers=False, log_level="warning"))
        watch_shell(server, port)
        asyncio.run(server.serve(sockets=[sock]))


if __name__ == "__main__":
    main()
