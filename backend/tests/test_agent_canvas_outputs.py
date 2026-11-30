from copy import deepcopy

from sqlalchemy import event

from app.models import AgentChatMessage, AgentChatSession, AgentTask, AgentToolCall, ExperimentCase, GeneratedContent
from app.workbench.branch_summaries import summarize_candidates


def test_historical_writes_and_subsequent_canvas_edits_are_distinct(client, db):
    case = client.post("/api/cases", json={"title": "single pass"}).json()["id"]
    other = client.post("/api/cases", json={"title": "another bench"}).json()["id"]
    chat = AgentChatSession(case_id=case)
    task = AgentTask(case_id=case, mode="workbench", goal="build", status="failed")
    db.add_all([chat, task])
    db.flush()
    db.get(ExperimentCase, case).parameters = {"workbench_session_id": chat.id}
    db.add(AgentChatMessage(session_id=chat.id, role="assistant", content="A partial result",
                            metadata_json={"workbench_run_id": task.id}))

    def snapshot(label, source=None, *, key=None, owner=case, saved=False):
        row = GeneratedContent(case_id=owner, content_type="optical_snapshot", operation_key=key,
                               content={"source_revision_id": source, "variant_name": label, "saved_variant": saved})
        db.add(row)
        db.flush()
        return row.id

    def record(target, tool="save_optical_project", status="completed"):
        db.add(AgentToolCall(task_id=task.id, tool_name=tool, status=status, output_json={"revision_id": target}))

    first = snapshot("lens")
    root = snapshot("lens", first)
    record(first)
    record(root)
    record(snapshot("external", owner=other))
    record(snapshot("only read"), tool="read_optical_project")
    record(snapshot("failed"), status="error")
    draft = snapshot("lens", root)
    left = snapshot("lens", draft, key="variant:historical")
    snapshot("lens", left, key="width_draft_v2:measurement")
    right = snapshot("lens", root, saved=True)
    db.commit()

    url = f"/api/cases/{case}/workbench"
    response = client.get(url, params={"include_latest_tools": False})
    assert response.status_code == 200, response.text
    model = {"kind": "draft", "revision_id": root, "variant_name": "lens"}
    run = response.json()["runs"][0]
    assert run["editable_models"] == [model]
    assert [r["revision_id"] for r in run["canvas_models"]] == [left, right]
    metadata = response.json()["messages"][0]["metadata"]
    assert metadata["editable_models"] == [model] and "canvas_models" not in metadata
    assert client.get(f"{url}/runs/{task.id}").json()["canvas_models"] == run["canvas_models"]

    # The normal project URL must keep opening the design beyond one task-history page.
    db.add_all(AgentTask(case_id=case, mode="workbench", status="completed", goal="read")
               for _ in range(25))
    db.commit()
    archived = client.get(url, params={"include_latest_tools": False}).json()
    assert all("editable_models" not in recent for recent in archived["runs"])
    assert archived["canvas_models"] == run["canvas_models"]

    independent = snapshot("mirrors", saved=True)
    db.commit()
    all_choices = client.get(url, params={"include_latest_tools": False}).json()["canvas_models"]
    assert [ref["revision_id"] for ref in all_choices] == [left, right, independent]


def test_branch_summaries_compare_only_shared_engineering_inputs_and_identify_port_connections(client, db):
    case = client.post("/api/cases", json={"title": "Branch comparison"}).json()["id"]
    task = AgentTask(case_id=case, mode="workbench", goal="compare", status="completed")
    db.add(task)
    db.flush()
    url = f"/api/cases/{case}/workbench/runs/{task.id}"

    def write(project, name, source=None, *, tool_write=True):
        revision = GeneratedContent(case_id=case, content_type="optical_snapshot",
                                    content={"source_revision_id": source, "variant_name": name, "project": project,
                                             "analysis": {"large_field_grid": ["not a model input"]}})
        db.add(revision)
        db.flush()
        if tool_write:
            db.add(AgentToolCall(task_id=task.id, tool_name="save_optical_project", status="completed",
                                 output_json={"revision_id": revision.id}))
        return revision.id

    source = {"system": {"mode": "single_pass", "wavelength_nm": 1030, "elements": [
        {"uid": "lens", "kind": "lens", "name": "准直透镜", "focal_mm": 25}]}, "network": {
        "wavelength_nm": 780, "components": [
            {"uid": "A", "name": "入口", "model": {"kind": "coupler", "through_fraction": .5}},
            {"uid": "B", "name": "端镜", "model": {"kind": "reflector", "reflectance": .9}}],
        "links": [{"a": {"component": "A", "port": "3"}, "b": {"component": "B", "port": "1"}, "length_mm": 10}]}}
    root = write(source, "common", tool_write=False)
    intermediate = write(source, "calculation", root, tool_write=False)
    lens = deepcopy(source)
    lens["system"]["elements"][0]["focal_mm"] = 30
    left = write(lens, "A", intermediate)
    db.commit()
    assert "comparison" not in client.get(url).json()["editable_models"][0]

    link = deepcopy(source)
    link["network"]["links"][0]["length_mm"] = 12.5
    right = write(link, "B", root)
    independent = write({"system": {"mode": "ring", "wavelength_nm": 633, "elements": [
        {"kind": "mirror", "name": "M1"}, {"kind": "mirror", "name": "M2"}]}}, "C")
    db.commit()
    run = client.get(url).json()
    assert run["editable_model"] == run["editable_models"][-1]
    for group in (run["canvas_models"], run["editable_models"]):
        options = {ref["revision_id"]: ref["comparison"] for ref in group}
        assert options[left]["reference_revision_id"] == options[right]["reference_revision_id"] == root
        focal, = options[left]["changes"]
        assert "准直透镜" in focal and "焦距" in focal and "25 → 30 mm" in focal
        length, = options[right]["changes"]
        assert "入口:3 → 端镜:1" in length and "10 → 12.5 mm" in length
        assert all(word in options[left]["structure"] for word in ("单程光路", "1030 nm", "端口网络", "780 nm"))
        assert options[independent]["reference_revision_id"] is None and options[independent]["changes"] == []
        assert all(word in options[independent]["structure"] for word in ("环形腔", "反射镜×2", "633 nm"))


def test_summaries_bound_changes_and_read_inputs_in_bulk_without_archived_results(db):
    case = ExperimentCase(title="Archived matrices", goal="", cavity_type="custom")
    db.add(case)
    db.flush()

    def save(length, source=None):
        elements = [{"uid": f"s{i}", "name": f"段 {i}", "kind": "space", "length_mm": length} for i in range(6)]
        row = GeneratedContent(case_id=case.id, content_type="optical_snapshot",
                               content={"source_revision_id": source, "project": {"system": {
                                   "mode": "single_pass", "elements": elements}}, "analysis": {"image": "0" * 100_000}})
        db.add(row)
        db.flush()
        return row.id

    base = save(1)
    models = [{"revision_id": save(i, base)} for i in range(2, 8)]
    statements = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", capture)
    try:
        summarize_candidates(db, case.id, [[models[0]]])
        assert statements == []
        summarize_candidates(db, case.id, [models])
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert len(statements) == 2
    assert all("generated_content.content AS" not in stmt and "analysis" not in stmt for stmt in statements)
    for model in models:
        summary = model["comparison"]
        assert len(summary["changes"]) == 3 and summary["more_changes"]
        assert summary["reference_revision_id"] == base
