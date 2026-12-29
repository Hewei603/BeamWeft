"""Compose frozen optical sections and registered studies through their published ports."""

from collections import defaultdict
import math
from threading import Lock
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field, FiniteFloat, ValidationError, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import AgentTask, GeneratedContent
from ..study_api import StrictInput
from ..version import provider_display_name
from .project_outputs import published_project_outputs
from .projects import OpticalProject, ProjectRevisionConflict, evaluate_project
from .studies import InputSource, StudyFailure, _output_value, run_study
from .study_inputs import SaveVariant, save_variant, snapshot_operation_key, snapshot_request_key
from .chain_spatial import run_spatial_snapshot, supports_spatial_snapshot
from .sampled_field import SampledField
from .section_cache import SectionCheckpoints
from .chain_channels import generated_at


CHAIN = "system_chain"
RUN = "system_chain_run"
SPATIAL_FIELDS = "system_spatial_fields"
Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")]


class Position(StrictInput):
    x: FiniteFloat
    y: FiniteFloat


class ChainNotes(StrictInput):
    evidence: str = Field(default="", max_length=8000)
    assumptions: str = Field(default="", max_length=8000)


class ChainNode(StrictInput):
    uid: Identifier
    label: str = Field(min_length=1, max_length=160)
    position: Position | None = None
    metadata: ChainNotes = Field(default_factory=ChainNotes)


class LayoutNode(ChainNode):
    kind: Literal["layout"]
    project: OpticalProject
    stage_type: str | None = Field(default=None, exclude_if=lambda v: v is None)
    stage_output: "StageOutput | None" = Field(default=None, exclude_if=lambda v: v is None)


class StageOutput(StrictInput):
    node: Identifier
    port: str
    channel_uid: str
    wavelength_nm: float = Field(gt=0)
    continuous: bool = False


class RamanFieldBinding(StrictInput):
    layout_uid: Identifier
    element_uid: str = Field(min_length=1, max_length=100)
    stokes_path_uid: str = Field(min_length=1, max_length=100)
    pump_index: FiniteFloat = Field(ge=1, le=5)
    stokes_index: FiniteFloat = Field(ge=1, le=5)
    index_basis: str = Field(default="", max_length=1000)


class CrystalFieldBinding(StrictInput):
    element_uid: str = Field(min_length=1)
    refractive_indices: list[float] = Field(min_length=2,max_length=3)
    walkoff_xy_mrad: list[tuple[float,float]] | None = None
    seed_radius_mm: float = Field(gt=0)
    spectator_index_model: str | None = None
    orientation: dict | None = Field(default=None,exclude_if=lambda v:v is None)


class StudyNode(ChainNode):
    kind: Literal["study"]
    method: str = Field(min_length=1, max_length=160)
    provider: str | None = Field(default=None, max_length=160)
    version: str | None = Field(default=None, max_length=80)
    section: Identifier | None = Field(default=None, description="Optical section this calculation describes, for the workbench display.")
    inputs: dict = Field(default_factory=dict)
    crystal_field: CrystalFieldBinding | None = Field(default=None, exclude_if=lambda v: v is None)
    connections: dict[str, InputSource] = Field(default_factory=dict, description="Optional existing case-scoped typed references. Internal edges are declared on the graph.")
    field_binding: RamanFieldBinding | None = Field(default=None, exclude_if=lambda value: value is None,
        description="For a single seeded Raman cascade: bind the actual material segment and external coherent Stokes path. Indexes refer to the two optical frequencies in that segment.")


class ChainEdge(StrictInput):
    from_node: Identifier
    from_port: str = Field(min_length=1, max_length=2600, description="Exact published port of the upstream layout or calculation.")
    to_node: Identifier
    to_input: str = Field(min_length=1, max_length=200)
    registration: str = Field(default="", max_length=500, description="Reference planes, axes, wave channel identity and assumptions required by the input contract.")


class PhysicalEndpoint(StrictInput):
    node: Identifier
    path_uid: str = Field(default="primary", min_length=1, max_length=100)
    plane_uid: str = Field(min_length=1, max_length=100)


class PhysicalLink(StrictInput):
    from_: PhysicalEndpoint = Field(alias="from")
    to: PhysicalEndpoint
    basis: str = Field(default="", max_length=1000, description="Registration of the two geometry reference planes.")


def _endpoint_wavelength(nodes, endpoint):
    node = nodes.get(endpoint.node)
    if not isinstance(node, LayoutNode):
        raise ValueError("物理连接的两端须关联本工程的光路区段。")
    if not any(plane.uid == endpoint.plane_uid for plane in node.project.observation_planes):
        raise ValueError(f"{endpoint.node} 找不到观察面 {endpoint.plane_uid}。")
    if endpoint.path_uid == "primary":
        return node.project.system.wavelength_nm
    path = next((path for path in node.project.incident_paths if path.uid == endpoint.path_uid), None)
    if path is None:
        raise ValueError(f"{endpoint.node} 找不到光路 {endpoint.path_uid}。")
    return path.wavelength_nm


def execution_order(nodes, edges):
    inputs = defaultdict(set)
    for edge in edges:
        inputs[edge.to_node].add(edge.from_node)
    pending = [node.uid for node in nodes]
    resolved = set()
    order = []
    while pending:
        ready = [uid for uid in pending if inputs[uid] <= resolved]
        if not ready:
            raise ValueError("连接包含计算循环。请使用已安装的闭环求解方法作为单个阶段。")
        resolved.update(ready)
        order.extend(ready)
        pending = [uid for uid in pending if uid not in resolved]
    return order


class SystemChain(StrictInput):
    title: str = Field(min_length=1, max_length=200)
    nodes: list[Annotated[LayoutNode | StudyNode, Field(discriminator="kind")]] = Field(min_length=1, max_length=36)
    edges: list[ChainEdge] = Field(default_factory=list, max_length=120)
    physical_links: list[PhysicalLink] = Field(default_factory=list, max_length=80)
    metadata: ChainNotes = Field(default_factory=ChainNotes)

    @model_validator(mode="after")
    def validate_graph(self):
        nodes = {node.uid: node for node in self.nodes}
        if len(nodes) != len(self.nodes):
            raise ValueError("每个阶段的标识须唯一。")
        for node in self.nodes:
            if isinstance(node, StudyNode) and node.section and not isinstance(nodes.get(node.section), LayoutNode):
                raise ValueError(f"{node.uid} 的关联光路区段不存在。")
        targets = set()
        for edge in self.edges:
            target = nodes.get(edge.to_node)
            if edge.from_node not in nodes or not isinstance(target, StudyNode):
                raise ValueError("连接起点须存在，终点须是本工程的计算输入。")
            key = (edge.to_node, edge.to_input)
            if key in targets or edge.to_input in target.inputs or edge.to_input in target.connections:
                raise ValueError(f"{edge.to_node}.{edge.to_input} 同时填写了多个来源。")
            targets.add(key)
        for link in self.physical_links:
            first, second = (_endpoint_wavelength(nodes, endpoint) for endpoint in (link.from_, link.to))
            colors = {first} if first is not None else set()
            if link.from_.path_uid == "primary":
                colors.update(generated_at(self, nodes[link.from_.node], link.from_.plane_uid))
            if second is None or not any(math.isclose(v, second, rel_tol=1e-8) for v in colors):
                raise ValueError("跨区段物理连接需要两端为同一波长。频率变化应通过晶体计算阶段连接。")
        execution_order(self.nodes, self.edges)
        return self


class ChainSubmission(StrictInput):
    graph: SystemChain
    parent_id: int | None = Field(default=None, gt=0)

    @model_validator(mode="before")
    @classmethod
    def compile_stages(cls, data):
        if isinstance(data, dict):
            graph = data.get("graph", data)
            if isinstance(graph, dict) and "stages" in graph:
                from .chain_builder import compile_laser_chain
                return {"graph": compile_laser_chain(graph), "parent_id": data.get("parent_id")}
        return data

    @classmethod
    def model_json_schema(cls, *args, **kwargs):
        from .chain_builder import LaserChainSpec
        schema = super().model_json_schema(*args, **kwargs)
        high_level = LaserChainSpec.model_json_schema()
        schema.setdefault("$defs", {}).update(high_level.pop("$defs", {}))
        schema["properties"]["graph"] = {"anyOf": [schema["properties"]["graph"], high_level]}
        return schema


class ChainMissing(ValueError):
    pass


def _get(db, case_id, identifier, kind):
    row = db.query(GeneratedContent).filter_by(case_id=case_id, id=identifier, content_type=kind).one_or_none()
    if row is None:
        raise ChainMissing("当前工程找不到所选全链路记录。")
    return row


def _last_run(db, case_id, chain_id):
    row = db.query(GeneratedContent.id, GeneratedContent.content["status"].as_string()).filter(
        GeneratedContent.case_id == case_id, GeneratedContent.content_type == RUN,
        GeneratedContent.content["chain_id"].as_integer() == chain_id,
    ).order_by(GeneratedContent.id.desc()).first()
    return {"id": row[0], "status": row[1]} if row else None


def list_chains(db, case_id, before_id=None):
    query = db.query(GeneratedContent).filter_by(case_id=case_id, content_type=CHAIN)
    if before_id is not None:
        query = query.filter(GeneratedContent.id < before_id)
    rows = query.order_by(GeneratedContent.id.desc()).limit(25).all()
    # Show one head per alternative in normal work. Older revisions remain available.
    superseded = {row.content.get("parent_id") for row in rows}
    return {"items":[{
        "id": row.id, "title": row.content["graph"]["title"], "parent_id": row.content["parent_id"],
        "node_count": len(row.content["graph"]["nodes"]), "superseded": row.id in superseded,
        "last_run": _last_run(db, case_id, row.id),
    } for row in rows], "next_before_id": rows[-1].id if len(rows) == 25 else None}


def read_chain(db, case_id, chain_id):
    row = _get(db, case_id, chain_id, CHAIN)
    return {"id": row.id, **row.content, "last_run": _last_run(db, case_id, row.id)}


def read_run(db, case_id, chain_id, run_id):
    row = _get(db, case_id, run_id, RUN)
    if row.content["chain_id"] != chain_id:
        raise ChainMissing("所选全链路复算记录不属于此工程版本。")
    return {"id": row.id, **row.content}


def receiver_intensity(db, case_id, chain_id, run_id, receiver_id):
    run = read_run(db, case_id, chain_id, run_id)
    spatial = run.get("spatial") or {}
    record_id = spatial.get("field_record_id")
    if not record_id or not any(row["uid"] == receiver_id for row in spatial.get("receivers", [])):
        raise ChainMissing("这次复算没有此接收面的横向光场。")
    archive = _get(db, case_id, record_id, SPATIAL_FIELDS).content
    field = archive["fields"].get(receiver_id)
    if archive["chain_id"] != chain_id or field is None:
        raise ChainMissing("找不到与此版本和接收面对应的横向光场。")
    return SampledField.model_validate(field).measurement(include_intensity=True)


def _method(node, registry):
    installed = registry.get(node.method)
    if not installed:
        raise ValueError(f"{node.method} 当前未安装。")
    study, provider = installed
    if node.version not in (None, study.version) or (
        node.provider is not None and provider_display_name(node.provider) != provider_display_name(provider)
    ):
        raise ValueError(f"{node.method} 的提供者或版本已变化。请核对方法后保存新版本。")
    return study, provider


def _freeze_methods(graph, registry):
    edges = defaultdict(set)
    for edge in graph.edges:
        edges[edge.to_node].add(edge.to_input)
    nodes = []
    for node in graph.nodes:
        if isinstance(node, StudyNode):
            study, provider = _method(node, registry)
            unknown = edges[node.uid] - study.input_ports.keys()
            if unknown:
                raise ValueError(f"{node.uid} 未声明下列连接输入：{', '.join(sorted(unknown))}")
            node = node.model_copy(update={"provider": provider, "version": study.version})
        nodes.append(node)
    return graph.model_copy(update={"nodes": nodes})


def _save_record(db, case_id, kind, key, content):
    query = db.query(GeneratedContent).filter_by(case_id=case_id, content_type=kind, operation_key=key)
    previous = query.one_or_none()
    if previous is not None:
        return previous
    row = GeneratedContent(case_id=case_id, content_type=kind, operation_key=key, content=content)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        previous = query.one_or_none()
        if previous is None:
            raise
        return previous
    return row


_append_lock = Lock()


def save_chain(db, case_id, request, registry=None, *, require_current=False):
    if request.parent_id is not None:
        _get(db, case_id, request.parent_id, CHAIN)
    graph = _freeze_methods(request.graph, registry) if registry is not None else request.graph
    data = {"graph": graph.model_dump(mode="json", by_alias=True), "parent_id": request.parent_id}
    key = snapshot_request_key("chain:", data)
    # The local workspace owns one writer process. Manual branches stay valid.
    # A guarded edit must check its parent at commit, after compilation and any
    # user activity since the command was admitted.
    with _append_lock:
        if require_current:
            latest = db.query(GeneratedContent.id).filter_by(case_id=case_id, content_type=CHAIN).order_by(
                GeneratedContent.id.desc()).limit(1).scalar()
            if request.parent_id != latest:
                raise ProjectRevisionConflict("整机已更新。请先核对新的整机版本。")
        row = _save_record(db, case_id, CHAIN, key, data)
    return {"id": row.id, **row.content, "last_run": _last_run(db, case_id, row.id)}


def preview_layout_ports(db, project):
    preview = evaluate_project(db, project)
    ports = published_project_outputs({**preview, "revision_id": 0}, compact=True)
    # Preview entries are for the selector only. Execution binds a committed revision.
    return {"outputs": ports["outputs"], "status": preview["analysis"]["status"],
            "input_issues": preview["analysis"].get("input_issues", [])}


def _save_layout(bind, case_id, node, verification=None):
    request = SaveVariant(project=node.project, variant_name=node.label)
    with Session(bind) as db:
        independent = None
        if verification:
            independent = snapshot_operation_key(db, case_id, request, "check:", [
                verification, node.uid, request.model_dump(mode="json", exclude_unset=True)])
        saved = save_variant(db, case_id, request,
                             note="全链路光路区段", operation_key=independent, report_execution=True)
        outputs = published_project_outputs(saved, compact=True)["outputs"]
    analysis = saved["analysis"]
    return {"revision_id": saved["revision_id"], "outputs": outputs, "model_status": analysis["status"],
            "execution": saved["execution"], "warnings": list(analysis.get("scope_warnings", []))}


def _stage_outputs(result):
    available = result["study_record"]["available_outputs"]
    outputs = {}
    for path, offer in available.items():
        entry = {"port": offer}
        if offer["shape"] != "state":
            value = _output_value(result, path)
            if isinstance(value, (int, float, str, bool)) or (
                isinstance(value, list) and len(value) <= 100 and all(isinstance(x, (int, float, str, bool)) for x in value)
            ):
                entry["value"] = value
        outputs[path] = entry
    return outputs


def _task_running(bind, case_id, task_id):
    if task_id is None:
        return True
    with Session(bind) as db:
        return db.query(AgentTask.status).filter_by(case_id=case_id, id=task_id).scalar() == "running"


def run_chain(bind, case_id, chain_id, registry, task_id=None, *, recompute=False):
    with Session(bind) as db:
        saved = read_chain(db, case_id, chain_id)
        graph = SystemChain.model_validate(saved["graph"])
        # After a full verification the checked inputs become the new baseline
        # for this revision. Never silently reopen an older matching run ID.
        verification = None
        if not recompute and saved["last_run"]:
            verification = db.query(GeneratedContent.content["verification_id"].as_string()).filter_by(
                id=saved["last_run"]["id"], case_id=case_id, content_type=RUN).scalar()
        checkpoints = SectionCheckpoints.for_case(db, case_id, fresh=recompute)
    data, fields = _execute_graph(bind, case_id, graph, registry, task_id,
                                  checkpoints=checkpoints, verification=verification)
    data = {"chain_id": chain_id, **data}
    if fields and _task_running(bind, case_id, task_id):
        spatial = data["spatial"]
        field_data = {"chain_id": chain_id, "mode": spatial["mode"], "fields": fields}
        with Session(bind) as db:
            field_record = _save_record(db, case_id, SPATIAL_FIELDS,
                                        snapshot_request_key("chain-spatial:", field_data), field_data)
            spatial["field_record_id"] = field_record.id
    # Deduplicate concurrent executions only if their frozen records and outcomes agree.
    identity = [chain_id, [{k: v for k, v in step.items() if k != "execution"} for step in data["nodes"]]]
    if data.get("verification_id"):
        identity.append([data["solve_mode"], data["verification_id"]])
    if "spatial" in data:
        identity.append(data["spatial"])
    with Session(bind) as db:
        row = _save_record(db, case_id, RUN, snapshot_request_key("chain-run:", identity), data)
        return {"id": row.id, **data}


def _execute_graph(bind, case_id, graph, registry, task_id=None, *, checkpoints, verification=None):
    """Execute the same registered stages and spatial checks in either store.

    Each stage commits its inputs and outputs on bind to resolve downstream
    references. Live previews therefore supply an isolated in-memory bind.
    """
    # A private namespace forces every solver through its normal validation
    # and calculation path. A later live preview can reuse its unedited nodes.
    recompute = checkpoints.fresh
    if recompute:
        verification = uuid4().hex
    nodes = {node.uid: node for node in graph.nodes}
    dependencies = defaultdict(list)
    for edge in graph.edges:
        dependencies[edge.to_node].append(edge)
    receipts = {}
    order = execution_order(graph.nodes, graph.edges)
    for uid in order:
        node = nodes[uid]
        step = receipts[uid] = {"uid": uid, "status": "blocked"}
        if not _task_running(bind, case_id, task_id):
            step["message"] = "任务已停止，此阶段未运行。"
            continue
        try:
            if isinstance(node, LayoutNode):
                step.update(_save_layout(bind, case_id, node, verification))
                step["status"] = step["model_status"] if step["model_status"] in {"needs_input", "partial"} else "completed"
                continue
            study, provider = _method(node, registry)
            sources = {name: value.model_dump(mode="json", exclude_defaults=True) for name, value in node.connections.items()}
            missing = []
            for edge in dependencies[uid]:
                source = receipts[edge.from_node]
                reference = "revision_id" if source.get("revision_id") else "run_id"
                identifier = source.get("revision_id") or source.get("study_run_id")
                if not identifier or edge.from_port not in source.get("outputs", {}):
                    missing.append({"node": edge.from_node, "port": edge.from_port, "input": edge.to_input})
                    continue
                sources[edge.to_input] = {reference: identifier, "port": edge.from_port, "registration": edge.registration}
            if missing:
                step.update(blocked_by=missing, message="一个或多个上游阶段未发布所需输出。")
                continue
            result = run_study(bind, case_id, study, provider, node.inputs, task_id, connections=sources,
                               verification=(verification, uid) if verification else None)
            archived = result["study_record"]
            status = result.get("status", "completed")
            step.update(status=status, study_run_id=archived["id"], outputs=_stage_outputs(result),
                        connections=archived["connections"], execution=archived["execution"])
            for key in ("summary", "message", "warnings"):
                if result.get(key):
                    step[key] = result[key]
        except ValidationError as exc:
            issues = [{"field": ".".join(map(str, item["loc"])),
                       "message": item["msg"].removeprefix("Value error, ")}
                      for item in exc.errors(include_input=False, include_url=False, include_context=False)]
            step.update(status="failed", issues=issues, message="\n".join(
                " · ".join(part for part in (item["field"], item["message"]) if part) for item in issues))
        except (ValueError, StudyFailure) as exc:
            step.update(status="failed", message=str(exc))
    steps = list(receipts.values())
    used = {edge.from_node for edge in graph.edges}
    terminal = [step for step in steps if step["uid"] not in used]
    good = {"completed", "ok", "converged"}
    incomplete = [step["uid"] for step in terminal if step["status"] not in good]
    failed = [step["uid"] for step in steps if step["status"] not in good | {"partial"}]
    status = "completed" if not incomplete and all(step["status"] in good for step in steps) else "partial"
    if failed and not any(step.get("study_run_id") or step.get("revision_id") for step in steps):
        status = "blocked"
    data = {"status": status, "nodes": steps, "incomplete_endpoints": incomplete,
            "solve_mode": "full" if recompute else "incremental",
            "warnings": [step["uid"] for step in steps if step["status"] == "partial" or step.get("model_status") == "partial"]}
    if verification:
        data["verification_id"] = verification
    fields = {}
    if graph.physical_links or any(supports_spatial_snapshot(node) for node in graph.nodes):
        ids = {step["uid"]: step["study_run_id"] for step in steps if step.get("study_run_id")}
        with Session(bind) as db:
            saved = {row.id: row.content for row in db.query(GeneratedContent)
                     .filter(GeneratedContent.case_id == case_id, GeneratedContent.id.in_(ids.values()))}
        records = {uid: saved[rid] for uid, rid in ids.items() if rid in saved}
        spatial, fields = run_spatial_snapshot(graph, order, records, lambda: _task_running(bind, case_id, task_id),
                                               checkpoints=checkpoints)
        if report := checkpoints.report():
            data["section_grids"] = report
        if spatial is not None:
            data["spatial"] = spatial
            if spatial["status"] != "completed" and status == "completed":
                data["status"] = "partial"
    return data, fields
