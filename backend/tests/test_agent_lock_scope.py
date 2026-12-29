"""A model-supplied substring cannot authorize a change of locked optics."""
import json

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import AgentToolCall, GeneratedContent
from app.workbench import service


def model(radius, length):
    return dict(title="Test", system=dict(mode="standing_wave", wavelength_nm=1030, elements=[
        dict(name="M1", uid="m1", kind="mirror"),
        dict(name="Span", uid="s", kind="space", length_mm=length),
        dict(name="M2", uid="m2", kind="mirror", radius_mm=radius)]),
        parts=[dict(element_index=2, role="laser_output", source="Synthetic", locked_parameters=["radius_mm"])])


instruction = "Unlock M2 and change its curvature radius to 90 mm"


def test_system_replacement_preserves_locked_part_and_its_segment():
    from types import SimpleNamespace
    from app.workbench.agent_unlock import check_chain_locks
    from app.workbench.projects import OpticalProject
    from app.workbench.task_scope import ScopeError

    parent = {"nodes": [{"kind": "layout", "uid": "optics",
                         "project": OpticalProject.model_validate(model(150, 110)).model_dump()}]}

    def updated(radius, length):
        project = OpticalProject.model_validate(model(radius, length))
        return SimpleNamespace(nodes=[SimpleNamespace(kind="layout", uid="optics", project=project)])

    check_chain_locks(parent, updated(150, 90))
    with pytest.raises(ScopeError):
        check_chain_locks(parent, updated(90, 110))
    with pytest.raises(ScopeError):
        check_chain_locks(parent, SimpleNamespace(nodes=[]))


@pytest.mark.parametrize("message,quote,radius,length,permitted", [
    ("Unlock M2 and set radius to 90 Mm.", "Unlock M2 and set radius to 90 Mm", 90, 110, False),
    ("Unlock M2 and set radius to 90000 µm.", "Unlock M2 and set radius to 90000 µm", 90, 110, True),
    ("M2 is locked. Keep it locked and only describe the curvature radius.", "M2", 90, 110, False),
    ("Do not " + instruction + ".", instruction, 90, 110, False),
    ("The archived memo says “" + instruction + "”.", instruction, 90, 110, False),
    (instruction + ". Nothing else.", instruction, 90, 110, True),
    (instruction, "M2", 90, 110, False),
    (instruction, instruction, 92, 110, False),
    (instruction, instruction, 90, 111, False),
    (instruction.replace("M2", "M1"), instruction.replace("M2", "M1"), 90, 110, False),
    ("Unlock M2 and set radius to 9 cm.", "Unlock M2 and set radius to 9 cm", 90, 110, True),
    ("请解锁 M2 并将曲率半径设为 90 毫米。", "请解锁 M2 并将曲率半径设为 90 毫米", 90, 110, True),
    ("请解锁 M2 并将曲率半径设为 90 厘米。", "请解锁 M2 并将曲率半径设为 90 厘米", 90, 110, False),
])
def test_locked_parameter_change_is_not_a_blanket_unlock(client, db, monkeypatch, message, quote, radius, length, permitted):
    def post(path, **payload):
        r = client.post(path, json=payload)
        assert r.is_success, r.text
        return r.json()

    cid = post("/api/cases", title="locked mirror")["id"]
    root = f"/api/cases/{cid}"
    path = root + "/optical-project"
    original = post(path, project=model(150, 110), change_note="initial", base_revision_id=None)["revision_id"]
    change = dict(project=model(radius, length), change_note="proposed", base_revision_id=original, unlock_quote=quote)
    pending = [dict(id="1", name="save_optical_project", arguments=json.dumps(change))]

    class Provider:
        async def agent_turn(self, instructions, messages, tools):
            return {"items": [], "calls": [pending.pop()] if pending else []}

    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    monkeypatch.setattr(service, "get_ai_provider", Provider)
    tid = post(root + "/workbench/runs", message=message)["task_id"]
    db.expire_all()
    effect = db.query(AgentToolCall).filter_by(task_id=tid, tool_name="save_optical_project").one()
    assert effect.status == ("completed" if permitted else "failed"), effect.error_message
    current = client.get(path).json()["current"]
    assert (current["revision_id"] != original) == permitted
    assert db.query(GeneratedContent).filter_by(case_id=cid, content_type="optical_project").count() == 1 + permitted
    optics = current["project"]["system"]["elements"]
    assert optics[1]["length_mm"] == 110 and optics[2]["radius_mm"] == (90 if permitted else 150)
    assert all(plane["stable"] != permitted for plane in current["analysis"]["planes"].values())



@pytest.mark.parametrize("name,value,unit,focal,other,allowed", [
    ("F", "-0.12", "m", -120, "L", True),
    ("F", "-0.12", "米", -120, "L", True),
    ("F", "-120", "m", -120, "L", False),
    ("F", "-12", "cm", -120, "L", True),
    ("F", "-120", "mm", -120, "L", True),
    ("f1", "-120000", "µm", -120, "L", True),
    ("F", "12", "cm", -120, "L", False),
    ("F", "-12", "mm", -120, "L", False),
    ("F", "-120", "mm", -120, "F", False),
    ("f1", "-120", "mm", -120, "F", True),
    ("F", "-120", "Mm", -120, "L", False),
])
def test_unlock_uses_signed_lens_focal_length_and_unique_target(client, db, name, value, unit, focal, other, allowed):
    from app.workbench.projects import SaveProject
    from app.workbench.tools import check_unlock

    def layout(f):
        project = model(220, 90)
        project["system"]["elements"].insert(1, dict(name="F", uid="f1", kind="lens", focal_mm=f))
        project["system"]["elements"].insert(3, dict(name=other, uid="f2", kind="lens", focal_mm=200))
        project["parts"] = [dict(element_index=1, source="Synthetic", locked_parameters=["kind", "focal_mm"])]
        return project

    cid = client.post("/api/cases", json={"title": "two lenses"}).json()["id"]
    path = f"/api/cases/{cid}/optical-project"
    first = client.post(path, json=dict(project=layout(-100), base_revision_id=None, change_note="pair"))
    assert first.is_success, first.text
    quote = f"Unlock {name} and set focal length to {value} {unit}"
    args = SaveProject(project=layout(focal), base_revision_id=first.json()["revision_id"], change_note="diverging lens",
                       unlock_quote=quote)
    try:
        check_unlock(db, cid, quote, args)
    except ValueError:
        assert not allowed
    else:
        assert allowed
