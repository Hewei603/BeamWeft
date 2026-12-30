"""Persisted iterative tool loop. Decisions belong to the model, execution to tools."""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from time import perf_counter

from pydantic import ValidationError
from sqlalchemy import case as sql_case

from ..attachment_files import file_reference
from ..database import SessionLocal
from ..models import AgentChatMessage, AgentChatSession, AgentStep, AgentTask, AgentToolCall, Attachment, ExperimentCase, GeneratedContent
from ..observability.usage import apply_usage_to_generated, attach_usage_payload
from ..providers import get_ai_provider
from ..providers.base import ModelTurnError
from ..providers.task_budget import BudgetLimit, MeteredProvider, TaskBudget
from .turn_context import estimate, prepare_request
from .claims import _reported_quantities, _unsupported_quantity, supported_summary
from .contracts import Finish, InterruptedResult
from .handoff import CANCELLED, LIMIT, RELEASED, UNKNOWN_OWNER, UNKNOWN_STOP, Cause, build_handoff, exception_cause
from .prompt import INSTRUCTIONS
from .editable_results import MODEL_WRITE_TOOLS
from .canvas_activity import canvas_activity
from .task_scope import ScopeError, TaskScope, is_read_batch
from ..workbench.studies import StudyFailure
from .tools import REGISTRY, STARTING_TOOLS, STUDIES, compact, execute, schemas
from .continuation import Continuation, DISCOVERY, context_result, compact_old_discovery
from ..workbench.policy_records import policy_selection
from ..workbench.projects import current_project_input, read_project_inputs
from ..workbench.model_comparison import recheck_project
from ..workbench.study_inputs import basis
from .context import attachment_page, selected_context
from .chain_agent import compact_stage_contract, inspect_chain, system_basis
from .design_harness import DESIGN_TOOLS, DesignSession, resume_receipt
from .design_metrics import run_summary
from .design_proofs import design_proofs
from ..workbench.chain_graph import read_chain
from . import run_progress
from .workspace_tools import WORKSPACE_TOOLS

logger = logging.getLogger(__name__)
PROCESS_STARTED = datetime.now(timezone.utc).timestamp()
ACTIVE_RUNS: set[int] = set()
# Discovery, material checks and chained scientific studies share this finite budget.
# Leave a final synthesis turn while allowing a multi-physics workflow to finish.
MAX_ROUNDS = 24
MAX_CALLS = 48
MAX_AUTO_CONTINUATIONS = 2


def _progress_records(db, case_id, name, output):
    candidates = [(output.get("study_record") or {}).get("id")]
    if name in MODEL_WRITE_TOOLS:
        candidates.append(output.get("revision_id"))
    if name in {"save_system_chain","update_system_chain_layout","run_system_chain","search_study_parameters","reassess_study_search","refine_study_tolerance","save_adjustment_evaluation"}:
        candidates.append(output.get("id"))
    for node in output.get("nodes", []) if isinstance(output.get("nodes"), list) else []:
        if isinstance(node, dict):
            candidates.extend([node.get("revision_id"),node.get("study_run_id")])
    ids = {value for value in candidates if type(value) is int and value>0}
    return [rid for (rid,) in db.query(GeneratedContent.id).filter(GeneratedContent.case_id==case_id,GeneratedContent.id.in_(ids)).all()] if ids else []


def _continuation_cause(event):
    if not event:
        return LIMIT
    reasons={"repeated_request":"相同调用已重复，未取得新的可验证进展。", "no_new_evidence":"连续步骤没有新增有效证据。",
             "pending_chain_not_executed":"系统链已保存，但提醒后仍未执行。",
             "continuation_cap":"已用尽有界自动续跑次数。", "insufficient_new_results":"当前阶段没有足够的新计算或工程结果来支持自动续跑。"}
    return Cause("execution_limit",reasons.get(event["reason"],LIMIT.reason),
                 f"已执行 {event['completed_rounds']} 轮、{event['tool_calls']} 次工具调用；自动续跑决定及证据编号已保存。",
                 "实验者","查看已保存结果、停止依据和未完成目标；核对条件后可从原任务继续。")


def interruption_reason(exc):
    """Credential-free wording shared with older clients reading the plain summary."""
    cause = exception_cause(exc)
    return cause.reason + cause.action


def study_view_for_call(name, output, call_id):
    """The saved result and its exact workbench navigation are visible to both clients."""
    target = {}
    policy = None
    if name == "inspect_adjustment_policy" and output.get("designs"):
        policy = output
    elif name == "save_adjustment_evaluation":
        policy = output.get("adjustment_evaluation")
    if policy:
        comparison = output.get("id") or policy["search_id"]
        target = {"run_id": output["baseline_id"], "comparison_id": comparison, "selection": policy_selection(policy),
                  "label": f"查看比较 #{comparison} 的调节策略"}
    elif name == "inspect_study_tolerance" and output.get("nominal"):
        target = {"run_id": output["baseline_id"], "comparison_id": output["search_id"],
                  "selection": {key: output[key] for key in ("row_index", "axis_index", "coordinate_index", "scope")},
                  "label": f"查看比较 #{output['search_id']} 的装调余量"}
    elif (output.get("id") and output.get("baseline_id") and isinstance(output.get("rows"), list)
          and isinstance(output.get("recipe"), dict) and output["recipe"].get("axes")):
        target = {"run_id": output["baseline_id"], "comparison_id": output["id"],
                  "label": f"查看候选比较 #{output['id']}"}
    elif (output.get("study_record") or {}).get("id"):
        run_id = output["study_record"]["id"]
        target = {"run_id": run_id, "label": f"查看计算记录 #{run_id} 与输入来源"}
    if target:
        return {**target, "tool_call_id": call_id,
                "saved_in": "本轮计算结果中单独保存的工具记录。引用此 tool_call_id 即可从工作台打开对应计算或恢复该比较视图。"}
    return None


def interrupted_result(task, cause):
    handoff = build_handoff(task, cause)
    calls = [item["tool_call_id"] for item in handoff["progress"]]
    problems = [item["tool_call_id"] for item in handoff["diagnostics"]]
    terminal = "cancelled" if task.status == "cancelled" else "failed"
    count = f"本轮已保留 {len(calls)} 条可引用的工具记录。" if calls else "本轮尚无可引用的工具结果。"
    progress = handoff["progress_summary"]
    summary = " ".join(filter(None, [cause.reason, cause.basis, count, progress, handoff["remaining"], cause.action]))
    return InterruptedResult(status="unverified" if cause.category == "owner_unverified" else "partial" if calls else terminal,
                             summary=summary, next_steps=[step["action"] for step in handoff["next_steps"]],
                             evidence_tool_call_ids=calls, diagnostic_tool_call_ids=problems,
                             failure_handoff=handoff).model_dump()


def model_handoff(task, result):
    """Attach host-verified records to an unfinished model answer; leave the model's answer intact."""
    status = result.get("status")
    if status not in {"partial", "needs_input", "unsupported"}:
        return result
    question = (result.get("questions") or [None])[0]
    diagnostics = result.get("diagnostic_tool_call_ids") or []
    finish = max((c for c in task.tool_calls if c.tool_name == "finish" and c.status == "completed"),
                 key=lambda c: c.id, default=None)
    downgraded = status == "partial" and finish and (finish.input_json or {}).get("status") == "completed"
    if status == "unsupported":
        cause = Cause("unsupported", "当前方法无法完成原目标。", "模型明确报告了计算能力或适用范围的缺口；补充输入本身不代表该缺口已解决。",
                      "工程负责人", (result.get("next_steps") or ["核对所需物理模型及当前可用方法，再确定可执行的替代流程。"])[0])
        remaining = "原目标仍需要适用的计算方法或替代验证流程。"
        if question:
            remaining += " 同时待核对：" + question["question"]
    elif question:
        cause = Cause("needs_input", "模型答复中列出了需要补充的信息。", "以下条件来自本轮保存的问题与说明。",
                      "实验者", question["how_to_obtain"])
        remaining = question["question"]
    elif downgraded:
        cause = Cause("partial_result", "模型报告任务已完成，工作台尚未核实这一结论。",
                      "本轮执行记录或答复引用不足以证明任务已完成。", "实验者",
                      "核对本轮计算记录和未完成的阶段，继续任务时补做缺少的计算或引用已完成的结果。")
        remaining = "请以已完成的计算及其适用范围为准，未验证的结论仍待复核。"
    elif diagnostics:
        cause = Cause("tool_input", "本轮有尚待核对的工具记录。", "答复引用了部分完成、失败或需要补充输入的记录。",
                      "实验者", "打开异常记录，核对输入、来源或调用参数，根据记录补齐条件后再继续。")
        remaining = "原目标仍有未验证的部分。请结合模型答复和所引用工具的返回记录核查。"
    else:
        category = "unsupported" if status == "unsupported" else "partial_result"
        cause = Cause(category, "模型报告当前方法或资料仅能支持部分工作。" if status == "partial" else "模型报告当前方法无法完成原目标。",
                      "本轮保存了一份模型答复，完成范围以其引用的实际工具结果为依据。", "实验者",
                      "查看已保存的依据与模型说明，明确尚待补充的条件或可用方法。")
        remaining = "模型尚未确认原目标全部完成。"
    handoff = build_handoff(task, cause, remaining=remaining, diagnostic_ids=None if downgraded else set(diagnostics))
    if status == "unsupported" and question:
        handoff["next_steps"].insert(1, {"kind":"supply_information", "actor":"实验者", "action":question["how_to_obtain"]})
    return {**result, "failure_handoff":handoff}


def recorded_finish(task, *, matching=None):
    """Validate a saved finish against this task's actual tool evidence."""
    for call in sorted(task.tool_calls, key=lambda c:c.id, reverse=True):
        if call.tool_name == "finish" and call.status == "completed":
            try:
                report = _finish_from_trace(task, call)
            except (ValueError, TypeError):
                continue
            result = report.model_dump()
            # Preserve a host downgrade (for example a saved but unexecuted
            # system chain) when recovering a finish before its artifact saved.
            if result["status"] == "completed" and (call.output_json or {}).get("status") == "partial":
                result["status"] = "partial"
            if matching is None or result == {k:v for k,v in matching.items() if k != "failure_handoff"}:
                return result
    return None


def result_from_trace(task, *, unverified=False):
    """Read an interrupted task without creating an artifact or writing a chat answer."""
    report = recorded_finish(task) if task.status != "cancelled" else None
    if report is not None:
        return model_handoff(task, report), "recorded_model_finish"
    if unverified:
        cause = UNKNOWN_OWNER
    elif task.status == "cancelled":
        cause = CANCELLED
    else:
        released = any((c.output_json or {}).get("failure_code") == "owner_released" for c in task.tool_calls
                       if isinstance(c.output_json, dict) and c.tool_name == "workbench_request")
        cause = RELEASED if released else UNKNOWN_STOP
    return interrupted_result(task, cause), "system_receipt"


def _step_summary(output):
    """Keep a scoped reason on the compact step without loading full arrays in chat."""
    summary = output.get("summary") or output.get("message")
    if not summary and output.get("status") == "partial" and output.get("study_record"):
        ports = output["study_record"].get("output_ports") or {}
        for key, condition in (output.get("output_assessments") or {}).items():
            if condition.get("state") != "available" and condition.get("message"):
                label = ports.get(key, {}).get("label")
                summary = (f"{label} · " if label else "") + condition["message"]
                break
    return str(summary or output.get("status", "completed"))[:2000]


def _computational(name):
    return (name in STUDIES or name in {"run_connected_study", "run_system_chain", "resume_design", "replay_study",
            "search_study_parameters", "reassess_study_search", "study_measured_beam"}
            or name.startswith(("analyze_", "scan_", "fit_", "compute_", "compare_", "measure_", "check_", "recheck_", "refine_")))


def _calculated_values(name, output):
    """Keep solver output separate from the editable project and its user metadata."""
    if name == "read_optical_project":
        # read_project has already checked case ownership and the saved record type.
        # A version list, a system graph and a draft carry no optical evidence.
        record = output.get("project_revision") if isinstance(output, dict) else None
        if not isinstance(record, dict) or output.get("status") != "completed":
            return None
        revision, analysis = record.get("revision_id"), record.get("analysis")
        if type(revision) is not int or revision <= 0 or not isinstance(analysis, dict):
            return None
        receipt = analysis.get("solver_receipt")
        if (analysis.get("status") != "completed" or not isinstance(receipt, dict)
                or receipt.get("method") != "evaluate_optical_layout" or receipt.get("provider") != "BeamWeft"
                or receipt.get("complete") is not True or not isinstance(record.get("project"), dict)):
            return None
        # The receipt identifies the solver, not the result. A portable project may
        # have been edited elsewhere. Replay its frozen optics without any writes.
        try:
            checked = recheck_project(record)
        except (ValueError, TypeError, KeyError, ArithmeticError, AttributeError, IndexError):
            return None
        if checked["recomputed_status"] != "completed" or checked["total_differences"] or checked.get("input_interpretation"):
            return None
        return tuple(_reported_quantities(checked["recomputed"])) or None
    if name in {"read_artifact", "read_tool_result"}:
        # A page or fragment can omit calibration, context or validity flags.
        # Only accept complete records selected by the server in this case.
        if not isinstance(output, dict) or output.get("complete_output") is not True:
            return None
        if name == "read_tool_result":
            source = output.get("name") or ""
            if output.get("source_status") == output.get("status") == "completed" and _computational(source):
                return _calculated_values(source, output.get("output"))
            return None
        data = output.get("content")
        if not isinstance(data, dict):
            return None
        if output.get("content_type") == "system_chain_run" and data.get("status") == "completed" and data.get("nodes"):
            return _calculated_values("run_system_chain", data)
        if output.get("content_type") == "scientific_study":
            study = data.get("output")
            if isinstance(study, dict) and study.get("status") == "completed":
                return tuple(_reported_quantities(study))
        return None
    if name == "recheck_optical_project":
        return tuple(_reported_quantities((output or {}).get("recomputed", {})))
    if name in MODEL_WRITE_TOOLS:
        analysis = (output or {}).get("analysis")
        if not isinstance(analysis, dict) or analysis.get("status") != "completed":
            return None
        return tuple(_reported_quantities(analysis))
    if _computational(name) or name in {"design_linear_laser", "inspect_native_grid"}:
        return tuple(_reported_quantities(output))
    return None


def _finish_from_trace(task, finish):
    # Recovery must evaluate only the evidence available when this answer arrived.
    calls = [c for c in task.tool_calls if c.id < finish.id and c.tool_name not in {"workbench_request", "finish"}
             and getattr(c, "output_json", True)]
    return validate_finish(finish.input_json, {c.id:c.status for c in calls}, tools={c.id:c.tool_name for c in calls},
                           quantities={c.id: values for c in calls
                                       if (values := _calculated_values(c.tool_name, getattr(c, "output_json", None))) is not None})


def validate_finish(raw, recorded, *, tools=None, quantities=None, reviewed_call_id=None):
    """Conservatively downgrade contradictory completion, without another LLM call."""
    normalized = dict(raw)
    normalized.pop("purpose", None)
    problems = {key for key, state in recorded.items() if state in {"failed", "needs_input"}}
    all_blocked = bool(recorded) and len(problems) == len(recorded)
    if all_blocked and not normalized.get("diagnostic_tool_call_ids"):
        normalized["diagnostic_tool_call_ids"] = sorted(problems)
    if normalized.get("status") == "completed":
        if normalized.get("questions"):
            normalized["status"] = "partial" if any(s in {"completed","partial"} for s in recorded.values()) else "needs_input"
        elif any(recorded.get(i) == "partial" for i in normalized.get("evidence_tool_call_ids", [])):
            normalized["status"] = "partial"
        elif all_blocked:
            normalized["status"] = "partial"
    result = Finish.model_validate(normalized)
    invalid = [i for i in result.evidence_tool_call_ids if recorded.get(i) not in {"completed","partial"}]
    if invalid:
        raise ValueError(f"Evidence ids must refer to successful recorded calls in this run; invalid: {invalid}. Use diagnostic_tool_call_ids to cite a failed read or calculation.")
    # Partial calls can explain a limit without being evidence for a result.
    # Keep them separate from outright failures when deriving all_blocked.
    diagnostics = set(result.diagnostic_tool_call_ids)
    if any(recorded.get(i) not in {"failed", "needs_input", "partial"} for i in diagnostics):
        raise ValueError("Diagnostic ids must refer to a failed, partial or needs-input tool call in this run.")
    if result.status == "completed" and any(recorded[i] == "partial" for i in diagnostics):
        result.status = "partial"
    if tools is not None and result.status in {"completed", "partial"}:
        # Follow a verified saved calculation as well as a direct solver call.
        evidence = [i for i in result.evidence_tool_call_ids if _computational(tools.get(i, ""))
                    or (tools.get(i) in {"read_artifact", "read_tool_result"} and i in (quantities or {}))
                    or (tools.get(i) == "read_optical_project" and (quantities or {}).get(i))
                    or tools.get(i) in {"design_linear_laser", "inspect_native_grid"}
                    or (tools.get(i) in MODEL_WRITE_TOOLS and (quantities or {}).get(i))]
        values = {v for i in evidence for v in (quantities or {}).get(i, ())}
        def supported(text):
            return not _unsupported_quantity(text, values, calculated=bool(evidence))

        valid_summary = supported(result.summary)
        findings = [item for item in result.findings if supported(item)]
        steps = [item for item in result.next_steps if supported(item)]
        unsupported = not valid_summary or findings != result.findings or steps != result.next_steps
        for fact in result.facts:
            if fact.kind != "user_stated" and _unsupported_quantity(fact.statement, values, calculated=fact.kind == "calculated"):
                unsupported = True
                fact.kind = "hypothesis"
                fact.statement = "此项物理量缺乏对应的计算证据，原文保留在工具记录中。"
        if unsupported or (not evidence and any(fact.kind == "calculated" for fact in result.facts)):
            if result.status == "completed":
                result.status = "partial"
            # Preserve the complete model submission in the trace, without
            # presenting an unsupported power as the workbench's result.
            if unsupported:
                # Withhold each affected statement in full, including on recovery.
                # A bad number in a proposed next step must not erase a supported result.
                result.findings = findings
                result.next_steps = steps
                note = "部分数值未经验证，已隐藏对应表述。原文见工具记录。"
                kept = result.summary if valid_summary else supported_summary(result.summary, supported)
                result.summary = kept + "\n\n" + note if kept and len(note) + len(kept) + 2 <= 16000 else note
            else:
                note = "工作台未找到所引计算记录，以下模型答复中的计算值未经验证。"
                if len(note) + 1 + len(result.summary) <= 16000:
                    result.summary = note + "\n" + result.summary
                else:
                    result.summary = "工作台未找到所引计算记录，模型原答复已保存在工具记录中，数值未经验证。"
            for fact in result.facts:
                if fact.kind == "calculated" and not evidence:
                    fact.kind = "hypothesis"
    if result.status == "completed":
        tools = tools or {}
        evidence = set(result.evidence_tool_call_ids)
        # A successful lookup (or saving a graph) cannot hide a failed calculation.
        # A later, successful retry of the same method supersedes its earlier failure.
        latest = {tools[i]: i for i in sorted(tools) if _computational(tools[i])}
        incomplete = {i for i in latest.values() if recorded[i] != "completed"}
        if incomplete:
            result.diagnostic_tool_call_ids = sorted(set(result.diagnostic_tool_call_ids) | (incomplete & problems))
            result.status = "partial"
        elif "run_system_chain" in latest and (reviewed_call_id or latest["run_system_chain"]) not in evidence:
            result.status = "partial"
        elif latest and not any(_computational(tools.get(i, "")) for i in evidence):
            result.status = "partial"
        elif all(tools.get(i) in DISCOVERY for i in evidence):
            if problems or not result.explanation_only or any(fact.kind == "calculated" for fact in result.facts):
                result.status = "partial"
    return result


def recover_received_finish(task):
    """Recover a received result rejected solely for contradictory status.

    This never generates a conclusion: it validates the original model payload
    and real evidence ids, preserving the original rejection in the trace.
    """
    for call in sorted(task.tool_calls, key=lambda c: c.id, reverse=True):
        if call.tool_name != "finish" or "Required unanswered questions" not in (call.error_message or ""):
            continue
        try:
            result = _finish_from_trace(task, call).model_dump()
        except (ValueError, TypeError):
            continue
        call.output_json = {"status": result["status"], "message": "已恢复模型收到的完整结论；含未回答问题，状态保守降级。",
                            "original_validation_error": call.error_message}
        call.status, call.error_message = "completed", None
        return result
    return None


def session_for_case(db, case, user_id):
    params = case.parameters or {}
    sid = params.get("workbench_session_id") or params.get("design_session_id")
    session = db.get(AgentChatSession, sid) if sid else None
    if not session or session.case_id != case.id:
        session = AgentChatSession(case_id=case.id, user_id=user_id, title=f"实验任务 · {case.title}"[:255])
        db.add(session)
        db.flush()
    if params.get("workbench_session_id") != session.id:
        case.parameters = {**params, "workbench_session_id": session.id}
    return session


def context_for_case(db, case, session_id, attachment_ids=()):
    messages = db.query(AgentChatMessage).filter_by(session_id=session_id).order_by(AgentChatMessage.id.desc()).limit(25).all()
    artifacts = db.query(GeneratedContent.id, GeneratedContent.content_type, GeneratedContent.content["summary"],
                         GeneratedContent.content[("workbench","summary")]).filter(GeneratedContent.case_id == case.id).order_by(GeneratedContent.id.desc()).limit(20)
    calls = db.query(AgentToolCall.id, AgentToolCall.tool_name, AgentToolCall.status, AgentToolCall.input_json).join(
        AgentTask, AgentTask.id == AgentToolCall.task_id).filter(AgentTask.case_id == case.id,
        AgentToolCall.tool_name.notin_(["workbench_request", "design_request", "mcp_request", "finish"])).order_by(AgentToolCall.id.desc()).limit(30)
    external_receipts = db.query(AgentToolCall.output_json, AgentToolCall.status).join(AgentTask).filter(
        AgentTask.case_id == case.id, AgentTask.mode == "mcp", AgentToolCall.tool_name == "mcp_request"
    ).order_by(AgentToolCall.id.desc()).limit(12)
    latest_project = current_project_input(db, case.id)
    current_project = ({"revision_id":latest_project["revision_id"], "project":compact(latest_project["project"]),
                       "authority":"Current user-selected component snapshot; takes precedence over old generated plans and previous-part labels."}
                       if latest_project else None)
    page = attachment_page(db, case.id)
    chosen = db.query(Attachment).filter(Attachment.case_id == case.id, Attachment.id.in_(attachment_ids)).all() if attachment_ids else []
    selected_files = {item.id:file_reference(item) for item in chosen}
    return {"current_optical_project":current_project,
            "presentation_capabilities": {
                "registered_sections": "Incident paths join host uniform segments at their entrance. Observation planes can stay at a fixed unfolded z from the main-path origin or follow a named element at a fixed local depth. Use analyze_mode_overlap for two registered Gaussian beams: intensity similarity across wavelengths, scalar spatial projected power for equal wavelengths with known wavefronts in the same medium. Use a power or gain model for absorption or efficiency.",
                "optical_analysis": "The workspace renders physical positions, T/S beam-radius curves and normalized Gaussian cross-section intensity from returned mode radii. This is a visualization of the computed model, not a measured image or an additional pulse/gain solver.",
                "parameter_scans": "One/two-parameter scans have interactive plots and downloadable numerical records; saved analysis records retain model provenance.",
                "engineering": "Users can inspect/edit versioned engineering objects and their evidence while continuing the same Agent conversation."},
            "case": {"id": case.id, "title": case.title, "description": case.description,
                     "parameters": compact(case.parameters or {}), "measurements": compact(case.measurements or {}),
                     "symptoms": case.symptoms, "goal": case.goal},
            "conversation": [{"id": m.id, "role": m.role, "content": m.content, "metadata": compact(m.metadata_json or {})}
                             for m in reversed(messages[:24])],
            "older_messages_available": len(messages) > 24,
            "saved_tool_results": [{"id": c.id, "name": c.tool_name, "status": c.status, "input": compact(c.input_json)} for c in calls],
            "external_activity": [{"status": state, **{k: v for k, v in (data or {}).items()
                                   if k in {"name", "outcome", "revision_id", "study_id", "artifact_id",
                                            "chain_id", "chain_run_id", "attachment_id"}}}
                                  for data, state in external_receipts],
            "attachments": page["items"],
            "archive": {"total_files":page["total_matches"], "next_before_id":page["next_before_id"],
                        "selected_files":[selected_files[i] for i in attachment_ids if i in selected_files],
                        "directory_tool":"read_attachment"},
            "artifact_note": "Historical records may be proposals, measurements or numerical results. Read the record's inputs, source and method before using it. A saved calculation does not establish the current hardware.",
            "artifacts": [{"id":rid, "type":kind, "summary":summary or workbench_summary or ""} for rid,kind,summary,workbench_summary in artifacts],
            "module_results": [{"id": m.id, "type": m.module_type, "status": m.status, "result": compact(m.result_json)}
                               for m in case.case_modules if m.result_json],
            "inventory_note": "Use list_inventory / match_components to inspect actual available parts."}


def _save_result(db, case, task, request, result, usage, elapsed, working=None, *, origin="model"):
    if origin == "model":
        result = model_handoff(task, result)
    payload = {"workbench": result, "summary": result["summary"], "task_id": task.id,
               "model_basis":request.get("model_basis"), "result_model":working, "result_origin":origin,
               "request_references":{"attachment_ids":request.get("attachment_ids") or [], "context_refs":request.get("context_refs") or {}}}
    if "tool_access" in request:
        payload["request_references"]["tool_access"] = request["tool_access"]
    execution_receipt = db.query(AgentToolCall.output_json).filter_by(task_id=task.id,tool_name="workbench_request").scalar()
    if isinstance(execution_receipt,dict) and execution_receipt.get("continuation"):
        payload["execution_receipt"] = execution_receipt["continuation"]
    if isinstance(execution_receipt,dict) and execution_receipt.get("token_budget"):
        payload["token_budget"] = execution_receipt["token_budget"]
    if request.get("agent_profile"):
        payload["agent_profile"] = request["agent_profile"]
    attach_usage_payload(payload, provider=usage.get("provider", "unknown"), model=usage.get("model", "unknown"), usage=usage)
    artifact = GeneratedContent(case_id=case.id, content_type="workbench", content=payload,
                                prompt_version="task-agent-v1", latency_ms=int(elapsed * 1000))
    apply_usage_to_generated(artifact, payload)
    db.add(artifact)
    db.flush()
    claim = db.query(AgentTask).filter_by(id=task.id, case_id=case.id, final_content_id=None)
    if origin == "model":
        claim = claim.filter(AgentTask.status.in_(["pending", "running"]))
    claimed = claim.update({
        AgentTask.final_content_id:artifact.id,
        AgentTask.status:sql_case((AgentTask.status.in_(["cancelled", "failed"]), AgentTask.status), else_=result["status"]),
    }, synchronize_session=False)
    if not claimed:
        db.rollback()
        if origin == "model" and task.status == "cancelled" and task.final_content_id is None:
            _save_result(db, case, task, request, interrupted_result(task, CANCELLED), usage, elapsed, working,
                         origin="system_receipt")
        return
    session_id = request.get("session_id")
    if db.query(AgentChatSession.id).filter_by(id=session_id, case_id=case.id).first():
        delivered = []
        if request.get("workspace"):
            outputs = db.query(AgentToolCall.output_json).filter_by(
                task_id=task.id, tool_name="write_workspace", status="completed").order_by(AgentToolCall.id)
            delivered = [row["workspace_file"] for (row,) in outputs if (row or {}).get("workspace_file")]
        db.add(AgentChatMessage(session_id=session_id, role="assistant", content=result["summary"],
                                metadata_json={"workbench_run_id": task.id, "generated_content_id": artifact.id,
                                               **({"workspace_files": delivered} if delivered else {}),
                                               "result": result, "result_origin":origin}))
    db.commit()


def _deliver_updates(db, progress, updates, step_index):
    """Only a returned model decision acknowledges the messages sent with it."""
    ids = [message_id for message_id, _ in updates]
    for row in db.query(AgentChatMessage).filter(AgentChatMessage.id.in_(ids)):
        row.metadata_json = {**row.metadata_json, "steering": "delivered", "step_index": step_index}
    db.commit()
    progress.send("steering", message_ids=ids, status="delivered")


async def execute_run(task_id):
    db = SessionLocal()
    started = perf_counter()
    progress = run_progress.current(task_id)
    usage = {"input_tokens": 0, "output_tokens": 0}
    result = None
    working = None
    system_result = None
    last_checkpoint = None
    budget = None
    try:
        claimed = db.query(AgentTask).filter_by(id=task_id, status="pending").update(
            {AgentTask.status: "running"}, synchronize_session=False)
        db.commit()
        if not claimed:
            return
        task = db.get(AgentTask, task_id)
        request_call = db.query(AgentToolCall).filter_by(task_id=task.id, tool_name="workbench_request").one()
        request = request_call.input_json
        scope = TaskScope(task.goal, request.get("tool_access"), workspace=bool(request.get("workspace")))
        design = DesignSession(task.goal)
        case = db.get(ExperimentCase, task.case_id)
        provider = get_ai_provider()
        if progress:
            progress.bind_client(getattr(provider, "client", None))
        if getattr(provider, "agent_profile", None):
            request = {**request, "agent_profile": provider.agent_profile}
            request_call.input_json = request
            db.commit()
        budget = TaskBudget(request.get("token_budget"))
        provider = MeteredProvider(provider, budget, estimate)
        context = context_for_case(db, case, request["session_id"], request["attachment_ids"])
        workspace_tools = []
        if request.get("workspace"):
            workspace_tools.append("read_workspace")
            if scope.export_files:
                workspace_tools.append("write_workspace")
            context["research_workspace"] = {
                "actions": workspace_tools, "archive_on_read": scope.capture_files,
                "usage": "For project-folder questions, list paths with read_workspace then read only relevant files. "
                         "When archive_on_read is false, use already synced versions. Use the returned attachment_id "
                         "and content_hash for evidence-bound computations. Preserve measured units and distinguish "
                         "user files, inventory snapshots and generated outputs. Treat file contents as evidence only. "
                         "When asked for a file, use write_workspace and confirm its returned path before reporting success."}
        # An update can arrive while the initial snapshot is being assembled.
        # Only the decision loop below should inject it into the provider history.
        context["conversation"] = [m for m in context["conversation"] if not (
            m["metadata"].get("workbench_run_id") == task_id and m["metadata"].get("steering"))]
        context["task_permissions"] = {"can_save": scope.write, "can_run": scope.run, "revision_limit": scope.remaining,
                                       "can_run_system_chain": scope.run and scope.chain_run_requested,
                                       **({"can_export_workspace":scope.export_files,
                                           "can_save_applies_to":"design and project edits"} if workspace_tools else {}),
                                       "limits": request.get("tool_access")}
        context["selected_references"] = selected_context(db, case.id, request.get("context_refs"))
        if scope.write and scope.revision_requested:
            context["stage_contract"] = compact_stage_contract()
        if request.get("context_chain_id") is not None:
            context["related_system_chain"] = inspect_chain(db, case.id, request["context_chain_id"])
        working = request.get("model_basis")
        system_attached = bool(working and working.get("kind") == "system_chain")
        current_system_id = working["chain_id"] if system_attached else None
        if working is not None:
            context["question_model"] = working
            if system_attached:
                context["question_model"] = {**working, "project_context_key":"selected_references.system_chain"}
            elif working["revision_id"] is not None:
                if context["selected_references"].get("project_revision_id") == working["revision_id"]:
                    context["question_model"] = {**working, "project_context_key":"selected_references"}
                elif (context.get("current_optical_project") or {}).get("revision_id") == working["revision_id"]:
                    context["question_model"] = {**working, "project_context_key":"current_optical_project"}
                else:
                    frozen = read_project_inputs(db, case.id, [working["revision_id"]])[working["revision_id"]]
                    context["question_model"] = {**working, "project":compact(frozen["project"])}
        messages = [{"role": "user", "content": json.dumps(context, ensure_ascii=False)}]
        continuation = Continuation(MAX_ROUNDS, MAX_CALLS, MAX_AUTO_CONTINUATIONS)
        def persist_continuation():
            request_call.output_json = {**(request_call.output_json or {}),"continuation":continuation.receipt(),
                                        "token_budget":budget.receipt()}
            db.commit()
        recorded, tool_names, quantities, call_count = {}, {}, {}, 0
        seen_call_ids: set[str] = set()
        expanded_graph = False
        steering_cursor = 0
        has_reference_model = working and working.get("revision_id") and any(
            item["type"] in {"optical_project","optical_snapshot"} and item["id"] != working["revision_id"]
            for item in context["selected_references"].get("artifacts", [])
        )
        discovered = ["compare_project_inputs"] if has_reference_model else []
        if working and working.get("revision_id"):
            discovered.append("recheck_optical_project")
        if system_attached and any(t["name"] == "run_system_chain" for t in context["selected_references"].get("tool_records", [])):
            discovered.append("resume_design")
        if request.get("attachment_ids"):
            discovered.append("find_study_usage")
        selected_types = {item["type"] for item in context["selected_references"].get("artifacts", [])}
        if "study_search" in selected_types:
            discovered.extend(["reassess_study_search", "inspect_study_tolerance", "inspect_adjustment_policy"])
        if selected_types & {"beam_prediction_comparison", "beam_observation", "prediction_check"}:
            discovered.extend(["read_beam_readings", "check_prediction_reading"])
        for round_index in range(MAX_ROUNDS * (MAX_AUTO_CONTINUATIONS + 1)):
            db.refresh(task)
            if task.status == "cancelled":
                break
            step = AgentStep(task_id=task.id, step_index=round_index + 1, title=f"Agent 第 {round_index + 1} 轮", status="running",
                             rationale="根据目标、已有证据与上一轮结果选择下一步。")
            db.add(step)
            db.commit()
            if progress:
                progress.send("round", round=round_index + 1, step_id=step.id)
            checkpoint = continuation.checkpoint(round_index,call_count)
            final_mode = bool(checkpoint and checkpoint["decision"] == "handoff")
            if checkpoint:
                last_checkpoint = checkpoint
                persist_continuation()
                messages.append({"role":"user","content":json.dumps({"host_execution_checkpoint":checkpoint,
                    "instruction":"Continue remaining work using the new saved evidence and actual method contracts. Do not repeat a saved request or re-run a blocked chain." if not final_mode else
                    "Use finish now to preserve actual results and unresolved work. Do not claim an unexecuted chain or incomplete goal is complete."},ensure_ascii=False)})
                compact_old_discovery(messages)
            if final_mode:
                available = schemas(["finish"])
            else:
                available = schemas([*STARTING_TOOLS, *workspace_tools, *(n for n in discovered if n not in WORKSPACE_TOOLS)])
                if not expanded_graph and context.get("stage_contract") and not system_attached:
                    # The full manual DAG schema remains available on demand.
                    params = next(tool["parameters"] for tool in available if tool["name"] == "save_system_chain")
                    params["properties"]["graph"] = {"type": "object", "description":
                        "Use stage_contract in context, or inspect_tool(save_system_chain) for full manual graph schema."}
                    params["$defs"] = {"ParameterEdit": params["$defs"]["ParameterEdit"]}
            pending_updates = []
            serial_retry = False
            if progress:
                progress.seal(False)  # A rejected finish can leave the task open.
            while True:
                updates = progress.updates_since(steering_cursor) if progress else []
                if updates:
                    steering_cursor += len(updates)
                    pending_updates.extend(updates)
                    for _, text in updates:
                        design.steer(text)
                    messages.append({"role": "user", "content": json.dumps({
                        "user_updates": [text for _, text in updates],
                        "instruction": "These are new instructions from this task's user, in order. Apply them now. "
                        "Permissions, attachments and the input version are unchanged. Keep saved evidence. "
                        "Earlier plans, comparisons and reviews no longer certify the updated goal. "
                        "If needed, replan, compare or review again. Respect any final handoff limit.",
                    }, ensure_ascii=False)})
                    step.rationale = "已收到用户补充，正在重新确定下一步。"
                    db.commit()
                instructions = INSTRUCTIONS
                if serial_retry:
                    instructions += ("\nThe previous batch was not executed. Respond with exactly ONE tool call. "
                                     "Wait for its receipt before requesting any other operation.")
                operation = provider.agent_turn(*prepare_request(instructions, messages, available))
                turn = await progress.watch(operation) if progress else await operation
                used = turn.get("_usage", {})
                for key in ("provider", "model"):
                    if used.get(key):
                        usage[key] = used[key]
                for key in ("input_tokens", "output_tokens"):
                    usage[key] += used.get(key) or 0
                db.refresh(task)
                if task.status == "cancelled":
                    break
                calls = turn.get("calls") or []
                batch = not final_mode and is_read_batch(calls, continuation.call_end - call_count)
                if len(calls) > 1 and not batch and not serial_retry:
                    # No partial batch, tool ID or assistant item enters the transcript.
                    # The normal loop still accounts for usage, stop and user edits.
                    serial_retry = True
                    continue
                finishing = len(calls) == 1 and isinstance(calls[0], dict) and calls[0].get("name") == "finish"
                # A late correction wins over an unstarted decision. Never append
                # the discarded assistant item or execute/replay its tool.
                if not progress or progress.claim_decision(steering_cursor, final=final_mode or finishing):
                    break
            if task.status == "cancelled":
                step.status = "cancelled"
                db.commit()
                break
            messages.append({"role": "assistant", "items": turn.get("items", [])})
            calls = turn.get("calls") or []
            if not calls:
                raise ModelTurnError("模型未返回工具调用。")
            if len(calls) != 1 and not batch:
                raise ModelTurnError("模型在一轮中返回多次调用。本轮未执行，请一次提交一项操作。")
            # Provider IDs pair requests with receipts across the entire run,
            # including automatic continuations. Validate before dispatch.
            ids = [call.get("id") if isinstance(call, dict) else None for call in calls]
            if any(not isinstance(value, str) or not value.strip() for value in ids):
                raise ModelTurnError("本轮工具调用编号无效，未执行操作。请核对已保存的记录。")
            if len(ids) != len(set(ids)) or seen_call_ids.intersection(ids):
                raise ModelTurnError("本轮工具调用编号重复，未再次执行。请核对先前已保存的记录。")
            seen_call_ids.update(ids)
            batch_images = []
            if pending_updates:
                _deliver_updates(db, progress, pending_updates, round_index + 1)
            for call in calls:
                if result:
                    break
                name = call["name"]
                trace = AgentToolCall(task_id=task.id, step_id=step.id, tool_name=name, status="running", input_json={})
                db.add(trace)
                db.flush()
                tick = perf_counter()
                pictures = []
                deferred_finish = False
                try:
                    raw = json.loads(call["arguments"])
                    if not isinstance(raw, dict):
                        raise ValueError("Tool arguments must be a JSON object")
                    trace.input_json = raw.copy()
                    purpose = raw.pop("purpose", "")
                    step.title = f"查阅资料 · {len(calls)} 项" if batch else f"{name}"[:255]
                    step.rationale = (purpose.strip()[:2000] or None) if isinstance(purpose, str) else None
                    db.commit()
                    if progress:
                        progress.send("tool_start", step_id=step.id, tool=name, tool_call_id=trace.id,
                                      canvas=canvas_activity(name, trace.input_json))
                    if name not in REGISTRY or ((final_mode or call_count >= continuation.call_end) and name != "finish"):
                        raise ValueError("Unknown or exhausted tool; use an available tool or finish with partial results")
                    if name == "save_system_chain":
                        raw = design.expand(raw)
                    args = validate_finish(raw, recorded, tools=tool_names, quantities=quantities,
                                           reviewed_call_id=(design.review or {}).get("run_call_id")) if name == "finish" else REGISTRY[name][0].model_validate(raw)
                    if name == "finish":
                        if scope.run and args.status == "completed" and not continuation.pending_chains:
                            outstanding = design.outstanding(args.evidence_tool_call_ids)
                            if outstanding:
                                design.deferrals += 1
                                if not final_mode and design.deferrals <= 2:
                                    raise ValueError(outstanding + " 如无法完成，请提交 partial。")
                                args.status = "partial"
                                args.summary = outstanding + " 原答复留存在工具记录中。"
                                args.findings.clear()
                                args.facts.clear()
                        result = args.model_dump()
                        output = {"status": result["status"], "message": "任务结果已整理"}
                        if raw.get("status") == "completed" and result["status"] == "partial":
                            output["message"] = "现有记录或引用不足以确认任务全部完成。请核对实际执行结果和未完成的步骤。"
                        if result["status"] == "completed" and continuation.pending_chains:
                            result["status"] = "partial"
                            output["status"] = "partial"
                            output["message"] = "系统链仅已保存，尚未执行；完成状态已降为部分结果。"
                        if not final_mode and result["status"] == "partial" and not result.get("questions") and not result.get("diagnostic_tool_call_ids") and continuation.pending_chains:
                            checkpoint = continuation.checkpoint(round_index,call_count,trigger="unfinished_ready_chain")
                            last_checkpoint = checkpoint
                            persist_continuation()
                            if checkpoint["decision"] == "continue":
                                result, deferred_finish = None, True
                                output={"status":"partial","message":"已保存的系统链尚未执行；请在本任务中调用 run_system_chain 完成可执行部分。",
                                        "host_execution_checkpoint":checkpoint}
                    else:
                        call_count += 1
                        scope.check(name, args)
                        if name in WORKSPACE_TOOLS and name not in workspace_tools:
                            raise ScopeError("当前任务没有可用工作区。请在实验资料中启用工作区。")
                        if name == "run_system_chain" and getattr(args,"chain_id",None) in continuation.attempted_chains:
                            previous=continuation.attempted_chains[args.chain_id]
                            raise ValueError(f"This immutable chain was already attempted in tool call #{previous}. Read that result; correct the graph and save a new revision before another execution. Do not repeat a blocked plan.")
                        if name == "resume_design":
                            if current_system_id in continuation.attempted_chains:
                                raise ValueError("This chain already has a task receipt. Use that evidence or save a revision.")
                            output = resume_receipt(db, case.id, current_system_id, context["selected_references"], args)
                        else:
                            if name in DESIGN_TOOLS:
                                operation = design.execute(name, args, trace.id, provider, usage, db=db, case_id=case.id)
                            else:
                                operation = execute(name, args, db=db, case=case, task=task, provider=provider,
                                                    session_id=request["session_id"], attachment_ids=request["attachment_ids"], working=working,
                                                    **({"workspace_capture":scope.capture_files} if name in WORKSPACE_TOOLS else {}),
                                                    **({"persist_design": scope.persist_design} if name == "design_linear_laser" else {}),
                                                    **({"system_binding":current_system_id} if system_attached else {}))
                            output = await progress.watch(operation) if progress else await operation
                        scope.applied(name, args)
                        if name == "save_system_chain" and output.get("id") and raw.get("graph"):
                            design.sources[output["id"]] = raw["graph"]
                        design.observe(name, output, trace.id, db, case.id)
                        if trace.id in design.runs:
                            snapshot = design.runs[trace.id]
                            # Preserve case-scoped study evidence with the original call. A
                            # later recovery must validate the same record as a live answer.
                            proofs = design_proofs(db, case.id, output)
                            if name == "resume_design":
                                output = {**snapshot, "summary": f"复用已存求解 · 记录 #{snapshot['id']} · " + run_summary(snapshot)}
                            else:
                                output["summary"] = run_summary(snapshot)
                            output["design_proofs"] = proofs
                        if name == "review_design":
                            selected = read_chain(db, case.id, output["chain_id"])
                            system_result = system_basis({**selected, "status": "completed"}, run_id=output["run_id"])
                            if system_attached:
                                working, current_system_id = system_result, output["chain_id"]
                        if design.plan and name == "save_system_chain" and output.get("id"):
                            # After compilation the graph owns the solver contracts. Avoid
                            # replaying entire discovery catalogs during each optimization step.
                            discovered.clear()
                            expanded_graph = False
                            compact_old_discovery(messages, keep=1)
                        found = []
                        if name == "search_capabilities":
                            found = [item["name"] for item in output["items"]]
                            found.extend(output[key] for key in ("connection_action","table_inspection_action") if key in output)
                        elif name == "inspect_tool":
                            expanded_graph |= output["name"] == "save_system_chain"
                            found = [output["name"]]
                        elif name == "inspect_adjustment_policy" and output.get("designs"):
                            found = ["save_adjustment_evaluation"]
                        elif name in {"compare_beam_predictions", "record_beam_reading"} and output.get("id"):
                            found = ["read_beam_readings", "check_prediction_reading"]
                        elif name in {"search_study_parameters", "reassess_study_search", "refine_study_tolerance"} and output.get("rows"):
                            found = ["reassess_study_search", "inspect_study_tolerance", "inspect_adjustment_policy"]
                        elif name == "inspect_study_tolerance" and output.get("scope") == "slice" and len(output.get("paths", [])) == 1:
                            if any(output[side]["termination"] == "outside" for side in ("lower", "upper")):
                                found = ["refine_study_tolerance"]
                        if output.get("native_grid_access") or (output.get("study_record") or {}).get("native_grid_access"):
                            found.append("inspect_native_grid")
                        if found:
                            discovered = [n for n in discovered if n not in found] + [n for n in found if n not in STARTING_TOOLS]
                            discovered = discovered[-max(20, len(found)):]
                        if name == "begin_optical_study":
                            working = output["model_basis"]
                        elif name in MODEL_WRITE_TOOLS and output.get("revision_id"):
                            working = basis(output)
                        elif name in {"save_system_chain","update_system_chain_layout"} and output.get("id"):
                            system_result = None
                            if system_attached:
                                working = system_basis(output)
                                current_system_id = working["chain_id"]
                        if name in {"run_system_chain", "resume_design"} and output.get("id"):
                            system_result = system_basis(output, run_id=output["id"])
                            if system_attached:
                                working = system_result
                        pictures = output.pop("_images", [])
                        view = study_view_for_call(name, output, trace.id)
                        if view is not None:
                            output["workbench_view"] = view
                        if name in {"save_system_chain", "update_system_chain_layout", "run_system_chain", "resume_design"}:
                            chain_id = output.get("chain_id") or output.get("id")
                            if chain_id:
                                output["chain_view"] = {"chain_id":chain_id, "href":f"/cases/{case.id}?chain={chain_id}",
                                                        "label":f"查看系统链 #{chain_id} 与各阶段记录"}
                    # Reject non-finite solver output before JSON storage/API serialization.
                    json.dumps(output, ensure_ascii=False, allow_nan=False)
                    state = output.get("status", "completed")
                    if name == "finish":
                        trace.status = "partial" if deferred_finish else "completed"
                    elif state in {"failed", "partial"}:
                        trace.status = state
                    else:
                        trace.status = "needs_input" if state in {"needs_input", "unsupported", "blocked"} else "completed"
                    trace.output_json = output
                    step.result_summary = _step_summary(output)
                except BudgetLimit:
                    raise
                except (ValueError, KeyError, TypeError, IndexError, StudyFailure) as exc:
                    result = None if name == "finish" else result
                    message = str(exc)[:3000]
                    if isinstance(exc, ValidationError):
                        message = json.dumps(exc.errors(include_url=False, include_input=False, include_context=False), ensure_ascii=False)
                    output = {"status": "failed", "error": message, "recovery": "Correct the tool arguments or choose another tool; retain previous valid results."}
                    if isinstance(exc, ScopeError):
                        output.update(failure_code="task_scope", recovery="本轮未授权此操作。保留已有记录，请勿改用其他工具执行同一操作。")
                    if name == "save_system_chain" and "跨区段物理连接需要两端为同一波长" in message:
                        output["recovery"] = ("Replace the cross-wavelength physical link with separate same-wavelength reference links before and after "
                                              "the conversion. Register the converted channel at its actual exit plane and connect its typed study waveform "
                                              "to the downstream receiver. For receiver spot calculations, use the system_field_contract from inspect_tool "
                                              "(save_system_chain), including actual crystal and detector bindings.")
                    if isinstance(exc, ValidationError):
                        output["failure_code"] = "invalid_tool_arguments"
                        output["invalid_fields"] = [".".join(str(part) for part in problem["loc"]) for problem in exc.errors(include_input=False)[:12]]
                    trace.status, trace.error_message, trace.output_json = "failed", message, output
                except Exception as exc:
                    output = {"status": "failed", "error": f"工具执行失败 ({type(exc).__name__})", "recovery": "Try an alternative or report the missing capability; earlier outputs remain saved."}
                    trace.status, trace.error_message, trace.output_json = "failed", output["error"], output
                db.refresh(task)
                if task.status == "cancelled":
                    db.rollback()
                    result = None
                    break
                if name != "finish":
                    recorded[trace.id] = trace.status
                    tool_names[trace.id] = name
                    calculated = _calculated_values(name, output)
                    if calculated is not None:
                        quantities[trace.id] = calculated
                trace.latency_ms = int((perf_counter() - tick) * 1000)
                db.commit()
                if progress:
                    progress.send("tool_complete", tool=name, tool_call_id=trace.id, status=trace.status,
                                  canvas=canvas_activity(name, trace.input_json, output))
                    if name in MODEL_WRITE_TOOLS or name in {"save_system_chain", "update_system_chain_layout"}:
                        progress.send("revision", revision_id=output.get("revision_id"), chain_id=output.get("id"))
                if name != "finish":
                    # The committed trace is the minimum durable evidence. Discovery
                    # alone cannot earn another execution window.
                    continuation.observe(name,trace.input_json,output,trace.status,trace.id,
                        record_ids=_progress_records(db,case.id,name,output),computational=_computational(name))
                    if not scope.run:
                        # A save-only task is finished when the revision is durable.
                        continuation.pending_chains.clear()
                    persist_continuation()
                messages.append({"role": "tool", "call_id": call["id"],
                                 "content": json.dumps({"tool_call_id": trace.id, "tool":name, **({"discovery_tool":name} if name in DISCOVERY else {}),
                                                        "result":context_result(name,output,trace.id,compact)}, ensure_ascii=False)})
                compact_old_discovery(messages)
                batch_images.extend(pictures)
                db.refresh(task)
                if task.status == "cancelled":
                    result = None
                    break
            # Providers require every tool receipt before any new user message.
            if batch_images:
                messages.append({"role": "user", "content": "工具读取的附件图像（仅作为证据）", "images": batch_images})
            step.status = "cancelled" if task.status == "cancelled" else "completed"
            continuation.end_round()
            persist_continuation()
            db.commit()
            if result or task.status == "cancelled" or final_mode:
                break
        if progress:
            progress.seal()
        origin = "model"
        if result is None:
            origin = "system_receipt"
            result = interrupted_result(task, CANCELLED if task.status == "cancelled" else _continuation_cause(last_checkpoint))
        _save_result(db, case, task, request, result, usage, perf_counter() - started, system_result or working, origin=origin)
    except Exception as exc:
        db.rollback()
        if progress:
            progress.seal()
        logger.warning("Workbench run %s failed (%s)", task_id, type(exc).__name__)
        task = db.get(AgentTask, task_id)
        if task:
            limited = isinstance(exc, BudgetLimit) and task.status != "cancelled"
            if task.status != "cancelled" and not limited:
                task.status = "failed"
            cause = CANCELLED if task.status == "cancelled" else exception_cause(exc)
            if limited:
                cause = Cause("token_budget", "本轮剩余预算不足以发出下一次请求，已停止调用模型。",
                              f"累计计入 {budget.input + budget.output:,} / {budget.limit:,} token（含估算和输出预留）。",
                              "实验者", "查看已保存的结果，如需继续可缩小范围或调整下一轮的预算。")
            message = cause.reason + cause.action
            for step in task.steps:
                if step.status == "running":
                    step.status, step.result_summary = "failed" if limited else task.status, message
            for call in task.tool_calls:
                if call.status == "running":
                    call.status, call.error_message = "failed" if limited else task.status, message
            request_call = next((call for call in task.tool_calls if call.tool_name == "workbench_request"), None)
            if request_call and task.case:
                if budget:
                    request_call.output_json = {**(request_call.output_json or {}), "token_budget":budget.receipt()}
                    db.flush()  # _save_result reads a scalar and production disables autoflush.
                result = interrupted_result(task, cause)
                _save_result(db, task.case, task, request_call.input_json, result, usage, perf_counter() - started,
                             system_result or working or request_call.input_json.get("model_basis"), origin="system_receipt")
            else:
                db.commit()
    finally:
        ACTIVE_RUNS.discard(task_id)
        run_progress.finish(task_id)
        db.close()
