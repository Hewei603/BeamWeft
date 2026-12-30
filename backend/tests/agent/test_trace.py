"""Evaluate trace persistence for a real workbench calculation with a scripted model."""
from app.models import AgentTask, GeneratedContent

from tests.support.harness import finish_with_evidence, plane_cavity, use_script


def test_workbench_calculation_is_traceable_to_saved_evidence(workbench, db, monkeypatch):
    case, client = workbench
    use_script(monkeypatch, [("analyze_optical_system", plane_cavity()), finish_with_evidence])
    goal = "计算这个腔模"
    root = f"/api/cases/{case.id}/workbench/runs"
    response = client.post(root, json={"message": goal})
    assert response.status_code == 202, response.text
    task_id = response.json()["task_id"]
    detail = client.get(f"{root}/{task_id}")
    assert detail.status_code == 200, detail.text
    run = detail.json()
    db.expire_all()
    task = db.get(AgentTask, task_id)
    assert task.case_id == case.id and task.goal == goal and task.mode == "workbench"
    assert run["status"] == task.status == "completed"
    assert task.steps and all(step.status == "completed" and step.result_summary for step in task.steps)
    assert [call["name"] for call in run["tools"]] == ["analyze_optical_system", "finish"]
    calculation = run["tools"][0]
    assert calculation["status"] == "completed" and calculation["latency_ms"] >= 0
    assert calculation["output"]["stable_both_planes"]
    saved = db.get(GeneratedContent, task.final_content_id)
    assert saved.case_id == case.id and saved.id == run["final_content_id"]
    assert saved.content["task_id"] == task_id
    assert calculation["id"] in saved.content["workbench"]["evidence_tool_call_ids"]
