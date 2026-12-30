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
    compile_laser_chain,
)
from app.workbench.chain_spatial import run_spatial_snapshot, supports_spatial_snapshot
from app.workbench.crystal_drive import CRYSTAL_DRIVE
from app.workbench.laser_dynamics_studies import LASER_DYNAMICS_STUDIES
from app.workbench.nonlinear_power import NONLINEAR_POWER_STUDIES, _integral
from app.workbench.observation import analyze_layout
from app.workbench.optics import scan_system
from app.workbench.passive_q import PASSIVE_Q
from app.workbench.project_outputs import published_project_outputs
from app.workbench.pulse_amplifier import AMPLIFIER_STUDY
from app.workbench.pulse_surface_load import SURFACE_LOAD
from app.workbench.resonant_conversion import RESONANT_CONVERSION
from app.workbench.sampled_field import SampledField
from app.workbench.saved_thermal_cavity import SAVED_THERMAL_CAVITY, SavedCavityStudy, resolve_cavity
from app.workbench.chain_adapters import CHAIN_ADAPTER_STUDIES
from app.workbench.stage_waveforms import STAGE_WAVEFORMS
from app.workbench.thermo_laser_study import COUPLED_LASER, CRYSTAL_HEATING, CoupledLaserScan, run_coupled_scan
from app.workbench.ultrafast import ULTRAFAST

from .compact import compact_payload, score_search_match
from .viewer import push_to_viewer

BENCH_FORMAT = "beamweft.bench.v1"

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


def _pulse_fwhm_ns(time_ns: list[float], power_w: list[float]) -> float | None:
    if not time_ns or not power_w or len(time_ns) != len(power_w):
        return None
    peak = max(power_w)
    if peak <= 0:
        return None
    half = 0.5 * peak
    above = [i for i, p in enumerate(power_w) if p >= half]
    if len(above) < 2:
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


class OpticalBench:
    """Single unified Headless optical bench session (pure JSON + in-memory physics solver)."""

    def __init__(self, title: str = "Untitled Laser Bench", wavelength_nm: float = 1064.0,
                 viewer_url: str | None = None):
        self.title = title
        self.wavelength_nm = float(wavelength_nm)
        self.stages: list[dict[str, Any]] = []
        self.viewer_url = viewer_url
        self.compiled_graph: dict[str, Any] | None = None
        self.analyses_by_node: dict[str, Any] = {}
        self.run_result: dict[str, Any] | None = None
        self.spatial_result: dict[str, Any] | None = None
        self.receiver_intensity: dict[str, Any] = {}
        self.records: dict[str, dict[str, Any]] = {}
        self.summary: dict[str, Any] | None = None
        self.events: list[dict[str, Any]] = []

    def _record_event(self, action: str, detail: str) -> None:
        self.events.append({"ts": round(time.time(), 3), "action": action, "detail": detail})
        if len(self.events) > 40:
            self.events = self.events[-40:]

    def reset(self, *, title: str | None = None, wavelength_nm: float | None = None) -> dict[str, Any]:
        if title is not None:
            self.title = title
        if wavelength_nm is not None:
            self.wavelength_nm = float(wavelength_nm)
        self.stages = []
        self.compiled_graph = None
        self.analyses_by_node = {}
        self.run_result = None
        self.spatial_result = None
        self.receiver_intensity = {}
        self.records = {}
        self.summary = None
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
        wl = float(wavelength_nm or self.wavelength_nm)
        self.wavelength_nm = wl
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

        # Update existing stage with same uid, or replace stage 0 if bench was single-stage.
        idx = next((i for i, s in enumerate(self.stages) if s.get("uid") == stage_uid), None)
        if idx is not None:
            self.stages[idx] = stage
        else:
            self.stages.insert(0, stage)
        self._compile_preview()
        self._record_event("bench_set_elements", f"Updated '{stage_uid}' ({len(elements)} elements, {mode})")
        self.sync_viewer()
        return self.inspect()

    def add_stage(self, stage: dict[str, Any], *, replace: bool = True) -> dict[str, Any]:
        """Append (or update by uid) a physical stage on the unified bench."""
        normalized = _normalize_stage(stage)
        uid = normalized.get("uid")
        if uid and replace:
            idx = next((i for i, s in enumerate(self.stages) if s.get("uid") == uid), None)
            if idx is not None:
                self.stages[idx] = normalized
            else:
                self.stages.append(normalized)
        else:
            self.stages.append(normalized)
        self._compile_preview()
        self._record_event("bench_add_stage", f"Stage '{normalized.get('uid') or normalized['type']}' ({normalized.get('label') or normalized['type']})")
        self.sync_viewer()
        return self.inspect()

    def remove_stage(self, uid: str) -> dict[str, Any]:
        before = len(self.stages)
        self.stages = [s for s in self.stages if s.get("uid") != uid]
        if len(self.stages) == before:
            raise ValueError(f"Stage '{uid}' not found on bench. Available: {[s.get('uid') for s in self.stages]}")
        if self.stages:
            self._compile_preview()
        else:
            self.compiled_graph = None
            self.analyses_by_node = {}
        self.run_result = None
        self.spatial_result = None
        self.receiver_intensity = {}
        self._record_event("bench_remove_stage", f"Removed stage '{uid}'")
        self.sync_viewer()
        return self.inspect()

    def _compile_preview(self) -> Any:
        if not self.stages:
            self.compiled_graph = None
            self.analyses_by_node = {}
            return None
        spec = {"title": self.title, "wavelength_nm": self.wavelength_nm, "stages": self.stages}
        graph = compile_laser_chain(spec)
        self.compiled_graph = graph.model_dump(mode="json", by_alias=True)
        # Fast cold paraxial preview for every layout section so the 3D/2D viewer updates live on every edit!
        analyses: dict[str, Any] = {}
        for node in graph.nodes:
            if node.kind == "layout":
                analyses[node.uid] = analyze_layout(node.project)
        self.analyses_by_node = analyses
        return graph

    def solve(self, *, include_spatial: bool = True) -> dict[str, Any]:
        """Run the complete coupled physics DAG in memory (zero DB) and push to live 3D/2D viewer."""
        if not self.stages:
            raise ValueError("Optical bench is empty. Add elements or stages first.")
        graph = self._compile_preview()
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

        for uid in order:
            node = nodes[uid]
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
            steps.append(step)

        used = {e.from_node for e in graph.edges}
        good = {"completed", "ok", "converged"}
        incomplete = [s["uid"] for s in steps if s["uid"] not in used and s["status"] not in good]
        overall = "completed" if not incomplete and all(s["status"] in good for s in steps) else "partial"

        spatial = None
        receiver_intensity: dict[str, Any] = {}
        if include_spatial and (graph.physical_links or any(supports_spatial_snapshot(n) for n in graph.nodes)):
            spatial, saved_fields = run_spatial_snapshot(graph, order, records, lambda: True)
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
        self.run_result = {
            "id": int(time.time()),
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
        rep_rate_hz: float | None = None

        for node in graph.nodes:
            if node.kind != "study" or node.uid not in records:
                continue
            out = records[node.uid]["output"]
            inp = records[node.uid]["inputs"]
            if node.method in ("scan_bound_thermal_cavity", "scan_saved_thermal_cavity", "coupled_laser_scan"):
                rows = out.get("rows") or []
                row0 = rows[0] if rows else {}
                cond = out.get("resolved_conditions") or inp.get("conditions") or {}
                rep_rate_hz = cond.get("repetition_rate_hz")
                oscillator = {
                    "node_uid": node.uid,
                    "operation": cond.get("operation"),
                    "wavelength_nm": out.get("wavelength_nm"),
                    "status": row0.get("status"),
                    "pump_w": row0.get("pump_w"),
                    "absorbed_w": row0.get("absorbed_w"),
                    "heat_w": row0.get("heat_w"),
                    "average_power_w": row0.get("output_w"),
                    "pulse_energy_uj": (row0.get("pulse_energy_mj") * 1000.0) if row0.get("pulse_energy_mj") is not None else None,
                    "pulse_fwhm_ns": row0.get("pulse_fwhm_ns"),
                    "peak_power_kw": (row0.get("peak_power_w") / 1000.0) if row0.get("peak_power_w") is not None else None,
                    "repetition_rate_khz": (rep_rate_hz / 1000.0) if rep_rate_hz else None,
                    "thermal_power_dioptres": row0.get("thermal_power_dioptres"),
                    "thermal_focal_mm": row0.get("thermal_focal_mm"),
                    "mode_radius_mm": row0.get("mode_radius_mm"),
                    "pump_radius_mm": cond.get("pump_radius_mm"),
                    "output_m2": row0.get("output_m2"),
                    "axis_temperature_k": (row0.get("profile") or {}).get("axis_k"),
                    "surface_temperature_k": (row0.get("profile") or {}).get("surface_k"),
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
                        "average_power_w": (e_j * rep_rate_hz) if (e_j is not None and rep_rate_hz) else None,
                        "peak_power_kw": (max(pw) / 1000.0) if pw else None,
                        "fwhm_ns": _pulse_fwhm_ns(times, pw),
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
                receivers.append({
                    "node_uid": node.uid,
                    "section": node.section,
                    "channel": out.get("channel_uid"),
                    "wavelength_nm": out.get("wavelength_nm"),
                    "energy_uj": (e_j * 1e6) if e_j is not None else None,
                    "average_power_w": out.get("average_power_w") or ((e_j * rep_rate_hz) if (e_j is not None and rep_rate_hz) else None),
                    "peak_power_kw": (out.get("peak_power_w") / 1000.0) if out.get("peak_power_w") is not None else None,
                    "fwhm_ns": _pulse_fwhm_ns(t_ns, pw),
                    "repetition_rate_khz": (rep_rate_hz / 1000.0) if rep_rate_hz else None,
                })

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

    def inspect(self) -> dict[str, Any]:
        """Return a compact, context-friendly inspection of the unified bench."""
        sections = []
        if self.compiled_graph:
            for node in self.compiled_graph.get("nodes", []):
                if node.get("kind") != "layout":
                    continue
                sys_doc = node["project"]["system"]
                els = sys_doc.get("elements", [])
                z = 0.0
                el_rows = []
                for e in els:
                    length = float(e.get("length_mm") or 0.0)
                    el_rows.append({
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
                    })
                    z += length
                sections.append({
                    "uid": node["uid"],
                    "label": node.get("label"),
                    "stage_type": node.get("stage_type"),
                    "mode": sys_doc.get("mode"),
                    "wavelength_nm": sys_doc.get("wavelength_nm"),
                    "total_length_mm": round(z, 3),
                    "elements": el_rows,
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
            "sections": sections,
            "solved": self.run_result is not None,
            "summary": self.summary,
        }

    def probe(self, *, z_mm: float | list[float] | None = None, stage_uid: str | None = None) -> dict[str, Any]:
        """Probe spot sizes, pump-to-cavity mode overlap, circulating power, and irradiance."""
        if not self.compiled_graph:
            raise ValueError("Optical bench is empty.")
        layouts = [n for n in self.compiled_graph["nodes"] if n["kind"] == "layout"]
        target = next((n for n in layouts if n["uid"] == stage_uid), layouts[0]) if stage_uid else layouts[0]
        uid = target["uid"]
        analysis = self.analyses_by_node.get(uid) or {}
        sys_doc = target["project"]["system"]
        total_len = sum(float(e.get("length_mm") or 0.0) for e in sys_doc["elements"])

        positions = [z_mm] if isinstance(z_mm, (int, float)) else (list(z_mm) if z_mm else [0.0, total_len / 2.0, total_len])

        # If a hot thermal cavity solution exists for this stage, evaluate exact converged hot-cavity probes!
        thermal_uid = next(
            (n["uid"] for n in self.compiled_graph["nodes"]
             if n["kind"] == "study" and n.get("section") == uid
             and n.get("method") in ("scan_bound_thermal_cavity", "scan_saved_thermal_cavity")),
            None,
        )
        hot_probes = None
        mode_matching = None
        if thermal_uid and thermal_uid in self.records:
            rec = self.records[thermal_uid]
            rows = rec["output"].get("rows") or []
            row0 = rows[0] if rows else {}
            if row0.get("status") == "ok":
                cond = rec["output"].get("resolved_conditions") or rec["inputs"].get("conditions") or {}
                gain_uid = rec["inputs"]["gain_uid"]
                resolved = resolve_cavity(SavedCavityStudy(
                    layout=rec["inputs"]["layout"],
                    gain_uid=gain_uid,
                    conditions={**cond, "probe_positions_mm": [min(max(0.0, float(z)), total_len) for z in positions]},
                ))
                hot_probes = intracavity_probes(resolved, row0["thermal_power_dioptres"], row0.get("output_w"))
                w_pump = cond.get("pump_radius_mm")
                w_cav = row0.get("mode_radius_mm")
                if w_pump and w_cav:
                    ratio = float(w_pump) / float(w_cav)
                    mode_matching = {
                        "gain_uid": gain_uid,
                        "pump_radius_um": round(float(w_pump) * 1000.0, 2),
                        "cavity_mode_radius_um": round(float(w_cav) * 1000.0, 2),
                        "pump_to_mode_ratio": round(ratio, 4),
                        "pump_mode_overlap_fraction": row0.get("pump_mode_fraction"),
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

        return {
            "stage_uid": uid,
            "wavelength_nm": sys_doc.get("wavelength_nm"),
            "total_length_mm": round(total_len, 3),
            "mode_matching": mode_matching,
            "hot_cavity_probes": hot_probes,
            "cold_paraxial": cold_faces,
        }

    def viewer_snapshot(self) -> dict[str, Any]:
        """Build the live state JSON rendered by BeamWeft's Three.js + 2D Live Viewer."""
        return {
            "format": BENCH_FORMAT,
            "title": self.title,
            "wavelength_nm": self.wavelength_nm,
            "graph": self.compiled_graph,
            "analysesByNode": self.analyses_by_node,
            "run": self.run_result,
            "spatial": self.spatial_result,
            "receiverIntensity": self.receiver_intensity,
            "summary": self.summary,
            "events": self.events,
        }

    def sync_viewer(self, *, url: str | None = None) -> bool:
        return push_to_viewer(self.viewer_snapshot(), url=url or self.viewer_url)

    def to_dict(self) -> dict[str, Any]:
        return {
            "format": BENCH_FORMAT,
            "title": self.title,
            "wavelength_nm": self.wavelength_nm,
            "stages": deepcopy(self.stages),
            "compiled_graph": self.compiled_graph,
            "summary": self.summary,
        }

    def save_json(self, path: str | Path) -> str:
        target = Path(path).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(self.to_dict(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return str(target)

    @classmethod
    def load_json(cls, path: str | Path, *, viewer_url: str | None = None) -> "OpticalBench":
        target = Path(path).resolve()
        data = json.loads(target.read_text(encoding="utf-8-sig"))
        bench = cls(
            title=data.get("title") or target.stem,
            wavelength_nm=float(data.get("wavelength_nm") or 1064.0),
            viewer_url=viewer_url,
        )
        bench.stages = deepcopy(data.get("stages") or [])
        if bench.stages:
            bench._compile_preview()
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
) -> dict[str, Any]:
    if not bench.compiled_graph:
        raise ValueError("Optical bench is empty.")
    layouts = [n for n in bench.compiled_graph["nodes"] if n["kind"] == "layout"]
    target = next((n for n in layouts if n["uid"] == stage_uid), layouts[0]) if stage_uid else layouts[0]
    raw = scan_system({
        "system": target["project"]["system"],
        "element_index": element_index,
        "parameter": parameter,
        "start": start,
        "stop": stop,
        "count": max(2, min(int(count), 201)),
    })
    return compact_payload(raw, max_list=40)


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
