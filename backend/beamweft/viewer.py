"""Zero-dependency local HTTP + SSE Live 3D/2D Optical Bench Viewer server.

Uses only Python's standard library (``http.server`` + ``queue``) so ``beamweft viewer``
runs anywhere ``beamweft-core`` is installed without FastAPI, Uvicorn, or SQLite.
Serves the compiled React + Three.js viewer bundle (``frontend/dist/viewer.html``)
so Headless users get the exact same dark optical breadboard, real optomechanical
mounts, glowing wavelength-colored Gaussian beam cones, and 2D intensity heatmaps
as the Desktop Workbench.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import queue
import socket
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

REGISTRY_PATH = Path.home() / ".beamweft" / "viewer.json"

_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".ico": "image/x-icon",
    ".md": "text/markdown; charset=utf-8",
}


def find_dist_dir() -> Path | None:
    """Locate the built frontend dist directory containing ``viewer.html``."""
    env_dir = os.environ.get("BEAMWEFT_VIEWER_DIST")
    candidates = []
    if env_dir:
        candidates.append(Path(env_dir))
    here = Path(__file__).resolve()
    candidates.extend([
        here.parent / "viewer_assets",
        here.parents[2] / "frontend" / "dist",
        Path.cwd() / "frontend" / "dist",
    ])
    for cand in candidates:
        if (cand / "viewer.html").is_file() or (cand / "index.html").is_file():
            return cand
    return None


def _fallback_html() -> bytes:
    return (
        "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'/>"
        "<title>BeamWeft 2.0 Live Viewer</title>"
        "<style>body{margin:0;font-family:system-ui,sans-serif;background:#0f1318;color:#e6edf3;padding:24px}"
        "pre{background:#161b22;border:1px solid #2b323b;border-radius:8px;padding:16px;overflow:auto}</style></head>"
        "<body><h2>BeamWeft 2.0 Headless Live Viewer</h2>"
        "<p>Frontend bundle not built yet. Run <code>npm run build</code> in <code>frontend/</code> for the 3D/2D canvas.</p>"
        "<pre id='out'>Waiting for state...</pre>"
        "<script>const out=document.getElementById('out');"
        "fetch('/api/state').then(r=>r.json()).then(d=>out.textContent=JSON.stringify(d,null,2));"
        "const es=new EventSource('/api/events');es.onmessage=e=>{out.textContent=JSON.stringify(JSON.parse(e.data),null,2)};</script>"
        "</body></html>"
    ).encode("utf-8")


class ViewerHub:
    """Thread-safe state store, 20-step snapshot ring, and SSE broadcaster."""

    MAX_SNAPSHOTS = 20

    def __init__(self, initial_state: dict[str, Any] | None = None):
        self._lock = threading.Lock()
        self._snapshots: dict[str, dict[str, Any]] = {}
        self._snapshot_order: list[str] = []
        base: dict[str, Any] = {
            "title": "BeamWeft 2.0 · Unified Optical Bench",
            "version": 0,
            "revision": 0,
            "solveSeq": 0,
            "updated_at": time.time(),
            "clientName": "BeamWeft",
            "graph": None,
            "analysesByNode": {},
            "spatial": None,
            "run": None,
            "summary": None,
            "receiverIntensity": {},
            "events": [],
            "activeOp": None,
            "operations": [],
            "canvasEvents": [],
            "studies": [],
            "activeProbe": None,
            "stageProgress": {},
            "historyIndex": [],
            "exportBench": None,
        }
        if initial_state:
            seed = dict(initial_state)
            seed_snaps = seed.pop("_snapshots", None)
            base.update(seed)
            if isinstance(seed_snaps, list):
                for snap in seed_snaps[-self.MAX_SNAPSHOTS:]:
                    sid = str(snap.get("snapshot_id") or "")
                    if sid:
                        self._snapshots[sid] = snap
                        self._snapshot_order.append(sid)
        self._state = base
        self._subscribers: set[queue.Queue[str]] = set()

    def _broadcast_locked(self) -> None:
        payload = json.dumps(self._state, ensure_ascii=False, default=str)
        dead = []
        for q in self._subscribers:
            try:
                q.put_nowait(payload)
            except queue.Full:
                dead.append(q)
        for q in dead:
            self._subscribers.discard(q)

    def _store_snapshot_locked(self, snap: dict[str, Any]) -> None:
        sid = str(snap.get("snapshot_id") or "")
        if not sid:
            return
        if sid not in self._snapshots:
            self._snapshot_order.append(sid)
        self._snapshots[sid] = snap
        while len(self._snapshot_order) > self.MAX_SNAPSHOTS:
            oldest = self._snapshot_order.pop(0)
            self._snapshots.pop(oldest, None)

    def get_state(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def get_snapshot(self, snapshot_id: str) -> dict[str, Any] | None:
        with self._lock:
            snap = self._snapshots.get(snapshot_id)
            return dict(snap) if snap is not None else None

    def publish(self, state: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            version = int(self._state.get("version", 0)) + 1
            incoming = dict(state)
            seed_snaps = incoming.pop("_snapshots", None)
            snap_payload = incoming.pop("_captureSnapshot", None)
            if isinstance(seed_snaps, list):
                for snap in seed_snaps[-self.MAX_SNAPSHOTS:]:
                    self._store_snapshot_locked(snap)
            if isinstance(snap_payload, dict):
                self._store_snapshot_locked(snap_payload)
            self._state = {**self._state, **incoming, "version": version, "updated_at": time.time()}
            self._broadcast_locked()
            return dict(self._state)

    def patch(self, event: dict[str, Any]) -> dict[str, Any]:
        """Apply a lightweight telemetry update (op_start, stage_progress, probe, study) and push SSE immediately."""
        with self._lock:
            version = int(self._state.get("version", 0)) + 1
            next_state = dict(self._state)
            if "clientName" in event and event["clientName"]:
                next_state["clientName"] = event["clientName"]
            if "activeOp" in event:
                next_state["activeOp"] = event["activeOp"]
            if "operations" in event:
                next_state["operations"] = event["operations"]
            if "canvasEvents" in event:
                next_state["canvasEvents"] = event["canvasEvents"]
            if "stageProgress" in event:
                next_state["stageProgress"] = event["stageProgress"]
            if "activeProbe" in event:
                next_state["activeProbe"] = event["activeProbe"]
            if "studies" in event:
                next_state["studies"] = event["studies"]
            if "events" in event:
                next_state["events"] = event["events"]
            if "historyIndex" in event:
                next_state["historyIndex"] = event["historyIndex"]
            if isinstance(event.get("_captureSnapshot"), dict):
                self._store_snapshot_locked(event["_captureSnapshot"])
            next_state["version"] = version
            next_state["updated_at"] = time.time()
            self._state = next_state
            self._broadcast_locked()
            return dict(self._state)

    def subscribe(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=64)
        with self._lock:
            self._subscribers.add(q)
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._lock:
            self._subscribers.discard(q)


class LiveViewerServer:
    """Local HTTP + SSE server hosting BeamWeft's live 3D/2D optical bench viewer."""

    def __init__(self, *, host: str = "127.0.0.1", port: int = 0, dist_dir: Path | None = None,
                 initial_state: dict[str, Any] | None = None, register: bool = True):
        self.host = host
        self.dist_dir = dist_dir if dist_dir is not None else find_dist_dir()
        self.hub = ViewerHub(initial_state)
        self._register = register
        self._httpd = self._build_httpd(host, port)
        self.port = int(self._httpd.server_address[1])
        self.url = f"http://{self.host}:{self.port}"
        self._thread: threading.Thread | None = None

    def _build_httpd(self, host: str, port: int) -> ThreadingHTTPServer:
        hub = self.hub
        dist_dir = self.dist_dir

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:
                return

            def _send_bytes(self, body: bytes, content_type: str, status: int = HTTPStatus.OK) -> None:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(body)

            def _send_json(self, obj: Any, status: int = HTTPStatus.OK) -> None:
                self._send_bytes(
                    json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8"),
                    "application/json; charset=utf-8",
                    status=status,
                )

            def do_OPTIONS(self) -> None:
                self.send_response(HTTPStatus.NO_CONTENT)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.end_headers()

            def do_GET(self) -> None:
                path = self.path.split("?", 1)[0]
                if path == "/api/health":
                    self._send_json({"ok": True, "mode": "beamweft-live-viewer", "version": hub.get_state().get("version", 0)})
                    return
                if path == "/api/state":
                    self._send_json(hub.get_state())
                    return
                if path.startswith("/api/snapshot/"):
                    sid = path.removeprefix("/api/snapshot/").strip("/")
                    snap = hub.get_snapshot(sid)
                    if snap is None:
                        self._send_json({"error": "snapshot_not_found", "snapshot_id": sid}, status=HTTPStatus.NOT_FOUND)
                    else:
                        self._send_json(snap)
                    return
                if path == "/api/export.json":
                    st = hub.get_state()
                    doc = st.get("exportBench") or {
                        "format": st.get("format") or "beamweft.bench.v1",
                        "title": st.get("title") or "BeamWeft Bench",
                        "wavelength_nm": st.get("wavelength_nm") or 1064.0,
                        "compiled_graph": st.get("graph"),
                        "summary": st.get("summary"),
                    }
                    raw = (json.dumps(doc, indent=2, ensure_ascii=False, default=str) + "\n").encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Disposition", 'attachment; filename="beamweft-bench.beamweft.json"')
                    self.send_header("Content-Length", str(len(raw)))
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.wfile.write(raw)
                    return
                if path == "/api/events":
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Connection", "keep-alive")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    q = hub.subscribe()
                    try:
                        initial = json.dumps(hub.get_state(), ensure_ascii=False, default=str)
                        self.wfile.write(f"data: {initial}\n\n".encode("utf-8"))
                        self.wfile.flush()
                        while True:
                            try:
                                payload = q.get(timeout=15.0)
                                self.wfile.write(f"data: {payload}\n\n".encode("utf-8"))
                                self.wfile.flush()
                            except queue.Empty:
                                self.wfile.write(b": heartbeat\n\n")
                                self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                        pass
                    finally:
                        hub.unsubscribe(q)
                    return

                # Serve static compiled viewer assets.
                if dist_dir is None:
                    self._send_bytes(_fallback_html(), "text/html; charset=utf-8")
                    return
                rel = "viewer.html" if path in ("", "/", "/viewer", "/viewer.html") else path.lstrip("/")
                target = (dist_dir / rel).resolve()
                if not target.is_relative_to(dist_dir.resolve()) or not target.is_file():
                    fallback = dist_dir / "viewer.html"
                    if fallback.is_file() and not rel.startswith("assets/"):
                        target = fallback
                    else:
                        self._send_json({"error": "not_found"}, status=HTTPStatus.NOT_FOUND)
                        return
                mime = _MIME_TYPES.get(target.suffix.lower(), "application/octet-stream")
                self._send_bytes(target.read_bytes(), mime)

            def do_POST(self) -> None:
                path = self.path.split("?", 1)[0]
                if path not in ("/api/state", "/api/event"):
                    self._send_json({"error": "not_found"}, status=HTTPStatus.NOT_FOUND)
                    return
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    data = json.loads(raw.decode("utf-8"))
                except ValueError:
                    self._send_json({"error": "invalid_json"}, status=HTTPStatus.BAD_REQUEST)
                    return
                if not isinstance(data, dict):
                    self._send_json({"error": "expected_object"}, status=HTTPStatus.BAD_REQUEST)
                    return
                updated = hub.publish(data) if path == "/api/state" else hub.patch(data)
                self._send_json({"ok": True, "version": updated["version"]})

        server = ThreadingHTTPServer((host, port), Handler)
        server.daemon_threads = True
        return server

    def start(self, *, open_browser: bool = False) -> str:
        if self._thread is not None:
            return self.url
        self._thread = threading.Thread(target=self._httpd.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True)
        self._thread.start()
        if self._register:
            self._write_registry()
        if open_browser:
            try:
                webbrowser.open(self.url)
            except Exception:
                pass
        return self.url

    def publish(self, state: dict[str, Any]) -> dict[str, Any]:
        return self.hub.publish(state)

    def stop(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        if self._register:
            self._clear_registry()

    def _write_registry(self) -> None:
        try:
            REGISTRY_PATH.parent.mkdir(parents=True, exist_ok=True)
            REGISTRY_PATH.write_text(
                json.dumps({"url": self.url, "port": self.port, "pid": os.getpid(), "started_at": time.time()}, indent=2),
                encoding="utf-8",
            )
        except OSError:
            pass

    def _clear_registry(self) -> None:
        try:
            if REGISTRY_PATH.is_file():
                meta = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
                if meta.get("pid") == os.getpid() and meta.get("port") == self.port:
                    REGISTRY_PATH.unlink(missing_ok=True)
        except (OSError, ValueError):
            pass


_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def discover_live_viewer(timeout: float = 0.8) -> str | None:
    """Return the URL of a currently running local ``beamweft viewer`` if reachable."""
    if not REGISTRY_PATH.is_file():
        return None
    try:
        meta = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
        url = meta.get("url")
        if not isinstance(url, str) or not url.startswith("http://127.0.0.1:"):
            return None
        with _LOCAL_OPENER.open(url + "/api/health", timeout=timeout) as resp:
            if resp.status == 200:
                return url
    except (OSError, ValueError, urllib.error.URLError, socket.timeout):
        return None
    return None


def push_to_viewer(state: dict[str, Any], *, url: str | None = None, timeout: float = 5.0) -> bool:
    """Push a unified optical bench snapshot to a running live viewer."""
    target = url or discover_live_viewer()
    if not target:
        return False
    body = json.dumps(state, ensure_ascii=False, default=str).encode("utf-8")
    req = urllib.request.Request(
        target.rstrip("/") + "/api/state",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with _LOCAL_OPENER.open(req, timeout=timeout) as resp:
            return resp.status == 200
    except (OSError, urllib.error.URLError, socket.timeout):
        return False


def push_viewer_event(event: dict[str, Any], *, url: str | None = None, timeout: float = 2.0) -> bool:
    """Push a lightweight incremental telemetry patch (op_start, stage_progress, probe, study) to the live viewer."""
    target = url or discover_live_viewer()
    if not target:
        return False
    body = json.dumps(event, ensure_ascii=False, default=str).encode("utf-8")
    req = urllib.request.Request(
        target.rstrip("/") + "/api/event",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with _LOCAL_OPENER.open(req, timeout=timeout) as resp:
            return resp.status == 200
    except (OSError, urllib.error.URLError, socket.timeout):
        return False
