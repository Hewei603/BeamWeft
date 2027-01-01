"""Unified Headless Optical Bench runtime driving ``beamweft-core`` with zero database dependency.

One single bench representation (pure versioned JSON, 100% interchangeable with
Desktop Workbench ``SystemChain`` / ``OpticalProject``) grows seamlessly from
element #1 (e.g., an 808 nm NA 0.22 pump) through a composite-crystal Q-switched
resonator, 45-degree fold mirror, KTP SHG (532 nm), LBO SFG (355 nm), and UV
collimation/receiver — with real-time push to the local 3D/2D live viewer.
"""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
import csv
import html as _html
import io
import json
import math
from pathlib import Path
import time
from typing import Any

from app.physics import beam as B
from app.physics.gain_medium import load_laser_media, resolve_medium_preset
from app.physics.materials import index_info, load_materials
from app.physics.misalignment import cavity_misalignment
from app.physics.paraxial_elements import ParaxialCavity, analyze_paraxial_system
from app.physics.thermo_resonator import intracavity_probes, resolve_thermal_boundary
from app.physics.toolkit import run_coating_tmm, run_phase_match
from app.workbench.alignment_study import Alignment, Cavity
from app.workbench.chain_builder import (
    AMP,
    COMPRESS,
    CONVERT,
    DETECT,
    OSC,
    LaserChainSpec,
)
from app.workbench.chain_spatial import THERMAL_METHODS, run_spatial_snapshot, supports_spatial_snapshot
from app.workbench.crystal_drive import CRYSTAL_DRIVE
from app.workbench.laser_dynamics_studies import LASER_DYNAMICS_STUDIES
from app.workbench.nonlinear_power import NONLINEAR_POWER_STUDIES, _integral
from app.workbench.observation import OpticalLayout, analyze_layout, analyze_sections
from app.workbench.optics import scan_system, scan_system_2d
from app.workbench.passive_q import PASSIVE_Q
from app.workbench.project_outputs import published_project_outputs
from app.workbench.pulse_amplifier import AMPLIFIER_STUDY
from app.workbench.pulse_surface_load import SURFACE_LOAD
from app.workbench.resonant_conversion import RESONANT_CONVERSION
from app.workbench.sampled_field import SampledField
from app.workbench.saved_thermal_cavity import SAVED_THERMAL_CAVITY, RodLaserConditions, SavedCavityStudy, resolve_cavity
from app.workbench.chain_adapters import CHAIN_ADAPTER_STUDIES
from app.workbench.stage_waveforms import STAGE_WAVEFORMS
from app.workbench.thermo_laser_study import COUPLED_LASER, CRYSTAL_HEATING, CoupledLaserScan, run_coupled_scan
from app.workbench.ultrafast import ULTRAFAST

from .compact import compact_payload, score_search_match
from .viewer import push_to_viewer, push_viewer_event

BENCH_FORMAT = "beamweft.bench.v1"
DEFAULT_SCAN_COUNT2 = 17

# Friendly stage-type aliases so external AI agents and humans don't have to memorize internal strings.
STAGE_TYPE_ALIASES = {
    "oscillator": OSC,
    "cw_or_q_oscillator": OSC,
    "cavity": OSC,
    "source": OSC,
    "amplifier": AMP,
    "mopa": AMP,
    "mopa_amplifier_stage": AMP,
    "conversion": CONVERT,
    "frequency_conversion": CONVERT,
    "frequency_conversion_stage": CONVERT,
    "shg": CONVERT,
    "sfg": CONVERT,
    "thg": CONVERT,
    "dfg": CONVERT,
    "compressor": COMPRESS,
    "dispersion": COMPRESS,
    "ultrafast_dispersion_stage": COMPRESS,
    "delivery": DETECT,
    "receiver": DETECT,
    "collimator": DETECT,
    "delivery_and_receiver_stage": DETECT,
}


def _build_headless_studies() -> dict[str, Any]:
    """Assemble all pure in-memory scientific studies (zero SQLAlchemy dependency)."""
    studies = [
        COUPLED_LASER,
        CRYSTAL_HEATING,
        SAVED_THERMAL_CAVITY,
        CRYSTAL_DRIVE,
        SURFACE_LOAD,
        PASSIVE_Q,
        AMPLIFIER_STUDY,
        *LASER_DYNAMICS_STUDIES,
        *NONLINEAR_POWER_STUDIES,
        *ULTRAFAST,
        *RESONANT_CONVERSION,
        *CHAIN_ADAPTER_STUDIES,
        *STAGE_WAVEFORMS,
    ]
    return {s.name: s for s in studies}


HEADLESS_STUDIES = _build_headless_studies()


def _extract_path(data: Any, path: str) -> Any:
    current = data
    for part in path.split("."):
        if isinstance(current, list):
            current = current[int(part)]
        elif isinstance(current, dict):
            current = current[part]
        else:
            raise KeyError(f"Cannot traverse '{part}' on {type(current).__name__}")
    return current


def _execution_order(nodes: list[Any], edges: list[Any]) -> list[str]:
    by_uid = {n.uid: n for n in nodes}
    deps: dict[str, set[str]] = {n.uid: set() for n in nodes}
    for e in edges:
        if e.to_node in deps and e.from_node in by_uid:
            deps[e.to_node].add(e.from_node)
    order: list[str] = []
    remaining = [n.uid for n in nodes]
    visited: set[str] = set()
    while remaining:
        progressed = False
        for uid in list(remaining):
            if deps[uid] <= visited:
                order.append(uid)
                visited.add(uid)
                remaining.remove(uid)
                progressed = True
        if not progressed:
            raise ValueError("Circular dependency in optical bench graph.")
    return order


def _normalize_stage(stage: dict[str, Any]) -> dict[str, Any]:
    s = deepcopy(stage)
    raw_type = str(s.get("type") or s.get("kind") or s.get("template") or OSC).strip()
    canonical = STAGE_TYPE_ALIASES.get(raw_type.lower(), raw_type)
    s["type"] = canonical
    s.pop("kind", None)
    s.pop("template", None)
    if raw_type.lower() in ("shg", "sfg", "thg", "dfg") and not s.get("operation"):
        s["operation"] = raw_type.lower()
    return s


def _build_stage_outputs(study: Any, output: dict[str, Any]) -> dict[str, Any]:
    """Compute scalar & state outputs matching ``chain_graph._stage_outputs``."""
    published: dict[str, Any] = {}
    for port_path, port in (study.output_ports or {}).items():
        try:
            val = _extract_path(output, port_path)
        except (KeyError, IndexError, ValueError, TypeError):
            continue
        if val is None:
            continue
        published[port_path] = {"port": port.model_dump(mode="json"), "value": val}
    for table_path, row_spec in (study.row_outputs or {}).items():
        rows = output.get(table_path)
        if not isinstance(rows, list):
            continue
        for idx, row in enumerate(rows):
            if not isinstance(row, dict):
                continue
            if row_spec.where and any(row.get(k) != v for k, v in row_spec.where.items()):
                continue
            for col_name, port in row_spec.columns.items():
                if col_name in row and row[col_name] is not None:
                    full_path = f"{table_path}.{idx}.{col_name}"
                    published[full_path] = {"port": port.model_dump(mode="json"), "value": row[col_name]}
    return published


def _validate_thermal_rows(graph) -> dict[str, int]:
    """Use the published stage port (pulsed) or the power adapter edge (CW), even without a receiver."""
    selected = {}
    for node in graph.nodes:
        if node.kind != "study" or node.method not in THERMAL_METHODS:
            continue
        ports = {n.stage_output.port for n in graph.nodes
                 if n.kind == "layout" and n.stage_output and n.stage_output.node == node.uid}
        ports.update(e.from_port for e in graph.edges if e.from_node == node.uid)
        if len(ports) != 1:
            raise ValueError(f"{node.uid}: expected one routed pump_row")
        table, index, column = ports.pop().split(".")
        if table != "rows" or not index.isdecimal() or column not in {"cw_output_w", "power_waveform"}:
            raise ValueError(f"{node.uid}: invalid pump_row output port")
        row = int(index)
        if node.method == SAVED_THERMAL_CAVITY.name:
            powers = RodLaserConditions.model_validate(node.inputs["conditions"]).pump_powers_w
            if row >= len(powers):
                raise ValueError(f"{node.uid}: pump_row {row} outside {len(powers)} operating points")
        selected[node.uid] = row
    return selected


def _waveform_mean_w(energy_j, time_ns, continuous, rate_hz):
    if energy_j is None:
        return None
    if continuous:
        return energy_j / ((time_ns[-1] - time_ns[0]) * 1e-9)
    return energy_j * rate_hz if rate_hz is not None else None


def _pulse_fwhm_ns(time_ns: list[float], power_w: list[float]) -> float | None:
    if not time_ns or not power_w or len(time_ns) != len(power_w):
        return None
    peak = max(power_w)
    if peak <= 0:
        return None
    half = 0.5 * peak
    above = [i for i, p in enumerate(power_w) if p >= half]
    if not above or power_w[0] > half or power_w[-1] > half:
        return None
    i0, i1 = above[0], above[-1]
    t0 = time_ns[i0]
    if i0 > 0 and power_w[i0] > power_w[i0 - 1]:
        frac = (half - power_w[i0 - 1]) / (power_w[i0] - power_w[i0 - 1])
        t0 = time_ns[i0 - 1] + frac * (time_ns[i0] - time_ns[i0 - 1])
    t1 = time_ns[i1]
    if i1 + 1 < len(power_w) and power_w[i1] > power_w[i1 + 1]:
        frac = (half - power_w[i1]) / (power_w[i1 + 1] - power_w[i1])
        t1 = time_ns[i1] + frac * (time_ns[i1 + 1] - time_ns[i1])
    return float(max(0.0, t1 - t0))


def _wavelength_nm(value):
    wl = float(value)
    if not math.isfinite(wl) or wl <= 0:
        raise ValueError("wavelength_nm must be positive and finite.")
    return wl


def _max_items(model, field):
    return next(m.max_length for m in model.model_fields[field].metadata if hasattr(m, "max_length"))


class OpticalBench:
    """Single unified Headless optical bench session (pure JSON + in-memory physics solver)."""

    def __init__(self, title: str = "Untitled Laser Bench", wavelength_nm: float = 1064.0,
                 viewer_url: str | None = None):
        self.title = title
        self.wavelength_nm = _wavelength_nm(wavelength_nm)
        self.stages: list[dict[str, Any]] = []
        self.viewer_url = viewer_url
        self.auto_discover_viewer = True
        self.compiled_graph: dict[str, Any] | None = None
        self._thermal_rows: dict[str, int] = {}
        self.analyses_by_node: dict[str, Any] = {}
        self.run_result: dict[str, Any] | None = None
        self.spatial_result: dict[str, Any] | None = None
        self.receiver_intensity: dict[str, Any] = {}
        self.records: dict[str, dict[str, Any]] = {}
        self.summary: dict[str, Any] | None = None
        self.events: list[dict[str, Any]] = []
        # Mission Control telemetry (zero impact on physics solver or compact MCP return payloads)
        self.revision: int = 0
        self.solve_seq: int = 0
        self.client_name: str = "BeamWeft"
        self.active_op: dict[str, Any] | None = None
        self.operations: list[dict[str, Any]] = []
        self.canvas_events: list[dict[str, Any]] = []
        self.studies: list[dict[str, Any]] = []
        self.active_probe: dict[str, Any] | None = None
        self.stage_progress: dict[str, str] = {}
        self._op_seq: int = 0
        self._history: list[dict[str, Any]] = []

    def _record_event(self, action: str, detail: str) -> None:
        self.events.append({"ts": round(time.time(), 3), "action": action, "detail": detail})
        if len(self.events) > 40:
            self.events = self.events[-40:]

    def _bump_revision(self) -> int:
        self.revision += 1
        return self.revision

    def _make_snapshot_entry(self, *, snapshot_id: str, seq: int, op_id: str, tool: str, label: str) -> dict[str, Any]:
        return {
            "snapshot_id": snapshot_id,
            "seq": seq,
            "op_id": op_id,
            "tool": tool,
            "label": label,
            "ts": round(time.time(), 3),
            "title": self.title,
            "revision": self.revision,
            "graph": deepcopy(self.compiled_graph),
            "analysesByNode": deepcopy(self.analyses_by_node),
            "run": deepcopy(self.run_result),
            "spatial": deepcopy(self.spatial_result),
            "summary": deepcopy(self.summary),
            "receiverIntensity": deepcopy(self.receiver_intensity),
            "activeProbe": deepcopy(self.active_probe),
        }

    def history_index(self) -> list[dict[str, Any]]:
        rows = []
        for snap in self._history:
            summary = snap.get("summary") or {}
            osc = summary.get("oscillator") or {}
            recs = summary.get("receivers") or []
            last_rec = recs[-1] if recs else {}
            rows.append({
                "snapshot_id": snap["snapshot_id"],
                "seq": snap["seq"],
                "op_id": snap["op_id"],
                "tool": snap["tool"],
                "label": snap["label"],
                "ts": snap["ts"],
                "revision": snap["revision"],
                "status": summary.get("status") or ("preview" if snap.get("graph") else "empty"),
                "osc_w": osc.get("average_power_w"),
                "f_th_mm": osc.get("thermal_focal_mm"),
                "out_nm": last_rec.get("wavelength_nm") or osc.get("wavelength_nm"),
                "out_w": last_rec.get("average_power_w") if last_rec.get("average_power_w") is not None else osc.get("average_power_w"),
            })
        return rows

    def _record_canvas_event(
        self,
        *,
        op_id: str,
        tool: str,
        title: str,
        status: str,
        action_kind: str,
        parent_rev: int | None = None,
        run_id: int | None = None,
    ) -> None:
        now_ms = int(time.time() * 1000)
        entry = {
            "operation_id": op_id,
            "name": tool,
            "title": title,
            "status": status,
            "outcome": status if status != "running" else None,
            "stopping": False,
            "canvas": {
                "at_ms": now_ms,
                "kind": "chain",
                "action": action_kind,
                "version": max(1, self.revision),
                "parent": parent_rev if parent_rev and parent_rev > 0 else None,
                "run": run_id,
            },
        }
        self.canvas_events = [e for e in self.canvas_events if e.get("operation_id") != op_id]
        self.canvas_events.append(entry)
        if len(self.canvas_events) > 16:
            self.canvas_events = self.canvas_events[-16:]

    def begin_operation(
        self,
        *,
        tool: str,
        category: str,
        label: str,
        args_preview: dict[str, Any] | None = None,
        client: str | None = None,
        action_kind: str = "read",
        stage_uid: str | None = None,
        push: bool = True,
    ) -> tuple[str, int, int]:
        """Record the start of an MCP/CLI operation and immediately notify the Live Viewer."""
        if client:
            self.client_name = client
        self._op_seq += 1
        seq = self._op_seq
        op_id = f"op_{seq:03d}_{int(time.time() * 1000) % 100000}"
        now_ms = int(time.time() * 1000)
        parent_rev = self.revision
        record: dict[str, Any] = {
            "op_id": op_id,
            "seq": seq,
            "tool": tool,
            "category": category,
            "label": label,
            "client": self.client_name,
            "status": "running",
            "started_at_ms": now_ms,
            "ended_at_ms": None,
            "duration_ms": None,
            "args_preview": args_preview or {},
            "diff": [],
            "result_summary": "",
            "stage_uid": stage_uid,
            "snapshot_id": None,
        }
        self.active_op = record
        self.operations.append(record)
        if len(self.operations) > 40:
            self.operations = self.operations[-40:]
        self._record_canvas_event(
            op_id=op_id,
            tool=tool,
            title=label,
            status="running",
            action_kind=action_kind,
            parent_rev=parent_rev,
        )
        if push and (self.viewer_url or self.auto_discover_viewer):
            push_viewer_event(
                {
                    "clientName": self.client_name,
                    "activeOp": record,
                    "operations": self.operations,
                    "canvasEvents": self.canvas_events,
                },
                url=self.viewer_url,
            )
        return op_id, seq, parent_rev

    def finish_operation(
        self,
        op_id: str,
        *,
        status: str = "completed",
        duration_ms: int = 0,
        result_summary: str = "",
        diff: list[dict[str, Any]] | None = None,
        action_kind: str = "read",
        parent_rev: int | None = None,
        stage_uid: str | None = None,
        capture_snapshot: bool = False,
        study: dict[str, Any] | None = None,
        probe: dict[str, Any] | None = None,
        full_sync: bool = False,
    ) -> dict[str, Any] | None:
        """Finalize an operation, attach Diff/Study/Probe/Snapshot, and broadcast to the Live Viewer."""
        now_ms = int(time.time() * 1000)
        target = next((o for o in reversed(self.operations) if o.get("op_id") == op_id), None)
        snap_payload = None
        if target is not None:
            target["status"] = status
            target["ended_at_ms"] = now_ms
            target["duration_ms"] = int(max(0, duration_ms))
            target["result_summary"] = result_summary
            if diff is not None:
                target["diff"] = diff
            if stage_uid:
                target["stage_uid"] = stage_uid
            if capture_snapshot:
                sid = f"snap_{target['seq']:03d}"
                target["snapshot_id"] = sid
                snap_payload = self._make_snapshot_entry(
                    snapshot_id=sid,
                    seq=target["seq"],
                    op_id=op_id,
                    tool=target["tool"],
                    label=target["label"],
                )
                self._history.append(snap_payload)
                if len(self._history) > 20:
                    self._history = self._history[-20:]
        if self.active_op and self.active_op.get("op_id") == op_id:
            self.active_op = None
        if study is not None:
            study_entry = {**study, "op_id": op_id, "ts": round(time.time(), 3)}
            if stage_uid is not None:
                study_entry["stage_uid"] = stage_uid
            self.studies.append(study_entry)
            if len(self.studies) > 12:
                self.studies = self.studies[-12:]
        if probe is not None:
            self.active_probe = {**probe, "op_id": op_id, "at_ms": now_ms}
        run_id = (self.run_result or {}).get("id") if action_kind == "solve" else None
        self._record_canvas_event(
            op_id=op_id,
            tool=target["tool"] if target else "mcp",
            title=target["label"] if target else "MCP",
            status=status,
            action_kind=action_kind,
            parent_rev=parent_rev,
            run_id=run_id,
        )
        if full_sync:
            self.sync_viewer(capture_snapshot=snap_payload)
        elif self.viewer_url or self.auto_discover_viewer:
            patch_body: dict[str, Any] = {
                "clientName": self.client_name,
                "activeOp": self.active_op,
                "operations": self.operations,
                "canvasEvents": self.canvas_events,
                "studies": self.studies,
                "activeProbe": self.active_probe,
                "events": self.events,
                "historyIndex": self.history_index(),
            }
            if snap_payload is not None:
                patch_body["_captureSnapshot"] = snap_payload
            push_viewer_event(patch_body, url=self.viewer_url)
        return target

    def reset(self, *, title: str | None = None, wavelength_nm: float | None = None) -> dict[str, Any]:
        wl = self.wavelength_nm if wavelength_nm is None else _wavelength_nm(wavelength_nm)
        self._compile_preview([], wavelength_nm=wl)
        self.studies.clear()
        if title is not None:
            self.title = title
        self._bump_revision()
        self._record_event("bench_create", f"Created bench '{self.title}' ({self.wavelength_nm:g} nm)")
        self.sync_viewer()
        return self.inspect()

    def set_elements(
        self,
        elements: list[dict[str, Any]],
        *,
        mode: str = "standing_wave",
        wavelength_nm: float | None = None,
        stage_uid: str = "bench_main",
        label: str | None = None,
        operation: str | None = None,
        pump: dict[str, Any] | None = None,
        fiber: dict[str, Any] | None = None,
        input_radius_mm: float | None = None,
        inputs: dict[str, Any] | None = None,
        thermal: bool | None = None,
    ) -> dict[str, Any]:
        """Set or replace elements on the bench (works identically for single-stage or stage 1 of a laser)."""
        wl = self.wavelength_nm if wavelength_nm is None else _wavelength_nm(wavelength_nm)
        stage: dict[str, Any] = {
            "type": OSC,
            "uid": stage_uid,
            "label": label or self.title,
            "wavelength_nm": wl,
            "mode": mode,
            "elements": deepcopy(elements),
        }
        if operation is not None:
            stage["operation"] = operation
        elif mode == "single_pass":
            stage["operation"] = "injected"
        if thermal is not None:
            stage["thermal"] = thermal
        elif mode == "single_pass":
            stage["thermal"] = False
        if pump is not None:
            stage["pump"] = deepcopy(pump)
        if inputs is not None:
            stage["inputs"] = deepcopy(inputs)
        if fiber is not None and mode == "single_pass":
            core_um = float(fiber["core_diameter_um"])
            na = float(fiber["na"])
            r_mm = core_um / 2000.0
            m2 = max(1.0, math.pi * r_mm * na / (wl * 1e-6))
            stage["project"] = {
                "title": stage["label"],
                "system": {
                    "mode": "single_pass",
                    "wavelength_nm": wl,
                    "source": {"tangential": {"radius_mm": r_mm, "wavefront": "waist", "m2": m2}},
                    "elements": deepcopy(elements),
                },
            }
            stage.pop("elements", None)
        elif input_radius_mm is not None:
            stage["input_radius_mm"] = float(input_radius_mm)

        self._put_stage(stage, replace=True, index=0, wavelength_nm=wl)
        self._bump_revision()
        self._record_event("bench_set_elements", f"Updated '{stage_uid}' ({len(elements)} elements, {mode})")
        self.sync_viewer()
        return self.inspect()

    def add_stage(self, stage: dict[str, Any], *, replace: bool = True) -> dict[str, Any]:
        """Append (or update by uid) a physical stage on the unified bench."""
        normalized = _normalize_stage(stage)
        uid = self._put_stage(normalized, replace=replace, index=len(self.stages))
        self._bump_revision()
        self._record_event("bench_add_stage", f"Stage '{uid}' ({normalized.get('label') or normalized['type']})")
        self.sync_viewer()
        return self.inspect()

    def _put_stage(self, stage, *, replace, index, wavelength_nm=None):
        stages = self.stages.copy()
        uid = stage.get("uid")
        current = next((i for i, s in enumerate(stages) if s["uid"] == uid), None)
        if current is None:
            stages.insert(index, stage)
        elif replace:
            stages[current] = stage
        else:
            raise ValueError(f"Stage '{uid}' already exists.")
        self._compile_preview(stages, wavelength_nm=wavelength_nm)
        return self.stages[index if current is None else current]["uid"]

    def remove_stage(self, uid: str) -> dict[str, Any]:
        stages = [s for s in self.stages if s["uid"] != uid]
        if len(stages) == len(self.stages):
            raise ValueError(f"Stage '{uid}' not found on bench. Available: {[s.get('uid') for s in self.stages]}")
        self._compile_preview(stages)
        self._bump_revision()
        self._record_event("bench_remove_stage", f"Removed stage '{uid}'")
        self.sync_viewer()
        return self.inspect()

    def _compile_preview(self, stages, *, wavelength_nm=None):
        """Commit the prescription and its cold preview only after all validation succeeds."""
        wl = self.wavelength_nm if wavelength_nm is None else wavelength_nm
        spec = {"title": self.title, "wavelength_nm": wl, "stages": stages}
        graph, uids = LaserChainSpec.model_validate(spec).compile() if stages else (None, [])
        stages = [{**stage, "uid": uid} for stage, uid in zip(stages, uids, strict=True)]
        thermal_rows = _validate_thermal_rows(graph) if graph else {}
        analyses = {n.uid: analyze_layout(n.project) for n in graph.nodes if n.kind == "layout"} if graph else {}
        compiled = graph.model_dump(mode="json", by_alias=True) if graph else None
        if compiled != self.compiled_graph:
            self.studies = [s for s in self.studies if "stage_uid" not in s]
        self.compiled_graph = compiled
        self.stages, self.wavelength_nm = stages, wl
        self.analyses_by_node, self._thermal_rows = analyses, thermal_rows
        self.run_result = self.spatial_result = self.summary = self.active_probe = None
        self.receiver_intensity, self.records, self.stage_progress = {}, {}, {}
        return graph

    def solve(self, *, include_spatial: bool = True) -> dict[str, Any]:
        """Run the complete coupled physics DAG in memory (zero DB) and push to live 3D/2D viewer."""
        if not self.stages:
            raise ValueError("Optical bench is empty. Add elements or stages first.")
        graph = self._compile_preview(self.stages)
        nodes = {n.uid: n for n in graph.nodes}
        deps: dict[str, list[Any]] = defaultdict(list)
        for edge in graph.edges:
            deps[edge.to_node].append(edge)
        order = _execution_order(graph.nodes, graph.edges)

        layout_outputs: dict[str, dict[str, Any]] = {}
        study_outputs: dict[str, dict[str, Any]] = {}
        records: dict[str, dict[str, Any]] = {}
        steps: list[dict[str, Any]] = []
        revision_counter = 0
        self.stage_progress = {uid: "pending" for uid in order}

        def _emit_stage(node_uid: str, st: str, section_uid: str | None = None) -> None:
            self.stage_progress[node_uid] = st
            if section_uid:
                self.stage_progress[section_uid] = st
            if self.viewer_url:
                push_viewer_event({"stageProgress": dict(self.stage_progress)}, url=self.viewer_url)

        for uid in order:
            node = nodes[uid]
            sec = getattr(node, "section", None) or (uid if node.kind == "layout" else None)
            _emit_stage(uid, "running", sec)
            step: dict[str, Any] = {"uid": uid, "status": "blocked"}
            try:
                if node.kind == "layout":
                    revision_counter += 1
                    analysis = self.analyses_by_node[uid]
                    pub = published_project_outputs(
                        {"revision_id": revision_counter, "project": node.project.model_dump(mode="json"), "analysis": analysis},
                        compact=False,
                    )
                    layout_outputs[uid] = pub["outputs"]
                    compact_pub = published_project_outputs(
                        {"revision_id": revision_counter, "project": node.project.model_dump(mode="json"), "analysis": analysis},
                        compact=True,
                    )
                    step.update(
                        revision_id=revision_counter,
                        model_status=analysis.get("status", "completed"),
                        status=analysis.get("status", "completed") if analysis.get("status") in {"needs_input", "partial"} else "completed",
                        outputs=compact_pub["outputs"],
                        warnings=list(analysis.get("scope_warnings") or analysis.get("model_warnings") or []),
                    )
                else:
                    study = HEADLESS_STUDIES.get(node.method)
                    if study is None:
                        raise ValueError(f"Headless solver method '{node.method}' is not registered.")
                    resolved_inputs = deepcopy(node.inputs)
                    missing = []
                    for edge in deps[uid]:
                        from_node = edge.from_node
                        from_port = edge.from_port
                        source_map = layout_outputs.get(from_node) if from_node in layout_outputs else study_outputs.get(from_node)
                        if not source_map or from_port not in source_map:
                            missing.append({"node": from_node, "port": from_port, "input": edge.to_input})
                            continue
                        port_entry = source_map[from_port]
                        val = port_entry["value"]
                        # Handle scalar->series port promotion when target port expects a list (e.g. pump_powers_w).
                        target_port = (study.input_ports or {}).get(edge.to_input)
                        if target_port and target_port.shape == "series" and not isinstance(val, list):
                            val = [val]
                        resolved_inputs[edge.to_input] = deepcopy(val)
                    if missing:
                        step.update(blocked_by=missing, message="上游阶段未发布所需输入端口。")
                        steps.append(step)
                        continue

                    validated = study.inputs.model_validate(resolved_inputs)
                    output = study.compute(validated)
                    records[uid] = {"inputs": validated.model_dump(mode="json"), "output": output}
                    outs = _build_stage_outputs(study, output)
                    study_outputs[uid] = outs
                    # Compact scalar outputs for UI run summary compatibility.
                    compact_outs = {
                        k: {
                            "port": v["port"],
                            **({"value": v["value"]} if isinstance(v["value"], (int, float, str, bool)) else {}),
                        }
                        for k, v in outs.items()
                    }
                    step.update(
                        status=output.get("status", "completed"),
                        method=node.method,
                        outputs=compact_outs,
                        summary=output.get("summary"),
                        warnings=output.get("warnings") or [],
                    )
            except Exception as exc:
                step.update(status="failed", message=str(exc))
            _emit_stage(uid, step["status"], sec)
            steps.append(step)

        used = {e.from_node for e in graph.edges}
        good = {"completed", "ok", "converged"}
        incomplete = [s["uid"] for s in steps if s["uid"] not in used and s["status"] not in good]
        overall = "completed" if not incomplete and all(s["status"] in good for s in steps) else "partial"

        spatial = None
        receiver_intensity: dict[str, Any] = {}
        if include_spatial and (graph.physical_links or any(supports_spatial_snapshot(n) for n in graph.nodes)):
            _emit_stage("__spatial__", "running")
            spatial, saved_fields = run_spatial_snapshot(graph, order, records, lambda: True)
            _emit_stage("__spatial__", (spatial or {}).get("status", "completed"))
            if spatial is not None and spatial.get("status") != "completed" and overall == "completed":
                overall = "partial"
            for ruid, field_doc in (saved_fields or {}).items():
                try:
                    receiver_intensity[ruid] = SampledField.model_validate(field_doc).measurement(include_intensity=True)
                except Exception:
                    pass

        self.records = records
        self.spatial_result = spatial
        self.receiver_intensity = receiver_intensity
        self._bump_revision()
        self.solve_seq += 1
        self.run_result = {
            "id": int(time.time()),
            "chain_id": self.revision,
            "status": overall,
            "nodes": steps,
            "incomplete_endpoints": incomplete,
            "spatial": spatial,
        }
        self.summary = self._build_physics_summary(graph, records, spatial)
        self._record_event("bench_solve", f"Solved '{self.title}' -> {overall}")
        self.sync_viewer()
        return self.summary

    def _build_physics_summary(self, graph: Any, records: dict[str, dict[str, Any]], spatial: dict[str, Any] | None) -> dict[str, Any]:
        """Build a clean, compact, engineer-friendly physics summary (always < 6 KB)."""
        oscillator: dict[str, Any] = {}
        conversions: list[dict[str, Any]] = []
        receivers: list[dict[str, Any]] = []
        continuous = {n.uid for n in graph.nodes if n.kind == "layout" and n.stage_output and n.stage_output.continuous}
        upstream = {e.to_node: e.from_node for e in graph.edges if e.to_input == "waveform"}
        rates: dict[str, float] = {}

        for node in graph.nodes:
            if node.kind != "study" or node.uid not in records:
                continue
            out = records[node.uid]["output"]
            inp = records[node.uid]["inputs"]
            cw = node.section in continuous
            rep_rate_hz = rates.get(upstream.get(node.uid))
            if node.method == "active_q_switch":
                rep_rate_hz = inp["repetition_rate_hz"]
            elif node.method == "passive_q_switch":
                rep_rate_hz = out.get("repetition_rate_hz")
            elif node.method in THERMAL_METHODS:
                row = out["rows"][self._thermal_rows[node.uid]]
                cond = out.get("resolved_conditions", inp["conditions"])
                if cond["operation"] == "active_q":
                    rep_rate_hz = cond["repetition_rate_hz"]
                elif cond["operation"] == "passive_q" and row.get("pulse_energy_mj"):
                    rep_rate_hz = row["output_w"] * 1000 / row["pulse_energy_mj"]
                oscillator = {
                    "node_uid": node.uid,
                    "operation": cond.get("operation"),
                    "wavelength_nm": out.get("wavelength_nm"),
                    "status": row.get("status"),
                    "pump_w": row.get("pump_w"),
                    "absorbed_w": row.get("absorbed_w"),
                    "heat_w": row.get("heat_w"),
                    "average_power_w": row.get("output_w"),
                    "pulse_energy_uj": (row.get("pulse_energy_mj") * 1000.0) if row.get("pulse_energy_mj") is not None else None,
                    "pulse_fwhm_ns": row.get("pulse_fwhm_ns"),
                    "peak_power_kw": (row.get("peak_power_w") / 1000.0) if row.get("peak_power_w") is not None else None,
                    "repetition_rate_khz": (rep_rate_hz / 1000.0) if rep_rate_hz else None,
                    "thermal_power_dioptres": row.get("thermal_power_dioptres"),
                    "thermal_focal_mm": row.get("thermal_focal_mm"),
                    "mode_radius_mm": row.get("mode_radius_mm"),
                    "pump_radius_mm": cond.get("pump_radius_mm"),
                    "output_m2": row.get("output_m2"),
                    "axis_temperature_k": (row.get("profile") or {}).get("axis_k"),
                    "surface_temperature_k": (row.get("profile") or {}).get("surface_k"),
                    "thermal_boundary_model": out.get("thermal_boundary_model"),
                }
            elif node.method == "nonlinear_waveform_cascade":
                wf = out.get("waveform") or {}
                times = wf.get("time_ns") or []
                channels = []
                for ch in wf.get("channels") or []:
                    pw = ch.get("power_w") or []
                    e_j = _integral(times, pw) if times and pw else None
                    channels.append({
                        "channel": ch.get("uid"),
                        "wavelength_nm": ch.get("wavelength_nm"),
                        "energy_uj": (e_j * 1e6) if e_j is not None else None,
                        "average_power_w": _waveform_mean_w(e_j, times, cw, rep_rate_hz),
                        "peak_power_kw": (max(pw) / 1000.0) if pw else None,
                        "fwhm_ns": None if cw else _pulse_fwhm_ns(times, pw),
                    })
                stages_out = out.get("stages") or []
                s0 = stages_out[-1] if stages_out else {}
                conversions.append({
                    "node_uid": node.uid,
                    "section": node.section,
                    "material": (inp.get("stages") or [{}])[-1].get("model", {}).get("material"),
                    "process": (inp.get("stages") or [{}])[-1].get("model", {}).get("process"),
                    "conversion_efficiency_pct": (s0.get("energy_conversion_efficiency") * 100.0) if s0.get("energy_conversion_efficiency") is not None else None,
                    "channels": channels,
                })
            elif node.method == "waveform_receiver_readout":
                e_j = out.get("energy_j")
                t_ns = out.get("time_ns") or []
                pw = out.get("power_w") or []
                average = out["window_mean_power_w"] if cw else out["average_power_w"]
                receivers.append({
                    "node_uid": node.uid,
                    "section": node.section,
                    "channel": out.get("channel_uid"),
                    "wavelength_nm": out.get("wavelength_nm"),
                    "energy_uj": (e_j * 1e6) if e_j is not None else None,
                    "average_power_w": average if average is not None else _waveform_mean_w(e_j, t_ns, cw, rep_rate_hz),
                    "peak_power_kw": (out.get("peak_power_w") / 1000.0) if out.get("peak_power_w") is not None else None,
                    "fwhm_ns": None if cw else _pulse_fwhm_ns(t_ns, pw),
                    "repetition_rate_khz": (rep_rate_hz / 1000.0) if rep_rate_hz else None,
                })
            if rep_rate_hz is not None:
                rates[node.uid] = rep_rate_hz

        spatial_summary = None
        if spatial is not None:
            sp_receivers = []
            for rec in spatial.get("receivers") or []:
                field = rec.get("field") or {}
                radii = field.get("radii_mm") or {}
                cent = field.get("centroid_mm") or {}
                sp_receivers.append({
                    "uid": rec.get("uid"),
                    "wavelength_nm": rec.get("wavelength_nm"),
                    "channel_uid": rec.get("channel_uid"),
                    "peak_field_power_kw": (field.get("power_w") / 1000.0) if field.get("power_w") is not None else None,
                    "radius_t_um": (radii.get("tangential") * 1000.0) if radii.get("tangential") is not None else None,
                    "radius_s_um": (radii.get("sagittal") * 1000.0) if radii.get("sagittal") is not None else None,
                    "centroid_t_um": (cent.get("tangential") * 1000.0) if cent.get("tangential") is not None else None,
                    "centroid_s_um": (cent.get("sagittal") * 1000.0) if cent.get("sagittal") is not None else None,
                    "power_comparison": rec.get("power_comparison"),
                })
            spatial_summary = {
                "status": spatial.get("status"),
                "grid_converged": bool((spatial.get("grid_convergence") or {}).get("passed")),
                "cells": spatial.get("cells"),
                "window_mm": spatial.get("window_mm"),
                "receivers": sp_receivers,
                "issues": spatial.get("issues") or [],
            }

        return {
            "title": self.title,
            "status": (self.run_result or {}).get("status", "preview"),
            "stage_count": len(self.stages),
            "oscillator": oscillator or None,
            "conversions": conversions,
            "receivers": receivers,
            "spatial": spatial_summary,
            "node_statuses": [
                {"uid": s["uid"], "status": s["status"], **({"message": s["message"]} if s.get("message") else {})}
                for s in (self.run_result or {}).get("nodes", [])
            ],
        }

    @staticmethod
    def _elements(path):
        z = 0.0
        for e in path["elements"]:
            length = float(e.get("length_mm") or 0.0)
            yield {
                "uid": e.get("uid"),
                "name": e.get("name"),
                "kind": e.get("kind"),
                "z_start_mm": round(z, 3),
                "length_mm": length,
                **({"n": e["n"]} if e.get("n") not in (None, 1, 1.0) else {}),
                **({"focal_mm": e["focal_mm"]} if e.get("focal_mm") is not None else {}),
                **({"radius_mm": e["radius_mm"]} if e.get("radius_mm") is not None else {}),
                **({"aoi_deg": e["aoi_deg"]} if e.get("aoi_deg") else {}),
                **({"medium_role": e["medium_role"]} if e.get("medium_role") else {}),
            }
            z += length

    def inspect(self) -> dict[str, Any]:
        """Return a compact, context-friendly inspection of the unified bench."""
        sections = []
        if self.compiled_graph:
            for node in self.compiled_graph.get("nodes", []):
                if node.get("kind") != "layout":
                    continue
                sys_doc = node["project"]["system"]
                sections.append({
                    "uid": node["uid"],
                    "label": node.get("label"),
                    "stage_type": node.get("stage_type"),
                    "mode": sys_doc.get("mode"),
                    "wavelength_nm": sys_doc.get("wavelength_nm"),
                    "total_length_mm": round(sum(e.get("length_mm") or 0 for e in sys_doc["elements"]), 3),
                    "elements": list(self._elements(sys_doc)),
                    "incident_paths": [
                        {
                            "uid": p.get("uid"),
                            "wavelength_nm": p.get("wavelength_nm"),
                            "target_uid": p.get("target_uid"),
                            "through_uid": p.get("through_uid"),
                            "element_count": len(p.get("elements") or []),
                        }
                        for p in node["project"].get("incident_paths", [])
                    ],
                })
        return {
            "format": BENCH_FORMAT,
            "title": self.title,
            "wavelength_nm": self.wavelength_nm,
            "stage_count": len(self.stages),
            "stage_uids": [s["uid"] for s in self.stages],
            "sections": sections,
            "solved": self.run_result is not None,
            "summary": self.summary,
        }

    def _layout(self, stage_uid: str | None):
        """An omitted target selects the first layout. An explicit target must exist."""
        if not self.compiled_graph:
            raise ValueError("Optical bench is empty.")
        for node in self.compiled_graph["nodes"]:
            if node["kind"] == "layout" and (stage_uid is None or node["uid"] == stage_uid):
                return node
        raise ValueError(f"No optical layout for stage_uid={stage_uid!r}.")

    def probe(self, *, z_mm: float | list[float] | None = None, stage_uid: str | None = None) -> dict[str, Any]:
        """Sample the requested stations in the selected layout's local coordinate system."""
        target = self._layout(stage_uid)
        uid = target["uid"]
        analysis = self.analyses_by_node[uid]
        sys_doc = target["project"]["system"]
        total_len = sum(float(e.get("length_mm") or 0.0) for e in sys_doc["elements"])

        positions = [0.0, total_len / 2, total_len] if z_mm is None else (z_mm if isinstance(z_mm, list) else [z_mm])
        limit = _max_items(RodLaserConditions, "probe_positions_mm")
        if not 1 <= len(positions) <= limit:
            raise ValueError(f"Specify between 1 and {limit} probe positions.")
        if any(not 0 <= z <= total_len + 1e-9 for z in positions):
            raise ValueError(f"Specify probe positions within the layout [0, {total_len:g}] mm.")

        # If a hot thermal cavity solution exists for this stage, evaluate exact converged hot-cavity probes!
        thermal_uid = next(
            (n["uid"] for n in self.compiled_graph["nodes"]
             if n["kind"] == "study" and n.get("section") == uid
             and n.get("method") in THERMAL_METHODS),
            None,
        )
        hot_probes = None
        mode_matching = None
        if thermal_uid and thermal_uid in self.records:
            rec = self.records[thermal_uid]
            row = rec["output"]["rows"][self._thermal_rows[thermal_uid]]
            if row.get("status") == "ok":
                cond = rec["output"].get("resolved_conditions", rec["inputs"]["conditions"])
                gain_uid = rec["inputs"]["gain_uid"]
                resolved = resolve_cavity(SavedCavityStudy(
                    layout=rec["inputs"]["layout"],
                    gain_uid=gain_uid,
                    conditions={**cond, "probe_positions_mm": positions},
                ))
                hot_probes = intracavity_probes(resolved, row["thermal_power_dioptres"], row.get("output_w"))
                w_pump = cond.get("pump_radius_mm")
                w_cav = row.get("mode_radius_mm")
                if w_pump and w_cav:
                    ratio = float(w_pump) / float(w_cav)
                    mode_matching = {
                        "gain_uid": gain_uid,
                        "pump_radius_um": round(float(w_pump) * 1000.0, 2),
                        "cavity_mode_radius_um": round(float(w_cav) * 1000.0, 2),
                        "pump_to_mode_ratio": round(ratio, 4),
                        "pump_mode_overlap_fraction": row.get("pump_mode_fraction"),
                        "assessment": (
                            "optimal_tem00_overlap (0.7-1.0)"
                            if 0.7 <= ratio <= 1.05
                            else "overpumped_multimode_risk (wp > wc)" if ratio > 1.05 else "underfilled_gain (wp < 0.7 wc)"
                        ),
                    }

        # Cold paraxial readout at element faces
        cold_faces = {}
        for plane in ("tangential", "sagittal"):
            pinfo = (analysis.get("planes") or {}).get(plane) or {}
            cold_faces[plane] = {
                "stable": pinfo.get("stable"),
                "m": pinfo.get("m"),
                "input_radius_um": round(pinfo["input"]["radius_mm"] * 1000.0, 2) if pinfo.get("input") else None,
                "output_radius_um": round(pinfo["output"]["radius_mm"] * 1000.0, 2) if pinfo.get("output") else None,
                "waists": pinfo.get("waists") or [],
            }

        # Reuse the workbench's observation-plane contract, including surface ambiguity,
        # M² widths and unsupported regions, without interpolating plotted samples.
        batch = _max_items(OpticalLayout, "observation_planes")
        sections = []
        for start in range(0, len(positions), batch):
            layout = OpticalLayout(system=sys_doc, observation_planes=[
                {"position_reference": "fixed_z", "uid": str(i), "name": str(i), "z_mm": z}
                for i, z in enumerate(positions[start:start + batch])
            ])
            sections.extend(analyze_sections(layout, analysis)["planes"])
        probes = []
        for section in sections:
            sample = {"z_mm": section["requested_z_mm"]}
            if "message" in section:
                sample["message"] = section["message"]
            else:
                beam, = section["beams"]
                sample.update(radii_mm=beam["radii_mm"], width_basis=beam["width_basis"], notes=beam["notes"])
            probes.append(sample)
        cold_faces["probes"] = probes
        return {
            "stage_uid": uid,
            "wavelength_nm": sys_doc.get("wavelength_nm"),
            "total_length_mm": round(total_len, 3),
            "mode_matching": mode_matching,
            "hot_cavity_probes": hot_probes,
            "cold_paraxial": cold_faces,
        }

    def viewer_snapshot(
        self,
        *,
        include_snapshots: bool = False,
        capture_snapshot: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Build the live state JSON rendered by BeamWeft's Three.js + 2D Optical Mission Control Viewer."""
        snap: dict[str, Any] = {
            "format": BENCH_FORMAT,
            "title": self.title,
            "wavelength_nm": self.wavelength_nm,
            "revision": self.revision,
            "solveSeq": self.solve_seq,
            "clientName": self.client_name,
            "graph": self.compiled_graph,
            "analysesByNode": self.analyses_by_node,
            "run": self.run_result,
            "spatial": self.spatial_result,
            "receiverIntensity": self.receiver_intensity,
            "summary": self.summary,
            "events": self.events,
            "activeOp": self.active_op,
            "operations": self.operations,
            "canvasEvents": self.canvas_events,
            "studies": self.studies,
            "activeProbe": self.active_probe,
            "stageProgress": self.stage_progress,
            "historyIndex": self.history_index(),
            "exportBench": self.to_dict(),
        }
        if include_snapshots:
            snap["_snapshots"] = self._history
        if capture_snapshot is not None:
            snap["_captureSnapshot"] = capture_snapshot
        return snap

    def sync_viewer(self, *, url: str | None = None, capture_snapshot: dict[str, Any] | None = None) -> bool:
        target = url or self.viewer_url
        if not target and not self.auto_discover_viewer:
            return False
        return push_to_viewer(
            self.viewer_snapshot(capture_snapshot=capture_snapshot),
            url=target,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "format": BENCH_FORMAT,
            "title": self.title,
            "wavelength_nm": self.wavelength_nm,
            "stages": deepcopy(self.stages),
            "compiled_graph": deepcopy(self.compiled_graph),
            "summary": deepcopy(self.summary),
        }

    def save_json(self, path: str | Path) -> str:
        target = Path(path).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(self.to_dict(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return str(target)

    def bom_rows(self) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for node in (self.compiled_graph or {}).get("nodes", []):
            if node["kind"] != "layout":
                continue
            project = node["project"]
            stage = node.get("label") or node["uid"]
            paths = [(stage, project["system"])]
            paths.extend((f"{stage} / {p['uid']}", p) for p in project["incident_paths"])
            for label, path in paths:
                for idx, el in enumerate(self._elements(path), start=1):
                    rows.append({
                        "stage": label,
                        "index": idx,
                        "name": el.get("name") or el.get("uid") or f"Element {idx}",
                        "kind": el.get("kind") or "",
                        "z_start_mm": el.get("z_start_mm", ""),
                        "length_mm": el.get("length_mm", 0),
                        "radius_mm": el.get("radius_mm", ""),
                        "focal_mm": el.get("focal_mm", ""),
                        "n": el.get("n", ""),
                        "aoi_deg": el.get("aoi_deg", ""),
                    })
        return rows

    def export_bom_csv(self, path: str | Path) -> str:
        """Write an optical Bill-of-Materials CSV (UTF-8 with BOM for Excel compatibility)."""
        target = Path(path).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["Stage", "#", "Element", "Kind", "z_start (mm)", "Length (mm)", "Radius R (mm)", "Focal f (mm)", "Index n", "AOI (deg)"])
        for r in self.bom_rows():
            writer.writerow([r["stage"], r["index"], r["name"], r["kind"], r["z_start_mm"], r["length_mm"], r["radius_mm"], r["focal_mm"], r["n"], r["aoi_deg"]])
        target.write_text("\ufeff" + buf.getvalue(), encoding="utf-8", newline="")
        return str(target)

    def export_beam_profile_csv(self, path: str | Path) -> str:
        """Write dense beam-radius w(z) vs axial coordinate z CSV (ready for Origin / MATLAB / Python)."""
        target = Path(path).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["Stage", "Channel", "Wavelength (nm)", "Axis", "z (mm)", "Radius w (um)", "Diameter 2w (um)", "Basis"])
        # 1) Solved 2D spatial segments if available
        if isinstance(self.spatial_result, dict):
            for seg in self.spatial_result.get("segments") or []:
                stage = seg.get("node_uid") or ""
                ch = seg.get("channel_uid") or "primary"
                wl = seg.get("wavelength_nm") or ""
                basis = seg.get("basis") or "solved-field"
                for sample in seg.get("samples") or []:
                    z_mm = sample.get("z_mm")
                    if z_mm is None:
                        continue
                    for axis in ("tangential", "sagittal"):
                        r_mm = (sample.get("radii_mm") or {}).get(axis)
                        if r_mm is None:
                            continue
                        writer.writerow([stage, ch, wl, axis, round(float(z_mm), 4), round(float(r_mm) * 1000.0, 4), round(float(r_mm) * 2000.0, 4), basis])
        # 2) Cold/paraxial per-section profiles
        if self.compiled_graph:
            for node in self.compiled_graph.get("nodes") or []:
                if node.get("kind") != "layout":
                    continue
                uid = node["uid"]
                label = node.get("label") or uid
                wl = (node.get("project") or {}).get("system", {}).get("wavelength_nm") or ""
                analysis = self.analyses_by_node.get(uid) or {}
                for axis in ("tangential", "sagittal"):
                    plane = (analysis.get("planes") or {}).get(axis) or {}
                    pts: list[tuple[float, float]] = []
                    for pt in plane.get("samples") or plane.get("profile") or []:
                        if isinstance(pt, (list, tuple)) and len(pt) >= 2 and pt[0] is not None and pt[1] is not None:
                            pts.append((float(pt[0]), float(pt[1])))
                        elif isinstance(pt, dict) and pt.get("z_mm") is not None and pt.get("radius_mm") is not None:
                            pts.append((float(pt["z_mm"]), float(pt["radius_mm"])))
                    for z_v, r_v in pts:
                        writer.writerow([label, "paraxial", wl, axis, round(z_v, 4), round(r_v * 1000.0, 4), round(r_v * 2000.0, 4), "paraxial"])
        target.write_text("\ufeff" + buf.getvalue(), encoding="utf-8", newline="")
        return str(target)

    def export_report_html(self, path: str | Path) -> str:
        """Write a self-contained, white-paper printable HTML/PDF engineering report."""
        target = Path(path).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        esc = _html.escape
        s = self.summary or {}
        osc = s.get("oscillator") or {}
        recs = s.get("receivers") or []
        convs = s.get("conversions") or []
        sp = s.get("spatial") or {}
        kpis: list[tuple[str, str]] = []
        if osc.get("average_power_w") is not None:
            kpis.append((f"Oscillator ({osc.get('wavelength_nm') or ''} nm)", f"{float(osc['average_power_w']):.4g} W"))
        if osc.get("thermal_focal_mm") is not None:
            kpis.append(("Thermal Focal Length f_th", f"{float(osc['thermal_focal_mm']):.4g} mm"))
        if osc.get("pulse_fwhm_ns") is not None:
            kpis.append(("Pulse FWHM / Energy", f"{float(osc['pulse_fwhm_ns']):.3g} ns · {float(osc.get('pulse_energy_uj') or 0):.4g} µJ"))
        if recs and recs[-1].get("average_power_w") is not None:
            r = recs[-1]
            kpis.append((f"Final Output ({float(r.get('wavelength_nm') or 0):.4g} nm)", f"{float(r['average_power_w']):.4g} W"))

        kpi_html = "".join(
            f"<div class='kpi'><span>{esc(k)}</span><strong>{esc(v)}</strong></div>"
            for k, v in kpis
        )
        bom_html = "".join(
            "<tr>" + "".join(
                f"<td>{esc(str(r[col]))}</td>"
                for col in ("stage", "index", "name", "kind", "z_start_mm", "length_mm", "radius_mm", "focal_mm", "n", "aoi_deg")
            ) + "</tr>"
            for r in self.bom_rows()
        )
        boundary = osc.get("thermal_boundary_model") or {}
        boundary_html = (
            f"<p class='note'><strong>Thermal Boundary ({esc(str(boundary.get('end_face_boundary') or 'model'))}):</strong> "
            f"{esc(str(boundary.get('note') or ''))}</p>"
            if boundary else ""
        )
        conv_html = "".join(
            f"<li><strong>{esc(str(c.get('material') or '')).upper()} {esc(str(c.get('process') or '')).upper()}</strong>"
            + (f" — η = {float(c['conversion_efficiency_pct']):.3g}%" if c.get("conversion_efficiency_pct") is not None else "")
            + "</li>"
            for c in convs
        )
        sp_html = "".join(
            f"<li><strong>{esc(str(r.get('uid') or 'receiver'))}</strong> ({float(r.get('wavelength_nm') or 0):.4g} nm): "
            f"w_T = {float(r.get('radius_t_um') or 0):.4g} µm, w_S = {float(r.get('radius_s_um') or 0):.4g} µm"
            + (f", walk-off Δx = {float(r['centroid_t_um']):.3g} µm" if r.get("centroid_t_um") is not None else "")
            + "</li>"
            for r in (sp.get("receivers") or [])
        )
        doc = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{esc(self.title)} · BeamWeft Report</title>
<style>
@page {{ size: A4 landscape; margin: 14mm; }}
body {{ margin: 0; padding: 28px 36px; font: 13px/1.6 'Segoe UI', 'PingFang SC', sans-serif; color: #111827; background: #fff; }}
header {{ display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0f766e; padding-bottom: 12px; margin-bottom: 18px; }}
.brand {{ font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: #0f766e; font-weight: 700; }}
h1 {{ margin: 4px 0 0; font-size: 21px; }}
h2 {{ font-size: 14px; margin: 20px 0 8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }}
.kpis {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin-bottom: 16px; }}
.kpi {{ border: 1px solid #cbd5e1; border-top: 3px solid #0f766e; border-radius: 6px; padding: 10px 12px; background: #f8fafc; }}
.kpi span {{ display: block; font-size: 11px; color: #475569; }}
.kpi strong {{ font-size: 16px; font-variant-numeric: tabular-nums; }}
table {{ width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }}
th, td {{ border-bottom: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; }}
th {{ background: #f1f5f9; }}
.note {{ background: #f0fdfa; border-left: 3px solid #0f766e; padding: 8px 12px; font-size: 12px; }}
button {{ padding: 6px 12px; border: 1px solid #0f766e; background: #0f766e; color: #fff; border-radius: 5px; cursor: pointer; }}
@media print {{ button {{ display: none; }} body {{ padding: 0; }} }}
</style></head><body>
<header><div><div class="brand">BeamWeft 2.0 · Headless Engineering Report</div><h1>{esc(self.title)}</h1></div><button onclick="window.print()">Print / PDF</button></header>
<section class="kpis">{kpi_html}</section>
{boundary_html}
<h2>Optical Bill of Materials (BOM)</h2>
<table><thead><tr><th>Stage</th><th>#</th><th>Element</th><th>Kind</th><th>z / mm</th><th>L / mm</th><th>R / mm</th><th>f / mm</th><th>n</th><th>AOI / °</th></tr></thead><tbody>{bom_html}</tbody></table>
{f"<h2>Frequency Conversion Stages</h2><ul>{conv_html}</ul>" if conv_html else ""}
{f"<h2>2D Spatial Walk-Off Receivers</h2><ul>{sp_html}</ul>" if sp_html else ""}
</body></html>"""
        target.write_text(doc, encoding="utf-8")
        return str(target)

    @classmethod
    def load_json(cls, path: str | Path, *, viewer_url: str | None = None) -> "OpticalBench":
        target = Path(path).resolve()
        data = json.loads(target.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict) or not isinstance(data.get("stages"), list):
            raise ValueError("A bench file requires a stages list.")
        bench = cls(
            title=data.get("title") or target.stem,
            wavelength_nm=float(data.get("wavelength_nm", 1064.0)),
            viewer_url=viewer_url,
        )
        bench._compile_preview(data["stages"])
        return bench


# ---------------------------------------------------------------------------
# Standalone physics helpers directly callable by the 15-tool Headless MCP
# ---------------------------------------------------------------------------

def run_thermal_cavity_atomic(params: dict[str, Any], *, include_profiles: bool = False) -> dict[str, Any]:
    """Solve an end-pumped thermal resonator (bare or bonded composite crystal) with compact output."""
    cfg = CoupledLaserScan.model_validate(params)
    raw = run_coupled_scan(cfg)
    return raw if include_profiles else compact_payload(raw, max_list=12)


def run_nonlinear_crystal_atomic(params: dict[str, Any], *, include_tuning: bool = False) -> dict[str, Any]:
    raw = run_phase_match(params)
    return raw if include_tuning else compact_payload(raw, max_list=12)


def run_parameter_scan_atomic(
    bench: OpticalBench,
    *,
    stage_uid: str | None = None,
    element_index: int = 0,
    parameter: str = "length_mm",
    start: float = 20.0,
    stop: float = 200.0,
    count: int = 25,
    element_index2: int | None = None,
    parameter2: str | None = None,
    start2: float | None = None,
    stop2: float | None = None,
    count2: int = DEFAULT_SCAN_COUNT2,
) -> dict[str, Any]:
    target = bench._layout(stage_uid)
    second_axis = (element_index2, parameter2, start2, stop2)
    if count2 != DEFAULT_SCAN_COUNT2 or any(v is not None for v in second_axis):
        if None in second_axis:
            raise ValueError("A second scan axis requires element_index2, parameter2, start2 and stop2.")
        raw = scan_system_2d({
            "system": target["project"]["system"],
            "x": {
                "element_index": element_index,
                "parameter": parameter,
                "start": start,
                "stop": stop,
                "count": count,
            },
            "y": {
                "element_index": element_index2,
                "parameter": parameter2,
                "start": start2,
                "stop": stop2,
                "count": count2,
            },
        })
        return {
            "mode": "2d",
            "status": raw.get("status", "completed"),
            "x": raw.get("x") or [],
            "y": raw.get("y") or [],
            "x_axis": raw.get("x_axis") or {},
            "y_axis": raw.get("y_axis") or {},
            "stable_both": (raw.get("maps") or {}).get("stable_both") or [],
            "stable_count": sum(
                sum(1 for v in row if v == 1)
                for row in ((raw.get("maps") or {}).get("stable_both") or [])
            ),
            "grid_points": len(raw.get("x") or []) * len(raw.get("y") or []),
            "scope": raw.get("scope"),
        }
    return scan_system({
        "system": target["project"]["system"],
        "element_index": element_index,
        "parameter": parameter,
        "start": start,
        "stop": stop,
        "count": count,
    })


def run_misalignment_atomic(params: dict[str, Any]) -> dict[str, Any]:
    cfg = Alignment.model_validate(params)
    raw = cavity_misalignment(cfg, coupled_scan_fn=run_coupled_scan, cavity_cls=Cavity)
    return compact_payload(raw, max_list=24)


def run_coating_atomic(params: dict[str, Any]) -> dict[str, Any]:
    raw = run_coating_tmm(params)
    return compact_payload(raw, max_list=20)


def lookup_material_atomic(query: str = "", wavelength_nm: float | None = None, temperature_c: float = 20.0) -> dict[str, Any]:
    """Relevance-ranked multi-word OR search across materials, nonlinear crystals, and gain presets."""
    materials = load_materials()
    meta_nl = (materials.get("_meta") or {}).get("nonlinear_crystals") or {}
    mat_hits = []
    for key, entry in materials.items():
        if key.startswith("_"):
            continue
        hay = f"{key} {entry.get('name', '')} {entry.get('model', '')} {entry.get('source', '')} {entry.get('index_basis', '')}"
        score = score_search_match(query, hay, exact_name=key)
        if score <= 0:
            continue
        row: dict[str, Any] = {
            "key": key,
            "name": entry.get("name", key),
            "valid_range_nm": [1000 * x for x in entry["valid_range_um"]],
            "score": round(score, 2),
        }
        if wavelength_nm is not None:
            try:
                info = index_info(key, float(wavelength_nm), float(temperature_c))
                row["n"] = round(info.n, 6)
                row["in_range"] = info.in_range
            except Exception:
                pass
        mat_hits.append(row)
    mat_hits.sort(key=lambda r: (-r["score"], r["key"]))

    gain_hits = []
    for name, entry in load_laser_media().items():
        hay = f"{name} {' '.join(entry.get('aliases') or ())} {entry.get('basis', '')}"
        score = score_search_match(query, hay, exact_name=name)
        if score <= 0:
            continue
        _, resolved = resolve_medium_preset(name)
        gain_hits.append({
            "preset": name,
            "signal_nm": resolved.get("signal_nm"),
            "pump_nm": resolved.get("pump_nm"),
            "crystal_index": resolved.get("crystal_index"),
            "conductivity_w_mk": resolved.get("k_w_mk", resolved.get("conductivity_w_mk")),
            "dn_dt_per_k": resolved.get("dn_dt_per_k"),
            "expansion_per_k": resolved.get("expansion_per_k"),
            "emission_cm2": resolved.get("emission_cm2"),
            "lifetime_us": resolved.get("lifetime_us"),
            "score": round(score, 2),
        })
    gain_hits.sort(key=lambda r: (-r["score"], r["preset"]))

    nl_hits = []
    for key, entry in meta_nl.items():
        hay = f"{key} nonlinear crystal shg sfg thg dfg {entry.get('group', '')} {entry.get('source', '')}"
        score = score_search_match(query, hay, exact_name=key)
        if score <= 0:
            continue
        nl_hits.append({
            "crystal": key.upper(),
            "point_group": entry.get("group"),
            "axes": entry.get("axes"),
            "score": round(score, 2),
        })
    nl_hits.sort(key=lambda r: (-r["score"], r["crystal"]))

    return {
        "query": query,
        "wavelength_nm": wavelength_nm,
        "materials": mat_hits[:12],
        "gain_media": gain_hits[:8],
        "nonlinear_crystals": nl_hits[:8],
    }


__all__ = [
    "BENCH_FORMAT",
    "HEADLESS_STUDIES",
    "OpticalBench",
    "ParaxialCavity",
    "analyze_paraxial_system",
    "B",
    "resolve_thermal_boundary",
    "run_thermal_cavity_atomic",
    "run_nonlinear_crystal_atomic",
    "run_parameter_scan_atomic",
    "run_misalignment_atomic",
    "run_coating_atomic",
    "lookup_material_atomic",
]
