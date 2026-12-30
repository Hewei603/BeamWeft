"""Versioned, model-independent access to the workbench's installed operations.

External callers use the same validation, solvers, locks and artifacts as Weft
Agent. There is no model provider, simulated conversation or second database.
"""
import asyncio
from collections import defaultdict
from hashlib import sha256
import json
from threading import Lock
from time import monotonic
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func

from ..models import AgentTask, AgentToolCall, GeneratedContent
from ..run_ownership import RunLease, reconcile
from ..agent import tools
from ..agent.canvas_activity import canvas_activity
from ..workbench.chain_graph import CHAIN, read_chain
from ..workbench.projects import ProjectRevisionConflict, current_project_input
from ..workbench.study_inputs import SaveVariant, save_variant

# Keep model-only instructions, user quotes, unlocks, and global mutations private.
# A new extension enters here through the scientific study contract only.
READ = frozenset("""
read_optical_project read_system_chain read_project_outputs read_artifact
read_attachment inspect_measurement_table list_inventory read_inventory_item
read_component_library find_replacement_candidates match_components
compare_project_inputs inspect_native_grid find_study_usage inspect_study_tolerance
inspect_adjustment_policy read_beam_studies read_beam_readings read_power_measurements
inspect_tool read_workspace
""".split())
COMPUTE = frozenset("""
scan_optical_system scan_optical_system_2d run_system_chain run_connected_study
recheck_optical_project replay_study search_study_parameters reassess_study_search
refine_study_tolerance study_measured_beam analyze_mode_overlap
compare_measured_power compare_beam_predictions compare_beam_reading
check_prediction_reading analyze_path_power preview_component_replacement
""".split()) | tools.STUDIES.keys()
WRITE = frozenset("""
save_optical_project save_optical_variant save_system_chain update_system_chain_layout
begin_optical_study save_adjustment_evaluation write_workspace
""".split())
ACCESS = {name: access for access, names in (("read", READ), ("compute", COMPUTE), ("write", WRITE))
          for name in names}
TRIAL = READ | COMPUTE | {"save_optical_variant", "begin_optical_study"}
HELP = {
    "save_optical_variant": "Evaluate and save a named trial without replacing the main optical path. "
                            "Set source_revision_id and base_revision_id to the saved revision or both null for a new study.",
    "save_optical_project": "Commit the complete main optical path. Supply base_revision_id (null only for a new project). "
                            "Use save_optical_variant for exploration. Locked parts cannot be unlocked.",
    "read_workspace": "List this project's workspace or read a relative file, archiving that version in the project.",
    "write_workspace": "Create a new file under the project's results folder. Provide content. Never overwrites.",
    "inspect_tool": "Inspect an installed tool by name, including input examples and supported system stages.",
}


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=100)
    arguments: dict
    version: str = Field(min_length=1, max_length=128)
    request_id: UUID


def _definition(name):
    if name not in ACCESS:
        raise HTTPException(404, "Unknown or private operation. Select a name from beamweft_tools.")
    if name == "save_optical_variant":
        return SaveVariant, HELP[name]
    model, description = tools.REGISTRY[name]
    return model, HELP.get(name, description)


def _title(name):
    return "保存独立光路方案" if name == "save_optical_variant" else tools.capability_title(name)


def catalogue(name="", query=""):
    from beamweft.compact import score_search_match

    scored = []
    for key in [name] if name else sorted(ACCESS):
        model, text = _definition(key)
        title = _title(key)
        score = 100.0
        if not name and query.strip():
            score = score_search_match(query, f"{key} {title} {text}", exact_name=key)
            if score <= 0.0:
                continue
        entry = {"name": key, "access": ACCESS[key], "title": title, "description": text if name else text[:160]}
        entry["preferred_tool"] = "beamweft_try" if key in TRIAL else "beamweft_call"
        if name:
            schema = model.model_json_schema()
            if name == "save_optical_project":
                schema["properties"].pop("unlock_quote", None)
            if name == "write_workspace":
                schema["properties"].pop("evidence_tool_call_ids", None)
                schema["properties"]["content"] = {"type": "string", "minLength": 1, "maxLength": 48000}
                schema["required"] = ["path", "content"]
            entry["schema"] = schema
        scored.append((score, key, entry))
    if not name and query.strip():
        scored.sort(key=lambda item: (-item[0], item[1]))
    return {"tools": [entry for _, _, entry in scored]}


def heads(db, case_id):
    rows = db.query(GeneratedContent.content_type, func.max(GeneratedContent.id)).filter(
        GeneratedContent.case_id == case_id, GeneratedContent.content_type.in_(("optical_project", CHAIN))
    ).group_by(GeneratedContent.content_type).all()
    ids = dict(rows)
    return {"revision_id": ids.get("optical_project"), "chain_id": ids.get(CHAIN)}


def version(workspace_id, case, basis):
    raw = [workspace_id, case.id, str(case.created_at), basis["revision_id"], basis["chain_id"]]
    return sha256(json.dumps(raw).encode()).hexdigest()[:32]


def operations(db, case_id):
    owners = reconcile(db, case_id, "mcp")
    history = db.query(AgentTask.id, AgentTask.status, AgentTask.created_at, AgentToolCall.output_json,
                    AgentToolCall.error_message).join(AgentToolCall, AgentToolCall.task_id == AgentTask.id).filter(
        AgentTask.case_id == case_id, AgentTask.mode == "mcp", AgentToolCall.tool_name == "mcp_request"
    )
    # Don't lose the stop button when a long simulation outlives a page of short operations.
    active = [rid for rid, owner in owners.items() if owner == "live"]
    running = history.filter(AgentTask.id.in_(active)).order_by(AgentTask.id.desc()).all() if active else []
    past = history.filter(AgentTask.id.notin_(active)).order_by(
        func.coalesce(AgentTask.updated_at, AgentTask.created_at).desc(), AgentTask.id.desc()).limit(20)
    return [{**(receipt or {}), "operation_id": rid, "status": status, "created_at": date.isoformat() if date else None,
             **({"stopping": True} if status == "cancelled" and rid in active else {}),
             **({"error": error} if error else {})} for rid, status, date, receipt, error in [*running, *past]]


def state(db, workspace_id, case):
    basis = heads(db, case.id)
    # Always return a consistent pair of immutable heads, even during a manual save.
    project = current_project_input(db, case.id) if basis["revision_id"] else None
    if project and project["revision_id"] != basis["revision_id"]:
        raise ProjectRevisionConflict()
    return {"case_id": case.id, "title": case.title, **basis, "version": version(workspace_id, case, basis),
            "project": project and project["project"],
            "chain": read_chain(db, case.id, basis["chain_id"]) if basis["chain_id"] else None,
            "operations": operations(db, case.id), "scope": "saved_versions_only"}


# The local service has one process per library/document. Subscribers are just
# invalidations. After a reconnect the database supplies the full recent history.
_listeners = defaultdict(set)


def notify(case_id):
    for event in _listeners.get(case_id, ()):
        event.set()


async def changes(case_id, load):
    event = asyncio.Event()
    _listeners[case_id].add(event)
    try:
        while True:
            event.clear()
            payload = await asyncio.to_thread(load)
            yield "data: " + json.dumps(payload, ensure_ascii=False, default=str) + "\n\n"
            while not event.is_set():
                try:
                    await asyncio.wait_for(event.wait(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": heartbeat\n\n"
    finally:
        _listeners[case_id].discard(event)
        if not _listeners[case_id]:
            del _listeners[case_id]


def _receipt(name, result):
    record = {}
    for key in ("revision_id", "artifact_id", "chain_id", "project_revision_id"):
        if type(result.get(key)) is int:
            record[key] = result[key]
    if name in {"save_system_chain", "update_system_chain_layout"}:
        record["chain_id"] = result["id"]
        record["parent_id"] = result.get("parent_id")
    if name == "run_system_chain":
        record["chain_run_id"] = result["id"]
    if result.get("study_record"):
        record["study_id"] = result["study_record"]["id"]
    if name == "begin_optical_study" and result.get("model_basis", {}).get("revision_id"):
        record["revision_id"] = result["model_basis"]["revision_id"]
    if result.get("workspace_file"):
        record.update({k: result["workspace_file"][k] for k in ("path", "attachment_id")})
    if result.get("status"):
        record["outcome"] = str(result["status"])[:48]
    return record


def _validate(command):
    model, _ = _definition(command.name)
    try:
        args = model.model_validate(command.arguments)
    except ValidationError as exc:
        raise HTTPException(422, exc.errors(include_url=False, include_input=False, include_context=False)[:12]) from exc
    if command.name == "inspect_tool" and (args.name not in ACCESS or args.name not in tools.REGISTRY):
        raise HTTPException(404, "Use beamweft_tools(name=...) for this operation.")
    if getattr(args, "unlock_quote", ""):
        raise HTTPException(403, "Unlock hardware in the workbench before editing it.")
    if command.name == "write_workspace" and (args.evidence_tool_call_ids or not args.content):
        raise HTTPException(422, "Supply the report content. Tool references are scoped to a single operation.")
    return args


def require_version(db, workspace_id, case, expected):
    basis = heads(db, case.id)
    if version(workspace_id, case, basis) != expected:
        raise ProjectRevisionConflict("工程版本已变化。请重新读取这个工作区的工程并比较差异。")
    return basis


# Serialize admission only. Long-running solvers never hold this lock.
_admission = Lock()


def _admit(db, workspace_id, case, command, lease):
    request_id = str(command.request_id)
    fingerprint = sha256(json.dumps(command.model_dump(mode="json"), sort_keys=True, allow_nan=False).encode()).hexdigest()
    with _admission:
        previous = db.query(AgentToolCall).join(AgentTask).filter(
            AgentTask.case_id == case.id, AgentTask.mode == "mcp", AgentToolCall.tool_name == "mcp_request",
            AgentToolCall.input_json["request_id"].as_string() == request_id).first()
        if previous:
            if previous.input_json.get("fingerprint") != fingerprint:
                raise HTTPException(409, "request_id already belongs to another request.")
            if previous.status != "completed":
                raise HTTPException(409, f"Operation #{previous.task_id} is {previous.status}. Read the case before retrying.")
            return {"operation_id": previous.task_id, "replayed": True, "result": previous.output_json,
                    "version": previous.output_json["version"]}
        basis = require_version(db, workspace_id, case, command.version)
        name = command.name
        task = AgentTask(case_id=case.id, mode="mcp", goal=name, status="running")
        db.add(task)
        db.flush()
        call = AgentToolCall(task_id=task.id, tool_name="mcp_request", status="running",
                             input_json={"execution_owner": lease.stamp, "request_id": request_id,
                                         "fingerprint": fingerprint, "version": command.version, **basis},
                             output_json={"name": name, "title": _title(name),
                                          "canvas": canvas_activity(name, command.arguments)})
        db.add(call)
        db.commit()
        return task, call, basis


async def _invoke(db, case, task, name, args, basis):
    if name == "save_optical_variant":
        return save_variant(db, case.id, args)
    if name == "save_optical_project" and args.base_revision_id != basis["revision_id"]:
        raise ProjectRevisionConflict()
    if name in {"save_system_chain", "update_system_chain_layout"}:
        parent = args.parent_id if name == "save_system_chain" else args.chain_id
        if parent != basis["chain_id"]:
            raise ProjectRevisionConflict("Use the current chain as parent. Read the case before editing.")
    result = await tools.execute(name, args, db=db, case=case, task=task, provider=None,
                               session_id=None, attachment_ids=[], workspace_capture=True, require_current_chain=True,
                               working={"kind": "saved", "revision_id": basis["revision_id"]},
                               system_binding=basis["chain_id"] if name == "read_system_chain" else None)
    if name == "inspect_tool" and args.name in HELP:
        result.update(description=HELP[args.name], parameters=catalogue(name=args.name)["tools"][0]["schema"])
    return result


async def execute(db, workspace_id, case, command):
    args = _validate(command)
    name = command.name
    if name in READ:
        basis = require_version(db, workspace_id, case, command.version)
        result = await _invoke(db, case, AgentTask(case_id=case.id, mode="mcp"), name, args, basis)
        return {"result": result, "version": command.version}
    lease = RunLease(db.get_bind())
    try:
        admitted = _admit(db, workspace_id, case, command, lease)
        if isinstance(admitted, dict):
            return admitted
        task, call, basis = admitted
        case_id, task_id, call_id = case.id, task.id, call.id
        notify(case_id)
        started = monotonic()
        try:
            result = await _invoke(db, case, task, name, args, basis)
            summary = _receipt(name, result)
            # Do not acknowledge a concurrent edit as if the caller had seen it.
            if name == "save_optical_project":
                basis["revision_id"] = result["revision_id"]
            if name in {"save_system_chain", "update_system_chain_layout"}:
                basis["chain_id"] = result["id"]
            token = version(workspace_id, case, basis)
            db.refresh(task)
            if task.status != "cancelled":
                task.status = "completed"
            call.status = task.status
            call.output_json = {**call.output_json, **summary, "version": token,
                                "canvas": canvas_activity(name, command.arguments, result)}
            call.latency_ms = round((monotonic() - started) * 1000)
            db.commit()
            return {"operation_id": task_id, "version": token, "result": result, "status": task.status}
        except (Exception, asyncio.CancelledError) as exc:
            db.rollback()
            task = db.get(AgentTask, task_id)
            call = db.get(AgentToolCall, call_id)
            if task and call:
                if task.status != "cancelled":
                    task.status = "failed"
                call.status = task.status
                call.output_json = {**call.output_json, "canvas": canvas_activity(name, command.arguments)}
                call.error_message = str(exc)[:400] if isinstance(exc, ValueError) else "操作已中断，请核对已保存的记录。"
                db.commit()
            raise
        finally:
            notify(case_id)
    finally:
        lease.close(remove=True)
