import math

import numpy as np
import pytest

from app.workbench.observation import OpticalLayout, analyze_layout
from app.workbench.optics import element_catalog
from app.workbench.wave_study import WavePropagation, propagate_field


def space(uid, length, n=1):
    return dict(name=uid, uid=uid, kind="space", length_mm=length, n=n)


def branch(uid, entry, end, wavelength, radius):
    return dict(
        uid=uid,
        name=uid,
        target_uid=entry,
        through_uid=end,
        wavelength_nm=wavelength,
        tangential=dict(radius_mm=radius, wavefront="waist", m2=1),
    )


def apparatus():
    arm = branch("probe", "entry", "cell", 780, 0.24)
    arm.update(
        target_n=1,
        downstream=[{"target_uid": "air", "n": 1}, {"target_uid": "cell", "n": 1.5}],
        launch_ray={"t_offset_mm": 0.1, "t_angle_mrad": 2},
    )
    return dict(
        system=dict(
            mode="single_pass",
            wavelength_nm=1064,
            input_radius_mm=0.32,
            elements=[
                space("entry", 30),
                dict(kind="lens", name="shared", uid="lens", focal_mm=80),
                space("air", 35),
                space("cell", 8, 1.48),
            ],
        ),
        incident_paths=[arm, branch("local", "cell", "cell", 1064, 0.19)],
        observation_planes=[dict(uid="meter", name="detector", target_uid="cell", depth_mm=8)],
    )


def solve(model):
    return analyze_layout(OpticalLayout.model_validate(model))["sections"]


def test_shared_mirror_ports_on_internal_fold_are_local_to_each_beam_and_reusable():
    from app.workbench.layout_prefix import LayoutPrefixes
    model = apparatus()
    model["system"]["elements"][1] = dict(kind="mirror", uid="fold", name="fold", radius_mm=160)
    transmission = model["incident_paths"][0]
    transmission["shared_interactions"] = {"fold": "transmit_thin"}
    reflection = {**transmission, "uid":"return", "name":"return", "shared_interactions":{"fold":"reflect"}}
    model["incident_paths"].append(reflection)
    radii = measured(model)
    d = 30 + 35 + 8/1.5
    free = math.hypot(.24, .000780*d/(math.pi*.24))
    focused, _ = transfer(80, .24, 780, 1.5)
    assert radii["probe"]["radii_mm"]["tangential"] == pytest.approx(free)
    assert radii["return"]["radii_mm"]["tangential"] == pytest.approx(focused)
    slices = LayoutPrefixes.from_document(model)
    for uid, kind in (("return","mirror"),("probe","space"),("return","mirror")):
        value, where = slices.project("meter", uid)
        assert value["system"]["elements"][1]["kind"] == kind
        assert where["element_sources"][1]["shared_index"]["interaction"] == (
            "reflect" if uid == "return" else "transmit_thin")
    assert model["system"]["elements"][1]["kind"] == "mirror"


def test_new_or_archived_ambiguous_port_and_wavelength_specific_power(client):
    from app.workbench.shared_media import archived_interactions
    model = apparatus()
    host = model["system"]["elements"]
    host[1] = dict(kind="mirror", uid="fold", name="fold", radius_mm=160)
    model["observation_planes"].append(dict(uid="before",name="before",target_uid="entry",depth_mm=2))
    path = model["incident_paths"][0]
    url = f"/api/cases/{client.post('/api/cases', json={'title':'shared surface'}).json()['id']}/optical-project"
    saved = client.post(url,json={"project":{"title":"data",**model},"change_note":"unknown port"}).json()
    assert saved["project"]["incident_paths"][0]["shared_interactions"] == {}
    assert saved["analysis"]["status"] == "partial"
    after, before = saved["analysis"]["sections"]["planes"]
    assert after["beams"][1]["registration_available"] is False
    assert "fold" in after["beams"][1]["notes"]["tangential"] and before["beams"][1]["radii_mm"]
    assert client.get(url).json()["current"]["project"]["incident_paths"][0]["shared_interactions"] == {}
    assert client.post(url+"/preview",json=model).json()["sections"]["paths"][0]["status"] == "partial"
    old = archived_interactions(model)
    receipt = solve(old)
    assert receipt["paths"][0]["shared_route"][1]["interaction_source"] == "legacy_reflection"
    assert any("旧工程" in note for note in receipt["model_warnings"])
    assert "shared_interactions" not in path
    path["shared_interactions"] = {"fold":"transmit_thin"}
    path["power_budget"] = {"wavelength_nm":780, "input_w":{"low":2}, "stages":[
        {"scope":"host", "element_uid":el["uid"], "law":{"mode":"net","retained":{"low":.5 if el["uid"]=="fold" else 1}}}
        for el in host]}
    rule = path["power_budget"]["stages"][1]
    rule["interaction"] = "reflect"
    budget, = solve(model)["power_budgets"]
    assert budget["status"] == "partial" and budget["rows"][1]["law"] is None
    assert budget["rows"][-1]["outgoing"]["watts"] == [0.,2.]
    rule["interaction"] = "transmit_thin"
    budget, = solve(model)["power_budgets"]
    assert budget["status"] == "completed" and budget["rows"][-1]["outgoing"]["watts"] == [1.,1.]


def test_agent_save_and_actual_legacy_archive_readback_use_distinct_surface_provenance(client, db):
    import asyncio
    from copy import deepcopy
    from app.models import AgentTask, ExperimentCase, GeneratedContent
    from app.workbench.projects import SaveProject
    from app.workbench.tools import execute

    raw = apparatus()
    host = raw["system"]["elements"]
    host[1] = dict(kind="mirror",uid="fold",name="fold",radius_mm=160)
    raw["title"] = "surface provenance"
    case = db.get(ExperimentCase, client.post("/api/cases",json={"title":"port provenance"}).json()["id"])
    task = AgentTask(case_id=case.id,mode="workbench",status="running",goal="无端口输入")
    db.add(task)
    db.commit()
    result = asyncio.run(execute("save_optical_project",SaveProject(project=raw,change_note="first"),
                                 db=db,case=case,task=task,provider=None,session_id=None,attachment_ids=[]))
    assert result["analysis"]["status"] == "partial"
    url = f"/api/cases/{case.id}/optical-project"
    current = client.get(url).json()["current"]
    assert current["project"]["incident_paths"][0]["shared_interactions"] == {}

    # Simulate a pre-feature archive in the isolated database, complete with a historical reflectance budget.
    row = db.get(GeneratedContent,current["revision_id"])
    archive = deepcopy(row.content)
    arm = archive["project"]["incident_paths"][0]
    del arm["shared_interactions"]
    arm["power_budget"] = {"input_w":{"low":2}, "wavelength_nm":780,"stages":[
        {"scope":"host","element_uid":el["uid"],"law":{"mode":"net","retained":{"low":.85 if el["uid"]=="fold" else 1}}}
        for el in host]}
    row.content = archive
    db.commit()
    reopened = client.get(url).json()["current"]
    old = reopened["project"]["incident_paths"][0]
    assert old["shared_interactions"] == {"fold":"legacy_reflect"}
    assert old["power_budget"]["stages"][1]["interaction"] == "reflect"
    assert "shared_interactions" not in db.get(GeneratedContent,row.id).content["project"]["incident_paths"][0]
    reconciled = client.post(url,json={"project":reopened["project"],"base_revision_id":row.id,
                                       "change_note":"replay"}).json()
    ledger, = reconciled["analysis"]["sections"]["power_budgets"]
    assert ledger["status"] == "completed" and ledger["rows"][-1]["outgoing"]["watts"] == [1.7,1.7]
    assert any("旧工程" in w for w in reconciled["analysis"]["scope_warnings"])


def test_route_diagnostic_survives_save_and_clears_on_reconnect_without_inventory(client):
    case = client.post("/api/cases", json={"title":"Shared path"}).json()["id"]
    url = f"/api/cases/{case}/optical-project"
    layout = apparatus()
    layout["incident_paths"][0]["through_uid"] = "removed"
    issue = solve(layout)["paths"][0]["message"]
    project = {"title":"Two incident beams", **layout}
    saved = client.post(url, json={"project":project, "change_note":"Open route"}).json()
    warning, = [w for w in saved["analysis"]["scope_warnings"] if issue in w]
    assert "probe" in warning
    assert client.get(f"/api/cases/{case}").json()["parameters"]["current_optical_scope_warnings"].count(warning) == 1
    assert not saved["project"]["component_context"]

    project["incident_paths"][0]["through_uid"] = "cell"
    new = client.post(url, json={"project":project, "base_revision_id":saved["revision_id"], "change_note":"Reconnect"}).json()
    assert warning not in new["analysis"].get("scope_warnings", [])
    assert warning not in client.get(f"/api/cases/{case}").json()["parameters"]["current_optical_scope_warnings"]
    archived = client.get(url, params={"revision_id":saved["revision_id"]}).json()["current"]
    assert warning in archived["analysis"]["scope_warnings"]


def measured(model):
    return {b["uid"]: b for b in solve(model)["planes"][0]["beams"]}


def transfer(f, w, wavelength, n):
    distance = 35 + 8 / n
    a, b = 1 - distance / f, 30 + distance - 30 * distance / f
    return math.hypot(w * a, wavelength * 1e-6 * b / (math.pi * w)), a * 0.1 + b * 0.002


def test_shared_edit_affects_only_beams_that_traverse_the_optic():
    model = apparatus()
    unchanged = measured(model)["local"]
    for f in (80, -130):
        model["system"]["elements"][1]["focal_mm"] = f
        beams = measured(model)
        for uid, wl, w, n in (("primary", 1064, 0.32, 1.48), ("probe", 780, 0.24, 1.5)):
            radius, center = transfer(f, w, wl, n)
            assert beams[uid]["radii_mm"]["tangential"] == pytest.approx(radius)
            if uid == "probe":
                assert beams[uid]["field_axes"]["tangential"]["center_mm"] == pytest.approx(center)
        assert beams["local"] == unchanged
        out = propagate_field(
            WavePropagation(layout=model, beam_uid="probe", plane_uid="meter", samples=256, window_mm=3)
        )
        assert out["status"] == "completed"
        edges = np.array(out["grid"]["edges_mm"])
        centers = (edges[1:] + edges[:-1]) / 2
        marginal = np.sum(out["grid"]["density"], axis=0)
        centroid = np.average(centers, weights=marginal)
        width = 2 * math.sqrt(np.average((centers - centroid) ** 2, weights=marginal))
        assert centroid == pytest.approx(center, abs=1e-6)
        assert width == pytest.approx(radius, abs=0.0015)


def test_inserted_devices_follow_geometry_and_missing_glass_data_stays_local():
    model = apparatus()
    glass = dict(
        kind="thick_lens",
        uid="glass",
        name="shared glass",
        length_mm=5,
        n=1.46,
        front_radius_mm=90,
        back_radius_mm=-130,
    )
    model["system"]["elements"].insert(1, glass)
    model["observation_planes"].append(dict(uid="up", name="upstream", target_uid="entry", depth_mm=2))
    out = solve(model)
    assert out["paths"][0]["status"] == "partial"
    assert out["paths"][1]["status"] == "completed"
    assert [r["element_uid"] for r in out["paths"][0]["shared_route"]] == ["entry", "glass", "lens", "air", "cell"]
    probe = out["planes"][0]["beams"][1]
    assert not probe["radii_mm"] and "shared glass" in probe["notes"]["tangential"]
    assert out["planes"][1]["beams"][1]["radii_mm"]
    assert out["planes"][0]["beams"][2]["radii_mm"]
    with pytest.raises(ValueError, match="shared glass"):
        propagate_field(WavePropagation(layout=model, beam_uid="probe"))
    model["incident_paths"][0]["downstream"].append(dict(target_uid="glass", n=1.52))
    beam = measured(model)["probe"]

    def ray(x, p):
        x += 30 * p
        p += (1 - 1.52) * x / 90
        x += 5 * p / 1.52
        p += (1.52 - 1) * x / -130
        p -= x / 80
        return x + (35 + 8 / 1.5) * p

    assert beam["field_axes"]["tangential"]["center_mm"] == pytest.approx(ray(0.1, 0.002))
    assert beam["radii_mm"]["tangential"] == pytest.approx(
        math.hypot(0.24 * ray(1, 0), 0.00078 * ray(0, 1) / (math.pi * 0.24))
    )
    model["system"]["elements"].pop()
    assert "终点" in solve(model)["paths"][0]["message"]


def test_sharing_begins_on_device_and_respects_declared_transfer_in_each_axis():
    model = apparatus()
    device = element_catalog()["presets"]["study:aligned_lens_power"]
    model["system"]["elements"][1] = {**device, "name": "shared cylinder", "uid": "lens"}
    arm = model["incident_paths"][0]
    arm.update(target_uid="lens", target_n=None)
    beam = measured(model)["probe"]
    d = 35 + 8 / 1.5
    for axis, c in (("tangential", -0.01), ("sagittal", 0)):
        expected = math.hypot(0.24 * (1 + c * d), 0.00078 * d / (math.pi * 0.24))
        assert beam["radii_mm"][axis] == pytest.approx(expected)
    (record,) = solve(model)["paths"][0]["evaluated_devices"]
    assert record["wavelength_nm"] == 780 and record["element_uid"] == "lens"


def test_each_wavelength_has_its_own_power_transfer_through_the_same_optic():
    model = apparatus()

    def budget(wavelength, transmission):
        return {
            "wavelength_nm": wavelength,
            "input_w": {"low": 2},
            "stages": [
                {
                    "scope": "host",
                    "element_uid": el["uid"],
                    "law": {"mode": "net", "retained": {"low": transmission if el["uid"] == "lens" else 1}},
                }
                for el in model["system"]["elements"]
            ],
        }

    model["single_pass_power"] = budget(1064, 0.96)
    model["incident_paths"][0]["power_budget"] = budget(780, 0.72)
    main, probe = solve(model)["power_budgets"]
    for ledger, expected in ((main, 1.92), (probe, 1.44)):
        assert ledger["status"] == "completed"
        assert not ledger["unused_stages"]
        assert ledger["rows"][-1]["outgoing"]["watts"] == pytest.approx([expected, expected])
        assert ledger["planes"][0]["forward"]["watts"] == pytest.approx([expected, expected])
