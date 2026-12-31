"""Pure Pydantic schemas for SystemChain DAG & table/port references (zero DB/openpyxl/PIL imports)."""
from __future__ import annotations

from collections import defaultdict
import math
from typing import Annotated, Literal

from pydantic import Field, FiniteFloat, model_validator

from ..study_api import ResultReference, StrictInput
from .chain_channels import generated_at
from .project_outputs import ProjectReference
from .project_schema import OpticalProject

Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")]


class InspectMeasurement(StrictInput):
    attachment_id: int = Field(gt=0)
    sheet: str = Field(default="", max_length=160)
    delimiter: Literal["auto", "comma", "tab", "semicolon", "whitespace", "single"] = "auto"
    decimal_mark: Literal["auto", ".", ","] = "auto"
    first_row: int | None = Field(default=None, ge=1, le=100_000_000)
    last_row: int | None = Field(default=None, ge=1, le=100_000_000)
    x_lower: float | None = Field(default=None, description="Inclusive lower bound in the original x column's units.")
    x_upper: float | None = Field(
        default=None, description="Inclusive upper bound, applied to every record in acquisition order."
    )
    x_column: int | Literal["auto"] | None = Field(
        default="auto", description="1-based column, null for source record number."
    )
    y_column: int | None = Field(
        default=None, ge=1, le=16384, description="1-based column. Omit for a suggested numerical column."
    )

    @model_validator(mode="after")
    def check_selection(self):
        if isinstance(self.x_column, int) and not 1 <= self.x_column <= 16384:
            raise ValueError("横轴列号须在 1 至 16384 之间。")
        if self.last_row and self.first_row and self.last_row < self.first_row:
            raise ValueError("末行不能早于首行。")
        if self.x_lower is not None and self.x_upper is not None and self.x_upper < self.x_lower:
            raise ValueError("横轴上限不能小于下限。")
        return self


class SelectedTable(InspectMeasurement):
    delimiter: Literal["comma", "tab", "semicolon", "whitespace", "single"]
    decimal_mark: Literal[".", ","]
    first_row: int = Field(ge=1, le=100_000_000)
    x_column: int | None
    y_column: int | None = Field(default=None, ge=1, le=16384)


class Calibration(StrictInput):
    gain: float
    offset: float = 0
    note: str = Field(default="", max_length=500)


class FileColumnReference(StrictInput):
    table: SelectedTable
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    column: int = Field(ge=1, le=16384)
    unit: str | None = Field(
        default=None,
        min_length=1,
        description="Required original unit for a physical series. Omit for a declared sequence of text labels.",
    )
    omit_incomplete_rows: bool = False
    calibration: Calibration | None = Field(
        default=None,
        description="Values in the source unit become gain * raw + offset before unit conversion.",
    )
    registration: str = Field(
        default="",
        max_length=500,
        description="When combining measurements from different sources, explain how rows correspond.",
    )
    condition_values: dict[str, float | str] = Field(
        default_factory=dict,
        description="Documented conditions of this measurement, keyed and expressed as declared by the input port.",
    )
    condition_note: str = Field(default="", max_length=500, description="Location or source of the documented conditions.")


InputSource = ResultReference | FileColumnReference | ProjectReference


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


class StageOutput(StrictInput):
    node: Identifier
    port: str
    channel_uid: str
    wavelength_nm: float = Field(gt=0)
    continuous: bool = False


class LayoutNode(ChainNode):
    kind: Literal["layout"]
    project: OpticalProject
    stage_type: str | None = Field(default=None, exclude_if=lambda v: v is None)
    stage_output: StageOutput | None = Field(default=None, exclude_if=lambda v: v is None)


class RamanFieldBinding(StrictInput):
    layout_uid: Identifier
    element_uid: str = Field(min_length=1, max_length=100)
    stokes_path_uid: str = Field(min_length=1, max_length=100)
    pump_index: FiniteFloat = Field(ge=1, le=5)
    stokes_index: FiniteFloat = Field(ge=1, le=5)
    index_basis: str = Field(default="", max_length=1000)


class CrystalFieldBinding(StrictInput):
    element_uid: str = Field(min_length=1)
    refractive_indices: list[float] = Field(min_length=2, max_length=3)
    walkoff_xy_mrad: list[tuple[float, float]] | None = None
    seed_radius_mm: float = Field(gt=0)
    spectator_index_model: str | None = None
    orientation: dict | None = Field(default=None, exclude_if=lambda v: v is None)


class StudyNode(ChainNode):
    kind: Literal["study"]
    method: str = Field(min_length=1, max_length=160)
    provider: str | None = Field(default=None, max_length=160)
    version: str | None = Field(default=None, max_length=80)
    section: Identifier | None = Field(
        default=None, description="Optical section this calculation describes, for the workbench display."
    )
    inputs: dict = Field(default_factory=dict)
    crystal_field: CrystalFieldBinding | None = Field(default=None, exclude_if=lambda v: v is None)
    connections: dict[str, InputSource] = Field(
        default_factory=dict,
        description="Optional existing case-scoped typed references. Internal edges are declared on the graph.",
    )
    field_binding: RamanFieldBinding | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="For a single seeded Raman cascade: bind the actual material segment and external coherent Stokes path. Indexes refer to the two optical frequencies in that segment.",
    )


class ChainEdge(StrictInput):
    from_node: Identifier
    from_port: str = Field(min_length=1, max_length=2600, description="Exact published port of the upstream layout or calculation.")
    to_node: Identifier
    to_input: str = Field(min_length=1, max_length=200)
    registration: str = Field(
        default="",
        max_length=500,
        description="Reference planes, axes, wave channel identity and assumptions required by the input contract.",
    )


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
