"""Per-project runs, conversation, progress events, steering and external activity."""
import asyncio
import json
from contextlib import nullcontext
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from ..auth.acl import assert_case_edit, assert_case_view
from ..auth.security import Principal, get_current_principal
from ..database import get_db
from ..run_ownership import RunLease, reconcile
from ..models import AgentChatMessage, AgentChatSession, AgentTask, AgentToolCall, Attachment
from ..workbench import chain_graph
from ..agent.chain_agent import system_basis
from ..workbench.study_inputs import WorkingDraft, basis, capture_snapshot
from ..agent import service, run_progress
from ..mcp import external
from ..agent.task_scope import TaskAccess
from ..agent.context import ContextRefs, InputRefs, validate_context_refs, workspace_view
from ..agent.tools import DIRECTORY, capability_title
from ..agent.editable_results import canvas_models, editable_results, last_model_run
from ..workbench.study_links import cited_study_views
from ..workbench.projects import current_project_input, read_project_inputs
from .cases import draft_scope, get_case_or_404
from .research_workspace import local_workspace_request
from ..workbench.research_workspace import workspace_enabled
from .scientific_json import scientific_json
from .workbench import _start_lock

router = APIRouter()


class RunRequest(BaseModel):
    token_budget: int | None = Field(None, strict=True, ge=10000, le=1000000)
    message: str = Field(min_length=1, max_length=24000)
    tool_access: TaskAccess | Annotated[str, Field(max_length=64)] | None = None
    attachment_ids: list[int] = Field(default_factory=list, max_length=8)
    context_refs: InputRefs = Field(default_factory=InputRefs)
    working_draft: WorkingDraft | None = None
    context_chain_id: int | None = Field(default=None, gt=0)
    viewed_empty_project: bool = False


def recover(db, case_id, task_id=None):
    return reconcile(db, case_id, "workbench", task_id)


def _steering_steps(db, case_id, task_ids):
    """Read acknowledgement boundaries in one batch, independent of chat pagination."""
    if not task_ids:
        return {}
    meta = AgentChatMessage.metadata_json
    run = meta["workbench_run_id"].as_integer()
    step = meta["step_index"].as_integer()
    rows = db.query(run, func.max(step)).select_from(AgentChatMessage).join(AgentChatSession).filter(
        AgentChatSession.case_id == case_id, AgentChatMessage.role == "user",
        meta["steering"].as_string() == "delivered", run.in_(task_ids)).group_by(run).all()
    return {task_id: index for task_id, index in rows if index}


def _step_receipts(rows):
    """A reasoning step can issue several reads. Keep each receipt after reconnect."""
    grouped = {}
    for step_id, call_id, status, name in rows:
        grouped.setdefault(step_id, []).append((call_id, status, name))
    result = {}
    for step, calls in grouped.items():
        calls.sort(key=lambda row: row[0])
        result[step] = {"tool_call_id": calls[-1][0], "tool_status": calls[-1][1]}
        if len(calls) > 1:
            result[step]["batch"] = [{"tool_call_id": i, "tool_status": state, "title": name,
                                      "label": capability_title(name)} for i, state, name in calls]
    return result


def task_json(task, include_tools=True, receipt_basis=None, ownership=None, model_outputs=None, token_budget=None,
              step_receipts=None, latest_steering_step=None):
    artifact = task.final_content
    if artifact is not None and artifact.case_id != task.case_id:
        artifact = None
    payload = artifact.content if artifact else {}
    result = payload.get("workbench")
    origin = payload.get("result_origin")
    if result and not origin:
        origin = "archived"
        if include_tools and service.recorded_finish(task, matching=result) is not None:
            origin = "recorded_model_finish"
    unresolved = ownership == "unverified" and task.status in {"pending", "running"}
    stop_pending = task.status == "cancelled" and ownership == "live"
    if stop_pending:
        result = None
    if not result and not stop_pending and include_tools and (unresolved or task.status in {"failed", "cancelled"}):
        result, origin = service.result_from_trace(task, unverified=unresolved)
    original = payload.get("model_basis") or receipt_basis
    profile = payload.get("agent_profile")
    request_refs = payload.get("request_references")
    execution_receipt = payload.get("execution_receipt")
    token_budget = payload.get("token_budget") or token_budget
    if include_tools:
        receipt = next((c for c in task.tool_calls if c.tool_name == "workbench_request"), None)
        request = (receipt.input_json or {}) if receipt else {}
        original = original or request.get("model_basis")
        profile = profile or request.get("agent_profile")
        if receipt:
            request_refs = {"attachment_ids":request.get("attachment_ids") or [], "context_refs":request.get("context_refs") or {}}
            if "tool_access" in request:
                request_refs["tool_access"] = request["tool_access"]
            execution_receipt = execution_receipt or (receipt.output_json or {}).get("continuation")
            token_budget = token_budget or (receipt.output_json or {}).get("token_budget")
    by_step = _step_receipts((c.step_id, c.id, c.status, c.tool_name) for c in task.tool_calls
                             if getattr(c, "step_id", None)) if include_tools else (step_receipts or {})
    indexes = {getattr(s, "id", None): getattr(s, "step_index", None) for s in task.steps} if include_tools else {}
    return {"id": task.id, "goal": task.goal, "status": task.status, "created_at": task.created_at.isoformat() if task.created_at else None,
            **({"latest_steering_step": latest_steering_step} if latest_steering_step else {}),
            "model_basis": original, "result_model": payload.get("result_model"),
            **(model_outputs or {}),
            **({"agent_profile": profile} if profile else {}),
            **({"request_references": request_refs} if request_refs is not None else {}),
            **({"execution_receipt":execution_receipt} if execution_receipt is not None else {}),
            **({"token_budget":token_budget} if token_budget else {}),
            "final_content_id": artifact.id if artifact else None, "active": ownership == "live",
            "stop_pending": stop_pending,
            "progress": {"completed_steps":sum(s.status == "completed" for s in task.steps),
                         "started_at":task.created_at.isoformat() if task.created_at else None,
                         "current_step_started_at":next((s.created_at.isoformat() for s in reversed(task.steps) if s.status == "running" and s.created_at), None)},
            **({"execution_owner_state":ownership} if ownership and task.status in {"pending","running"} else {}),
            "tools_loaded": include_tools,
            "result": result, "result_origin":origin,
            "steps": [{"step_index": getattr(s, "step_index", None),
                       "title": s.title, "label": capability_title(s.title), "status": s.status, "purpose": s.rationale,
                       "summary": s.result_summary, **by_step.get(getattr(s, "id", None), {})} for s in task.steps],
            "tools": [{"id": c.id, "step_index": indexes.get(getattr(c, "step_id", None)),
                       "name": c.tool_name, "label": capability_title(c.tool_name), "status": c.status, "input": c.input_json,
                       "output": c.output_json, "error": c.error_message, "latency_ms": c.latency_ms}
                      for c in sorted(task.tool_calls, key=lambda c: c.id) if c.tool_name != "workbench_request"] if include_tools else []}


def _conversation_page(db, case, limit, before_id=None):
    sid = (case.parameters or {}).get("workbench_session_id") or (case.parameters or {}).get("design_session_id")
    rows = []
    if sid:
        query = (db.query(AgentChatMessage).join(AgentChatSession)
                 .filter(AgentChatMessage.session_id == sid, AgentChatSession.case_id == case.id))
        if before_id is not None:
            query = query.filter(AgentChatMessage.id < before_id)
        query = query.order_by(AgentChatMessage.id.desc())
        rows = (query.limit(limit + 1) if limit is not None else query).all()
    has_earlier = limit is not None and len(rows) > limit
    page = list(reversed(rows[:limit]))
    replies = [(m.id, m.metadata_json["workbench_run_id"], m.metadata_json.get("result")) for m in page
               if m.role == "assistant" and isinstance((m.metadata_json or {}).get("workbench_run_id"), int)]
    outputs = editable_results(db, case.id, [task for _, task, _ in replies])
    views = cited_study_views(db, case.id, replies)
    messages = []
    for m in page:
        metadata = m.metadata_json
        run_id = (metadata or {}).get("workbench_run_id")
        if m.role == "assistant" and isinstance(run_id, int) and run_id in outputs:
            metadata = {**metadata, **outputs[run_id]}
        if m.id in views:
            metadata = {**metadata, "study_views": views[m.id]}
        messages.append({"id": m.id, "role": m.role, "content": m.content, "metadata": metadata})
    return {"messages": messages, "message_page": {
        "session_id": sid if messages else None, "next_before_id": messages[0]["id"] if has_earlier else None}}


@router.get("/{case_id}/workbench/messages")
def conversation_messages(case_id: int, request: Request, before_id: int = Query(gt=0), limit: int = Query(20, ge=1, le=100),
                          db: Session = Depends(get_db), principal: Principal = Depends(get_current_principal)):
    case = get_case_or_404(case_id, db)
    assert_case_view(db, case, principal)
    return scientific_json(request, _conversation_page(db, case, limit, before_id))


@router.get("/{case_id}/workbench")
def get_workbench(case_id: int, request: Request, include_capabilities: bool = True, include_latest_tools: bool = True, include_attachments: bool = True,
                  message_limit: int | None = Query(None, ge=1, le=100),
                  db: Session = Depends(get_db), principal: Principal = Depends(get_current_principal)):
    case = get_case_or_404(case_id, db)
    assert_case_view(db, case, principal)
    owners = recover(db, case_id)
    conversation = _conversation_page(db, case, message_limit)
    tasks = (db.query(AgentTask).options(selectinload(AgentTask.steps), selectinload(AgentTask.final_content))
             .filter_by(case_id=case_id, mode="workbench").order_by(AgentTask.id.desc()).limit(25).all())
    steering_steps = _steering_steps(db, case_id, [task.id for task in tasks])
    step_receipts = _step_receipts(db.query(AgentToolCall.step_id, AgentToolCall.id, AgentToolCall.status, AgentToolCall.tool_name)
                                   .filter(AgentToolCall.task_id.in_([task.id for task in tasks]), AgentToolCall.step_id.isnot(None)))
    latest_basis = None
    latest_budget = None
    if not include_latest_tools and tasks and not tasks[0].final_content_id:
        row = db.query(AgentToolCall.input_json["model_basis"], AgentToolCall.output_json["token_budget"]).filter_by(
            task_id=tasks[0].id, tool_name="workbench_request").first()
        if row:
            latest_basis, latest_budget = row
    workspace = workspace_view(db, case, tasks[0] if tasks else None, include_attachments)
    outputs = editable_results(db, case_id, [task.id for task in tasks])
    no_main = workspace["project_revision_id"] is None
    choices = canvas_models(db, case_id, outputs, whole_project=no_main)
    # A long sequence of read-only studies can push the latest design off the task-history page.
    older_design = last_model_run(db, case_id, tasks[-1].id) if not no_main and not outputs and len(tasks) == 25 else None
    count, newest = db.query(func.count(Attachment.id),func.max(Attachment.id)).filter(Attachment.case_id==case_id).one()
    shared = bool(getattr(request.app.state, "mcp_token", None))
    return scientific_json(request, {"draft_scope": draft_scope(case, principal), **conversation,
            "external_operations": external.operations(db, case_id) if shared else None,
            **({"canvas_run": older_design} if older_design else {}),
            **({"canvas_models": choices} if no_main else {}),
            "runs": [task_json(task, include_tools=(index == 0 and include_latest_tools),receipt_basis=latest_basis if index==0 else None,
                               token_budget=latest_budget if index==0 else None,
                               latest_steering_step=steering_steps.get(task.id),
                               ownership=owners.get(task.id), model_outputs=outputs.get(task.id), step_receipts=step_receipts)
                     for index, task in enumerate(tasks)],
            "workspace": workspace, "archive_index":{"count":count,"newest_id":newest},
            **({"capabilities": [{"name": name, "description": c["scope"], "title":c["title"]}
                                 for name,c in DIRECTORY.entries.items()]} if include_capabilities else {}),
            **({"attachments":workspace["attachments"]} if include_attachments else {})})


@router.get("/{case_id}/workbench/external/stream")
def external_stream(case_id: int, request: Request, db: Session = Depends(get_db),
                    principal: Principal = Depends(get_current_principal)):
    if not getattr(request.app.state, "mcp_token", None):
        raise HTTPException(404, "MCP unavailable")
    assert_case_view(db, get_case_or_404(case_id, db), principal)
    bind = db.get_bind()
    db.close()

    def load():
        # An idle canvas must not hold a database connection or a read transaction.
        with Session(bind) as session:
            return {"operations": external.operations(session, case_id), **external.heads(session, case_id)}

    return StreamingResponse(external.changes(case_id, load), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.post("/{case_id}/workbench/external/{task_id}/stop")
async def stop_external(case_id: int, task_id: int, db: Session = Depends(get_db),
                        principal: Principal = Depends(get_current_principal)):
    assert_case_edit(db, get_case_or_404(case_id, db), principal)
    task = db.query(AgentTask).filter_by(case_id=case_id, mode="mcp", id=task_id).one_or_none()
    if not task:
        raise HTTPException(404, "找不到这项外部操作。")
    if task.status == "running":
        db.query(AgentTask).filter_by(id=task_id, status="running").update({"status": "cancelled"})
        db.commit()
        external.notify(case_id)
    return {"operation_id": task.id, "status": task.status}


@router.get("/{case_id}/workbench/runs/{task_id}")
def get_run(case_id: int, task_id: int, request: Request, db: Session = Depends(get_db), principal: Principal = Depends(get_current_principal)):
    case = get_case_or_404(case_id, db)
    assert_case_view(db, case, principal)
    owners = recover(db, case_id, task_id)
    task = db.get(AgentTask, task_id)
    if not task or task.case_id != case_id or task.mode != "workbench":
        raise HTTPException(404, "任务不存在")
    outputs = editable_results(db, case_id, [task_id], follow_edits=True)
    return scientific_json(request, task_json(task, ownership=owners.get(task_id), model_outputs=outputs.get(task_id),
                                             latest_steering_step=_steering_steps(db, case_id, [task_id]).get(task_id)))


@router.get("/{case_id}/workbench/runs/{task_id}/stream")
async def stream_run(case_id: int, task_id: int, request: Request, db: Session = Depends(get_db),
                     principal: Principal = Depends(get_current_principal)):
    assert_case_view(db, get_case_or_404(case_id, db), principal)
    task = db.get(AgentTask, task_id)
    if task is None or task.case_id != case_id or task.mode != "workbench":
        raise HTTPException(404, "任务不存在")
    progress = run_progress.current(task_id)
    state = task.status
    async def events():
        cursor = 0
        if progress is None:
            # An archived run is terminal. Clients attached to another worker can poll.
            kind = "done" if state not in {"pending", "running"} else "poll"
            yield "data: " + json.dumps({"type": kind, "status": state}) + "\n\n"
            return
        while not await request.is_disconnected():
            items = await asyncio.to_thread(progress.after, cursor)
            for cursor, payload in items:
                yield f"id: {cursor}\ndata: " + json.dumps(payload, ensure_ascii=False) + "\n\n"
                if payload["type"] == "done":
                    return
            if not items:
                yield ": heartbeat\n\n"
    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/{case_id}/workbench/runs", status_code=202)
def start_run(case_id: int, request: RunRequest, background_tasks: BackgroundTasks, http_request: Request,
              db: Session = Depends(get_db), principal: Principal = Depends(get_current_principal)):
    case = get_case_or_404(case_id, db)
    assert_case_edit(db, case, principal)
    if not request.message.strip():
        raise HTTPException(422, "请描述目标、现有信息或回复 Agent 的问题。")
    if request.working_draft and request.tool_access is not None:
        # Attaching a working draft creates a durable snapshot before the
        # first model turn. Never spend an implicit write in a restricted run.
        mode = getattr(request.tool_access, "mode", request.tool_access)
        if mode != "execute" or isinstance(request.tool_access, TaskAccess) and (
                request.tool_access.save_limit is not None or request.tool_access.write_tools is not None):
            raise HTTPException(422, "本轮限制写入，无法自动保存输入草稿。请明确选择已有版本或从空工程开始。")
    if request.context_chain_id is not None:
        try:
            chain_graph.read_chain(db, case_id, request.context_chain_id)
        except chain_graph.ChainMissing as exc:
            raise HTTPException(404, str(exc)) from exc
    refs = request.context_refs.model_dump()
    draft_selection = bool(request.working_draft and request.context_refs.selects_objects() and refs["project_revision_id"] is None)
    if not draft_selection:
        try:
            validate_context_refs(db, case_id, ContextRefs.model_validate(refs))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    if sum((request.working_draft is not None, request.context_refs.project_revision_id is not None,
            request.context_refs.system_chain_id is not None, request.viewed_empty_project)) > 1:
        raise HTTPException(422, "请选择一个本轮输入：整机系统、屏幕草稿、单段工程版本或空工程。")
    request.attachment_ids = list(dict.fromkeys(request.attachment_ids + request.context_refs.attachment_ids))
    if len(request.attachment_ids) > 8:
        raise HTTPException(422, "每轮最多引用8个附件，请减少选择后重试。")
    attachments = db.query(Attachment).filter(Attachment.id.in_(request.attachment_ids)).all()
    if len(attachments) != len(set(request.attachment_ids)) or any(a.case_id != case_id for a in attachments):
        raise HTTPException(404, "附件不存在或不属于当前案例。")
    with _start_lock:
        owners = recover(db, case_id)
        if any(owner == "live" for owner in owners.values()):
            raise HTTPException(409, "上一轮仍在执行或结束当前调用，请等待其释放；已保存结果和待发草稿不会丢失。")
        if db.query(AgentTask).filter(AgentTask.case_id == case_id, AgentTask.id.in_(list(service.ACTIVE_RUNS))).first():
            raise HTTPException(409, "上一轮仍在结束当前调用，请稍后继续，已有结果会保留。")
        if db.query(AgentTask).filter(AgentTask.case_id == case_id, AgentTask.mode.in_(["workbench", "design"]), AgentTask.status.in_(["pending", "running"])).first():
            raise HTTPException(409, "此案例正在运行，请完成或停止当前任务后继续。")
        session = service.session_for_case(db, case, principal.user_id)
        task = AgentTask(case_id=case_id, user_id=principal.user_id, mode="workbench", goal=request.message.strip(), status="pending")
        db.add(task)
        db.flush()
        try:
            if request.context_refs.system_chain_id is not None:
                model = None
            elif request.working_draft is not None:
                model = capture_snapshot(db, case_id, request.working_draft)
                if draft_selection:
                    refs["project_revision_id"] = model["revision_id"]
                    validate_context_refs(db, case_id, ContextRefs.model_validate(refs))
            elif request.viewed_empty_project:
                model = None
            elif request.context_refs.project_revision_id is not None:
                selected_id = request.context_refs.project_revision_id
                model = read_project_inputs(db, case_id, [selected_id], summary=True)[selected_id]
            else:
                model = current_project_input(db, case_id, summary=True)
        except (ArithmeticError, ValueError) as exc:
            db.rollback()
            raise HTTPException(422, f"这份光路无法作为本轮输入。{exc}") from exc
        model_basis = (system_basis(chain_graph.read_chain(db, case_id, request.context_refs.system_chain_id))
                       if request.context_refs.system_chain_id is not None else basis(model))
        db.add(AgentChatMessage(session_id=session.id, role="user", content=task.goal,
                                metadata_json={"workbench_run_id": task.id, "model_basis":model_basis, "attachment_ids": request.attachment_ids,
                                               "context_refs": refs}))
        lease = RunLease(db.get_bind())
        db.add(AgentToolCall(task_id=task.id, tool_name="workbench_request", input_json={"session_id": session.id, "model_basis":model_basis,
                            **({"workspace":True} if local_workspace_request(http_request) and workspace_enabled(case) else {}),
                            **request.model_dump(include={"tool_access", "token_budget"}, exclude_none=True),
                            "execution_owner":lease.stamp, "context_chain_id":request.context_chain_id,
                            "attachment_ids": request.attachment_ids, "context_refs": refs,
                            "principal": {"actor": principal.actor, "role": principal.role, "user_id": principal.user_id}}, output_json={}))
        service.ACTIVE_RUNS.add(task.id)
        try:
            db.commit()
        except Exception:
            service.ACTIVE_RUNS.discard(task.id)
            lease.close(remove=True)
            raise
        run_progress.register(task.id, lease)
        background_tasks.add_task(lease.execute, service.execute_run, task.id)
        return {"task_id": task.id, "status": task.status, "model_basis":model_basis}


class SteeringRequest(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    message: str = Field(min_length=1, max_length=2000)
    client_id: str = Field(min_length=1, max_length=96, pattern=r"^[a-zA-Z0-9._:-]+$")


@router.post("/{case_id}/workbench/runs/{task_id}/steer")
def steer_run(case_id: int, task_id: int, request: SteeringRequest, db: Session = Depends(get_db),
              principal: Principal = Depends(get_current_principal)):
    assert_case_edit(db, get_case_or_404(case_id, db), principal)
    task = db.get(AgentTask, task_id)
    if not task or task.case_id != case_id or task.mode != "workbench":
        raise HTTPException(404, "任务不存在")
    original = db.query(AgentToolCall.input_json).filter_by(task_id=task_id, tool_name="workbench_request").scalar() or {}
    owner = original.get("principal") or {}
    if (task.user_id != principal.user_id or owner.get("user_id") != principal.user_id or
            (principal.user_id is None and owner.get("actor") != principal.actor)):
        raise HTTPException(403, "仅任务发起者可以补充当前任务。")
    text = request.message.strip()
    if not text or "\x00" in text:
        raise HTTPException(422, "请输入有效的补充内容。")
    session_id = original.get("session_id")
    if not db.query(AgentChatSession.id).filter_by(id=session_id, case_id=case_id).first():
        raise HTTPException(409, "任务没有可用的对话。")
    progress = run_progress.current(task_id)
    # Serialize retries and the dispatch boundary. A retry after a lost HTTP
    # response may recover its existing receipt even after the task has ended.
    with progress.steering_gate if progress else nullcontext():
        meta = AgentChatMessage.metadata_json
        existing = db.query(AgentChatMessage).filter_by(session_id=session_id, role="user").filter(
            meta["workbench_run_id"].as_integer() == task_id,
            meta["client_id"].as_string() == request.client_id,
            meta["steering"].as_string().in_(("queued", "delivered"))).first()
        if existing:
            if existing.content != text:
                raise HTTPException(409, "这条补充的编号已用于其他内容。请重新提交。")
            return {"task_id": task_id, "id": existing.id, "role": "user", "content": text,
                    "metadata": existing.metadata_json}
        if (not progress or progress.lease.stamp != original.get("execution_owner") or progress.closed
                or progress.sealed or progress.stopped.is_set()
                or db.query(AgentTask.status).filter_by(id=task_id).scalar() not in {"pending", "running"}):
            raise HTTPException(409, "当前任务已收尾、停止或不在本机执行，请保留草稿并另行发送。")
        if len(progress.steering) >= run_progress.MAX_STEERING:
            raise HTTPException(409, "本次任务的补充已达上限，请保留草稿并在下一轮发送。")
        metadata = {"workbench_run_id": task_id, "client_id": request.client_id, "steering": "queued"}
        row = AgentChatMessage(session_id=session_id, role="user", content=text, metadata_json=metadata)
        db.add(row)
        db.flush()
        message_id = row.id
        db.commit()
        progress.steering.append((message_id, text))
    progress.send("steering", message_id=message_id, status="queued")
    return {"task_id": task_id, "id": message_id, "role": "user", "content": text, "metadata": metadata}


@router.post("/{case_id}/workbench/runs/{task_id}/stop")
def stop_run(case_id: int, task_id: int, db: Session = Depends(get_db), principal: Principal = Depends(get_current_principal)):
    case = get_case_or_404(case_id, db)
    assert_case_edit(db, case, principal)
    task = db.get(AgentTask, task_id)
    if not task or task.case_id != case_id or task.mode != "workbench":
        raise HTTPException(404, "任务不存在")
    db.query(AgentTask).filter(AgentTask.id == task_id, AgentTask.case_id == case_id,
                               AgentTask.status.in_(["pending", "running"])).update(
        {AgentTask.status:"cancelled"}, synchronize_session=False)
    db.commit()
    db.refresh(task)
    if task.status == "cancelled" and (progress := run_progress.current(task_id)):
        progress.stop()
        service.ACTIVE_RUNS.discard(task_id)
    return {"task_id": task.id, "status": task.status}
