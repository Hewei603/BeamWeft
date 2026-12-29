"""The stale-backend banner only works if three version strings never drift:

* ``backend/app/version.py::APP_VERSION`` — what the backend reports,
* ``frontend/src/expectedBackend.js`` — what the frontend expects,
* the FastAPI app object — what /docs displays.

A mismatch would either hide a genuinely stale backend or show the restart
banner forever; both silently break the one mechanism a non-technical user has
for noticing that their double-clicked launcher is serving old code.
"""
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from app.main import app
from app.version import APP_NAME, APP_VERSION

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_health_reports_app_version(client):
    data = client.get("/health").json()
    assert data["version"] == APP_VERSION
    assert data["status"] == "healthy"


def test_root_and_openapi_report_app_version(client):
    root = client.get("/").json()
    assert root["version"] == APP_VERSION
    assert root["message"] == app.title == APP_NAME + " API"
    assert app.version == APP_VERSION
    operation = app.openapi()["paths"]["/api/settings/agent"]["get"]
    headers = {p["name"].lower() for p in operation["parameters"] if p["in"] == "header"}
    assert "x-beamweft-api-key" in headers
    assert "x-laserclaw-api-key" not in headers


def test_frontend_expected_version_matches_backend():
    js = (REPO_ROOT / "frontend" / "src" / "expectedBackend.js").read_text(encoding="utf-8")
    match = re.search(r"EXPECTED_BACKEND_VERSION\s*=\s*'([^']+)'", js)
    assert match, "frontend/src/expectedBackend.js must define EXPECTED_BACKEND_VERSION"
    assert match.group(1) == APP_VERSION, (
        f"frontend expects backend {match.group(1)!r} but backend is {APP_VERSION!r}; "
        "update both files together"
    )
    package = json.loads((REPO_ROOT / 'frontend/package.json').read_text(encoding='utf-8'))
    lock = json.loads((REPO_ROOT / 'frontend/package-lock.json').read_text(encoding='utf-8'))
    assert package['version'] == lock['version'] == lock['packages']['']['version'] == APP_VERSION


def test_windows_assembly_tracks_the_numeric_application_version():
    # Windows assembly identities require four integers, even for prerelease builds.
    manifest = REPO_ROOT / "desktop" / "windows" / "BeamWeft.manifest"
    identity = ET.parse(manifest).find("{urn:schemas-microsoft-com:asm.v1}assemblyIdentity")
    assert identity is not None
    numeric = re.split(r"[-+]", APP_VERSION, maxsplit=1)[0]
    assert re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", numeric)
    assert identity.get("version") == f"{numeric}.0"
