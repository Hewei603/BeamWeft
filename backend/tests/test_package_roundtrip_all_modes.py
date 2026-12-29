"""Desktop and toolkit use the same native document in both directions."""
import hashlib
import json
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session

from app.database import get_db
from app.main import app
from app.open_case import VIEW, open_stream, opening_view
from app.storage_paths import database_path


def test_snapshot_only_sections_never_replace_a_chain_or_an_explicit_choice(tmp_path):
    records = [{"id": i, "content_type": name} for i, name in enumerate(
        ["system_chain", "system_chain", "optical_snapshot", "scientific_study"], start=1)]
    with zipfile.ZipFile(tmp_path / "sections.beamweft", "w") as archive:
        assert opening_view(archive, records) == {"chain_id": 2}
        assert opening_view(archive, records[2:]) == {}
        assert opening_view(archive, records + [{"id": 5, "content_type": "optical_project"}]) == {}
        archive.writestr(VIEW, json.dumps({"revision_id": 3}))
        assert opening_view(archive, records) == {"revision_id": 3}


def test_public_example_opens_on_the_system_in_desktop_and_batch():
    from scripts.open_case_bundle import saved_opening_marker
    sample = Path(__file__).resolve().parents[2] / "examples/v2/Yb-YAG-1030.beamweft"
    with sample.open("rb") as handle:
        view = saved_opening_marker(handle)
    assert view["opening_chain_id"] is not None and view["opening_revision_id"] is None


@pytest.fixture
def kit(monkeypatch):
    runtime = Path(__file__).resolve().parents[1] / "batch"
    monkeypatch.syspath_prepend(str(runtime))
    monkeypatch.setenv("DATABASE_URL", "sqlite://")
    import beamweft
    return beamweft


@pytest.mark.parametrize("mode", ["single_pass", "standing_wave", "ring", "scan", "study", "chain"])
def test_documents_open_in_desktop_and_recalculate(kit, mode, tmp_path, monkeypatch):
    from scripts.open_case_bundle import document_route
    project = kit.example_model()
    system = project["system"]
    if mode in ("standing_wave", "ring"):
        mirror = {"name": "M", "kind": "mirror", "radius_mm": 200}
        space = {"name": "air", "kind": "space", "length_mm": 40}
        system = {"mode": mode, "wavelength_nm": 980, "elements":
                  [mirror, space, mirror] if mode == "standing_wave" else [space, mirror, space, mirror]}
        project["system"] = system
    if mode == "scan":
        scan = {"system": system, "element_index": 0, "parameter": "length_mm", "start": 10, "stop": 40, "count": 5}
        original = kit.run_scan(scan, output=tmp_path)
    elif mode == "study":
        original = kit.execute_study("cw_saturated_output", {"pump_power_w": 17}, tmp_path)
    elif mode == "chain":
        original = kit.execute_chain({"title": "Receiver bench", "nodes": [
            {"kind": "layout", "uid": "bench", "label": "Bench", "project": project}]}, tmp_path)
    else:
        original = kit.calculate(project, tmp_path)
    package = Path(original["artifacts"]["project"])
    with package.open("rb") as stream:
        folder, marker = open_stream(stream, tmp_path, hashlib.file_digest(stream, "sha256").hexdigest())
    # Exercise the same executable entry point used by the Windows file association.
    command = Path(__file__).resolve().parents[1] / "scripts/open_case_bundle.py"
    launched = subprocess.run([sys.executable, "-X", "utf8", str(command), str(package), "--root", str(tmp_path / "shell"),
                               "--extract-only"], check=True, capture_output=True, encoding="utf8")
    native_marker = json.loads(launched.stdout.strip().splitlines()[-1])
    assert document_route("", native_marker) == document_route("", marker)
    route = document_route("", marker)
    if mode in {"study", "chain"}:
        assert f"?{mode}=" in route
    else:
        assert "?model_revision=" in route
    engine = create_engine(URL.create("sqlite", database=str(database_path(folder))))
    try:
        def session():
            with Session(engine) as db:
                yield db
        monkeypatch.setitem(app.dependency_overrides, get_db, session)
        response = TestClient(app).get("/api/cases/1")
        assert response.status_code == 200, response.text
        assert response.json()["cavity_type"] == {"ring":"ring","standing_wave":"linear"}.get(mode, "custom")
    finally:
        engine.dispose()
    directory = tmp_path / "extracted"
    inspection = kit.beamweft_inspect_package(str(package), str(directory))
    assert inspection["case"]["id"] == 1
    replay = kit.calculate(str(package), tmp_path)
    assert Path(replay["artifacts"]["project"]).is_file()
    if mode == "scan":
        assert kit.run_scan(package, output=tmp_path)["result"] == original["result"]
    elif mode == "study":
        assert inspection["scientific_studies"][0]["method"] == replay["method"] == "cw_saturated_output"
        assert replay["result"]["output_power_w"] == original["result"]["output_power_w"]
    elif mode == "chain":
        assert (directory / "chain.json").is_file()
        assert kit.execute_chain(package, tmp_path)["nodes"] == replay["nodes"]
    else:
        assert (directory / "project.json").is_file()
        assert replay["planes"] == original["planes"]
