from sqlalchemy import event

from app.models import AgentChatMessage, AgentChatSession, AgentStep, AgentTask, AgentToolCall, ExperimentCase, GeneratedContent


def test_dialogue_pages_are_complete_stable_and_confined_to_the_project_session(client, db):
    def shared(name):
        case_id = client.post("/api/cases", json={"title":name}).json()["id"]
        session = AgentChatSession(case_id=case_id)
        db.add(session)
        db.flush()
        db.get(ExperimentCase, case_id).parameters = {"workbench_session_id":session.id}
        return case_id, session.id

    case_id, sid = shared("optical train")
    _, other = shared("power trace")
    ids = []
    for i in range(47):
        row = AgentChatMessage(session_id=sid, role="user", content=f"Observation {i}", metadata_json={"index":i})
        db.add_all([row, AgentChatMessage(session_id=other, role="user", content="other project")])
        db.flush()
        ids.append(row.id)
    db.commit()
    url = f"/api/cases/{case_id}/workbench"
    all_messages = client.get(url).json()["messages"]
    first = client.get(url, params={"message_limit":20}).json()
    assert [m["id"] for m in first["messages"]] == ids[-20:]
    db.add(AgentChatMessage(session_id=sid, role="assistant", content="Late reply"))
    db.commit()
    loaded = first["messages"]
    cursor = first["message_page"]["next_before_id"]
    while cursor is not None:
        page = client.get(url+"/messages", params={"before_id":cursor, "limit":15}).json()
        assert page["message_page"]["session_id"] == sid
        assert page["messages"][-1]["id"] < cursor
        loaded = page["messages"] + loaded
        cursor = page["message_page"]["next_before_id"]
    assert loaded == all_messages
    assert client.get(url+"/messages", params={"before_id":ids[0]}).json()["messages"] == []
    assert client.get(url, params={"message_limit":101}).status_code == 422
    db.get(ExperimentCase, case_id).parameters = {"workbench_session_id":other}
    db.commit()
    assert client.get(url, params={"message_limit":1}).json()["messages"] == []
    assert client.get(url+"/messages", params={"before_id":100000}).json()["messages"] == []


def test_batch_receipts_survive_compact_and_full_history(client, db):
    case_id = client.post("/api/cases", json={"title": "Instrument notes"}).json()["id"]
    task = AgentTask(case_id=case_id, mode="workbench", status="completed", goal="Inspect records")
    db.add(task)
    db.flush()
    step = AgentStep(task_id=task.id, step_index=1, title="Read", status="completed")
    db.add(step)
    db.flush()
    calls = [AgentToolCall(task_id=task.id, step_id=step.id, tool_name=name, status="completed")
             for name in ("read_workspace", "read_artifact", "read_artifact")]
    db.add_all(calls)
    db.commit()
    for include in (False, True):
        data = client.get(f"/api/cases/{case_id}/workbench", params={"include_latest_tools": include}).json()
        saved = data["runs"][0]["steps"][0]
        assert [c["tool_call_id"] for c in saved["batch"]] == [c.id for c in calls]
        assert saved["tool_call_id"] == calls[-1].id


def test_recent_task_summaries_batch_steps_and_results(client, db):
    case_id = client.post("/api/cases", json={"title":"temperature sweep"}).json()["id"]
    for i in range(26):
        final = GeneratedContent(case_id=case_id,content_type="workbench",content={"workbench":{"summary":str(i)}})
        db.add(final)
        db.flush()
        task = AgentTask(case_id=case_id,mode="workbench",status="completed",goal="measure",final_content_id=final.id)
        db.add(task)
        db.flush()
        db.add(AgentStep(task_id=task.id,step_index=1,title="compare",status="completed",result_summary=str(i)))
    db.commit()
    sql = []
    def count(conn, cursor, statement, parameters, context, many):
        sql.append(statement.lower())
    event.listen(db.get_bind(),"before_cursor_execute",count)
    try:
        data = client.get(f"/api/cases/{case_id}/workbench",params={"include_latest_tools":False}).json()
    finally:
        event.remove(db.get_bind(),"before_cursor_execute",count)
    assert [run["steps"][0]["summary"] for run in data["runs"]] == [str(i) for i in range(25,0,-1)]
    assert data["runs"][0]["result"]["summary"] == "25"
    assert sum("from agent_steps" in statement for statement in sql) == 1
    assert sum("from generated_contents" in statement and "generated_contents.id in (" in statement for statement in sql) == 1


def test_chat_study_links_follow_only_cited_local_archives(client, db):
    case = client.post("/api/cases", json={"title": "Beam readings"}).json()["id"]
    other_case = client.post("/api/cases", json={"title": "Other readings"}).json()["id"]
    session = AgentChatSession(case_id=case)
    task = AgentTask(case_id=case, mode="workbench", status="completed", goal="Compare observations")
    other = AgentTask(case_id=case, mode="workbench", status="completed", goal="Earlier observations")
    study = GeneratedContent(case_id=case, content_type="scientific_study", content={})
    comparison = GeneratedContent(case_id=case, content_type="study_search", content={})
    outside = GeneratedContent(case_id=other_case, content_type="scientific_study", content={})
    db.add_all([session, task, other, study, comparison, outside])
    db.flush()
    db.get(ExperimentCase, case).parameters = {"workbench_session_id": session.id}
    saved = AgentToolCall(task_id=task.id, tool_name="inspect_study_tolerance", status="partial",
                          output_json={"workbench_view": {"run_id": study.id, "comparison_id": comparison.id,
                                                         "selection": {"row_index": 1}}})
    earlier = AgentToolCall(task_id=task.id, tool_name="compute_phase_match", status="completed",
                            output_json={"study_record": {"id": study.id}})
    unreadable = AgentToolCall(task_id=task.id, tool_name="compute_phase_match", status="completed",
                               output_json={"study_record": {"id": outside.id}})
    wrong_task = AgentToolCall(task_id=other.id, tool_name="compute_phase_match", status="completed",
                               output_json={"study_record": {"id": study.id}})
    db.add_all([saved, earlier, unreadable, wrong_task])
    db.flush()
    db.add(AgentChatMessage(session_id=session.id, role="assistant", content="Compare positions",
                            metadata_json={"workbench_run_id": task.id, "result": {
                                "evidence_tool_call_ids": [saved.id, earlier.id, unreadable.id, wrong_task.id]}}))
    db.commit()
    url = f"/api/cases/{case}/workbench"
    messages = client.get(url, params={"include_latest_tools": False}).json()["messages"]
    links = messages[0]["metadata"]["study_views"]
    assert [(link["tool_call_id"], link["run_id"]) for link in links] == [(saved.id, study.id), (earlier.id, study.id)]
    assert links[0]["comparison_id"] == comparison.id and links[0]["selection"] == {"row_index": 1}
    paged = client.get(url + "/messages", params={"before_id": messages[0]["id"] + 1}).json()["messages"]
    assert paged[0]["metadata"]["study_views"] == links
