"""Review workbook reconciliation before changing shared inventory."""
from __future__ import annotations

import hashlib
import json
import uuid
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel
from sqlalchemy.orm import Session, selectinload

from ..auth.acl import can_manage_knowledge
from ..auth.security import Principal, get_current_principal
from ..config import get_settings
from ..database import get_db
from ..inventory.importer import InventoryRefreshConflict, refresh_workbook
from ..models import AuditLog, InventoryItem, InventoryLoan
from ..observability.audit import record_audit
from ..review_receipts import lock_review, read_receipt, save_receipt

router = APIRouter()


def _access(principal):
    if not can_manage_knowledge(principal):
        raise HTTPException(403, "需要 reviewer 或 admin 权限")


def _hash(data):
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest()


def _row(item):
    data = {column.name: getattr(item, column.name) for column in InventoryItem.__table__.columns
            if column.name not in {"created_at", "updated_at", "condition_marked_at"}}
    data["coatings"] = [{column.name: getattr(coating, column.name) for column in coating.__table__.columns
                         if column.name not in {"id", "item_id"}} for coating in sorted(item.coatings, key=lambda row: row.id)]
    return data


def _batch(db, source):
    lock_review(db, "inventory:" + source)
    return [_row(row) for row in db.query(InventoryItem).options(selectinload(InventoryItem.coatings))
            .filter(InventoryItem.source_file == source).order_by(InventoryItem.id).with_for_update().all()]


def _check_target(db, source, mode, previous):
    if mode == "new" and previous:
        raise HTTPException(409, "这个批次名已存在。请选择更新该批次并审阅差异，或填写新的批次名。")
    if mode == "replace" and not previous:
        raise HTTPException(409, "所选批次已不存在，请重新选择并预览。")
    outstanding = db.query(InventoryLoan).join(InventoryItem).filter(InventoryItem.source_file == source,
                  InventoryLoan.returned_at.is_(None)).count()
    if outstanding:
        raise HTTPException(409, f"该批次还有 {outstanding} 条未归还借用记录，请先归还，再重新预览。")


def _changes(before, after):
    old = {row["id"]: row for row in before}
    new = {row["id"]: row for row in after}
    changes = []
    counts = {"added": 0, "changed": 0, "removed": 0, "unchanged": 0}
    for key in dict.fromkeys([*old, *new]):
        a, b = old.get(key), new.get(key)
        kind = "added" if a is None else "removed" if b is None else "unchanged" if a == b else "changed"
        counts[kind] += 1
        if kind != "unchanged":
            fields = [{"field": field, "before": (a or {}).get(field), "after": (b or {}).get(field)}
                      for field in dict.fromkeys([*(a or {}), *(b or {})]) if field != "id"
                      and (a or {}).get(field) != (b or {}).get(field)]
            changes.append({"kind": kind, "item_id": a["id"] if a else None,
                            "name": (b or a)["name"], "fields": fields})
    return counts, changes


def _parse(db, stored, source):
    try:
        report = refresh_workbook(db, stored, source_file=source)
        if not report.imported:
            raise ValueError("未解析到任何元件。请核对工作表及列顺序；空表不能用来清空库存。")
        return report
    except InventoryRefreshConflict as error:
        raise HTTPException(409, str(error)) from error
    except RuntimeError as error:
        raise HTTPException(501, f"服务端缺少解析依赖：{error}") from error
    except Exception as error:
        message = str(error)
        if "not a zip file" in message.lower():
            message = "文件不是有效的 XLSX 工作簿，请用 Excel 另存为 .xlsx。"
        raise HTTPException(422, "无法解析库存清单：" + message) from error


@router.post("/import/preview")
async def preview_inventory(file: UploadFile = File(...), mode: Literal["new", "replace"] = Form(...),
                            source_file: str = Form(...), db: Session = Depends(get_db),
                            principal: Principal = Depends(get_current_principal)):
    _access(principal)
    source = source_file.strip()
    if not source or len(source) > 255 or any(char in source for char in '/\\\x00'):
        raise HTTPException(422, "请填写不含目录的批次名。")
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(422, "仅支持 .xlsx 工作簿。")
    content = await file.read()
    if len(content) > get_settings().max_upload_size:
        raise HTTPException(413, "文件超过上传大小上限。")
    before = _batch(db, source)
    _check_target(db, source, mode, before)
    directory = Path(get_settings().upload_dir) / "inventory-review"
    directory.mkdir(parents=True, exist_ok=True)
    stored = directory / (uuid.uuid4().hex + ".xlsx")
    stored.write_bytes(content)
    try:
        savepoint = db.begin_nested()
        try:
            report = _parse(db, stored, source).as_dict()
            counts, changes = _changes(before, _batch(db, source))
        finally:
            savepoint.rollback()
        key, receipt = save_receipt("inventory", principal, {
            "source_file": source, "mode": mode, "filename": file.filename,
            "stored_path": str(stored), "sha256": hashlib.sha256(content).hexdigest(),
            "before_hash": _hash(before), "report": report, "counts": counts, "changes": changes,
        })
    except Exception:
        stored.unlink(missing_ok=True)
        raise
    return {key: value for key, value in receipt.items() if key not in {"owner", "stored_path", "before_hash"}} | {"preview_id": key}


class ImportConfirmation(BaseModel):
    preview_id: str
    confirm: Literal[True]


@router.post("/import/confirm")
def confirm_inventory(payload: ImportConfirmation, db: Session = Depends(get_db),
                      principal: Principal = Depends(get_current_principal)):
    _access(principal)
    receipt = read_receipt("inventory", payload.preview_id, principal)
    source = receipt["source_file"]
    lock_review(db, "inventory:" + source)
    completed = db.query(AuditLog).filter(AuditLog.action == "inventory.import",
        AuditLog.metadata_json["preview_id"].as_string() == payload.preview_id).first()
    if completed:
        return {"source_file": source, **completed.metadata_json}
    before = _batch(db, source)
    if _hash(before) != receipt["before_hash"]:
        raise HTTPException(409, "审阅后这个库存批次已变化，本次尚未导入。请重新预览最新差异。")
    _check_target(db, source, receipt["mode"], before)
    stored = Path(receipt["stored_path"])
    if not stored.is_file() or hashlib.sha256(stored.read_bytes()).hexdigest() != receipt["sha256"]:
        raise HTTPException(409, "待导入原件已变化或不可用，请重新选择文件并预览。")
    try:
        report = _parse(db, stored, source)
        counts, changes = _changes(before, _batch(db, source))
        if counts != receipt["counts"] or changes != receipt["changes"]:
            raise HTTPException(409, "元件关联状态在审阅后发生变化，请重新预览后确认。")
        record_audit(db, action="inventory.import", resource_type="inventory", resource_id=source,
                     actor=principal.actor, user_id=principal.user_id,
                     metadata=report.as_dict() | {"preview_id": payload.preview_id, "sha256": receipt["sha256"]})
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"source_file": source, **report.as_dict()}
