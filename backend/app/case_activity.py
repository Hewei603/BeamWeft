"""Small task receipts for an already-authorized page of projects."""
from sqlalchemy import func, select
from .models import AgentTask, AgentToolCall, GeneratedContent


def attach_task_activity(db, items):
    ids = [item["id"] for item in items]
    if not ids:
        return
    newest = select(func.max(AgentTask.id)).where(AgentTask.case_id.in_(ids), AgentTask.mode == "workbench").group_by(AgentTask.case_id)
    artifact = GeneratedContent
    request = AgentToolCall
    rows = db.query(AgentTask.id, AgentTask.case_id, AgentTask.status, AgentTask.goal,
        AgentTask.created_at, AgentTask.updated_at,
        artifact.content["model_basis"]["revision_id"].as_integer().label("input_revision"),
        artifact.content["result_model"]["revision_id"].as_integer().label("result_revision"),
        artifact.content["workbench"]["summary"].as_string().label("summary"),
        artifact.content["workbench"]["failure_handoff"]["remaining"].as_string().label("remaining"),
        artifact.content["workbench"]["next_steps"].label("next_steps"),
        request.input_json["model_basis"]["revision_id"].as_integer().label("request_revision"),
    ).outerjoin(artifact, (artifact.id == AgentTask.final_content_id) & (artifact.case_id == AgentTask.case_id)) \
     .outerjoin(request, (request.task_id == AgentTask.id) & (request.tool_name == "workbench_request")) \
     .filter(AgentTask.id.in_(newest)).all()
    by_case = {}
    for row in rows:
        steps = row.next_steps if isinstance(row.next_steps, list) else []
        next_step = steps[0] if steps and isinstance(steps[0], str) else None
        by_case[row.case_id] = {"id":row.id,"status":row.status,"goal":row.goal[:240],
            "updated_at":row.updated_at or row.created_at,"input_revision_id":row.input_revision or row.request_revision,
            "result_revision_id":row.result_revision,"summary":(row.summary or "")[:320],
            "remaining":(row.remaining or "")[:320],"next_step":(next_step or "")[:240]}
    for item in items:
        item["latest_task"] = by_case.get(item["id"])
