"""Local MCP transport. Authentication and discovery live in mcp_local."""
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..auth.acl import assert_case_edit, assert_case_view
from ..auth.security import Principal
from ..config import get_settings
from ..database import get_db
from ..models import ExperimentCase
from ..schemas import ExperimentCaseCreate
from ..workbench import external
from ..workbench.projects import ProjectRevisionConflict
from ..workbench.studies import StudyFailure
from .cases import create_case, get_case_or_404
from .scientific_json import scientific_json


def workspace(request: Request):
    meta = getattr(request.app.state, "mcp_workspace", None)
    if not meta or get_settings().require_auth:
        raise HTTPException(403, "Local workbench access is not enabled.")
    return meta


router = APIRouter(prefix="/mcp", dependencies=[Depends(workspace)])
actor = Principal(actor="mcp", role="user")


class NewCase(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=255)


class SaveDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str


def selected(case_id: int, db: Session = Depends(get_db), meta=Depends(workspace)):
    if meta.get("case_id") is not None and case_id != meta["case_id"]:
        raise HTTPException(404, "This document belongs to a different case.")
    case = get_case_or_404(case_id, db)
    assert_case_view(db, case, actor)
    return case


@router.get("/cases")
def list_cases(db: Session = Depends(get_db), meta=Depends(workspace)):
    rows = db.query(ExperimentCase.id, ExperimentCase.title)
    if meta.get("case_id") is not None:
        rows = rows.filter_by(id=meta["case_id"])
    return {"cases": [{"case_id": k, "title": t} for k, t in rows.order_by(ExperimentCase.id.desc())]}


@router.post("/cases")
def new_case(payload: NewCase, db: Session = Depends(get_db), meta=Depends(workspace)):
    if meta["kind"] != "library":
        raise HTTPException(409, "Create new projects in a library.")
    case = create_case(ExperimentCaseCreate(title=payload.title), db, actor)
    return external.state(db, meta["workspace_id"], case)


@router.get("/cases/{case_id}")
def read_case(case=Depends(selected), db: Session = Depends(get_db), meta=Depends(workspace)):
    try:
        return external.state(db, meta["workspace_id"], case)
    except ProjectRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/tools")
def list_tools(query: str = "", name: str = ""):
    return external.catalogue(name=name, query=query)


@router.post("/cases/{case_id}/trial")
async def trial(command: external.Command, request: Request, case=Depends(selected),
                db: Session = Depends(get_db), meta=Depends(workspace)):
    if command.name not in external.TRIAL:
        raise HTTPException(403, "This operation needs explicit write access via beamweft_call.")
    return await invoke(command, request, case, db, meta)


@router.post("/cases/{case_id}/tools")
async def invoke(command: external.Command, request: Request, case=Depends(selected),
                 db: Session = Depends(get_db), meta=Depends(workspace)):
    if command.name not in external.READ:
        assert_case_edit(db, case, actor)
        if scientific_json(request, {}).status_code == 406:
            raise HTTPException(406, "Accept JSON using gzip or identity before submitting a change.")
    try:
        result = await external.execute(db, meta["workspace_id"], case, command)
        return scientific_json(request, result)
    except ProjectRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, StudyFailure) as exc:
        raise HTTPException(422, str(exc)[:1600]) from exc


@router.post("/cases/{case_id}/save")
def save(payload: SaveDocument, request: Request, case=Depends(selected),
         db: Session = Depends(get_db), meta=Depends(workspace)):
    assert_case_edit(db, case, actor)
    write = getattr(request.app.state, "mcp_save_document", None)
    if meta["kind"] != "document" or write is None:
        raise HTTPException(409, "Library operations persist automatically. No writable file is attached.")
    try:
        basis = external.require_version(db, meta["workspace_id"], case, payload.version)
    except ProjectRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    db.rollback()
    return write(chain_id=basis["chain_id"], revision_id=None if basis["chain_id"] else basis["revision_id"])
