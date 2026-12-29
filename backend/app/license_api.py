"""Commercial desktop edition access at the HTTP calculation boundary."""
import re
import sqlite3

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import license_edition
from .auth.security import get_current_principal
from .commercial_license import MAX_LICENSE_SIZE, LicenseError, install_license, license_status, require_entitlement

router = APIRouter(dependencies=[Depends(get_current_principal)])


class Activation(BaseModel):
    certificate: str = Field(min_length=1, max_length=MAX_LICENSE_SIZE)


@router.get("/status")
def status():
    return license_status("desktop")


@router.post("/install")
def activate(payload: Activation):
    try:
        return install_license(payload.certificate, "desktop")
    except LicenseError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (OSError, sqlite3.Error) as exc:
        raise HTTPException(503, "无法保存许可证。请检查当前用户的应用数据目录是否可写，再导入同一文件。") from exc


# Saved results and original file downloads are GET routes. The native document picker and save
# endpoints operate on existing snapshots. Running a study, model or Agent requires a license.
READ_ONLY_POSTS = {"/api/desktop/document-picker", "/api/document/save-location", "/api/document/save",
                   "/api/cases/import-project-file", "/api/license/install"}
STOP = re.compile(r"/api/(?:agent/tasks/\d+/cancel|cases/\d+/workbench/(?:runs|external)/\d+/stop)")


async def license_middleware(request, call_next):
    path = request.url.path.rstrip("/")
    if (license_edition.COMMERCIAL_BUILD and path.startswith("/api/") and
            request.method not in {"GET", "HEAD", "OPTIONS"} and
            not (request.method == "POST" and (path in READ_ONLY_POSTS or STOP.fullmatch(path)))):
        try:
            await run_in_threadpool(require_entitlement, "desktop")
        except LicenseError as exc:
            return JSONResponse({"detail": str(exc), "code": "license_required", "reason": exc.reason},
                                status_code=402, headers={"Cache-Control": "no-store"})
    return await call_next(request)
