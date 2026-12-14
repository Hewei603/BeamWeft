import pytest

from app.workbench.saved_thermal_cavity import SavedCavityStudy, resolve_cavity
from app.workbench.thermo_laser_study import run_coupled_scan


def project_model(length=40):
    return {"system":{"mode":"standing_wave","wavelength_nm":1064,"elements":[
        {"uid":"rear","kind":"mirror","name":"HR"},{"uid":"a","kind":"space","name":"air","length_mm":2},
        {"uid":"rod","kind":"space","name":"rod","n":1.82,"length_mm":8,"medium_role":"gain"},
        {"uid":"gap","kind":"space","name":"air","length_mm":length},
        {"uid":"out","kind":"mirror","name":"OC","radius_mm":250}]}}


def test_saved_geometry_uses_revision_and_changes_with_real_spacing(client):
    cid=client.post("/api/cases",json={"title":"saved rod study"}).json()["id"]
    root=f"/api/cases/{cid}"
    conditions={"operation":"cw","pump_powers_w":[20]}
    observations=[]
    parent = None
    for gap in (40,60):
        project=project_model(gap)
        saved=client.post(root+"/optical-project",json={"project":{"title":"test cavity",**project},
                          "base_revision_id":parent,"change_note":"test geometry"})
        assert saved.status_code == 200, saved.text
        revision=parent=saved.json()["revision_id"]
        request={"inputs":{"conditions":conditions,"gain_uid":"rod"},"provider":"BeamWeft","version":"1",
                 "connections":{"layout":{"revision_id":revision,"port":"v1/layout","registration":"same rod and axis"}}}
        response=client.post(root+"/studies/run/scan_saved_thermal_cavity",json=request)
        assert response.status_code == 200, response.text
        result=response.json()
        assert result["resolved_geometry"]["cavity_length_mm"]==gap+10
        assert result["study_record"]["connections"]["layout"]["revision_id"]==revision
        predicted=run_coupled_scan(resolve_cavity(SavedCavityStudy(layout=project,gain_uid="rod",conditions=conditions)))
        assert result["rows"][0]["output_w"]==pytest.approx(predicted["rows"][0]["output_w"])
        observations.append(result["rows"][0]["mode_radius_mm"])
    assert observations[0]!=pytest.approx(observations[1])


def test_intracavity_lens_changes_true_arm_transfer():
    project=project_model()
    project["system"]["elements"].insert(3,{"uid":"new","kind":"lens","name":"lens","focal_mm":100})
    conditions=resolve_cavity(SavedCavityStudy(layout=project,gain_uid="rod"))
    cold=resolve_cavity(SavedCavityStudy(layout=project_model(),gain_uid="rod"))
    assert (conditions._arms["tangential"][1] != cold._arms["tangential"][1]).any()
