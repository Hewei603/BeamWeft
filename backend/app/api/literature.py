"""Standalone literature search endpoint.

Backs the 文献检索 page: a quick lookup without creating a case first. The
case-module and agent paths reuse the same service, so all three entries give
identical results for identical inputs.
"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth.security import Principal, get_current_principal
from ..literature import run_literature_search
from ..database import get_db
from ..models import CaseModule
from ..review_receipts import lock_review, save_receipt, read_receipt
from ..auth.acl import assert_case_edit
from .case_modules import _get_case_or_404, _save_module_generated_content
from ..schemas import CaseModuleResponse
from ..observability.audit import record_audit

router = APIRouter()


class LiteratureSearchRequest(BaseModel):
    query: str = Field(..., min_length=1)
    year_from: int | None = None
    max_results: int | None = None
    sort: str = Field(default="relevance", pattern="^(relevance|citations|year)$")
    sources: str | None = None  # csv override; None = settings default


@router.post("/search")
async def search_literature(
    payload: LiteratureSearchRequest,
    principal: Principal = Depends(get_current_principal),
):
    """Search without a case, retaining a private receipt for later archiving."""
    _ = principal  # every /api route carries a principal (ACL audit invariant)
    config = payload.model_dump(exclude_none=True)
    # Off the event loop: this is a network call with an ~8s worst case.
    result = await asyncio.to_thread(run_literature_search, config)
    if result.get("status") != "completed":
        return result
    key, receipt = save_receipt("literature", principal, {"config": config, "result": result})
    return {**result, "snapshot_id": key, "searched_at": receipt["captured_at"], "search_config": config}


class LiteratureArchiveRequest(BaseModel):
    case_id: int
    snapshot_id: str
    paper_indices: list[int] | None = Field(default=None, min_length=1, max_length=50)


@router.post("/archive", response_model=CaseModuleResponse)
def archive_literature(payload: LiteratureArchiveRequest, db: Session = Depends(get_db),
                       principal: Principal = Depends(get_current_principal)):
    """Archive the reviewed receipt verbatim; never issue a second search."""
    case = _get_case_or_404(db, payload.case_id)
    assert_case_edit(db, case, principal)
    receipt = read_receipt("literature", payload.snapshot_id, principal)
    lock_review(db, f"literature:{case.id}:{payload.snapshot_id}")
    if receipt["result"].get("status") != "completed":
        raise HTTPException(422, "只有已完成的检索结果可以归档。")
    papers = receipt["result"].get("papers", [])
    indices = sorted(set(payload.paper_indices)) if payload.paper_indices is not None else None
    if indices is not None and any(index < 0 or index >= len(papers) for index in indices):
        raise HTTPException(422, "所选文献不属于这份检索结果，请重新选择。")
    if indices == list(range(len(papers))):
        indices = None
    candidates = db.query(CaseModule).filter(CaseModule.case_id == case.id,
        CaseModule.module_type == "literature_search",
        CaseModule.config_json["snapshot_id"].as_string() == payload.snapshot_id).all()
    existing = next((module for module in candidates if module.config_json.get("paper_indices") == indices), None)
    if existing:
        return existing
    result = {**receipt["result"], "searched_at": receipt["captured_at"],
              "snapshot_id": payload.snapshot_id, "archive_origin": "reviewed_search_snapshot"}
    if indices is not None:
        bibliography = result.get("bibliography", [])
        result = {**result, "papers": [papers[index] for index in indices],
                  "bibliography": [bibliography[index] for index in indices if index < len(bibliography)],
                  "search_summary": result.get("summary"), "search_result_count": len(papers),
                  "summary": f"从检索「{result['query']}」收藏 {len(indices)}/{len(papers)} 篇文献。"}
    module = CaseModule(case_id=case.id, module_type="literature_search", title="文献检索 · " + result["query"][:180],
                        status="completed", config_json={**receipt["config"], "snapshot_id": payload.snapshot_id, "paper_indices":indices},
                        result_json=result)
    db.add(module)
    db.flush()
    generated = _save_module_generated_content(db, module, result)
    module.result_json = {**result, "generated_content_id": generated.id}
    record_audit(db, action="literature.archive_snapshot", resource_type="case_module", resource_id=str(module.id),
                 actor=principal.actor, user_id=principal.user_id)
    db.commit()
    db.refresh(module)
    return module
