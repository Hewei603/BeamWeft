"""Shared workbench boundaries. All requests and files stay in pytest's own workspace."""
import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4
from zipfile import ZipFile

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.api import mcp_workbench
from app.case_package import HISTORY, PackageError, write_package
from app.database import get_db
from app.models import AgentTask, AgentToolCall, ExperimentCase, GeneratedContent
from app.open_case import open_package
from app.providers.tool_calling import compatible_turn
from app.run_ownership import RunLease
from app.storage_paths import database_path
from app.mcp import external
from app.workbench import research_workspace
from app.agent import service
from app.agent.contracts import ToolResultQuery
from app.workbench.projects import SaveProject, read_project, save_project


@pytest.fixture
def bridge(db, tmp_path, monkeypatch):
    # Test the private route contract in process. No discovery registry, user files,
    # desktop credentials, server or model endpoint is involved.
    monkeypatch.setenv("BEAMWEFT_DATA_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("BEAMWEFT_DESKTOP_UI", "1")
    app = FastAPI()
    app.include_router(mcp_workbench.router, prefix="/api")
    app.state.mcp_workspace = {"kind": "library", "workspace_id": "library-test", "case_id": None}
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as connection:
        yield connection


def create(bridge):
    response = bridge.post("/api/mcp/cases", json={"title": "Optical fixture"})
    assert response.status_code == 200, response.text
    return response.json()


def state(bridge, source):
    response = bridge.get(f"/api/mcp/cases/{source['case_id']}")
    assert response.status_code == 200, response.text
    return response.json()


def invoke(bridge, source, name, args, *, key=None, status=200, headers=None, endpoint="tools"):
    payload = {"name": name, "arguments": args, "version": source["version"], "request_id": key or str(uuid4())}
    response = bridge.post(f"/api/mcp/cases/{source['case_id']}/{endpoint}", json=payload, headers=headers)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def cavity(length=50, radius=100, *, locked=True):
    return {
        "title": "Bench",
        "system": {"mode": "standing_wave", "wavelength_nm": 1064, "elements": [
            {"name": "M1", "uid": "first", "kind": "mirror"},
            {"name": "Air", "uid": "span", "kind": "space", "length_mm": length},
            {"name": "M2", "uid": "last", "kind": "mirror", "radius_mm": radius}]},
        "parts": [{"element_index": 2, "role": "laser_output", "source": "Fixture",
                   "locked_parameters": ["radius_mm"] if locked else []}],
    }


def commit(source, **changes):
    return {"project": cavity(**changes), "base_revision_id": source["revision_id"], "change_note": "Saved layout"}


def initial(bridge):
    empty = create(bridge)
    invoke(bridge, empty, "save_optical_project", commit(empty))
    return state(bridge, empty)


def chain(parent, **changes):
    return {"parent_id": parent, "graph": {"title": "System", "nodes": [
        {"kind": "layout", "uid": "cavity", "label": "Cavity", "project": cavity(**changes)}]}}


def test_trial_scan_replay_and_archive_never_promote_a_variant(bridge, db, client):
    case = initial(bridge)
    official = case["revision_id"]
    trial = invoke(bridge, case, "save_optical_variant", {
        "project": cavity(length=60), "variant_name": "Different gap",
        "source_revision_id": official, "base_revision_id": official,
    }, endpoint="trial")
    trial_id = trial["result"]["revision_id"]
    assert trial_id != official and trial["version"] == case["version"]
    scan = {"system": cavity(length=60)["system"], "project_revision_id": trial_id,
            "element_index": 1, "parameter": "length_mm", "start": 45, "stop": 65, "count": 3}
    invoke(bridge, case, "scan_optical_system", {**scan, "project_revision_id": official}, status=422)
    key = str(uuid4())
    computed = invoke(bridge, case, "scan_optical_system", scan, key=key, endpoint="trial")
    again = invoke(bridge, case, "scan_optical_system", scan, key=key, endpoint="trial")
    assert again["replayed"] and again["operation_id"] == computed["operation_id"]
    artifact = computed["result"]["artifact_id"]
    assert again["result"]["artifact_id"] == artifact
    invoke(bridge, case, "scan_optical_system", {**scan, "stop": 70}, key=key, status=409)
    assert db.query(GeneratedContent).filter_by(content_type="optical_scan").count() == 1
    archived = invoke(bridge, case, "read_artifact", {"content_id": artifact})["result"]["content"]
    assert archived["project_revision_id"] == trial_id and archived["dimensions"] == 1
    assert archived["configuration"]["system"]["elements"][1]["length_mm"] == 60
    assert state(bridge, case)["revision_id"] == official
    canvas = client.get(f"/api/cases/{case['case_id']}/optical-project").json()
    assert canvas["current"]["revision_id"] == official and not canvas["scans"]
    assert canvas["current"]["project"]["system"]["elements"][1]["length_mm"] == 50
    view = client.get(f"/api/cases/{case['case_id']}/optical-project", params={"revision_id": trial_id}).json()
    assert [row["artifact_id"] for row in view["scans"]] == [artifact]


def test_retry_returns_the_exact_study_reference(bridge):
    source = initial(bridge)
    key = str(uuid4())
    args = {"variant_name": "Study"}
    first = invoke(bridge, source, "begin_optical_study", args, key=key)
    retry = invoke(bridge, source, "begin_optical_study", args, key=key)
    trial_id = first["result"]["model_basis"]["revision_id"]
    assert trial_id != source["revision_id"] and retry["result"]["revision_id"] == trial_id
    selected = invoke(bridge, source, "read_optical_project", {"revision_id": trial_id})
    assert selected["result"]["project_revision"]["model_kind"] == "draft"
    assert state(bridge, source)["operations"][0]["revision_id"] == trial_id


def test_internal_agent_can_inspect_an_external_variant_without_replacing_the_main_path(
        bridge, client, db, monkeypatch):
    case = initial(bridge)
    variant = invoke(bridge, case, "save_optical_variant", {
        "project": cavity(length=75), "source_revision_id": case["revision_id"],
        "base_revision_id": case["revision_id"], "variant_name": "Inspection only",
    })["result"]["revision_id"]
    seen = []

    class LocalModel:
        async def agent_turn(self, instructions, messages, tools):
            seen.append(json.loads(messages[-1]["content"]))
            if len(seen) == 1:
                name, args = "read_optical_project", {}
            else:
                name, args = "finish", {"status": "completed", "summary": "已核对所选试算版本。",
                                        "evidence_tool_call_ids": [seen[1]["tool_call_id"]]}
            return {"items": [], "calls": [{"id": str(len(seen)), "name": name, "arguments": json.dumps(args)}]}

    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    monkeypatch.setattr(service, "get_ai_provider", LocalModel)
    path = f"/api/cases/{case['case_id']}/workbench/runs"
    response = client.post(path, json={"message": "核对试算版本", "tool_access": "inspect",
                                       "context_refs": {"project_revision_id": variant}})
    assert response.status_code == 202, response.text
    db.expire_all()
    run = client.get(f"{path}/{response.json()['task_id']}").json()
    assert run["status"] == "completed" and len(seen) == 2
    assert seen[0]["current_optical_project"]["revision_id"] == case["revision_id"]
    assert seen[0]["question_model"]["revision_id"] == variant
    assert seen[1]["result"]["project_revision"]["revision_id"] == variant
    assert run["result"]["evidence_tool_call_ids"] == [seen[1]["tool_call_id"]]
    assert state(bridge, case)["revision_id"] == case["revision_id"]


def test_recreating_a_case_invalidates_old_empty_project_requests(bridge, client):
    first = create(bridge)
    assert client.delete(f"/api/cases/{first['case_id']}").status_code == 204
    replacement = create(bridge)
    assert replacement["version"] != first["version"]
    invoke(bridge, first, "save_optical_project", commit(first),
           status=409 if first["case_id"] == replacement["case_id"] else 404)
    assert state(bridge, replacement)["revision_id"] is None


def test_manual_edit_invalidates_external_basis_and_locked_parts_cannot_be_overridden(bridge, db):
    source = initial(bridge)
    changed = save_project(db, source["case_id"], SaveProject(**commit(source, length=55)))
    invoke(bridge, source, "save_optical_project", commit(source, length=57), status=409)
    current = state(bridge, source)
    assert current["revision_id"] == changed["revision_id"] and current["version"] != source["version"]
    invoke(bridge, current, "save_optical_project", commit(source), status=409)
    attempt = commit(current, radius=75)
    invoke(bridge, current, "save_optical_project", attempt, status=422)
    invoke(bridge, current, "save_optical_project", {**attempt, "unlock_quote": "change M2"}, status=403)
    assert state(bridge, source)["project"] == current["project"]
    assert db.query(GeneratedContent).filter_by(content_type="optical_project").count() == 2


def test_chain_edits_use_current_parent_and_preserve_newer_hardware_locks(bridge):
    source = create(bridge)
    first = invoke(bridge, source, "save_system_chain", chain(None, locked=False))["result"]["id"]
    before = state(bridge, source)
    last = invoke(bridge, before, "save_system_chain", chain(first))["result"]["id"]
    now = state(bridge, source)
    assert now["chain_id"] == last and now["version"] != before["version"]
    invoke(bridge, now, "save_system_chain", chain(first, radius=90), status=409)
    invoke(bridge, now, "update_system_chain_layout", {
        "chain_id": first, "node_uid": "cavity",
        "edits": [{"element_uid": "last", "parameter": "radius_mm", "value": 90}],
    }, status=409)
    invoke(bridge, now, "save_system_chain", chain(last, radius=90), status=422)
    assert state(bridge, source)["chain_id"] == last


def test_manual_chain_save_during_external_edit_invalidates_commit(bridge, db, monkeypatch):
    from app.workbench.chain_graph import ChainSubmission, save_chain
    source = create(bridge)
    first = invoke(bridge, source, "save_system_chain", chain(None, locked=False))["result"]["id"]
    before = state(bridge, source)
    execute = external.tools.execute
    user = {}

    async def manual_save(name, args, **kwargs):
        user.update(save_chain(db, source["case_id"], ChainSubmission(**chain(first, length=45))))
        return await execute(name, args, **kwargs)

    monkeypatch.setattr(external.tools, "execute", manual_save)
    invoke(bridge, before, "save_system_chain", chain(first, length=55), status=409)
    assert state(bridge, source)["chain_id"] == user["id"]


def test_recheck_supplies_new_evidence_without_changing_the_layout(bridge):
    source = initial(bridge)
    result = invoke(bridge, source, "recheck_optical_project",
                    {"revision_id": source["revision_id"]}, endpoint="trial")["result"]
    assert result["recomputed_status"] == "completed"
    axes = result["recomputed"]["planes"]
    assert set(axes) == {"tangential", "sagittal"}
    assert all(axis["waists"] and "samples" not in axis for axis in axes.values())
    assert state(bridge, source)["version"] == source["version"]


def test_document_has_explicit_scope_and_save_uses_checked_heads(bridge):
    source, other = initial(bridge), create(bridge)
    path = f"/api/mcp/cases/{source['case_id']}/save"
    calls = []

    def save(**kwargs):
        calls.append(kwargs)
        return {"saved": True}

    bridge.app.state.mcp_save_document = save
    assert bridge.post(path, json={"version": source["version"]}).status_code == 409
    bridge.app.state.mcp_workspace = {"kind": "document", "workspace_id": "fixture-file",
                                      "case_id": source["case_id"]}
    assert bridge.post(path, json={"version": source["version"]}).status_code == 409
    assert not calls
    assert bridge.get(f"/api/mcp/cases/{other['case_id']}").status_code == 404
    assert [c["case_id"] for c in bridge.get("/api/mcp/cases").json()["cases"]] == [source["case_id"]]
    assert bridge.post("/api/mcp/cases", json={"title": "Other"}).status_code == 409
    document = state(bridge, source)
    assert document["version"] != source["version"]
    assert bridge.post(path, json={"version": document["version"]}).status_code == 200
    assert calls == [{"revision_id": source["revision_id"], "chain_id": None}]


def test_private_actions_and_cross_project_references_stay_out_of_scope(bridge):
    source, other = initial(bridge), initial(bridge)
    for name in ("create_inventory_item", "update_inventory_item", "replace_component", "finish",
                 "design_linear_laser", "adopt_optical_snapshot", "read_history"):
        assert bridge.get("/api/mcp/tools", params={"name": name}).status_code == 404
        invoke(bridge, source, name, {}, status=404)
        invoke(bridge, source, "inspect_tool", {"name": name}, status=404)
    invoke(bridge, source, "read_artifact", {"content_id": other["revision_id"]}, status=422)
    invoke(bridge, source, "read_optical_project", {"revision_id": other["revision_id"]}, status=422)
    invoke(bridge, source, "save_optical_variant", {
        "source_revision_id": other["revision_id"], "base_revision_id": other["revision_id"],
        "project": cavity(),
    }, status=422)
    assert state(bridge, source)["revision_id"] == source["revision_id"]


def test_unacceptable_response_format_never_commits_a_change(bridge):
    case = create(bridge)
    invoke(bridge, case, "save_optical_project", commit(case), status=406,
           headers={"Accept-Encoding": "gzip;q=0, identity;q=0"})
    assert state(bridge, case) == case


@pytest.mark.asyncio
async def test_activity_stream_is_case_scoped_and_recovers_saved_state_on_reconnect(bridge, db):
    case = create(bridge)
    case_id = case["case_id"]
    bind = db.get_bind()

    def load():
        with Session(bind) as session:
            return {"operations": external.operations(session, case_id), **external.heads(session, case_id)}

    async def message(stream):
        frame = await asyncio.wait_for(anext(stream), timeout=3)
        assert frame.startswith("data: ") and frame.endswith("\n\n")
        return json.loads(frame.removeprefix("data: "))

    stream = external.changes(case_id, load)
    try:
        assert await message(stream) == {"operations": [], "revision_id": None, "chain_id": None}
        external.notify(case_id + 1)
        assert all(not listener.is_set() for listener in external._listeners[case_id])
        command = external.Command(name="save_optical_project", arguments=commit(case),
                                   version=case["version"], request_id=uuid4())
        saved = await external.execute(db, "library-test", db.get(ExperimentCase, case_id), command)
        changed = await message(stream)
        assert changed["revision_id"] == saved["result"]["revision_id"]
        assert changed["operations"][0]["operation_id"] == saved["operation_id"]
        assert changed["operations"][0]["status"] == "completed"
        tag = changed["operations"][0]["canvas"]
        assert tag["kind"] == "project" and tag["action"] == "edit"
        assert tag["version"] == changed["revision_id"] and tag["at_ms"] > 0
    finally:
        await stream.aclose()
    assert case_id not in external._listeners
    reconnected = external.changes(case_id, load)
    try:
        assert await message(reconnected) == changed
    finally:
        await reconnected.aclose()
    assert case_id not in external._listeners


def test_trial_endpoint_rejects_writes_before_creating_a_task(bridge):
    case = create(bridge)
    for name, args in (
        ("save_optical_project", commit(case)), ("save_system_chain", chain(None)),
        ("update_system_chain_layout", {}), ("write_workspace", {"path": "trial.md", "content": "test"}),
        ("create_inventory_item", {}),
    ):
        invoke(bridge, case, name, args, endpoint="trial", status=403)
    assert state(bridge, case) == case


def test_workspace_export_requires_opt_in_and_retry_cites_original_archive(bridge, db):
    case = create(bridge)
    args = {"path": "notes.txt", "content": "Synthetic alignment notes"}
    invoke(bridge, case, "write_workspace", args, status=422)
    target = db.get(ExperimentCase, case["case_id"])
    assert not research_workspace.workspace_enabled(target)
    root = research_workspace.enable_workspace(db, target)
    db.commit()
    key = str(uuid4())
    wrote = invoke(bridge, case, "write_workspace", args, key=key)
    archived = wrote["result"]["workspace_file"]
    assert archived["path"] == "结果/notes.txt"
    retry = invoke(bridge, case, "write_workspace", args, key=key)
    assert retry["result"]["attachment_id"] == archived["attachment_id"]
    assert retry["result"]["path"] == archived["path"]
    invoke(bridge, case, "write_workspace", {**args, "content": "Changed"}, status=422)
    invoke(bridge, case, "write_workspace", {**args, "evidence_tool_call_ids": [1]}, status=422)
    assert (root / archived["path"]).read_text(encoding="utf8") == args["content"]
    original = invoke(bridge, case, "read_attachment", {"attachment_id": archived["attachment_id"]})
    assert args["content"] in json.dumps(original["result"])


def test_model_context_can_use_external_project_without_transport_metadata(bridge, db):
    source = initial(bridge)
    case = db.get(ExperimentCase, source["case_id"])
    request = db.query(AgentToolCall).filter_by(tool_name="mcp_request").one()
    session = service.session_for_case(db, case, None)
    context = service.context_for_case(db, case, session.id)
    assert context["current_optical_project"]["revision_id"] == source["revision_id"]
    assert context["conversation"] == []
    assert context["external_activity"][0]["name"] == "save_optical_project"
    assert context["external_activity"][0]["revision_id"] == source["revision_id"]
    assert "execution_owner" not in json.dumps(context) and "fingerprint" not in json.dumps(context)
    try:
        result = asyncio.run(external.tools.execute(
            "read_tool_result", ToolResultQuery(tool_call_id=request.id), db=db, case=case,
            task=AgentTask(case_id=case.id, mode="workbench"), provider=None,
            session_id=session.id, attachment_ids=[]))
    except ValueError:
        # The internal request envelope can be excluded altogether.
        return
    assert "execution_owner" not in json.dumps(result) and "fingerprint" not in json.dumps(result)


def test_workbench_shows_external_activity_without_serializing_transport_details(bridge, client, db, monkeypatch):
    source = initial(bridge)
    task_id = source["operations"][0]["operation_id"]
    monkeypatch.setattr(client.app.state, "mcp_token", "test-only", raising=False)
    root = f"/api/cases/{source['case_id']}/workbench"
    response = client.get(root)
    assert response.status_code == 200, response.text
    operations = response.json()["external_operations"]
    assert any(op["operation_id"] == task_id for op in operations)
    assert response.json()["runs"] == []
    assert client.get(f"{root}/runs/{task_id}").status_code == 404
    for field in ("execution_owner", "principal", "fingerprint", "request_id"):
        assert f'"{field}"' not in response.text
    # Redaction applies only to serialization. The durable retry receipt stays intact.
    db.expire_all()
    stored = db.query(AgentToolCall).filter_by(task_id=task_id, tool_name="mcp_request").one()
    assert {"fingerprint", "request_id"} <= stored.input_json.keys()


def test_external_and_private_schema_views_agree_on_unsupported_fields(bridge):
    source = create(bridge)
    for name, field in (("save_optical_project", "unlock_quote"), ("write_workspace", "evidence_tool_call_ids")):
        detail, = bridge.get("/api/mcp/tools", params={"name": name}).json()["tools"]
        assert field not in detail["schema"]["properties"]
        result = invoke(bridge, source, "inspect_tool", {"name": name})["result"]
        assert field not in result["parameters"]["properties"]


def test_interruption_records_failure_without_reexecuting_or_exposing_exception(bridge, db, monkeypatch):
    source = initial(bridge)
    target = db.get(ExperimentCase, source["case_id"])
    key = str(uuid4())
    command = external.Command(name="save_optical_project", arguments=commit(source), request_id=key,
                               version=source["version"])

    async def fail(*args, **kwargs):
        raise asyncio.CancelledError("private provider text")

    with monkeypatch.context() as patch:
        patch.setattr(external.tools, "execute", fail)
        with pytest.raises(asyncio.CancelledError):
            asyncio.run(external.execute(db, "library-test", target, command))
    current = state(bridge, source)
    failed = current["operations"][0]
    assert failed["status"] == "failed" and failed["error"]
    assert "private provider text" not in json.dumps(current)
    invoke(bridge, source, "save_optical_project", commit(source), key=key, status=409)
    assert state(bridge, source)["revision_id"] == source["revision_id"]


def test_stop_from_workbench_prevents_pending_save_and_replay(bridge, client, monkeypatch):
    source = create(bridge)
    key = str(uuid4())
    original = external.tools.execute
    stopped = []

    async def intercept(name, args, **kwargs):
        task_id = kwargs["task"].id
        stop = client.post(f"/api/cases/{source['case_id']}/workbench/external/{task_id}/stop")
        stopped.append(stop.json())
        return await original(name, args, **kwargs)

    monkeypatch.setattr(external.tools, "execute", intercept)
    invoke(bridge, source, "save_optical_project", commit(source), key=key, status=422)
    now = state(bridge, source)
    operation, = now["operations"]
    assert stopped == [{"operation_id": operation["operation_id"], "status": "cancelled"}]
    assert operation["status"] == "cancelled" and now["revision_id"] is None
    invoke(bridge, source, "save_optical_project", commit(source), key=key, status=409)
    assert len(stopped) == 1


def test_open_file_preserves_operations_without_reusing_private_leases(bridge, db, tmp_path):
    source = initial(bridge)
    target = db.get(ExperimentCase, source["case_id"])
    lease = RunLease(db.get_bind())
    task = AgentTask(case_id=target.id, goal="scan_optical_system", mode="mcp", status="running")
    task.tool_calls.append(AgentToolCall(tool_name="mcp_request", status="running",
                                        input_json={"execution_owner": lease.stamp},
                                        output_json={"name": "scan_optical_system"}))
    db.add(task)
    db.commit()
    package = tmp_path / "external.beamweft"
    try:
        with pytest.raises(PackageError):
            write_package(db, target, package, mcp_workbench.actor)
        assert state(bridge, source)["operations"][0]["status"] == "running"
    finally:
        lease.close()
    current = state(bridge, source)
    assert current["operations"][0]["status"] == "failed"
    db.expire_all()
    write_package(db, target, package, mcp_workbench.actor, source["revision_id"])
    with ZipFile(package) as archive:
        assert b"execution_owner" not in archive.read(HISTORY)
    folder, marker = open_package(package, tmp_path / "opened")
    engine = create_engine(f"sqlite:///{database_path(folder).as_posix()}")
    try:
        with Session(engine) as restored:
            case = restored.get(ExperimentCase, marker["case_id"])
            opened = external.state(restored, "document-test", case)
            assert opened["project"] == current["project"]
            assert opened["version"] != current["version"]
            assert [op["status"] for op in opened["operations"]] == ["failed", "completed"]
            assert read_project(restored, case.id)["revision_id"] == source["revision_id"]
    finally:
        engine.dispose()


def _compatible_provider(create_completion):
    class Provider:
        agent_turn = compatible_turn
        model = "local-compatibility-fixture"
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create_completion)))

    return Provider()


def _response(*actions):
    items = [{"id": key, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
             for key, name, args in actions]
    calls = [SimpleNamespace(id=row["id"], function=SimpleNamespace(**row["function"])) for row in items]
    message = SimpleNamespace(tool_calls=calls, model_dump=lambda **kw: {"role": "assistant", "tool_calls": items})
    return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="tool_calls")],
                           usage=SimpleNamespace(model_dump=lambda: {"prompt_tokens": 11, "completion_tokens": 5}))


@pytest.mark.parametrize("duplicate", [False, True])
def test_grouped_lookup_validates_all_ids_before_execution_and_pairs_receipts(client, db, monkeypatch, duplicate):
    cid = client.post("/api/cases", json={"title": "Research references"}).json()["id"]
    requests = []

    def complete(**kwargs):
        requests.append(kwargs)
        if len(requests) == 1:
            return _response(("a", "list_inventory", {}), ("a" if duplicate else "b", "read_history", {}))
        return _response(("c", "finish", {"status": "completed", "summary": "已查阅。", "explanation_only": True}))

    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    monkeypatch.setattr(service, "get_ai_provider", lambda: _compatible_provider(complete))
    url = f"/api/cases/{cid}/workbench/runs"
    tid = client.post(url, json={"message": "Look up earlier discussions and inventory."}).json()["task_id"]
    db.expire_all()
    traces = db.query(AgentToolCall).filter_by(task_id=tid).filter(
        AgentToolCall.tool_name.in_(["list_inventory", "read_history"])).order_by(AgentToolCall.id).all()
    if duplicate:
        assert not traces and len(requests) == 1
        assert client.get(f"{url}/{tid}").json()["status"] == "failed"
    else:
        assert [t.status for t in traces] == ["completed", "completed"]
        assert [m["tool_call_id"] for m in requests[1]["messages"] if m["role"] == "tool"] == ["a", "b"]
        assert client.get(f"{url}/{tid}").json()["status"] == "completed"


@pytest.mark.asyncio
@pytest.mark.parametrize("code,message,can_retry", [
    (400, "Unsupported parallel_tool_calls", True), (422, "Unexpected field parallel_tool_calls", True),
    (400, "Bad model ID", False), (401, "Invalid key for parallel_tool_calls", False),
    (429, "Rate limited parallel_tool_calls", False),
])
async def test_compatible_api_retries_only_rejected_serial_flag(code, message, can_retry):
    requests = []

    def complete(**kwargs):
        requests.append(kwargs)
        if len(requests) == 1:
            error = RuntimeError(message)
            error.status_code = code
            raise error
        return _response(("read", "read_optical_project", {}))

    adapter = _compatible_provider(complete)
    args = ("Read only.", [{"role": "user", "content": "view current project"}],
            [{"name": "read_optical_project", "description": "read", "parameters": {"type": "object"}}])
    if can_retry:
        assert len((await adapter.agent_turn(*args))["calls"]) == 1
        await adapter.agent_turn(*args)
        assert len(requests) == 3
        assert requests[1] == requests[2] == {k: v for k, v in requests[0].items() if k != "parallel_tool_calls"}
    else:
        with pytest.raises(RuntimeError, match=message):
            await adapter.agent_turn(*args)
        assert len(requests) == 1
    assert requests[0]["parallel_tool_calls"] is False


@pytest.mark.parametrize("scenario", ["corrected", "parallel_again", "cancel_first", "cancel_retry"])
def test_ignored_serial_flag_discards_whole_batch_before_retry_or_stop(client, db, monkeypatch, scenario):
    case_id = client.post("/api/cases", json={"title": "Serial decisions"}).json()["id"]
    url = f"/api/cases/{case_id}/workbench/runs"
    requests = []
    stopped = []

    def complete(**kwargs):
        requests.append(kwargs)
        if len(requests) == 1 or scenario == "parallel_again":
            return _response(("unused-call", "save_system_chain", chain(None, length=60)),
                             ("reusable-id", "save_system_chain", chain(None, length=70)))
        if scenario == "cancel_retry":
            return _response(("late-write", "save_system_chain", chain(None, length=80)))
        return _response(("reusable-id", "finish", {
            "status": "completed", "summary": "仅说明当前状态。", "explanation_only": True,
        }))

    provider = _compatible_provider(complete)
    turn = provider.agent_turn

    async def decide(*args):
        reply = await turn(*args)
        stop_after = {"cancel_first": 1, "cancel_retry": 2}.get(scenario)
        if stop_after == len(requests):
            task = db.query(AgentTask).filter_by(case_id=case_id, mode="workbench").one()
            stopped.append(client.post(f"{url}/{task.id}/stop").json()["status"])
        return reply

    provider.agent_turn = decide
    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    monkeypatch.setattr(service, "get_ai_provider", lambda: provider)
    queued = client.post(url, json={"message": "Save the requested optical system.", "tool_access": "save_only"})
    assert queued.status_code == 202, queued.text
    db.expire_all()
    task_id = queued.json()["task_id"]
    result = client.get(f"{url}/{task_id}").json()
    assert len(requests) == (1 if scenario == "cancel_first" else 2)
    assert all(request["parallel_tool_calls"] is False for request in requests)
    if len(requests) == 2:
        assert requests[1]["messages"][1:] == requests[0]["messages"][1:]
        assert requests[1]["messages"][0] != requests[0]["messages"][0]
    assert db.query(GeneratedContent).filter_by(case_id=case_id, content_type="system_chain").count() == 0
    assert db.query(AgentToolCall).filter_by(task_id=task_id, tool_name="save_system_chain").count() == 0
    if scenario.startswith("cancel"):
        assert stopped == ["cancelled"] and result["status"] == "cancelled"
    else:
        assert result["status"] == ("completed" if scenario == "corrected" else "failed")
        record = db.get(GeneratedContent, result["final_content_id"])
        assert (record.input_tokens, record.output_tokens) == (22, 10)
        if scenario == "parallel_again":
            assert result["result_origin"] == "system_receipt"
            assert result["result"]["failure_handoff"]["category"] == "model_response"
