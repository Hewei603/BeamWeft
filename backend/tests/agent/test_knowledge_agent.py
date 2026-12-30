from io import BytesIO

from PIL import Image
from app.config import get_settings
from app.knowledge.retrieval import _confidence

from tests.support.harness import finish_with_evidence, use_script


def _create_case(client):
    response = client.post(
        "/api/cases",
        json={
            "title": "No output linear cavity",
            "description": "Linear cavity has no measurable output after alignment.",
            "cavity_type": "linear",
            "goal": "Recover stable output.",
            "parameters": {"wavelength": "1064 nm", "pump_power": "2 W"},
            "symptoms": ["no output"],
        },
    )
    assert response.status_code == 201
    return response.json()["id"]


def test_case_is_indexed_and_searchable(client):
    case_id = _create_case(client)

    response = client.post("/api/knowledge/search", json={"query": "linear no output pump", "case_id": case_id})

    assert response.status_code == 200
    data = response.json()
    assert data["retrieval_run_id"]
    assert data["confidence"] in {"high", "medium", "low"}
    assert "max_score" in data
    assert data["results"]
    assert data["results"][0]["source_type"] == "case"


def test_search_marks_unanswerable_queries_low_confidence(client):
    response = client.post("/api/knowledge/search", json={"query": "unrelated coffee machine warranty policy"})

    assert response.status_code == 200
    data = response.json()
    assert data["no_answer"] is True
    assert data["confidence"] == "low"
    assert data["message"]


def test_confidence_rejects_ambiguous_low_margin_results(monkeypatch):
    monkeypatch.setenv("RETRIEVAL_NEGATIVE_POLICY", "score_and_margin")
    monkeypatch.setenv("RETRIEVAL_ANSWER_MARGIN_MIN", "0.05")
    get_settings.cache_clear()
    try:
        confidence, no_answer, message = _confidence([(0.20, object()), (0.18, object())])
    finally:
        get_settings.cache_clear()

    assert confidence == "low"
    assert no_answer is True
    assert "ambiguous" in message


def test_attachment_upload_indexes_text(client):
    case_id = _create_case(client)

    response = client.post(
        f"/api/cases/{case_id}/attachments",
        files={"file": ("notes.txt", BytesIO(b"alignment threshold and thermal lens note"), "text/plain")},
    )
    assert response.status_code == 201

    search = client.post("/api/knowledge/search", json={"query": "thermal lens threshold", "case_id": case_id})

    assert search.status_code == 200
    assert any(result["source_type"] == "attachment" for result in search.json()["results"])


def test_image_upload_can_be_analyzed(client):
    case_id = _create_case(client)
    beam = BytesIO()
    Image.new("L", (8, 8), 128).save(beam, format="PNG")
    upload = client.post(
        f"/api/cases/{case_id}/attachments",
        files={"file": ("beam.png", beam.getvalue(), "image/png")},
    )
    assert upload.status_code == 201

    analysis = client.post(f"/api/attachments/{upload.json()['id']}/analyze")

    assert analysis.status_code == 200
    assert analysis.json()["generated_content_id"]
    assert analysis.json()["content"]["attachment_id"] == upload.json()["id"]


def test_offline_workbench_persists_question_and_honest_reply(workbench):
    case, client = workbench
    root = f"/api/cases/{case.id}/workbench"
    question = "What should I check first?"
    response = client.post(root + "/runs", json={"message": question})
    assert response.status_code == 202, response.text
    task_id = response.json()["task_id"]
    page = client.get(root).json()
    assert page["message_page"]["session_id"]
    assert [item["role"] for item in page["messages"]] == ["user", "assistant"]
    user, reply = page["messages"]
    assert user["content"] == question
    assert user["metadata"]["workbench_run_id"] == reply["metadata"]["workbench_run_id"] == task_id
    assert reply["metadata"]["result"]["status"] == "needs_input"
    assert "演示模式" in reply["content"]


def test_global_knowledge_upload_is_cited_by_workbench(workbench, monkeypatch):
    case, client = workbench
    upload = client.post(
        "/api/knowledge/sources/upload",
        files={"file": ("lab-sop.txt", BytesIO(b"Lab SOP requires beam dumps before alignment."), "text/plain")},
    )
    assert upload.status_code == 201
    assert upload.json()["case_id"] is None

    use_script(monkeypatch, [("search_knowledge", {"query": "lab SOP beam dumps"}), finish_with_evidence])
    runs = f"/api/cases/{case.id}/workbench/runs"
    response = client.post(runs, json={"message": "What does the lab SOP say about beam dumps?"})
    assert response.status_code == 202, response.text
    run = client.get(f"{runs}/{response.json()['task_id']}").json()
    search = next(call for call in run["tools"] if call["name"] == "search_knowledge")
    assert search["status"] == "completed"
    citations = search["output"]["citations"]
    assert any(citation["source_type"] == "global_attachment" for citation in citations)


def test_global_knowledge_source_can_be_reindexed(client):
    upload = client.post(
        "/api/knowledge/sources/upload",
        files={"file": ("lab-sop.txt", BytesIO(b"Lab SOP requires beam dumps before alignment."), "text/plain")},
    )
    assert upload.status_code == 201

    reindex = client.post(f"/api/knowledge/sources/{upload.json()['id']}/reindex")

    assert reindex.status_code == 200
    assert reindex.json()["id"] == upload.json()["id"]
