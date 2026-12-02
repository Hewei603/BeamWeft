"""Private, durable receipts for reviewing an external result before applying it."""
from __future__ import annotations

import json
import hashlib
import uuid
from pathlib import Path
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import text
from .config import get_settings


def lock_review(db, identity):
    """Serialize same-target reviews on PostgreSQL, including an empty batch."""
    if db.get_bind().dialect.name == "postgresql":
        key = int.from_bytes(hashlib.sha256(identity.encode()).digest()[:8], "big", signed=True)
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


def receipt_path(kind: str, receipt_id: str) -> Path:
    try:
        key = uuid.UUID(receipt_id).hex
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(404, "找不到这份预览，请重新读取。") from None
    return Path(get_settings().upload_dir) / "review-receipts" / kind / (key + ".json")


def save_receipt(kind, principal, data):
    key = uuid.uuid4().hex
    path = receipt_path(kind, key)
    path.parent.mkdir(parents=True, exist_ok=True)
    record = {**data, "owner": [principal.actor, principal.user_id],
              "captured_at": datetime.now(timezone.utc).isoformat()}
    path.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
    return key, record


def read_receipt(kind, key, principal):
    try:
        data = json.loads(receipt_path(kind, key).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        raise HTTPException(404, "这份预览已不可用，请重新读取。") from None
    if data.get("owner") != [principal.actor, principal.user_id]:
        raise HTTPException(403, "这份预览属于另一位用户，请重新读取。")
    return data
