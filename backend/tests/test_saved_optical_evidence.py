"""A read-only query can cite a verified saved model, never arbitrary input or a draft."""

from copy import deepcopy

import pytest

from app.workbench.projects import OpticalProject, calculate_project_outputs
from app.workbench.service import _calculated_values, validate_finish


@pytest.fixture
def saved():
    layout = OpticalProject(title="Probe", system={
        "mode": "single_pass", "wavelength_nm": 515, "input_radius_mm": .72,
        "elements": [
            {"uid": "s", "name": "Air", "kind": "space", "length_mm": 12},
            {"uid": "l", "name": "Lens", "kind": "lens", "focal_mm": 85},
            {"uid": "f", "name": "After", "kind": "space", "length_mm": 100},
        ]}, notes="spot radius 3 mm, output 44 W")
    document = layout.model_dump(mode="json")
    analysis = calculate_project_outputs(layout, document)
    return {"status": "completed", "project_revision": {
        "revision_id": 19, "project": document, "analysis": analysis}}


def result(call, text):
    values = _calculated_values("read_optical_project", call)
    raw = {"status": "completed", "summary": text, "evidence_tool_call_ids": [8],
           "facts": [{"kind": "calculated", "statement": text, "source": "tool_call_id:8"}]}
    return validate_finish(raw, {8: "completed"}, tools={8: "read_optical_project"},
                           quantities={8: values} if values is not None else {})


def test_frozen_projection_and_waist_are_distinct(saved):
    plane = saved["project_revision"]["analysis"]["planes"]["tangential"]
    w = plane["output"]["radius_mm"]
    waist = plane["waists"][-1]["radius_mm"]
    assert abs(w - waist) > 0.01
    statement = (f"光斑直径约为 {2000*w:.5f} µm（1/e² 光强直径），半径约为 {1000*w:.5f} µm。"
                 f"光束半径 {w:.8f} mm = {1000*w:.5f} μm，因此直径为 {2*w:.8f} mm。"
                 f"束腰半径 {waist:.8f} mm，对应直径 {2000*waist:.5f} µm。")
    before = deepcopy(saved)
    report = result(saved, statement)
    assert report.status == "completed" and report.summary == statement
    assert report.facts[0].kind == "calculated"
    assert saved == before
    for bad in [f"光斑直径 {w:.8f} mm", f"光斑半径 {waist:.8f} mm", f"束腰直径 {2*w:.8f} mm",
                f"光束半径 {w:.8f} mm = 999 µm", f"spot diameter {2*w:.8f} mm, radius 3 mm",
                "光斑半径 3 mm", "输出功率 44 W", f"At 800 nm spot radius {w:.8f} mm"]:
        assert result(saved, bad).status == "partial", bad


def test_lookup_and_incomplete_versions_are_not_calculations(saved):
    for missing in [None, {"status": "completed", "system_chain": {}}, {"status": "completed", "versions": []},
                    {"status": "completed", "project_revision": None}, {**saved, "status": "partial"}]:
        assert _calculated_values("read_optical_project", missing) is None
    for key, value in [("revision_id", None), ("analysis", None), ("project", None)]:
        bad = deepcopy(saved)
        bad["project_revision"][key] = value
        assert _calculated_values("read_optical_project", bad) is None
    for key, value in [("status", "partial"), ("solver_receipt", None), ("solver_receipt", {"complete": True})]:
        bad = deepcopy(saved)
        bad["project_revision"]["analysis"][key] = value
        assert _calculated_values("read_optical_project", bad) is None


def test_solver_receipt_alone_does_not_certify_modified_results(saved):
    bad = deepcopy(saved)
    bad["project_revision"]["analysis"]["planes"]["tangential"]["output"]["radius_mm"] = 3
    assert result(bad, "光斑半径 3 mm").status == "partial"
    saved["project_revision"]["project"]["system"]["input_radius_mm"] = 3
    assert _calculated_values("read_optical_project", saved) is None
