"""Open a local file chosen through the desktop launcher."""
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request

from ..config import get_settings
from ..auth.security import get_current_principal

router = APIRouter(dependencies=[Depends(get_current_principal)])


def available(request):
    native_shell = bool(os.environ.get("BEAMWEFT_SHELL_DIRECTORY")
                        or os.environ.get("BEAMWEFT_NATIVE_PICKER") == "1")
    return (os.environ.get("BEAMWEFT_DESKTOP_UI") == "1"
            and native_shell
            and request.client and request.client.host in {"::1", "127.0.0.1"}
            and request.url.hostname in {"127.0.0.1", "localhost", "::1"}
            and not get_settings().require_auth)


def browser_upload_available(request):
    return bool(request.client and request.client.host in {"::1", "127.0.0.1"}
                and request.url.hostname in {"127.0.0.1", "localhost", "::1"}
                and not get_settings().require_auth)


def local_browser_origin(request):
    origin = request.headers.get("origin", "")
    try:
        hostname = urlsplit(origin).hostname
    except ValueError:
        return False
    return hostname in {"127.0.0.1", "localhost", "::1"} and origin in [
        str(request.base_url).rstrip("/"), *get_settings().cors_origins
    ]


@router.get("/document-picker")
def picker_status(request: Request):
    return {"available": bool(available(request)), "browser_upload_available": browser_upload_available(request)}


@router.post("/document-picker")
def open_document(request: Request):
    if not available(request) or not local_browser_origin(request):
        raise HTTPException(403, "请从本机工作台打开工程文件。")
    return {"url": launch_document()}


def launch_document(path=None, root=None):
    script = Path(__file__).resolve().parents[2] / "scripts" / "open_case_bundle.py"
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"}
    runtime_options = ["-I", "-X", "utf8"] if env.get("BEAMWEFT_SHELL_DIRECTORY") else []
    # Resolve the same assets as the main launcher. The resolver reuses the
    # source cache or verifies the distribution manifest before serving it.
    args = [sys.executable, *runtime_options, str(script), "--no-browser", "--build-frontend"]
    if path is not None:
        args.append(str(path))
    if root is not None:
        args.extend(["--root", str(root)])
    child = subprocess.Popen(args,
                             stdout=subprocess.PIPE, encoding="utf-8", errors="replace", env=env,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    with child.stdout as output:
        for line in output:
            if re.fullmatch(r"http://127\.0\.0\.1:\d+/cases/\d+(?:\?(?:model_revision|chain|study)=[1-9]\d*)?", line.strip()):
                return line.strip()
            if line.startswith("OPEN_ERROR "):
                raise HTTPException(422, line[11:].strip())
    if child.wait():
        raise HTTPException(422, "工程未能打开。请检查文件完整性和本机前端程序。")
    return None
