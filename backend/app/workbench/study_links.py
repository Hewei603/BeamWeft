"""Compact links from a saved assistant answer to its cited calculations."""
from ..models import AgentTask, AgentToolCall, GeneratedContent
from ..agent.tools import capability_title


def cited_study_views(db, case_id, receipts):
    cited = {}
    for message_id, task_id, result in receipts:
        if not isinstance(result, dict) or not isinstance(result.get("evidence_tool_call_ids"), list):
            continue
        for call_id in dict.fromkeys(i for i in result["evidence_tool_call_ids"] if type(i) is int and i > 0):
            cited.setdefault(call_id, []).append((message_id, task_id))
    calls = AgentToolCall
    views = []
    ids = list(cited)
    for offset in range(0, len(ids), 400):
        rows = (db.query(calls.id, calls.task_id, calls.tool_name, calls.output_json["workbench_view"],
                         calls.output_json["study_record"]["id"].as_integer())
                .join(AgentTask, AgentTask.id == calls.task_id)
                .filter(AgentTask.case_id == case_id, AgentTask.mode == "workbench",
                        calls.status.in_(("completed", "partial")), calls.id.in_(ids[offset:offset + 400])))
        for call_id, task_id, name, saved, archived_id in rows:
            target = saved if isinstance(saved, dict) else {"run_id": archived_id}
            run_id, comparison_id = target.get("run_id"), target.get("comparison_id")
            if not (type(run_id) is int and run_id > 0):
                continue
            view = {"tool_call_id": call_id, "run_id": run_id, "title": capability_title(name)}
            if type(comparison_id) is int and comparison_id > 0:
                view["comparison_id"] = comparison_id
            if isinstance(target.get("selection"), dict):
                view["selection"] = target["selection"]
            views.append((task_id, view))
    destination_ids = list({view[key] for _, view in views for key in ("run_id", "comparison_id") if key in view})
    valid = {}
    for offset in range(0, len(destination_ids), 400):
        rows = (db.query(GeneratedContent.id, GeneratedContent.content_type)
                .filter(GeneratedContent.case_id == case_id,
                        GeneratedContent.id.in_(destination_ids[offset:offset + 400])))
        valid.update(rows)
    by_message = {}
    for task_id, view in sorted(views, key=lambda row: row[1]["tool_call_id"]):
        if valid.get(view["run_id"]) != "scientific_study":
            continue
        if "comparison_id" in view and valid.get(view["comparison_id"]) != "study_search":
            continue
        for message_id, owner in cited[view["tool_call_id"]]:
            if owner == task_id:
                by_message.setdefault(message_id, []).append(view)
    return by_message
