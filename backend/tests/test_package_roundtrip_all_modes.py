"""Desktop native .beamweft documents and Headless OpticalBench JSON round-trip cleanly across modes."""
import hashlib
import json
import subprocess
import sys
from types import SimpleNamespace
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session

from app.case_package import write_package
from app.database import get_db
from app.main import app
from app.models import ExperimentCase
from app.open_case import VIEW, open_stream, opening_view
from app.storage_paths import database_path
from app.workbench.projects import SaveProject, save_project
from beamweft.bench import OpticalBench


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


@pytest.mark.parametrize("mode", ["single_pass", "standing_wave", "ring", "chain"])
def test_documents_open_in_desktop_and_recalculate(client, db, mode, tmp_path, monkeypatch):
    from scripts.open_case_bundle import document_route

    cavity_type = {"ring": "ring", "standing_wave": "linear"}.get(mode, "custom")
    case = client.post("/api/cases", json={"title": f"Roundtrip {mode}", "cavity_type": cavity_type, "goal": "roundtrip"}).json()
    case_id = case["id"]

    if mode == "single_pass":
        system = {
            "mode": "single_pass",
            "wavelength_nm": 1064.0,
            "input_radius_mm": 0.4,
            "elements": [
                {"uid": "a1", "name": "Air 1", "kind": "space", "length_mm": 30.0},
                {"uid": "l1", "name": "Lens", "kind": "lens", "focal_mm": 100.0},
                {"uid": "a2", "name": "Air 2", "kind": "space", "length_mm": 50.0},
            ],
        }
    elif mode == "standing_wave":
        system = {
            "mode": "standing_wave",
            "wavelength_nm": 980.0,
            "elements": [
                {"uid": "m1", "name": "M1", "kind": "mirror", "radius_mm": 200.0},
                {"uid": "air", "name": "air", "kind": "space", "length_mm": 40.0},
                {"uid": "m2", "name": "M2", "kind": "mirror", "radius_mm": 200.0},
            ],
        }
    elif mode == "ring":
        system = {
            "mode": "ring",
            "wavelength_nm": 980.0,
            "elements": [
                {"uid": "air1", "name": "air1", "kind": "space", "length_mm": 40.0},
                {"uid": "m1", "name": "M1", "kind": "mirror", "radius_mm": 200.0},
                {"uid": "air2", "name": "air2", "kind": "space", "length_mm": 40.0},
                {"uid": "m2", "name": "M2", "kind": "mirror", "radius_mm": 200.0},
            ],
        }
    else:
        system = {
            "mode": "standing_wave",
            "wavelength_nm": 1064.0,
            "elements": [
                {"uid": "m1", "name": "HR", "kind": "mirror"},
                {"uid": "air", "name": "Air", "kind": "space", "length_mm": 80.0},
                {"uid": "m2", "name": "OC", "kind": "mirror", "radius_mm": 250.0},
            ],
        }

    if mode == "chain":
        saved = client.post(
            f"/api/cases/{case_id}/chains",
            json={
                "graph": {
                    "title": "Receiver bench",
                    "nodes": [{"kind": "layout", "uid": "bench", "label": "Bench", "project": {"title": "Bench", "system": system}}],
                    "edges": [],
                    "physical_links": [],
                },
            },
        )
        assert saved.status_code == 200, saved.text
    else:
        save_project(
            db,
            case_id,
            SaveProject.model_validate({"change_note": f"Save {mode}", "project": {"title": f"Bench {mode}", "system": system}}),
        )

    case_row = db.query(ExperimentCase).filter_by(id=case_id).one()
    package = tmp_path / f"{mode}.beamweft"
    write_package(db, case_row, str(package), SimpleNamespace(user_id=None))

    with package.open("rb") as stream:
        folder, marker = open_stream(stream, tmp_path, hashlib.file_digest(stream, "sha256").hexdigest())

    command = Path(__file__).resolve().parents[1] / "scripts/open_case_bundle.py"
    launched = subprocess.run(
        [sys.executable, "-X", "utf8", str(command), str(package), "--root", str(tmp_path / "shell"), "--extract-only"],
        check=True,
        capture_output=True,
        encoding="utf8",
    )
    native_marker = json.loads(launched.stdout.strip().splitlines()[-1])
    assert document_route("", native_marker) == document_route("", marker)

    engine = create_engine(URL.create("sqlite", database=str(database_path(folder))))
    try:
        def session():
            with Session(engine) as db:
                yield db
        monkeypatch.setitem(app.dependency_overrides, get_db, session)
        response = TestClient(app).get("/api/cases/1")
        assert response.status_code == 200, response.text
        assert response.json()["cavity_type"] == cavity_type
    finally:
        engine.dispose()

    # Unified Headless OpticalBench JSON round-trip check for the same elements
    bench = OpticalBench(title=f"Bench {mode}", wavelength_nm=system["wavelength_nm"])
    bench.set_elements(system["elements"], mode=system["mode"], wavelength_nm=system["wavelength_nm"])
    json_path = tmp_path / f"{mode}.beamweft.json"
    bench.save_json(json_path)
    reloaded = OpticalBench.load_json(json_path)
    assert reloaded.title == bench.title and len(reloaded.stages) == 1
