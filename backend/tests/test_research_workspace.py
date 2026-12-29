"""Desktop folder ownership, local transport, durable archive and file boundaries."""
import hashlib
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api import attachments, research_workspace as api
from app.case_package import record
from app.config import get_settings
from app.database import Base
from app.main import app
from app.models import Attachment, ExperimentCase
from app.workbench import research_workspace as ws


@pytest.fixture
def desk(client, db, tmp_path, monkeypatch):
    # Keep the normal test DB override, explicitly use a desktop loopback client.
    monkeypatch.setenv("BEAMWEFT_DATA_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("BEAMWEFT_DESKTOP_UI", "1")
    monkeypatch.setattr(attachments, "settings", get_settings())
    origin = "http://127.0.0.1:35501"
    desktop = TestClient(app, base_url=origin, client=("127.0.0.1", 33333), headers={"Origin": origin})
    case_id = desktop.post("/api/cases", json={"title": "Laser lab"}).json()["id"]
    case = db.get(ExperimentCase, case_id)
    return desktop, f"/api/cases/{case_id}/workspace", case


def activate(desk):
    client, url, _ = desk
    reply = client.post(url + "/sync", json={"paths": []})
    assert reply.status_code == 200, reply.text
    return Path(client.get(url).json()["root"])


def test_only_native_selection_can_link_existing_folder_and_detach(desk, db, tmp_path, monkeypatch):
    client, url, case = desk
    source = tmp_path / "本机项目"
    source.mkdir()
    original = source / "旧记录.md"
    original.write_bytes(b"source data")
    monkeypatch.setattr(api, "_pick_folder", lambda: "")
    assert client.post(url + "/choose", json={"path": str(source)}).status_code == 422
    assert client.post(url + "/choose", json={}).json() == {"selected": False}
    monkeypatch.setattr(api, "_pick_folder", lambda: str(source))
    assert client.post(url + "/choose", json={}, headers={"Origin": "null"}).status_code == 403
    assert client.post(url + "/choose", json={}).json() == {"selected": True, "root": str(source)}
    assert client.post(url + "/choose", json={}).status_code == 409
    assert client.get(url).json()["linked"]
    assert str(source) not in str(ws.workspace_index(db, case))
    assert str(source) not in json.dumps(record(case), default=str, ensure_ascii=False)
    receipt = client.post(url + "/sync", json={"paths": [original.name]}).json()
    attachment = receipt["files"][0]["attachment_id"]
    assert client.post(url + "/disconnect", json={}, headers={"Origin": "null"}).status_code == 403
    assert client.post(url + "/disconnect", json={}).json() == {"disconnected": True}
    db.expire_all()
    assert not ws.workspace_enabled(case)
    assert db.get(Attachment, attachment).content_hash == hashlib.sha256(original.read_bytes()).hexdigest()
    assert original.read_bytes() == b"source data"
    assert client.post(url + "/disconnect", json={}).status_code == 409


def test_replaced_folder_stops_access_until_relinked(desk, db, tmp_path):
    client, url, case = desk
    source = tmp_path / "data"
    source.mkdir()
    ws.link_workspace(db, case, source)
    db.commit()
    source.rename(tmp_path / "old")
    source.mkdir()
    (source / "note.txt").write_bytes(b"new")
    assert client.get(url).json()["unavailable"]
    assert not ws.workspace_enabled(case)
    assert client.post(url + "/sync", json={"paths": ["note.txt"]}).status_code == 409
    assert client.post(url + "/disconnect", json={}).status_code == 200
    assert not client.get(url).json()["enabled"]


def test_larger_folder_can_be_searched_beyond_batch_boundary(desk, db, tmp_path):
    client, url, case = desk
    source = tmp_path / "lab"
    source.mkdir()
    for n in range(300):
        (source / f"{n:03d}.csv").write_bytes(b"x,y")
    ws.link_workspace(db, case, source)
    db.commit()
    data = client.get(url).json()
    assert not data["truncated"] and len(data["files"]) == 300
    assert client.post(url + "/sync", json={"paths": [r["path"] for r in data["files"]]}).status_code == 422
    assert client.post(url + "/sync", json={"paths": ["299.csv"]}).json()["files"][0]["created"]
    assert db.query(Attachment).filter_by(case_id=case.id).count() == 1


def test_opt_in_capability_and_no_export_or_id_reuse(desk, db, tmp_path, monkeypatch):
    client, url, case = desk
    fresh = client.get(url).json()
    assert fresh == {"available": True, "enabled": False, "root": None, "files": [], "truncated": False}
    assert not ws.workspace_enabled(case)
    assert not (tmp_path / "library/workspaces").exists()
    with pytest.raises(ValueError):
        ws.write_output(db, case, "report.txt", "no permission yet")
    opened = []
    monkeypatch.setattr(api, "_open_folder", opened.append)
    response = client.post(url + "/open", json={})
    assert response.status_code == 200, response.text
    root = opened[0]
    assert root.is_dir() and root.parent == (tmp_path / "library/workspaces").resolve()
    assert ws.workspace_enabled(case)
    assert root.name not in json.dumps(record(case), default=str)
    assert str(tmp_path) not in str(ws.workspace_index(db, case))
    case.title = "Renamed"
    db.commit()
    assert Path(client.get(url).json()["root"]) == root
    (root / "keep.txt").write_text("retained")
    original_id = case.id
    assert client.delete(f"/api/cases/{original_id}").status_code == 204
    replacement = ExperimentCase(id=original_id, title="Replacement", cavity_type="custom", goal="test")
    db.add(replacement)
    db.commit()
    assert not ws.workspace_enabled(replacement)
    assert activate(desk) != root and (root / "keep.txt").is_file()


def test_off_desktop_or_cross_origin_does_not_touch_files(desk, client, tmp_path, monkeypatch):
    local, url, _ = desk
    assert not client.get(url).json()["available"]
    assert client.post(url + "/sync", json={}).status_code == 403
    for origin in ("https://example.invalid", "http://127.0.0.1:1", "null"):
        assert local.post(url + "/sync", headers={"origin": origin}, json={}).status_code == 403
        assert local.get(url, headers={"origin": origin}).json()["root"] is None
    monkeypatch.delenv("BEAMWEFT_DESKTOP_UI")
    assert not local.get(url).json()["available"]
    assert local.post(url + "/sync", json={}).status_code == 403
    assert not (tmp_path / "library").exists()


def test_sync_preserves_relative_names_and_each_version(desk, db):
    client, url, case = desk
    root = activate(desk)
    measurement = root / "扫描 02" / "scan.csv"
    measurement.parent.mkdir()
    measurement.write_bytes(b"x,y\n1,2\n")
    (root / "scan.csv").write_bytes(measurement.read_bytes())
    path = "扫描 02/scan.csv"
    assert {r["path"] for r in client.get(url).json()["files"]} == {path, "scan.csv"}
    first = client.post(url + "/sync", json={"paths": [path, path]}).json()
    assert not first["errors"] and len(first["files"]) == 1
    info = first["files"][0]
    assert info["created"] and info["sha256"] == hashlib.sha256(measurement.read_bytes()).hexdigest()
    item = db.get(Attachment, info["attachment_id"])
    assert item.relative_path == path and Path(item.filepath) != measurement
    assert len(client.post(url + "/sync", json={}).json()["files"]) == 2
    assert all(not r["created"] for r in client.post(url + "/sync", json={}).json()["files"])
    measurement.write_bytes(b"x,y\n1,9\n")
    row = next(r for r in client.get(url).json()["files"] if r["path"] == path)
    assert row["status"] == "changed" and "attachment_id" not in row
    assert client.post(url + "/sync", json={"paths": [path]}).json()["files"][0]["created"]
    assert Path(item.filepath).read_bytes() == b"x,y\n1,2\n"
    assert db.query(Attachment).filter_by(case_id=case.id).count() == 3
    measurement.write_bytes(b"x,y\n1,2\n")
    assert ws.sync_files(db, case, [path])["files"][0]["attachment_id"] == item.id


def test_include_existing_upload_and_deny_foreign_and_overwrite(desk, db):
    client, url, case = desk
    root = activate(desk)
    other = client.post("/api/cases", json={"title": "another"}).json()["id"]

    def upload(cid):
        response = client.post(f"/api/cases/{cid}/attachments", data={"relative_path": "pump/manual.md"},
                               files={"file": ("manual.md", b"# source")})
        assert response.status_code == 201, response.text
        return response.json()["id"]
    own, foreign = upload(case.id), upload(other)
    result = client.post(url + "/include", json={"attachment_ids": [own, foreign]}).json()
    assert result["files"][0]["attachment_id"] == own and result["errors"][0]["attachment_id"] == foreign
    source = root / "pump/manual.md"
    assert source.read_bytes() == b"# source"
    assert not ws.include_files(db, case, [own])["files"][0]["created"]
    assert ws.sync_files(db, case)["files"][0]["attachment_id"] == own
    source.write_bytes(b"# updated")
    assert ws.include_files(db, case, [own])["errors"]
    assert source.read_bytes() == b"# updated"
    Path(db.get(Attachment, own).filepath).write_bytes(b"unexpected")
    assert "指纹" in ws.include_files(db, case, [own])["errors"][0]["error"]


def test_agent_output_new_files_only_and_result_folder(desk, db):
    _, _, case = desk
    root = activate(desk)
    report = ws.write_output(db, case, "报告/spot.md", "真实结果")
    stock = ws.write_output(db, case, "元件库/stock.csv", "optic,count\nlens,2", folder="元件库")
    db.commit()
    assert (root / report["path"]).read_text(encoding="utf8") == "真实结果"
    assert db.get(Attachment, report["attachment_id"]).relative_path == "结果/报告/spot.md"
    assert stock["path"] == "元件库/stock.csv"
    for path in ("报告/spot.md", "report.html", "data.xlsx", "bad.ps1", "nested/../../bad.md"):
        with pytest.raises(ValueError):
            ws.write_output(db, case, path, "attack")
    with pytest.raises(ValueError):
        ws.write_output(db, case, "report.md", "text", folder="other")
    assert (root / report["path"]).read_text(encoding="utf8") == "真实结果"


def test_inventory_export_is_case_scoped_and_repeated_exports_are_separate(desk, db):
    client, url, case = desk
    result = client.post(url + "/inventory", json={})
    assert result.status_code == 200, result.text
    row = result.json()
    assert row["path"].startswith("元件库/") and row["count"] == 0
    root = Path(client.get(url).json()["root"])
    archive = db.get(Attachment, row["attachment_id"])
    assert archive.case_id == case.id
    assert (root / row["path"]).read_bytes() == Path(archive.filepath).read_bytes()
    assert "inventory_id" in (root / row["path"]).read_text(encoding="utf-8-sig")
    assert client.post(url + "/inventory", json={}).json()["attachment_id"] != row["attachment_id"]


def test_paths_hard_links_and_limits(desk, db, tmp_path, monkeypatch):
    _, _, case = desk
    root = activate(desk)
    outside = tmp_path / "other.txt"
    outside.write_text("keep")
    os.link(outside, root / "linked.txt")
    (root / "big.txt").write_text("huge")
    (root / "bad.exe").write_text("bad")
    (root / "valid.txt").write_text("ok")
    monkeypatch.setattr(get_settings(), "max_upload_size", 3)
    bad = [str(outside), "../other.txt", r"C:\outside.txt", "bad.exe", r"..\file.csv", "linked.txt", "big.txt",
           "/absolute.csv", "con.txt", "name:stream.csv", "file. /name.md", ".config/a.txt", "x//file.txt"]
    result = ws.sync_files(db, case, bad)
    assert len(result["errors"]) == len(bad) and not result["files"]
    assert [r["path"] for r in ws.sync_files(db, case)["files"]] == ["valid.txt"]
    assert outside.read_text() == "keep"
    monkeypatch.setattr(ws, "MAX_FILES", 1)
    assert ws.workspace_index(db, case)["truncated"]


def test_directory_links_cannot_escape(desk, db, tmp_path):
    _, _, case = desk
    root = activate(desk)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "private.txt").write_text("private")
    try:
        (root / "结果").symlink_to(outside, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            raise
        import _winapi
        _winapi.CreateJunction(str(outside), str(root / "结果"))
    assert ws.sync_files(db, case, ["结果/private.txt"])["errors"]
    assert not ws.sync_files(db, case)["files"]
    with pytest.raises(ValueError):
        ws.write_output(db, case, "new.txt", "no")
    assert not (outside / "new.txt").exists()


def test_overlapping_desktop_and_agent_imports_share_one_receipt(desk, tmp_path):
    engine = create_engine("sqlite:///" + (tmp_path / "separate.db").as_posix())
    try:
        Base.metadata.create_all(engine)
        with Session(engine) as setup:
            case = ExperimentCase(title="Simultaneous imports", cavity_type="custom", goal="verify")
            setup.add(case)
            setup.flush()
            key = case.id
            folder = ws.enable_workspace(setup, case)
            (folder / "input.csv").write_bytes(b"z,w\n10,0.3\n")
            setup.commit()
        ready = Barrier(2)

        def archive(_):
            with Session(engine) as worker:
                project = worker.get(ExperimentCase, key)
                ready.wait(timeout=10)
                row = ws.sync_files(worker, project, ["input.csv"])["files"][0]
                worker.commit()
                return row

        with ThreadPoolExecutor(max_workers=2) as pool:
            rows = list(pool.map(archive, range(2)))
        assert len({row["attachment_id"] for row in rows}) == 1
        assert sum(row["created"] for row in rows) == 1
    finally:
        engine.dispose()
