"""Re-evaluate an edited layout without producing case history or new references."""
from threading import BoundedSemaphore

from pydantic import Field
from sqlalchemy import create_engine, select
from sqlalchemy.pool import StaticPool

from ..models import GeneratedContent, InventoryItem
from ..study_api import ResultReference, StrictInput
from ..study_compat import MODEL_REVISION
from ..version import APP_NAME, provider_display_name
from .chain_graph import (LayoutNode, SystemChain, _execute_graph, _method,
                          read_chain, read_run)
from .project_outputs import ProjectReference
from .sampled_field import SampledField
from .section_cache import SectionCheckpoints


class ChainPreview(StrictInput):
    base_id: int = Field(gt=0)
    graph: SystemChain


class PreviewBusy(RuntimeError):
    pass


# Do not let multiple tabs queue an arbitrary number of large spatial solves.
_capacity = BoundedSemaphore(2)


def _edited_graph(base, draft):
    # Keep all bindings, channel identities, registrations and operating points.
    # A different graph needs its own explicit first execution.
    exclude = {"nodes": {"__all__": {"project"}}}
    if base.model_dump(mode="json", exclude=exclude) != draft.model_dump(mode="json", exclude=exclude):
        raise ValueError("自动复算仅适用于原工况下的光路编辑。阶段、接线或工况已变更，请保存并执行全链路。")
    # A JSON round-trip through JavaScript can turn 1.0 into 1. Preserve the
    # original typed study inputs and never accept a changed method or source.
    nodes = [original.model_copy(update={"project": edited.project})
             if isinstance(original, LayoutNode) else original
             for original, edited in zip(base.nodes, draft.nodes)]
    return base.model_copy(update={"nodes": nodes})


def _dependencies(graph, registry):
    revisions, studies, stock = set(), set(), set()
    for node in graph.nodes:
        if isinstance(node, LayoutNode):
            project = node.project
            parts = [project, *project.incident_paths]
            stock.update(part.inventory_id for path in parts for part in path.parts if part.inventory_id is not None)
            optics = [e for path in [project.system, *project.incident_paths] for e in path.elements]
            if project.network:
                optics.extend(device.model for device in project.network.components)
            for element in optics:
                recipe = getattr(element, "prescription", None)
                if recipe and provider_display_name(recipe.provider) != APP_NAME:
                    raise ValueError("此光路包含外部器件模型，请手动执行全链路。")
            continue
        study, provider = _method(node, registry)
        if provider != APP_NAME or study.uses_original_files:
            raise ValueError("此链路需要外部求解器或原始文件，请手动执行全链路。")
        for source in node.connections.values():
            if isinstance(source, ProjectReference):
                revisions.add(source.revision_id)
            elif isinstance(source, ResultReference):
                studies.add(source.run_id)
            else:
                raise ValueError("此链路引用了原始数据表，请手动执行全链路。")
    return revisions, studies, stock


def _seed(db, case_id, bind, graph, last_run, registry):
    revisions, studies, stock = _dependencies(graph, registry)
    # Retain the exact IDs and solver cache keys of this run's dependencies.
    # A changed layout gets a new local ID, so its former consumers cannot hit
    # the cache. An unchanged oscillator can supply a moved downstream lens.
    cache = {step[key] for step in last_run["nodes"] for key in ("revision_id", "study_run_id")
             if step.get(key)}
    rows = GeneratedContent.__table__
    columns = (rows.c.id, rows.c.case_id, rows.c.content_type, rows.c.operation_key, rows.c.content)
    records = db.execute(select(*columns).where(
        rows.c.case_id == case_id, rows.c.id.in_(cache | revisions | studies),
        rows.c.content_type.in_(("optical_project", "optical_snapshot", "scientific_study"))
    )).mappings().all()
    available = {row["id"]: row["content_type"] for row in records}
    if any(available.get(i) not in {"optical_project", "optical_snapshot"} for i in revisions) or any(
            available.get(i) != "scientific_study" for i in studies):
        # Check references before scratch IDs can be allocated.
        raise ValueError("当前工程中缺少所引用的光路版本或计算记录。请核对上游输入。")
    with bind.begin() as scratch:
        rows.create(scratch)
        if records:
            scratch.execute(rows.insert(), [dict(row) for row in records])
        if stock:
            inventory = InventoryItem.__table__
            inventory.create(scratch)
            items = db.execute(select(inventory.c.id, inventory.c.name, inventory.c.category)
                               .where(inventory.c.id.in_(stock))).mappings()
            # Layout evaluation checks that mounted components still exist.
            # The frozen project owns their actual optical parameters.
            values = [dict(item) for item in items]
            if len(values) != len(stock):
                raise ValueError("光路绑定的库存元件不存在，请核对绑定。")
            scratch.execute(inventory.insert(), values)


def _preview_response(base_id, data, fields):
    # None of the scratch-store IDs are valid links or evidence in the case.
    for step in data["nodes"]:
        for key in ("revision_id", "study_run_id", "connections"):
            step.pop(key, None)
        for item in step.get("outputs", {}).values():
            item["port"].get("condition_values", {}).pop(MODEL_REVISION, None)
    intensities = {uid: SampledField.model_validate(field).measurement(include_intensity=True)
                   for uid, field in fields.items()}
    return {"preview": True, "base_id": base_id, **data, "receiver_intensities": intensities}


def preview_chain(db, case_id, request, registry):
    base = read_chain(db, case_id, request.base_id)
    if not base["last_run"]:
        raise ValueError("当前系统版本尚未执行，请先保存并执行全链路。")
    graph = _edited_graph(SystemChain.model_validate(base["graph"]), request.graph)
    if not _capacity.acquire(blocking=False):
        raise PreviewBusy("已有多项整机复算正在进行，请稍后重试。")
    try:
        last = read_run(db, case_id, request.base_id, base["last_run"]["id"])
        # The ordinary executor commits each stage in independent sessions.
        # A transaction on the live case would not isolate those commits.
        bind = create_engine("sqlite://", poolclass=StaticPool)
        try:
            _seed(db, case_id, bind, graph, last, registry)
            data, fields = _execute_graph(bind, case_id, graph, registry,
                                          checkpoints=SectionCheckpoints.for_case(db, case_id),
                                          verification=last.get("verification_id"))
            return _preview_response(request.base_id, data, fields)
        finally:
            bind.dispose()
    finally:
        _capacity.release()
