"""Loopback-only controls for the active case's managed research folder."""
import os
import subprocess
import sys
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..auth.acl import assert_case_edit
from ..auth.security import Principal, get_current_principal
from ..database import get_db
from ..workbench import research_workspace as files
from ..workbench.workspace_library import inventory_export
from .cases import get_case_or_404
from .desktop_documents import browser_upload_available, local_browser_origin

router = APIRouter()


class NoOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SyncRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    paths: list[Annotated[str, Field(min_length=1, max_length=2048)]] | None = Field(
        default=None, max_length=files.MAX_BATCH_FILES)


class IncludeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    attachment_ids: list[Annotated[int, Field(gt=0)]] = Field(min_length=1, max_length=files.MAX_BATCH_FILES)


def local_workspace_request(request):
    return (files.desktop_available() and browser_upload_available(request)
            and ((request.method == "GET" and "origin" not in request.headers) or local_browser_origin(request)))


def _case(db, request, case_id, principal):
    if not local_workspace_request(request):
        raise HTTPException(403, "请从本机桌面工作台访问工作区。")
    case = get_case_or_404(case_id, db)
    assert_case_edit(db, case, principal)
    return case


def _open_folder(folder):
    if sys.platform == "win32":
        os.startfile(str(folder), "explore")
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _pick_folder():
    # Keep Tk on its own main thread. No file selection goes through the model.
    program = """
from tkinter import Tk, filedialog
window = Tk()
window.withdraw()
try:
    selected = filedialog.askdirectory(parent=window, mustexist=True, title='选择当前工程的科研工作区')
    print(selected or '')
finally:
    window.destroy()
"""
    result = subprocess.run([sys.executable, "-I", "-X", "utf8", "-c", program], check=True,
                            capture_output=True, encoding="utf-8", timeout=300,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return result.stdout.rstrip("\r\n")


@router.post("/{case_id}/workspace/choose")
def choose_workspace(case_id: int, request: Request, body: NoOptions, db: Session = Depends(get_db),
                     principal: Principal = Depends(get_current_principal)):
    case = _case(db, request, case_id, principal)
    if db.get(files.WorkspaceBinding, case.id):
        raise HTTPException(409, "工程已启用工作区，请刷新。")
    try:
        folder = _pick_folder()
        if not folder:
            return {"selected": False}
        root = files.link_workspace(db, case, folder)
        db.commit()
        return {"selected": True, "root": str(root)}
    except (OSError, subprocess.SubprocessError):
        raise HTTPException(503, "无法打开本机文件夹选择器。") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/{case_id}/workspace/disconnect")
def disconnect_workspace(case_id: int, request: Request, body: NoOptions, db: Session = Depends(get_db),
                         principal: Principal = Depends(get_current_principal)):
    case = _case(db, request, case_id, principal)
    binding = db.get(files.WorkspaceBinding, case.id)
    if not binding or not binding.linked_folder:
        raise HTTPException(409, "当前工程没有关联已有文件夹。")
    db.delete(binding)
    db.commit()
    return {"disconnected": True}


@router.get("/{case_id}/workspace")
def index(case_id: int, request: Request, response: Response, db: Session = Depends(get_db),
          principal: Principal = Depends(get_current_principal)):
    response.headers["Cache-Control"] = "no-store"
    if not local_workspace_request(request):
        return {"available": False, "enabled": False, "root": None, "files": [], "truncated": False}
    case = _case(db, request, case_id, principal)
    binding = db.get(files.WorkspaceBinding, case.id)
    link = binding.linked_folder if binding else None
    try:
        result = files.workspace_index(db, case)
        return {**result, **({"linked": True} if link else {}),
                "root": str(files.workspace_root(db, case)) if result["enabled"] else None}
    except ValueError as exc:
        if link:
            return {"available": True, "enabled": True, "linked": True, "files": [], "truncated": False,
                    "root": link["path"], "unavailable": str(exc)}
        raise HTTPException(409, str(exc)) from exc


def _enable(db, case):
    try:
        root = files.enable_workspace(db, case)
        db.commit()
        return root
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/{case_id}/workspace/open")
def open_workspace(case_id: int, request: Request, body: NoOptions | None = None, db: Session = Depends(get_db),
                   principal: Principal = Depends(get_current_principal)):
    folder = _enable(db, _case(db, request, case_id, principal))
    try:
        _open_folder(folder)
    except (OSError, NotImplementedError):
        raise HTTPException(503, "无法启动文件管理器，请刷新后复制工作区路径。") from None
    return {"opened": True, "root": str(folder)}


def _apply(db, case, operation, inputs):
    _enable(db, case)
    try:
        result = operation(db, case, inputs)
        db.commit()
        return result
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/{case_id}/workspace/sync")
def sync(case_id: int, request: Request, body: SyncRequest, db: Session = Depends(get_db),
         principal: Principal = Depends(get_current_principal)):
    return _apply(db, _case(db, request, case_id, principal), files.sync_files, body.paths)


@router.post("/{case_id}/workspace/include")
def include(case_id: int, request: Request, body: IncludeRequest, db: Session = Depends(get_db),
            principal: Principal = Depends(get_current_principal)):
    return _apply(db, _case(db, request, case_id, principal), files.include_files, body.attachment_ids)


@router.post("/{case_id}/workspace/inventory")
def inventory(case_id: int, request: Request, body: NoOptions | None = None, db: Session = Depends(get_db),
              principal: Principal = Depends(get_current_principal)):
    case = _case(db, request, case_id, principal)
    _enable(db, case)
    content, count = inventory_export(db, case, principal)
    name = datetime.now().strftime("元件库-%Y%m%d-%H%M%S-%f.csv")
    try:
        # BOM lets desktop spreadsheet software open Chinese names directly.
        result = files.write_output(db, case, name, "\ufeff" + content, folder="元件库")
        db.commit()
        return {**result, "count": count}
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
