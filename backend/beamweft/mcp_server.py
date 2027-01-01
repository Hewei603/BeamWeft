"""BeamWeft 2.0 Headless MCP Server — 15 laser-physics-intuitive atomic tools.

Replaces 110 flat operations and 100 KB raw array dumps with 15 crisp, compact,
context-friendly tools operating on the single Unified Optical Bench JSON model,
with real-time Optical Mission Control telemetry (in-flight status, parameter diffs,
stage cascade progress, study oscilloscope curves, volumetric probe markers, and
a 20-step Time-Travel snapshot ring) pushed over SSE to the local 3D/2D Live Viewer.
"""
from __future__ import annotations

from copy import deepcopy
import os
from pathlib import Path
import time
from typing import Any, Callable

from .bench import (
    DEFAULT_SCAN_COUNT2,
    OpticalBench,
    lookup_material_atomic,
    run_coating_atomic,
    run_misalignment_atomic,
    run_nonlinear_crystal_atomic,
    run_parameter_scan_atomic,
    run_thermal_cavity_atomic,
)
from .compact import compact_payload
from .viewer import LiveViewerServer, discover_live_viewer

TOOL_NAMES = (
    "bench_create",
    "bench_inspect",
    "bench_set_elements",
    "bench_add_stage",
    "bench_remove_stage",
    "bench_solve",
    "bench_save_load",
    "solve_thermal_cavity",
    "solve_nonlinear_crystal",
    "probe_bench",
    "scan_parameter",
    "analyze_misalignment",
    "analyze_coating",
    "lookup_material",
    "viewer_open",
)

_DIFF_FIELDS = (
    ("focal_mm", "f", "mm"),
    ("length_mm", "L", "mm"),
    ("radius_mm", "R", "mm"),
    ("aoi_deg", "AOI", "°"),
    ("n", "n", ""),
    ("thickness_mm", "d", "mm"),
    ("wavelength_nm", "λ", "nm"),
    ("power_w", "P", "W"),
)


def _sanitize_args(args: dict[str, Any], max_items: int = 6) -> dict[str, Any]:
    """Produce a tiny, transparent parameter preview for the Live Viewer Operation Flow."""
    out: dict[str, Any] = {}
    for k, v in args.items():
        if v is None:
            continue
        if isinstance(v, (int, float, bool)):
            out[k] = v
        elif isinstance(v, str):
            out[k] = v if len(v) <= 80 else v[:77] + "..."
        elif isinstance(v, list):
            if len(v) <= 4 and all(isinstance(x, (int, float, str, bool)) for x in v):
                out[k] = v
            else:
                out[k] = f"[{len(v)} items]"
        elif isinstance(v, dict):
            preview = {}
            for sk in list(v.keys())[:max_items]:
                sv = v[sk]
                if isinstance(sv, (int, float, bool)):
                    preview[sk] = sv
                elif isinstance(sv, str):
                    preview[sk] = sv if len(sv) <= 48 else sv[:45] + "..."
                elif isinstance(sv, list):
                    preview[sk] = f"[{len(sv)}]"
                elif isinstance(sv, dict):
                    preview[sk] = f"{{{len(sv)} keys}}"
            out[k] = preview
    return out


def compute_stage_diff(before_stages: list[dict[str, Any]], after_stages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Compute concise, transparent optical diffs between two bench stage lists."""
    diffs: list[dict[str, Any]] = []
    before_by_uid = {s["uid"]: s for s in before_stages}
    after_by_uid = {s["uid"]: s for s in after_stages}

    for uid, stage in after_by_uid.items():
        if uid not in before_by_uid:
            diffs.append({
                "kind": "added",
                "stage": uid,
                "target": stage.get("label") or uid,
                "field": "stage",
                "before": None,
                "after": f"{stage.get('type') or 'stage'} ({len(stage.get('elements') or [])} el)",
            })
            continue
        prev = before_by_uid[uid]
        prev_els = {str(e.get("uid") or f"el_{i}"): e for i, e in enumerate(prev.get("elements") or [])}
        curr_els = {str(e.get("uid") or f"el_{i}"): e for i, e in enumerate(stage.get("elements") or [])}
        for euid, el in curr_els.items():
            if euid not in prev_els:
                diffs.append({
                    "kind": "added",
                    "stage": uid,
                    "target": el.get("name") or euid,
                    "field": el.get("kind") or "optic",
                    "before": None,
                    "after": f"{el.get('length_mm', el.get('focal_mm', el.get('radius_mm', 'added')))}",
                })
                continue
            pel = prev_els[euid]
            for fkey, flabel, unit in _DIFF_FIELDS:
                a, b = pel.get(fkey), el.get(fkey)
                if a != b and (a is not None or b is not None):
                    suffix = f" {unit}" if unit else ""
                    diffs.append({
                        "kind": "changed",
                        "stage": uid,
                        "target": el.get("name") or euid,
                        "field": flabel,
                        "before": f"{a}{suffix}" if a is not None else "—",
                        "after": f"{b}{suffix}" if b is not None else "—",
                    })
        for euid, pel in prev_els.items():
            if euid not in curr_els:
                diffs.append({
                    "kind": "removed",
                    "stage": uid,
                    "target": pel.get("name") or euid,
                    "field": pel.get("kind") or "optic",
                    "before": "present",
                    "after": None,
                })
        # Compare pump power / crystal length if present
        p_a, p_b = (prev.get("pump") or {}).get("power_w"), (stage.get("pump") or {}).get("power_w")
        if p_a != p_b and (p_a is not None or p_b is not None):
            diffs.append({
                "kind": "changed",
                "stage": uid,
                "target": "Pump",
                "field": "P_pump",
                "before": f"{p_a} W" if p_a is not None else "—",
                "after": f"{p_b} W" if p_b is not None else "—",
            })
        c_a, c_b = (prev.get("crystal") or {}).get("length_mm"), (stage.get("crystal") or {}).get("length_mm")
        if c_a != c_b and (c_a is not None or c_b is not None):
            diffs.append({
                "kind": "changed",
                "stage": uid,
                "target": (stage.get("crystal") or {}).get("material") or "Crystal",
                "field": "L",
                "before": f"{c_a} mm" if c_a is not None else "—",
                "after": f"{c_b} mm" if c_b is not None else "—",
            })

    for uid, stage in before_by_uid.items():
        if uid not in after_by_uid:
            diffs.append({
                "kind": "removed",
                "stage": uid,
                "target": stage.get("label") or uid,
                "field": "stage",
                "before": stage.get("type") or "stage",
                "after": None,
            })

    return diffs[:16]


def build_study_telemetry(tool: str, args: dict[str, Any], result: dict[str, Any]) -> dict[str, Any] | None:
    """Convert standalone atomic study outputs into clean Oscilloscope chart payloads for Live Viewer."""
    if not isinstance(result, dict):
        return None
    if tool == "scan_parameter":
        if result.get("mode") == "2d" and result.get("stable_both"):
            xa = result.get("x_axis") or {}
            ya = result.get("y_axis") or {}
            xl = f"el[{xa.get('element_index', 0)}].{xa.get('parameter', 'x')}"
            yl = f"el[{ya.get('element_index', 0)}].{ya.get('parameter', 'y')}"
            return {
                "kind": "stability_2d",
                "title": f"2D 稳定区图 · {xl} × {yl}",
                "subtitle": _summarize_result(tool, result),
                "heatmap": {
                    "x": result.get("x") or [],
                    "y": result.get("y") or [],
                    "z": result.get("stable_both") or [],
                    "xLabel": xl,
                    "yLabel": yl,
                },
            }
        pts = result.get("points") or []
        if not isinstance(pts, list) or not pts:
            return None
        xs, wt, ws, mt, stable_flags = [], [], [], [], []
        for p in pts:
            if not isinstance(p, dict) or p.get("value") is None:
                continue
            xs.append(float(p["value"]))
            t_info = p.get("tangential") or {}
            s_info = p.get("sagittal") or {}
            wt_val = t_info.get("waist_radius_mm") or (t_info.get("output") or {}).get("radius_mm")
            ws_val = s_info.get("waist_radius_mm") or (s_info.get("output") or {}).get("radius_mm")
            wt.append(round(float(wt_val) * 1000.0, 3) if wt_val is not None else None)
            ws.append(round(float(ws_val) * 1000.0, 3) if ws_val is not None else None)
            mt.append(round(float(t_info["m"]), 4) if t_info.get("m") is not None else None)
            stable_flags.append(bool(p.get("stable_both_planes")))
        el_meta = result.get("element")
        el_name = (
            el_meta.get("name") or el_meta.get("uid") or "Element"
            if isinstance(el_meta, dict)
            else str(el_meta or "Element")
        )
        param_name = str(result.get("parameter") or args.get("parameter") or "parameter")
        return {
            "kind": "scan_parameter",
            "title": f"参数扫描 · {el_name} ({param_name})",
            "subtitle": _summarize_result(tool, result),
            "xLabel": param_name,
            "yLabel": "束腰半径 (µm)",
            "x": xs,
            "series": [
                {"name": "w_T (µm)", "y": wt, "color": "#5eead4"},
                {"name": "w_S (µm)", "y": ws, "color": "#60a5fa", "dash": "dot"},
            ],
            "stability": mt,
            "stableFlags": stable_flags,
            "intervals": result.get("stable_intervals_sampled") or [],
        }

    if tool == "solve_thermal_cavity":
        rows = result.get("rows") or []
        if not isinstance(rows, list) or not rows:
            return None
        xs, pw, fth, wc = [], [], [], []
        for r in rows:
            if not isinstance(r, dict) or r.get("pump_w") is None:
                continue
            xs.append(float(r["pump_w"]))
            pw.append(round(float(r["output_w"]), 4) if r.get("output_w") is not None else None)
            fth.append(round(float(r["thermal_focal_mm"]), 2) if r.get("thermal_focal_mm") is not None else None)
            wc.append(round(float(r["mode_radius_mm"]) * 1000.0, 2) if r.get("mode_radius_mm") is not None else None)
        boundary = (result.get("thermal_boundary_model") or {}).get("end_face_boundary")
        return {
            "kind": "solve_thermal_cavity",
            "title": f"热腔输入-输出特性 · {result.get('medium_preset') or 'Gain Rod'}",
            "subtitle": f"{result.get('wavelength_nm') or 1064} nm · {boundary or 'thermal'} · 收敛 {result.get('converged_points', len(xs))}/{len(xs)}",
            "xLabel": "泵浦功率 P_pump (W)",
            "yLabel": "输出功率 (W) / 热焦距 (mm)",
            "x": xs,
            "series": [
                {"name": "输出功率 (W)", "y": pw, "color": "#f4d37a"},
                {"name": "热焦距 f_th (mm)", "y": fth, "color": "#5eead4", "yaxis": "y2"},
                {"name": "腔模半径 (µm)", "y": wc, "color": "#a78bfa", "yaxis": "y2", "dash": "dot"},
            ],
        }

    if tool == "analyze_coating":
        spec = result.get("spectrum")
        if isinstance(spec, dict) and spec.get("wavelengths_nm"):
            xs = [float(v) for v in spec["wavelengths_nm"]]
            series = []
            for key, label, color in (
                ("R_avg", "R_avg (%)", "#5eead4"),
                ("R_s", "R_s (%)", "#60a5fa"),
                ("R_p", "R_p (%)", "#f472b6"),
                ("T_avg", "T_avg (%)", "#f4d37a"),
            ):
                vals = spec.get(key)
                if isinstance(vals, list) and len(vals) == len(xs):
                    scale = 100.0 if max((float(v) for v in vals if v is not None), default=0.0) <= 1.05 else 1.0
                    series.append({"name": label, "y": [round(float(v) * scale, 4) for v in vals], "color": color})
            if series:
                return {
                    "kind": "analyze_coating",
                    "title": f"薄膜 TMM 光谱 · {result.get('function') or 'Coating'}",
                    "subtitle": f"λ₀ = {result.get('design_wavelength_nm') or '—'} nm · {result.get('mode_used') or 'TMM'}",
                    "xLabel": "波长 λ (nm)",
                    "yLabel": "反射率 / 透射率 (%)",
                    "x": xs,
                    "series": series,
                }
        qrows = result.get("query_results") or []
        if isinstance(qrows, list) and qrows:
            return {
                "kind": "analyze_coating",
                "title": f"膜系校核 · {result.get('function') or 'Coating'} @ {result.get('design_wavelength_nm') or '—'} nm",
                "subtitle": str(result.get("summary") or result.get("model") or "TMM"),
                "table": [
                    {
                        "wavelength_nm": r.get("wavelength_nm"),
                        "band": r.get("band_position") or r.get("status") or "—",
                        "margin_nm": r.get("margin_to_edge_nm"),
                        "R_avg": r.get("R_avg"),
                        "T_avg": r.get("T_avg"),
                    }
                    for r in qrows[:16]
                    if isinstance(r, dict)
                ],
                "stopband": result.get("stopband"),
            }
        return None

    if tool == "solve_nonlinear_crystal":
        sols = result.get("solutions") or []
        if not isinstance(sols, list) or not sols:
            return None
        s0 = sols[0]
        return {
            "kind": "solve_nonlinear_crystal",
            "title": f"相位匹配 · {s0.get('crystal') or 'Crystal'} ({s0.get('process') or 'NLO'} Type-{s0.get('type') or ''})",
            "subtitle": f"{s0.get('lambda1_nm', '')} + {s0.get('lambda2_nm', '')} → {round(float(s0.get('lambda3_nm') or 0), 2)} nm",
            "table": [
                {
                    "plane": s.get("plane"),
                    "theta_deg": round(float(s["theta_deg"]), 3) if s.get("theta_deg") is not None else None,
                    "phi_deg": round(float(s["phi_deg"]), 3) if s.get("phi_deg") is not None else None,
                    "d_eff": round(float(s["d_eff_pm_per_v"]), 4) if s.get("d_eff_pm_per_v") is not None else None,
                    "walkoff_mrad": round(float(s["walkoff_mrad"]), 3) if s.get("walkoff_mrad") is not None else None,
                    "type": s.get("type"),
                }
                for s in sols[:10]
                if isinstance(s, dict)
            ],
        }

    if tool == "analyze_misalignment":
        traj = result.get("trajectory") or []
        out_info = result.get("output") or {}
        xs, yt, ys = [], [], []
        if isinstance(traj, list):
            for row in traj:
                if isinstance(row, dict) and row.get("z_mm") is not None:
                    xs.append(float(row["z_mm"]))
                    yt.append(round(float(row.get("offset_t_um") or 0.0), 3))
                    ys.append(round(float(row.get("offset_s_um") or 0.0), 3))
        return {
            "kind": "analyze_misalignment",
            "title": "失调闭轨与灵敏度分析",
            "subtitle": f"末端偏移 Δx_T = {round(float(out_info.get('offset_t_um') or 0.0), 2)} µm · Δx_S = {round(float(out_info.get('offset_s_um') or 0.0), 2)} µm",
            "xLabel": "轴向坐标 z (mm)",
            "yLabel": "光轴偏移 (µm)",
            "x": xs,
            "series": [
                {"name": "切向偏移 Δx_T (µm)", "y": yt, "color": "#f59e0b"},
                {"name": "弧矢偏移 Δx_S (µm)", "y": ys, "color": "#60a5fa", "dash": "dot"},
            ] if xs else [],
            "metrics": out_info,
        }

    if tool == "lookup_material":
        mats = result.get("materials") or []
        gains = result.get("gain_media") or []
        nls = result.get("nonlinear_crystals") or []
        if not (mats or gains or nls):
            return None
        return {
            "kind": "lookup_material",
            "title": f"材料与 Sellmeier 检索 · “{result.get('query') or args.get('query') or ''}”",
            "subtitle": f"光学材料 {len(mats)} · 增益介质 {len(gains)} · 非线性晶体 {len(nls)}",
            "materials": mats[:8],
            "gain_media": gains[:6],
            "nonlinear_crystals": nls[:6],
        }

    return None


def _summarize_result(tool: str, result: Any) -> str:
    if not isinstance(result, dict):
        return str(result)[:120]
    if tool == "bench_create":
        return f"新建实验台「{result.get('title')}」({result.get('wavelength_nm')} nm)"
    if tool in ("bench_set_elements", "bench_add_stage", "bench_remove_stage"):
        return f"共 {result.get('stage_count', 0)} 级 · {len(result.get('sections') or [])} 段光路已编译"
    if tool == "bench_solve":
        parts = [f"状态 {result.get('status')}"]
        osc = result.get("oscillator") or {}
        if osc.get("average_power_w") is not None:
            parts.append(f"振荡 {osc['average_power_w']:.2f} W")
        if osc.get("thermal_focal_mm") is not None:
            parts.append(f"f_th {osc['thermal_focal_mm']:.1f} mm")
        recs = result.get("receivers") or []
        if recs and recs[-1].get("average_power_w") is not None:
            r = recs[-1]
            parts.append(f"输出 {r.get('wavelength_nm', 0):.1f} nm · {r['average_power_w']:.2f} W")
        return " · ".join(parts)
    if tool == "probe_bench":
        mm = result.get("mode_matching") or {}
        if mm.get("pump_to_mode_ratio") is not None:
            return f"w_p/w_c = {mm['pump_to_mode_ratio']:.2f} · 探针 {len(result.get('hot_cavity_probes') or [])} 点"
        return f"冷腔探针 {result.get('stage_uid')} (L={result.get('total_length_mm')} mm)"
    if tool == "scan_parameter":
        total = result["grid_points"]
        if result["mode"] == "single_pass":
            return f"完成 {result['completed_count']}/{total} 点"
        return f"双平面稳定 {result['stable_count']}/{total} 点"
    if tool == "solve_thermal_cavity":
        return f"热腔收敛 {result.get('converged_points', 0)}/{result.get('attempted', 0)} 点"
    if tool == "solve_nonlinear_crystal":
        return f"找到 {result.get('matched', 0)} 组相位匹配解"
    if tool == "analyze_coating":
        return str(result.get("summary") or f"{result.get('function', 'TMM')} {result.get('status', 'ok')}")[:90]
    if tool == "analyze_misalignment":
        out = result.get("output") or {}
        return f"末端偏移 Δx_T = {float(out.get('offset_t_um') or 0.0):.2f} µm"
    if tool == "lookup_material":
        return f"命中材料 {len(result.get('materials') or [])} · 增益 {len(result.get('gain_media') or [])} · 晶体 {len(result.get('nonlinear_crystals') or [])}"
    if tool == "bench_save_load":
        return f"{result.get('action')} -> {Path(str(result.get('path') or '')).name}"
    if tool == "viewer_open":
        return f"实时画布 {result.get('url')}"
    return str(result.get("status") or "ok")


class HeadlessMCPEngine:
    """Stateful single-bench engine backing the 15 Headless MCP tools."""

    def __init__(self, *, bench_file: str | Path | None = None, auto_viewer: bool = False, viewer_port: int = 0):
        self._viewer_server: LiveViewerServer | None = None
        self._viewer_port = viewer_port
        if bench_file and Path(bench_file).is_file():
            self.bench = OpticalBench.load_json(bench_file)
        else:
            self.bench = OpticalBench()
        env_client = os.environ.get("BEAMWEFT_MCP_CLIENT")
        self.bench.client_name = env_client.strip() if env_client and env_client.strip() else "External MCP Agent"
        if auto_viewer:
            self.viewer_open(open_browser=True)

    def viewer_open(self, *, port: int = 0, open_browser: bool = True) -> dict[str, Any]:
        """Launch or connect to the local live 3D/2D optical bench viewer and sync state."""
        existing = discover_live_viewer()
        if existing and self._viewer_server is None:
            self.bench.viewer_url = existing
            synced = self.bench.sync_viewer(url=existing)
            return {"url": existing, "launched": False, "synced": synced, "mode": "existing_viewer"}
        if self._viewer_server is None:
            self._viewer_server = LiveViewerServer(
                port=port or self._viewer_port,
                initial_state=self.bench.viewer_snapshot(include_snapshots=True),
            )
            url = self._viewer_server.start(open_browser=open_browser)
            self.bench.viewer_url = url
            return {"url": url, "launched": True, "synced": True, "mode": "embedded_viewer"}
        self._viewer_server.publish(self.bench.viewer_snapshot(include_snapshots=True))
        return {"url": self._viewer_server.url, "launched": False, "synced": True, "mode": "embedded_viewer"}

    def shutdown(self) -> None:
        if self._viewer_server is not None:
            self._viewer_server.stop()
            self._viewer_server = None


def _detect_mcp_client_name(server: Any) -> str | None:
    """Best-effort detection of the connected MCP host name (Claude Code / Antigravity / Codex / Cursor / etc.)."""
    env_name = os.environ.get("BEAMWEFT_MCP_CLIENT")
    if env_name and env_name.strip():
        return env_name.strip()
    try:
        low = getattr(server, "_mcp_server", None)
        ctx = getattr(low, "request_context", None) if low is not None else None
        session = getattr(ctx, "session", None) if ctx is not None else None
        params = getattr(session, "client_params", None) if session is not None else None
        info = getattr(params, "clientInfo", None) if params is not None else None
        name = getattr(info, "name", None) if info is not None else None
        if isinstance(name, str) and name.strip():
            return name.strip()
    except Exception:
        pass
    return None


def build_fastmcp_server(*, bench_file: str | Path | None = None, auto_viewer: bool = False, viewer_port: int = 0):
    """Build the MCP stdio server exposing the 15 unified laser-physics tools (supports mcp 1.x and 2.x)."""
    try:
        from mcp.server.mcpserver import MCPServer
        from mcp.server.mcpserver.exceptions import ToolError
    except ImportError:
        from mcp.server.fastmcp import FastMCP as MCPServer
        from mcp.server.fastmcp.exceptions import ToolError
    from mcp.types import ToolAnnotations

    engine = HeadlessMCPEngine(bench_file=bench_file, auto_viewer=auto_viewer, viewer_port=viewer_port)
    server = MCPServer(
        "BeamWeft",
        instructions=(
            "BeamWeft 2.0 unified headless laser & optical bench MCP (15 atomic tools). "
            "Build any laser on ONE continuous optical bench: start with bench_create, "
            "place elements with bench_set_elements or grow stages with bench_add_stage "
            "(oscillator -> fold/relay -> KTP SHG -> LBO SFG -> UV delivery), "
            "solve coupled thermal/Q-switch/nonlinear/2D-walkoff physics with bench_solve, "
            "inspect mode matching and spot sizes with probe_bench, and open the live 3D/2D "
            "optical breadboard canvas with viewer_open. All responses are compact summaries."
        ),
        log_level="WARNING",
    )
    ro = ToolAnnotations(readOnlyHint=True, openWorldHint=False)
    rw = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)

    def _run_tracked(
        tool: str,
        category: str,
        label: str,
        args: dict[str, Any],
        fn: Callable[[], dict[str, Any]],
        *,
        action_kind: str = "read",
        mutates_bench: bool = False,
        capture_snapshot: bool = False,
        stage_uid: str | None = None,
        emit_study: bool = False,
        emit_probe: bool = False,
    ) -> dict[str, Any]:
        client = _detect_mcp_client_name(server)
        before_stages = deepcopy(engine.bench.stages) if mutates_bench else None
        op_id, _seq, parent_rev = engine.bench.begin_operation(
            tool=tool,
            category=category,
            label=label,
            args_preview=_sanitize_args(args),
            client=client,
            action_kind=action_kind,
            stage_uid=stage_uid,
        )
        t0 = time.perf_counter()
        try:
            res = fn()
        except Exception as exc:
            elapsed = int((time.perf_counter() - t0) * 1000)
            message = str(exc)
            if len(message) > 160:
                message = message[:159] + "…"
            engine.bench.finish_operation(
                op_id,
                status="failed",
                duration_ms=elapsed,
                result_summary=message,
                action_kind=action_kind,
                parent_rev=parent_rev,
                stage_uid=stage_uid,
            )
            if isinstance(exc, ValueError):
                raise ToolError(message) from exc
            raise
        elapsed = int((time.perf_counter() - t0) * 1000)
        diffs = compute_stage_diff(before_stages, engine.bench.stages) if before_stages is not None else []
        if tool == "bench_add_stage" and stage_uid is None:
            stage_uid, = (change["stage"] for change in diffs if change["kind"] == "added")
        study = build_study_telemetry(tool, args, res) if emit_study else None
        probe = res if emit_probe and isinstance(res, dict) else None
        status = "completed"
        if isinstance(res, dict) and res.get("status") in ("partial", "failed", "needs_input"):
            status = str(res["status"])
        engine.bench.finish_operation(
            op_id,
            status=status,
            duration_ms=elapsed,
            result_summary=_summarize_result(tool, res),
            diff=diffs,
            action_kind=action_kind,
            parent_rev=parent_rev,
            stage_uid=stage_uid,
            capture_snapshot=capture_snapshot,
            study=study,
            probe=probe,
            full_sync=mutates_bench or action_kind == "solve",
        )
        return res

    @server.tool(annotations=rw)
    def bench_create(title: str = "Laser Optical Bench", wavelength_nm: float = 1064.0, open_viewer: bool = False) -> dict[str, Any]:
        """Create or reset the unified optical bench (blank canvas) with title and primary wavelength (nm)."""
        def _exec() -> dict[str, Any]:
            state = engine.bench.reset(title=title, wavelength_nm=wavelength_nm)
            if open_viewer:
                state["viewer"] = engine.viewer_open(open_browser=True)
            return state

        return _run_tracked(
            "bench_create", "ASSEMBLY", f"创建实验台 · {title}",
            {"title": title, "wavelength_nm": wavelength_nm, "open_viewer": open_viewer},
            _exec, action_kind="edit", mutates_bench=True, capture_snapshot=True,
        )

    @server.tool(annotations=ro)
    def bench_inspect() -> dict[str, Any]:
        """Inspect current bench stages, elements, z coordinates, wavelengths, and latest solved metrics (compact)."""
        return _run_tracked("bench_inspect", "INSPECT", "核对实验台结构", {}, engine.bench.inspect)

    @server.tool(annotations=rw)
    def bench_set_elements(
        elements: list[dict[str, Any]],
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
        """Set elements on the bench (mirrors, lenses, spaces, gain/endcap/nonlinear media, 45° fold mirrors).
        Supports native fiber={core_diameter_um, na} for single-pass sources and coaxial StagePump through M1 & endcaps.
        """
        return _run_tracked(
            "bench_set_elements", "ASSEMBLY", f"更新光路元件 · {label or stage_uid}",
            {"stage_uid": stage_uid, "mode": mode, "wavelength_nm": wavelength_nm, "elements": elements},
            lambda: engine.bench.set_elements(
                elements,
                mode=mode,
                wavelength_nm=wavelength_nm,
                stage_uid=stage_uid,
                label=label,
                operation=operation,
                pump=pump,
                fiber=fiber,
                input_radius_mm=input_radius_mm,
                inputs=inputs,
                thermal=thermal,
            ),
            action_kind="edit", mutates_bench=True, capture_snapshot=True, stage_uid=stage_uid,
        )

    @server.tool(annotations=rw)
    def bench_add_stage(stage: dict[str, Any], replace: bool = True) -> dict[str, Any]:
        """Append or update a physical stage on the continuous bench.
        stage.type accepts: oscillator | amplifier | conversion | shg | sfg | thg | compressor | delivery.
        """
        suid = stage.get("uid")
        slabel = str(stage.get("label") or suid or stage.get("type"))
        return _run_tracked(
            "bench_add_stage", "ASSEMBLY", f"装配光学级 · {slabel}",
            {"stage": stage, "replace": replace},
            lambda: engine.bench.add_stage(stage, replace=replace),
            action_kind="edit", mutates_bench=True, capture_snapshot=True, stage_uid=suid,
        )

    @server.tool(annotations=rw)
    def bench_remove_stage(uid: str) -> dict[str, Any]:
        """Remove a stage from the bench by its uid."""
        return _run_tracked(
            "bench_remove_stage", "ASSEMBLY", f"移除光学级 · {uid}",
            {"uid": uid},
            lambda: engine.bench.remove_stage(uid),
            action_kind="edit", mutates_bench=True, capture_snapshot=True, stage_uid=uid,
        )

    @server.tool(annotations=rw)
    def bench_solve(include_spatial: bool = True) -> dict[str, Any]:
        """Solve the full coupled bench (cold ABCD, coaxial pump, composite-crystal thermal resonator,
        active/passive Q-switching, SHG/SFG nonlinear cascade, and 2D spatial walkoff) and sync live 3D/2D viewer.
        """
        return _run_tracked(
            "bench_solve", "SOLVER", "全链路物理耦合求解",
            {"include_spatial": include_spatial},
            lambda: engine.bench.solve(include_spatial=include_spatial),
            action_kind="solve", capture_snapshot=True,
        )

    @server.tool(annotations=rw)
    def bench_save_load(action: str, path: str) -> dict[str, Any]:
        """Save ('save'), load ('load'), export optical BOM CSV ('export_bom'), export beam-radius w(z) CSV
        ('export_profile'), or export white-paper printable HTML/PDF report ('export_report').
        """
        act = action.strip().lower()

        def _exec() -> dict[str, Any]:
            if act == "save":
                saved = engine.bench.save_json(path)
                return {"action": "save", "path": saved, "stage_count": len(engine.bench.stages)}
            if act == "export_bom":
                saved = engine.bench.export_bom_csv(path)
                return {"action": "export_bom", "path": saved, "rows": len(engine.bench.bom_rows())}
            if act == "export_profile":
                saved = engine.bench.export_beam_profile_csv(path)
                return {"action": "export_profile", "path": saved}
            if act == "export_report":
                saved = engine.bench.export_report_html(path)
                return {"action": "export_report", "path": saved, "stage_count": len(engine.bench.stages)}
            if act == "load":
                prev_client = engine.bench.client_name
                prev_ops = engine.bench.operations
                prev_hist = engine.bench._history
                prev_seq = engine.bench._op_seq
                engine.bench = OpticalBench.load_json(path, viewer_url=engine.bench.viewer_url)
                engine.bench.client_name = prev_client
                engine.bench.operations = prev_ops
                engine.bench._history = prev_hist
                engine.bench._op_seq = prev_seq
                engine.bench.sync_viewer()
                return {"action": "load", "path": str(Path(path).resolve()), **engine.bench.inspect()}
            raise ValueError("action must be 'save', 'load', 'export_bom', 'export_profile', or 'export_report'.")

        label_map = {
            "save": "保存工程",
            "load": "载入工程",
            "export_bom": "导出元件 BOM",
            "export_profile": "导出光斑半径 w(z)",
            "export_report": "导出仿真报告",
        }
        return _run_tracked(
            "bench_save_load", "IO", f"{label_map.get(act, act)} · {Path(path).name}",
            {"action": act, "path": path},
            _exec, action_kind="edit" if act == "load" else "read", mutates_bench=(act == "load"),
            capture_snapshot=(act == "load"),
        )

    @server.tool(annotations=ro)
    def solve_thermal_cavity(params: dict[str, Any], include_profiles: bool = False) -> dict[str, Any]:
        """Solve an end-pumped thermal resonator directly (CW or active/passive Q-switch; supports bare rods
        and diffusion-bonded composite crystals via front_endcap_mm / rear_endcap_mm / end_face_constraint).
        """
        return _run_tracked(
            "solve_thermal_cavity", "THERMAL", "热腔与端帽边界求解",
            {"params": params, "include_profiles": include_profiles},
            lambda: run_thermal_cavity_atomic(params, include_profiles=include_profiles),
            action_kind="solve", emit_study=True,
        )

    @server.tool(annotations=ro)
    def solve_nonlinear_crystal(params: dict[str, Any], include_tuning: bool = False) -> dict[str, Any]:
        """Solve crystal phase-matching angles (theta, phi), d_eff, walk-off, refractive indices, and acceptance bandwidth
        for KTP, LBO, BBO, BiBO, KDP, DKDP, MgO:PPLN, etc.
        """
        cryst = str(params.get("crystal") or "Crystal").upper()
        return _run_tracked(
            "solve_nonlinear_crystal", "NONLINEAR", f"晶体相位匹配 · {cryst}",
            {"params": params, "include_tuning": include_tuning},
            lambda: run_nonlinear_crystal_atomic(params, include_tuning=include_tuning),
            action_kind="solve", emit_study=True,
        )

    @server.tool(annotations=ro)
    def probe_bench(z_mm: float | list[float] | None = None, stage_uid: str | None = None) -> dict[str, Any]:
        """Sample up to 12 local z_mm stations on the specified layout (default first). Cold radii are in
        cold_paraxial.probes[].radii_mm. Hot-cavity probes and mode matching require a thermal solution."""
        if isinstance(z_mm, list) and len(z_mm) > 12:
            raise ToolError("probe_bench accepts at most 12 stations per call. Split into batches or use "
                            "bench_save_load(action='export_profile', path=...) for a dense w(z) CSV.")
        z_label = f"z={z_mm}" if z_mm is not None else "关键截面"
        return _run_tracked(
            "probe_bench", "PROBE", f"激光探针采样 · {z_label}",
            {"z_mm": z_mm, "stage_uid": stage_uid},
            lambda: engine.bench.probe(z_mm=z_mm, stage_uid=stage_uid),
            action_kind="read", stage_uid=stage_uid, emit_probe=True,
        )

    @server.tool(annotations=ro)
    def scan_parameter(
        element_index: int = 0,
        parameter: str = "length_mm",
        start: float = 20.0,
        stop: float = 200.0,
        count: int = 25,
        stage_uid: str | None = None,
        element_index2: int | None = None,
        parameter2: str | None = None,
        start2: float | None = None,
        stop2: float | None = None,
        count2: int = DEFAULT_SCAN_COUNT2,
    ) -> dict[str, Any]:
        """Run a fast 1D parameter scan or 2D stability atlas map (pass element_index2/parameter2/start2/stop2 for 2D)
        and stream the stability curve/heatmap live to the Viewer Oscilloscope.
        """
        stage_uid = engine.bench._layout(stage_uid)["uid"]
        is_2d = any(v is not None for v in (element_index2, parameter2, start2, stop2))
        lbl = f"2D 稳定区扫参 · {parameter} × {parameter2}" if is_2d else f"参数扫参 · {parameter} [{start}..{stop}]"
        result = _run_tracked(
            "scan_parameter", "SCAN", lbl,
            {"stage_uid": stage_uid, "element_index": element_index, "parameter": parameter, "start": start, "stop": stop, "count": count,
             **({"element_index2": element_index2, "parameter2": parameter2, "start2": start2, "stop2": stop2, "count2": count2} if is_2d else {})},
            lambda: run_parameter_scan_atomic(
                engine.bench,
                stage_uid=stage_uid,
                element_index=element_index,
                parameter=parameter,
                start=start,
                stop=stop,
                count=count,
                element_index2=element_index2,
                parameter2=parameter2,
                start2=start2,
                stop2=stop2,
                count2=count2,
            ),
            action_kind="solve", stage_uid=stage_uid, emit_study=True,
        )
        # The Viewer needs every grid point. Only reduce the outbound model response.
        return compact_payload(result, max_list=3)

    @server.tool(annotations=ro)
    def analyze_misalignment(params: dict[str, Any]) -> dict[str, Any]:
        """Compute cavity closed-ray trajectory and sensitivity to mirror tilt (µrad) and lens decenter (µm)."""
        return _run_tracked(
            "analyze_misalignment", "ALIGN", "失调闭轨与灵敏度分析",
            {"params": params},
            lambda: run_misalignment_atomic(params),
            action_kind="solve", emit_study=True,
        )

    @server.tool(annotations=ro)
    def analyze_coating(params: dict[str, Any]) -> dict[str, Any]:
        """Evaluate thin-film TMM mirror/AR coating reflectance, transmittance, and phase across wavelengths and AOI."""
        return _run_tracked(
            "analyze_coating", "COATING", "多层膜系 TMM 光谱计算",
            {"params": params},
            lambda: run_coating_atomic(params),
            action_kind="solve", emit_study=True,
        )

    @server.tool(annotations=ro)
    def lookup_material(query: str = "", wavelength_nm: float | None = None, temperature_c: float = 20.0) -> dict[str, Any]:
        """Search materials, Sellmeier refractive indices n(lambda, T), gain medium presets, and nonlinear crystals
        using relevance-ranked multi-word OR matching.
        """
        return _run_tracked(
            "lookup_material", "MATERIAL", f"材料与色散检索 · {query or 'all'}",
            {"query": query, "wavelength_nm": wavelength_nm, "temperature_c": temperature_c},
            lambda: lookup_material_atomic(query=query, wavelength_nm=wavelength_nm, temperature_c=temperature_c),
            action_kind="read", emit_study=True,
        )

    @server.tool(annotations=rw)
    def viewer_open(port: int = 0, open_browser: bool = True) -> dict[str, Any]:
        """Open (or sync with) the live local 3D/2D optical bench viewer in the browser."""
        return _run_tracked(
            "viewer_open", "VIEWER", "连接 3D/2D 实时观察舱",
            {"port": port, "open_browser": open_browser},
            lambda: engine.viewer_open(port=port, open_browser=open_browser),
            action_kind="read",
        )

    return server, engine


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(prog="beamweft-mcp", description="BeamWeft 2.0 Headless MCP stdio server")
    parser.add_argument("--bench", type=str, default=None, help="Optional bench JSON file to preload")
    parser.add_argument("--viewer", action="store_true", help="Automatically open the live 3D/2D viewer")
    parser.add_argument("--port", type=int, default=0, help="Port for live viewer (0 = auto)")
    args = parser.parse_args(argv)
    server, engine = build_fastmcp_server(bench_file=args.bench, auto_viewer=args.viewer, viewer_port=args.port)
    try:
        server.run(transport="stdio")
    finally:
        engine.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
