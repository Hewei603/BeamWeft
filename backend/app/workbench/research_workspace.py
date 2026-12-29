"""Opt-in desktop file exchange. Only relative names and attachment IDs reach model tools.

The caller owns the SQLAlchemy session and must commit successful operations.
File creation is exclusive. A process interruption can leave a new file in the
workspace, so a later sync can recover it without touching the user's originals.
"""
from __future__ import annotations

import hashlib
import mimetypes
import os
import re
import stat
import uuid
from pathlib import Path

from sqlalchemy import JSON, Column, ForeignKey, Integer, String, event, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import object_session

from ..attachment_files import IMAGE_EXTENSIONS, TEXT_EXTENSIONS, archive_location
from ..config import get_settings
from ..database import Base
from ..models import Attachment, ExperimentCase
from ..observability.audit import record_audit
from ..storage_paths import library_data_root


class WorkspaceBinding(Base):
    """Installation-local capability, never serialized in a .beamweft package."""

    __tablename__ = "workspace_bindings"
    case_id = Column(Integer, ForeignKey("experiment_cases.id", ondelete="CASCADE"), primary_key=True)
    directory_id = Column(String(32), nullable=False, unique=True)
    linked_folder = Column(JSON, nullable=True)


@event.listens_for(ExperimentCase, "after_delete")
def _forget_binding(mapper, connection, case):
    # Some older desktop database connections do not enforce SQLite FKs.
    # Forget the association only. Never delete local files with a case.
    if desktop_available() and connection.dialect.name == "sqlite":
        table = WorkspaceBinding.__table__
        connection.execute(table.delete().where(table.c.case_id == case.id))


MAX_FILES = 2048
MAX_BATCH_FILES = 256
MAX_BATCH_BYTES = 128 * 1024**2
MAX_OUTPUT_BYTES = 2 * 1024**2
_OUTPUT_FORMATS = {".txt", ".md", ".csv", ".json"}
_INPUT_FORMATS = TEXT_EXTENSIONS | IMAGE_EXTENSIONS | {
    ".xlsx", ".docx", ".pptx", ".dat", ".asc", ".xyz", ".mat", ".npy", ".npz", ".h5", ".hdf5",
    ".xml", ".yaml", ".yml", ".bib", ".ris", ".tex", ".zem", ".zmx", ".agf", ".oslo",
}
_RESERVED = re.compile(r"(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)", re.I)
_BAD_PATH = "请选择工作区内的普通文件，不能使用绝对路径、隐藏项、特殊设备或链接。"
_IO_ERROR = "工作区文件不可用，请检查文件是否仍存在、正在写入或被占用。"


def desktop_available():
    return os.environ.get("BEAMWEFT_DESKTOP_UI") == "1" and not get_settings().require_auth


def _safe_stat(path, *, directory=False):
    info = path.lstat()
    if (stat.S_ISLNK(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or (directory and not stat.S_ISDIR(info.st_mode))
            or (not directory and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1))):
        raise ValueError(_BAD_PATH)
    return info


def _directory(parent, name, create=False):
    path = parent / name
    if create:
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
    _safe_stat(path, directory=True)
    return path


def _folder_identity(path):
    """Pin an explicitly selected directory. Reject a changed or redirected root."""
    if (not path.is_absolute() or path.drive.startswith("\\\\") or path == path.parent
            or path == Path.home() or ".." in path.parts):
        raise ValueError("请选择一个本机项目子目录。")
    try:
        for parent in reversed(path.parents):
            _safe_stat(parent, directory=True)
        info = _safe_stat(path, directory=True)
    except OSError:
        raise ValueError(_IO_ERROR) from None
    return {"path": str(path), "dev": info.st_dev, "ino": info.st_ino}


def link_workspace(db, case, folder):
    """Only accept a user's native picker selection, never a path in an API payload."""
    if not desktop_available() or db.get_bind().dialect.name != "sqlite":
        raise ValueError("请从本机桌面工作台关联文件夹。")
    identity = _folder_identity(Path(folder))
    result = db.execute(insert(WorkspaceBinding).values(
        case_id=case.id, directory_id=uuid.uuid4().hex, linked_folder=identity,
    ).on_conflict_do_nothing(index_elements=["case_id"]))
    if not result.rowcount:
        raise ValueError("工程已启用工作区，请刷新。")
    return Path(folder)


def _workspace_root(db, case, *, enable=False):
    if not desktop_available() or db is None or db.get_bind().dialect.name != "sqlite":
        return None
    if enable:
        # The caller explicitly chose to use a local folder. SQLite arbitrates
        # concurrent first opens, and imported record IDs never select a folder.
        db.execute(insert(WorkspaceBinding).values(case_id=case.id, directory_id=uuid.uuid4().hex)
                   .on_conflict_do_nothing(index_elements=["case_id"]))
    binding = db.get(WorkspaceBinding, case.id)
    if not binding:
        return None
    if not re.fullmatch(r"[a-f0-9]{32}", binding.directory_id):
        raise ValueError("工作区记录无效。")
    if binding.linked_folder is not None:
        path = Path(binding.linked_folder["path"])
        if _folder_identity(path) != binding.linked_folder:
            raise ValueError("所选文件夹已被替换，请断开后重新选择。")
        return path
    library = library_data_root()
    if library.drive.startswith("\\\\"):
        raise ValueError("请使用本机资料库。")
    try:
        if enable:
            library.mkdir(exist_ok=True, parents=True)
        parent = _directory(library, "workspaces", enable)
        return _directory(parent, f"case-{case.id}-{binding.directory_id}", enable)
    except FileNotFoundError:
        if not enable:
            return None
        raise ValueError(_IO_ERROR) from None
    except OSError:
        raise ValueError(_IO_ERROR) from None


def enable_workspace(db, case):
    """Only the local, origin-checked user API may enable a workspace."""
    root = _workspace_root(db, case, enable=True)
    if not root:
        raise ValueError("请从本机桌面工作台启用工作区。")
    return root


def workspace_enabled(case):
    try:
        return _workspace_root(object_session(case), case) is not None
    except ValueError:
        return False


def workspace_root(db, case):
    root = _workspace_root(db, case)
    if not root:
        raise ValueError("请先在本机桌面工作台启用当前工程的工作区。")
    return root


def _write_root(db, case):
    root = workspace_root(db, case)
    # Serialize attachment lookup with insertion. Desktop SQLite sessions
    # otherwise begin their write transaction only after the existence check.
    binding = db.get(WorkspaceBinding, case.id)
    locked = db.execute(update(WorkspaceBinding).where(WorkspaceBinding.case_id == case.id,
                        WorkspaceBinding.directory_id == binding.directory_id)
                        .values(directory_id=WorkspaceBinding.directory_id))
    if not locked.rowcount:
        raise ValueError("工程工作区已变更，请重新打开。")
    return root


def _parts(path):
    if not isinstance(path, str) or len(path) > 2048:
        raise ValueError(_BAD_PATH)
    parts = path.split("/")
    if len(parts) > 16 or any(
            not p or len(p) > 255 or p.startswith(".") or p.endswith((" ", "."))
            or not p.isprintable() or _RESERVED.match(p) or re.search(r'[\\:*?"<>|]', p) for p in parts):
        raise ValueError(_BAD_PATH)
    return parts


def workspace_folder(root, relative):
    """Recognize a directory request using the same containment checks as files."""
    if relative in (None, ".", "./"):
        return ""
    relative = relative.removesuffix("/")
    try:
        for part in _parts(relative):
            path = root / part
            if not stat.S_ISDIR(path.lstat().st_mode):
                return None
            root = _directory(root, part)
    except OSError:
        return None
    return relative + "/"


def _file(root, relative, *, create=False):
    parts = _parts(relative)
    if Path(parts[-1]).suffix.lower() not in _INPUT_FORMATS:
        raise ValueError("此格式不支持工作区同步，请通过工程附件单独归档。")
    for part in parts[:-1]:
        root = _directory(root, part, create)
    return root / parts[-1]


def _limit():
    return min(50 * 1024**2, get_settings().max_upload_size)


def _read(path, budget):
    """Bound input, verify the opened identity, and use these very bytes for archiving."""
    before = _safe_stat(path)
    if before.st_size > _limit():
        raise ValueError("文件超过工程单件大小限制。")
    if before.st_size > budget:
        raise ValueError("本批资料超过大小限制，请分批同步。")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        opened = os.fstat(stream.fileno())
        if opened.st_nlink != 1 or not os.path.samestat(before, opened):
            raise ValueError(_BAD_PATH)
        data = stream.read(before.st_size + 1)
        after = _safe_stat(path)
        if (not os.path.samestat(opened, after) or before.st_mtime_ns != after.st_mtime_ns
                or len(data) != after.st_size or len(data) != before.st_size):
            raise ValueError("文件正在变化，请保存后再同步。")
    return data


def _create(path, data):
    with path.open("xb") as handle:
        opened = os.fstat(handle.fileno())
        if opened.st_nlink != 1 or not os.path.samestat(_safe_stat(path), opened):
            raise ValueError(_BAD_PATH)
        handle.write(data)


def _scan(root):
    rows, pending, visited = [], [("", root)], 0
    while pending:
        prefix, folder = pending.pop()
        _safe_stat(folder, directory=True)
        with os.scandir(folder) as entries:
            for entry in entries:
                visited += 1
                if visited > MAX_FILES * 8 or len(rows) >= MAX_FILES:
                    return rows, True
                if entry.name.startswith("."):
                    continue
                relative = prefix + entry.name
                try:
                    _parts(relative)
                    path = Path(entry.path)
                    if entry.is_dir(follow_symlinks=False):
                        _safe_stat(path, directory=True)
                        pending.append((relative + "/", path))
                        continue
                    size = _safe_stat(path).st_size
                    status = ("unsupported" if path.suffix.lower() not in _INPUT_FORMATS else
                              "too_large" if size > _limit() else "new")
                except (OSError, ValueError):
                    size, status = 0, "unsupported"
                rows.append({"path": relative, "size": size, "status": status})
    return rows, False


def _receipts(db, case_id, names):
    if not names:
        return {}
    result = {}
    rows = db.query(Attachment.id, Attachment.relative_path, Attachment.filename, Attachment.content_hash).filter(
        Attachment.case_id == case_id)
    wanted = set(names)
    for key, relative, name, digest in rows:
        if (relative or name) in wanted:
            result.setdefault(relative or name, {})[(digest or "").lower()] = key
    return result


def workspace_index(db, case):
    """Read-only, bounded inventory. Never expose the host path to a provider."""
    root = _workspace_root(db, case)
    reply = {"available": desktop_available() and db.get_bind().dialect.name == "sqlite",
             "enabled": bool(root), "files": [], "truncated": False}
    if not root:
        return reply
    try:
        rows, reply["truncated"] = _scan(root)
    except OSError:
        raise ValueError(_IO_ERROR) from None
    receipts = _receipts(db, case.id, [row["path"] for row in rows])
    budget = MAX_BATCH_BYTES
    for row in sorted(rows, key=lambda item: item["path"].casefold()):
        path = row["path"]
        if path in receipts and row["status"] == "new":
            if row["size"] > budget:
                reply["truncated"] = True
                continue
            try:
                data = _read(_file(root, path), budget)
                budget -= len(data)
                digest = hashlib.sha256(data).hexdigest()
                if digest in receipts[path]:
                    row.update(status="synced", attachment_id=receipts[path][digest], sha256=digest)
                else:
                    row["status"] = "changed"
            except (ValueError, OSError):
                row["status"] = "unsupported"
        reply["files"].append(row)
    return reply


def _archive(db, case_id, path, data, receipts):
    digest = hashlib.sha256(data).hexdigest()
    previous = receipts.get(path, {}).get(digest)
    row = {"path": path, "status": "synced", "size": len(data), "sha256": digest}
    if previous is not None:
        return {**row, "attachment_id": previous, "created": False}
    name, logical = archive_location(path.rsplit("/", 1)[-1], path)
    destination = Path(get_settings().upload_dir)
    destination.mkdir(exist_ok=True, parents=True)
    _safe_stat(destination, directory=True)
    target = destination / (uuid.uuid4().hex + Path(name).suffix.lower())
    # Stable retry identity, even across simultaneous imports of the same bytes.
    key = str(uuid.uuid5(uuid.NAMESPACE_URL, f"beamweft-workspace/{case_id}/{logical}/{digest}"))
    item = Attachment(case_id=case_id, filename=name, relative_path=logical, filepath=str(target),
                      content_hash=digest, upload_id=key, file_type=mimetypes.guess_type(name)[0] or "application/octet-stream")
    _create(target, data)
    try:
        db.add(item)
        db.flush()
    except Exception:
        target.unlink(missing_ok=True)
        raise
    record_audit(db, action="attachment.upload", resource_type="attachment", resource_id=str(item.id),
                 metadata={"source": "workspace", "sha256": digest})
    return {**row, "attachment_id": item.id, "created": True}


def sync_files(db, case, paths=None):
    root = _write_root(db, case)
    result = {"files": [], "errors": [], "truncated": False}
    if paths is None:
        try:
            rows, result["truncated"] = _scan(root)
        except OSError:
            raise ValueError(_IO_ERROR) from None
        paths = [row["path"] for row in rows if row["status"] == "new"]
        if len(paths) > MAX_BATCH_FILES:
            result["truncated"] = True
            paths = paths[:MAX_BATCH_FILES]
    if len(paths) > MAX_BATCH_FILES:
        raise ValueError("请选择不超过 256 个文件。")
    receipts = _receipts(db, case.id, paths)
    budget = MAX_BATCH_BYTES
    for path in dict.fromkeys(paths):
        try:
            data = _read(_file(root, path), budget)
            budget -= len(data)
            result["files"].append(_archive(db, case.id, path, data, receipts))
        except (OSError, ValueError) as exc:
            result["errors"].append({"path": path, "error": _IO_ERROR if isinstance(exc, OSError) else str(exc)})
    return result


def include_files(db, case, attachment_ids):
    root = workspace_root(db, case)
    if len(attachment_ids) > MAX_BATCH_FILES:
        raise ValueError("请选择不超过 256 个附件。")
    result = {"files": [], "errors": [], "truncated": False}
    uploads = Path(get_settings().upload_dir)
    items = {a.id: a for a in db.query(Attachment).filter(Attachment.case_id == case.id, Attachment.id.in_(attachment_ids))}
    budget = MAX_BATCH_BYTES
    for key in dict.fromkeys(attachment_ids):
        item = items.get(key)
        try:
            if not item or not item.content_hash:
                raise ValueError("找不到当前工程的已核验附件。")
            name, path = archive_location(item.filename, item.relative_path)
            if name != item.filename:
                raise ValueError(_BAD_PATH)
            stored = Path(item.filepath)
            if not stored.is_relative_to(uploads):
                raise ValueError("附件不在本机工程归档目录内。")
            _safe_stat(uploads, directory=True)
            source = uploads
            parts = _parts(stored.relative_to(uploads).as_posix())
            for component in parts[:-1]:
                source = _directory(source, component)
            data = _read(source / parts[-1], budget)
            budget -= len(data)
            digest = hashlib.sha256(data).hexdigest()
            if digest != item.content_hash.lower():
                raise ValueError("归档内容与原指纹不符，请先恢复附件。")
            target = _file(root, path, create=True)
            try:
                _create(target, data)
                created = True
            except FileExistsError:
                if _read(target, _limit()) != data:
                    raise ValueError("工作区内已有同名的不同内容，已保留两个版本，请自行改名后再复制。") from None
                created = False
            result["files"].append({"path": path, "size": len(data), "sha256": digest,
                                    "status": "synced", "attachment_id": key, "created": created})
        except (OSError, ValueError) as exc:
            result["errors"].append({"attachment_id": key, "error": _IO_ERROR if isinstance(exc, OSError) else str(exc)})
    return result


def write_output(db, case, path: str, content: str, folder="结果"):
    root = _write_root(db, case)
    if folder not in ("结果", "元件库") or Path(_parts(path)[-1]).suffix.lower() not in _OUTPUT_FORMATS:
        raise ValueError("仅能新建 TXT、Markdown、CSV 或 JSON 文件。")
    if not isinstance(content, str) or not content.strip() or "\x00" in content:
        raise ValueError("请提供非空 UTF-8 文本。")
    data = content.encode("utf-8")
    if len(data) > min(MAX_OUTPUT_BYTES, _limit()):
        raise ValueError("单份输出过大，请拆分为不超过 2 MiB 的文件。")
    relative = folder + "/" + path.removeprefix(folder + "/")
    try:
        target = _file(root, relative, create=True)
        _create(target, data)
        return _archive(db, case.id, relative, data, _receipts(db, case.id, [relative]))
    except FileExistsError:
        raise ValueError("已有同名文件，请另取文件名，原文件不会被覆盖。") from None
    except OSError:
        raise ValueError(_IO_ERROR) from None
