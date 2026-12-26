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
    assert line.json()["element_index"] == x["element_index"]
    points = line.json()["points"]
    assert len(points) == 4
    assert points[0]["tangential"]["m"] == pytest.approx(1 - 2 * x["start"] / 90)
    grid = client.post(endpoint, json={"system": system, "x": x, "y": y})
    assert grid.status_code == 200, grid.text
    assert len(grid.json()["maps"]["stable_both"]) == 3
    assert db.query(GeneratedContent).filter_by(case_id=case_id).count() == 0


def test_p1f_built_in_examples_produce_nontrivial_physical_results(client):
    case_id = client.post("/api/cases", json={"title": "P1-F examples"}).json()["id"]
    root = f"/api/cases/{case_id}/studies"
    by_name = {study.name: study for study in BUILTINS}

    def run_example(name):
        study = by_name[name]
        ex = client.post(f"{root}/catalog/{name}/example")
        assert ex.status_code == 200, ex.text
        res = client.post(f"{root}/run/{name}", json={
            "provider": "BeamWeft", "version": study.version, "inputs": ex.json()["inputs"],
        })
        assert res.status_code == 200, res.text[:1000]
        out = res.json()
        assert out.get("status", "completed") == "completed", out
        return out

    comp = run_example("ultrafast_dispersion_compressor")
    assert len(comp["stages"]) >= 2
    assert any(stage["kind"] == "grating_pair" and stage["gdd_fs2"] < 0 for stage in comp["stages"])
    assert comp["stages"][-1]["peak_power_w"] > comp["stages"][0]["peak_power_w"]

    opo = run_example("nanosecond_opo_model")
    assert opo["pump_energy_j"] > opo["threshold_energy_j"]
    assert opo["signal_energy_j"] > 0 and opo["idler_energy_j"] > 0 and opo["depletion_fraction"] > 0.05

    wave = run_example("propagate_coherent_field")
    assert wave["z_mm"] > 0 and 0 < wave["throughput"] < 1 and len(wave["rows"]) >= 1

    raman = run_example("single_pass_raman")
    assert raman["stokes_output_w"] > 100 and raman["phonon_heat_w"] > 0
