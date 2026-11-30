from copy import deepcopy

from app.models import GeneratedContent
from app.workbench.studies import study_history


def test_history_exposes_only_frozen_published_readings_and_stage_labels(db, client):
    case_id = client.post("/api/cases", json={"title":"Presentation audit"}).json()["id"]
    scalar = {"quantity":"optics.power", "label":"power", "unit":"W", "scale":1, "shape":"scalar"}
    content = {
        "definition":{"name":"saved_test","title":"test","version":"1"},
        "available_outputs":{"power":scalar, "stages.0.mean_deposited_heat_w":scalar,
                             "waveform":{**scalar,"shape":"state"}},
        "output":{"power":0, "stages":[{"material":"KTP", "mean_deposited_heat_w":.125}],
                  "waveform":{"time_ns":list(range(4097))}},
    }
    before = deepcopy(content)
    record = GeneratedContent(case_id=case_id, content_type="scientific_study", content=content)
    db.add(record)
    db.commit()
    item = study_history(db,case_id)["items"][0]
    assert item["output_readings"] == {"power":0, "stages.0.mean_deposited_heat_w":.125}
    assert item["output_context"] == {"stages.0.mean_deposited_heat_w":"KTP"}
    assert "waveform" not in item["output_readings"]
    db.refresh(record)
    assert record.content == before


def test_layout_directory_exposes_named_medium_identity_without_altering_frozen_layout():
    from app.workbench.project_outputs import LAYOUT
    from app.workbench.study_layouts import layout_objects
    layout = {"system":{"elements":[
        {"uid":"air","name":"Air gap","kind":"space","length_mm":2.,"n":1.},
        {"uid":"rod","name":"Nd:YAG rod","kind":"space","length_mm":8.,"n":1.82},
    ]}}
    before = deepcopy(layout)
    directory = layout_objects(LAYOUT, layout)
    assert directory["elements"][1] == {**layout["system"]["elements"][1], "entrance_mm":2.}
    assert layout == before
