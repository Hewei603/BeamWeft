"""Exercise the public workbench form and draft scan entry points."""
import pytest

from app.models import GeneratedContent
from app.workbench.studies import BUILTINS


@pytest.mark.parametrize("study", BUILTINS, ids=lambda study: study.name)
def test_load_example_runs_in_new_case(client, study):
    case_id = client.post("/api/cases", json={"title": "Study example"}).json()["id"]
    root = f"/api/cases/{case_id}/studies"
    example = client.post(f"{root}/catalog/{study.name}/example")
    assert example.status_code == 200, example.text
    result = client.post(f"{root}/run/{study.name}", json={
        "provider": "BeamWeft", "version": study.version, "inputs": example.json()["inputs"],
    })
    assert result.status_code == 200, result.text[:1000]
    output = result.json()
    assert output.get("status", "completed") == "completed", output.get("message") or output.get("issues")


def test_draft_scan_uses_current_system_without_creating_revision(client, db):
    case_id = client.post("/api/cases", json={"title": "Draft preview"}).json()["id"]
    endpoint = f"/api/cases/{case_id}/optical-project/scan-preview"
    system = {"mode": "standing_wave", "wavelength_nm": 850, "elements": [
        {"kind": "mirror", "name": "HR"}, {"kind": "space", "name": "air", "length_mm": 10},
        {"kind": "mirror", "name": "OC", "radius_mm": 90}]}
    x = {"element_index": 1, "parameter": "length_mm", "start": 12, "stop": 16, "count": 4}
    y = {"element_index": 2, "parameter": "radius_mm", "start": 75, "stop": 80, "count": 3}
    line = client.post(endpoint, json={"system": system, **x})
    assert line.status_code == 200, line.text
    points = line.json()["points"]
    assert len(points) == 4
    assert points[0]["tangential"]["m"] == pytest.approx(1 - 2 * x["start"] / 90)
    grid = client.post(endpoint, json={"system": system, "x": x, "y": y})
    assert grid.status_code == 200, grid.text
    assert len(grid.json()["maps"]["stable_both"]) == 3
    assert db.query(GeneratedContent).filter_by(case_id=case_id).count() == 0
