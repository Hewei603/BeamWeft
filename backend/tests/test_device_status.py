"""A permanent device receipt needs explicit state and a physical reference."""
import math
import pytest

from app.models import GeneratedContent
from app.workbench.studies import discover_studies


@pytest.mark.parametrize("name,inputs", [
    ("aligned_lens_power", dict(wavelength_nm=532., tangential_dpt=-4., sagittal_dpt=8.)),
    ("principal_axis_transmission", dict(wavelength_nm=1310., angle_deg=45.)),
    ("active_q_gate_transmission", dict(time_ns=100., q_open_loss=.19, passes=2)),
    ("faraday_isolator", dict(rotation_deg=45., analyzer_deg=45., transmission=.73, extinction_ratio_db=30.)),
    ("gaussian_fiber_injection", dict(incident_radius_um=11., mode_field_diameter_um=22.,
                                     offset_x_um=11., incident_w=6.)),
])
def test_device_evidence(client, db, name, inputs):
    study, provider = discover_studies()[0][name]
    result = study.compute(study.inputs.model_validate(inputs))
    def approx(x):
        return pytest.approx(x, abs=2e-14, rel=2e-14)
    if name == "aligned_lens_power":
        assert result["transfer"]["matrix_t"] == approx([1., 0., .004, 1.])
        assert result["transfer"]["matrix_s"] == approx([1., 0., -.008, 1.])
    elif name == "principal_axis_transmission":
        # An ideal 45 degree linear polarizer with H input transmits half the power.
        for row in (2, 3):
            assert result["transfer"]["matrix"][row][0] == approx([.5, 0.])
    elif name == "active_q_gate_transmission":
        assert result["transmission"] == approx(.9)
        assert result["roundtrip_loss"] == approx(.19)
    elif name == "faraday_isolator":
        assert result["forward_fraction"] == approx(.73)
        assert result["reverse_fraction"] == approx(.00073)
    elif name == "gaussian_fiber_injection":
        # Completing the square in the overlap of two equal Gaussians.
        assert result["efficiency"] == approx(math.exp(-1))
        assert result["guided_w"] == approx(6 / math.e)
    assert result.get("status") == "completed"
    cid = client.post("/api/cases", json={"title": "Device audit"}).json()["id"]
    url = f"/api/cases/{cid}/studies/run/{name}"
    payload = dict(inputs=inputs, provider=provider, version=study.version)
    prior = None
    for state in ("computed", "reused"):
        response = client.post(url, json=payload)
        assert response.status_code == 200, response.text
        observed = response.json()
        receipt = observed.pop("study_record")
        assert receipt["execution"] == state
        if prior is not None:
            assert receipt["id"] == prior
        prior = receipt["id"]
        assert observed["status"] == "completed"
        assert all(observed[key] == value for key, value in result.items())
        assert db.get(GeneratedContent, prior).content["output"] == observed


@pytest.mark.parametrize("extreme", [{"medium_n": 1e308}, {"wavelength_nm": 1e-318},
                                    {"mode_field_diameter_um": 1e-220}, {"incident_radius_um": 1e250}])
def test_unresolvable_coupling_does_not_turn_into_full_transmission(client, db, extreme):
    name = "gaussian_fiber_injection"
    study, provider = discover_studies()[0][name]
    inputs = dict(incident_radius_um=12., mode_field_diameter_um=8., offset_x_um=25., incident_w=5.)
    cid = client.post("/api/cases", json={"title": "Fiber coupling"}).json()["id"]
    url = f"/api/cases/{cid}/studies/run/{name}"
    count = db.query(GeneratedContent).count()
    response = client.post(url, json=dict(inputs=inputs | extreme, provider=provider, version=study.version))
    assert response.status_code == 422, response.text
    assert db.query(GeneratedContent).count() == count
    response = client.post(url, json=dict(inputs=inputs, provider=provider, version=study.version))
    assert response.status_code == 200
    assert response.json()["efficiency"] < .001

