"""The review boundary preserves the evidence seen and prevents unseen writes."""
from io import BytesIO

import pytest
from openpyxl import Workbook


@pytest.fixture(autouse=True)
def receipt_directory(monkeypatch, tmp_path):
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "upload_dir", str(tmp_path))


def _case(client):
    return client.post("/api/cases", json={"title":"Reviewed literature", "cavity_type":"linear", "goal":"references"}).json()["id"]


def test_archive_preserves_reviewed_search_without_calling_provider_again(client, monkeypatch):
    from app.api import literature
    calls = []
    def search(config):
        calls.append(config)
        return {"status":"completed", "query":config["query"], "papers":[{"title":"Visible paper A", "source":"test"}],
                "bibliography":["Visible paper A"], "summary":"First response"}
    monkeypatch.setattr(literature, "run_literature_search", search)
    viewed = client.post("/api/literature/search",json={"query":"A", "year_from":2015, "max_results":7}).json()
    case_id = _case(client)
    # A changed form/new external result cannot change the receipt already reviewed.
    client.post("/api/literature/search",json={"query":"B"})
    payload = {"case_id":case_id, "snapshot_id":viewed["snapshot_id"]}
    saved = client.post("/api/literature/archive",json=payload)
    assert saved.status_code == 200, saved.text
    module = saved.json()
    assert module["config_json"]["query"] == "A"
    assert module["config_json"]["year_from"] == 2015
    assert module["config_json"]["max_results"] == 7
    assert module["result_json"]["papers"] == viewed["papers"]
    assert module["result_json"]["searched_at"] == viewed["searched_at"]
    assert module["result_json"]["generated_content_id"]
    assert len(calls) == 2
    retry = client.post("/api/literature/archive",json=payload)
    assert retry.json()["id"] == module["id"]
    assert len(client.get(f"/api/cases/{case_id}/modules").json()) == 1


def test_search_receipt_cannot_be_substituted_or_used_by_another_principal(client):
    viewed=client.post("/api/literature/search",json={"query":"A"},headers={"X-User-Email":"alice"}).json()
    response=client.post("/api/literature/archive",json={"case_id":_case(client),"snapshot_id":viewed["snapshot_id"]})
    assert response.status_code == 403


def test_selecting_one_paper_archives_only_that_paper_and_cannot_rerun_snapshot(client, monkeypatch):
    from app.api import literature
    monkeypatch.setattr(literature, "run_literature_search", lambda config: {
        "status":"completed", "query":config["query"], "papers":[{"title":"First"},{"title":"Chosen"}],
        "bibliography":["First citation", "Chosen citation"], "summary":"Two papers"})
    viewed=client.post("/api/literature/search",json={"query":"A"}).json()
    case_id=_case(client)
    payload={"case_id":case_id,"snapshot_id":viewed["snapshot_id"],"paper_indices":[1]}
    selected=client.post("/api/literature/archive",json=payload)
    assert selected.status_code==200,selected.text
    module=selected.json()
    assert module["result_json"]["papers"]==[{"title":"Chosen"}]
    assert module["result_json"]["bibliography"]==["Chosen citation"]
    assert client.post("/api/literature/archive",json=payload).json()["id"]==module["id"]
    all_papers=client.post("/api/literature/archive",json={**payload,"paper_indices":None}).json()
    assert all_papers["id"]!=module["id"] and len(all_papers["result_json"]["papers"])==2
    invalid=client.post("/api/literature/archive",json={**payload,"paper_indices":[2]})
    assert invalid.status_code==422
    rerun=client.post(f"/api/cases/modules/{module['id']}/run",json={"config_json":{"query":"B"}})
    assert rerun.status_code==409
    assert client.get(f"/api/cases/modules/{module['id']}").json()["result_json"]["papers"]==[{"title":"Chosen"}]


@pytest.mark.parametrize("kind",["report","troubleshooting"])
def test_text_generation_records_actual_input_basis(client,kind):
    case_id=_case(client)
    preview=client.get(f"/api/cases/{case_id}/generation-basis")
    assert preview.status_code==200,preview.text
    assert preview.json()["case_record"]["goal"]=="references"
    assert preview.json()["project_revision_id"] is None
    generated=client.post(f"/api/cases/{case_id}/generate-{kind}")
    assert generated.status_code==200,generated.text
    basis=generated.json()["content"]["generation_basis"]
    assert basis["case_record"]==preview.json()["case_record"]
    assert basis["geometry_source"]==preview.json()["geometry_source"]
    assert basis["modules"]==preview.json()["modules"]
    assert "retrieval_run_id" in basis


def _workbook(quantity=2, name="Mirror A", empty=False, wrong_header=False):
    book=Workbook()
    book.active.append(["id", "unexpected" if wrong_header else "name", "S1", "S2", "size", "ROC", "quantity", "location"])
    if not empty:
        book.active.append([1,name,"1064HR","","D=25mm","R=500mm",quantity,"Shelf A"])
    data=BytesIO()
    book.save(data)
    book.close()
    return data.getvalue()


def _preview(client, data=None, mode="new", source="stock.xlsx"):
    return client.post("/api/inventory/import/preview",data={"mode":mode,"source_file":source},
                       files={"file":("chosen.xlsx",data if data is not None else _workbook(),"application/octet-stream")})


def _confirm(client, preview):
    return client.post("/api/inventory/import/confirm",json={"preview_id":preview.json()["preview_id"],"confirm":True})


def _items(client):
    return client.get("/api/inventory/items").json()


def test_inventory_preview_is_read_only_and_confirm_is_idempotent(client):
    preview=_preview(client)
    assert preview.status_code == 200, preview.text
    assert preview.json()["counts"] == {"added":1,"changed":0,"removed":0,"unchanged":0}
    assert _items(client) == []
    commit=_confirm(client,preview)
    assert commit.status_code == 200, commit.text
    rows=_items(client)
    assert rows[0]["quantity"] == 2
    assert rows[0]["source_file"] == "stock.xlsx"
    assert _confirm(client,preview).status_code == 200
    assert _items(client) == rows


def test_replacement_diff_and_commit_keep_identity_and_manual_state(client):
    assert _confirm(client,_preview(client)).status_code == 200
    item=_items(client)[0]
    assert client.patch(f"/api/inventory/items/{item['id']}/condition",json={"condition":"damaged","note":"chip"}).status_code==200
    before=_items(client)
    preview=_preview(client,_workbook(5),mode="replace")
    assert preview.status_code == 200,preview.text
    assert _items(client)==before
    row=preview.json()["changes"][0]
    assert row["kind"]=="changed" and row["item_id"]==item["id"]
    assert {"field":"quantity","before":2.0,"after":5.0} in row["fields"]
    assert _confirm(client,preview).status_code==200
    updated=_items(client)[0]
    assert updated["id"]==item["id"] and updated["quantity"]==5 and updated["effective_condition"]=="damaged"


def test_changed_inventory_after_review_cannot_be_overwritten(client):
    _confirm(client,_preview(client))
    preview=_preview(client,_workbook(5),mode="replace")
    item=_items(client)[0]
    client.patch(f"/api/inventory/items/{item['id']}",json={"quantity":8})
    denied=_confirm(client,preview)
    assert denied.status_code==409,denied.text
    assert "重新预览" in denied.json()["detail"]
    assert _items(client)[0]["quantity"]==8


@pytest.mark.parametrize("data", [b"not XLSX", _workbook(empty=True), _workbook(wrong_header=True)])
def test_failed_parse_cannot_clear_existing_inventory(client,data):
    _confirm(client,_preview(client))
    before=_items(client)
    response=_preview(client,data,mode="replace")
    assert response.status_code==422,response.text
    assert _items(client)==before


def test_existing_batch_requires_review_and_new_mode_cannot_replace_it(client):
    _confirm(client,_preview(client))
    assert _preview(client,_workbook(7),mode="new").status_code==409
    direct=client.post("/api/inventory/import",files={"file":("stock.xlsx",_workbook(7),"application/octet-stream")})
    assert direct.status_code==409
    assert _items(client)[0]["quantity"]==2
