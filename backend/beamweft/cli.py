"""BeamWeft 2.0 unified CLI (``beamweft info | mcp | viewer | solve``)."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import time
from typing import Any

from . import __version__


def _cmd_info(_args: argparse.Namespace) -> int:
    import beamweft.core as core  # noqa: F401
    from .viewer import find_dist_dir

    dist = find_dist_dir()
    print(json.dumps({
        "version": __version__,
        "core": "ready",
        "python": sys.version.split()[0],
        "viewer_assets": str(dist) if dist else None,
    }, indent=2, ensure_ascii=False))
    return 0


def _cmd_mcp(args: argparse.Namespace) -> int:
    from .mcp_install import detect_clients, install_mcp, uninstall_mcp

    action = args.mcp_action
    if action == "status":
        print(json.dumps(detect_clients(server_name=args.server_name), indent=2, ensure_ascii=False))
        return 0
    if action == "config":
        from .mcp_install import build_server_entry

        entry = build_server_entry(with_viewer=args.viewer, bench_file=args.bench)
        payload = {
            "mcpServers": {args.server_name: entry},
            "codex_toml": (
                f"[mcp_servers.{args.server_name}]\n"
                f"command = {json.dumps(entry['command'])}\n"
                f"args = {json.dumps(entry['args'])}\n"
            ),
        }
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return 0
    if action == "install":
        res = install_mcp(
            clients=args.client,
            server_name=args.server_name,
            with_viewer=args.viewer,
            bench_file=args.bench,
            dry_run=args.dry_run,
        )
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0 if all(r.get("status") != "error" for r in res["results"]) else 1
    if action == "uninstall":
        res = uninstall_mcp(clients=args.client, server_name=args.server_name, dry_run=args.dry_run)
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0
    if action == "serve":
        from .mcp_server import build_fastmcp_server

        server, engine = build_fastmcp_server(
            bench_file=args.bench,
            auto_viewer=args.viewer,
            viewer_port=args.port,
        )
        try:
            server.run(transport="stdio")
        finally:
            engine.shutdown()
        return 0
    raise SystemExit(2)


def _builtin_demo_path(name: str) -> Path:
    examples_dir = Path(__file__).resolve().parent / "examples"
    aliases = {
        "default": "demo_355nm.beamweft.json",
        "355nm": "demo_355nm.beamweft.json",
        "355": "demo_355nm.beamweft.json",
    }
    filename = aliases.get(name.strip().lower(), name)
    path = examples_dir / filename
    if not path.is_file():
        available = sorted(p.stem.replace(".beamweft", "") for p in examples_dir.glob("*.json"))
        raise FileNotFoundError(f"Unknown demo '{name}'. Available demos: {', '.join(available) or 'none'}")
    return path


def _build_demo_with_flow(demo_path: Path) -> Any:
    """Build the built-in demo step-by-step so ``beamweft viewer --demo`` boots with full Mission Control Flow,
    Time-Travel Replay snapshots, Volumetric Probe, and Stability Scan Oscilloscope curves."""
    from .bench import (
        OpticalBench,
        lookup_material_atomic,
        run_parameter_scan_atomic,
    )
    from .mcp_server import build_study_telemetry, compute_stage_diff

    raw = json.loads(demo_path.read_text(encoding="utf-8-sig"))
    stages = raw.get("stages") or []
    bench = OpticalBench(
        title=raw.get("title") or demo_path.stem,
        wavelength_nm=float(raw.get("wavelength_nm") or 1064.0),
    )
    bench.auto_discover_viewer = False
    bench.client_name = "BeamWeft Demo · Autonomous Flow"

    # Step 1: Material & Sellmeier lookup
    op_id, _, prev = bench.begin_operation(
        tool="lookup_material", category="MATERIAL", label="材料与 Sellmeier 检索 · Nd:YAG / KTP / LBO",
        args_preview={"query": "Nd:YAG KTP LBO", "wavelength_nm": 1064.0}, action_kind="read", push=False,
    )
    mat = lookup_material_atomic("Nd:YAG KTP LBO", wavelength_nm=1064.0)
    bench.finish_operation(
        op_id, duration_ms=14,
        result_summary=f"命中材料 {len(mat['materials'])} · 增益 {len(mat['gain_media'])} · 晶体 {len(mat['nonlinear_crystals'])}",
        study=build_study_telemetry("lookup_material", {"query": "Nd:YAG KTP LBO"}, mat),
        parent_rev=prev,
    )

    # Steps 2..N: Assemble each optical stage with diffs + Time-Travel snapshots
    for stage in stages:
        before = [dict(s) for s in bench.stages]
        suid = str(stage.get("uid") or stage.get("type") or "stage")
        slabel = str(stage.get("label") or suid)
        t0 = time.perf_counter()
        op_id, _, prev = bench.begin_operation(
            tool="bench_add_stage", category="ASSEMBLY", label=f"装配光学级 · {slabel}",
            args_preview={"uid": suid, "type": stage.get("type"), "elements": len(stage.get("elements") or [])},
            action_kind="edit", stage_uid=suid, push=False,
        )
        bench.add_stage(stage)
        diffs = compute_stage_diff(before, bench.stages)
        bench.finish_operation(
            op_id, duration_ms=max(12, int((time.perf_counter() - t0) * 1000)),
            result_summary=f"共 {len(bench.stages)} 级已编译 · 实时冷腔预览就绪",
            diff=diffs, action_kind="edit", parent_rev=prev, stage_uid=suid, capture_snapshot=True,
        )

    # Full coupled physics solve (thermal + bonded endcap + Q-switch + KTP SHG + LBO SFG + 2D spatial walkoff)
    t0 = time.perf_counter()
    op_id, _, prev = bench.begin_operation(
        tool="bench_solve", category="SOLVER", label="全链路物理耦合求解 (含 2D 空间走离)",
        args_preview={"include_spatial": True}, action_kind="solve", push=False,
    )
    summary = bench.solve(include_spatial=True)
    osc = summary.get("oscillator") or {}
    recs = summary.get("receivers") or []
    out_txt = f" · 355 nm {recs[-1]['average_power_w']:.2f} W" if recs and recs[-1].get("average_power_w") is not None else ""
    bench.finish_operation(
        op_id, status=str(summary.get("status") or "completed"),
        duration_ms=int((time.perf_counter() - t0) * 1000),
        result_summary=f"1064 nm {osc.get('average_power_w', 0):.2f} W · f_th {osc.get('thermal_focal_mm', 0):.1f} mm{out_txt}",
        action_kind="solve", parent_rev=prev, capture_snapshot=True,
    )

    # Probe mode matching & intracavity waist at key stations
    first_uid = str(stages[0].get("uid")) if stages else None
    t0 = time.perf_counter()
    op_id, _, prev = bench.begin_operation(
        tool="probe_bench", category="PROBE", label="激光探针采样 · 泵浦-腔模重叠核查",
        args_preview={"stage_uid": first_uid, "z_mm": [0.0, 25.0, 100.0]},
        action_kind="read", stage_uid=first_uid, push=False,
    )
    probed = bench.probe(z_mm=[0.0, 25.0, 100.0], stage_uid=first_uid)
    mm = probed.get("mode_matching") or {}
    bench.finish_operation(
        op_id, duration_ms=max(10, int((time.perf_counter() - t0) * 1000)),
        result_summary=f"w_p/w_c = {mm.get('pump_to_mode_ratio', '—')} · 采样 {len(probed.get('hot_cavity_probes') or [])} 截面",
        probe=probed, parent_rev=prev, stage_uid=first_uid, capture_snapshot=True,
    )

    # Stability parameter scan so Studies Oscilloscope is immediately populated
    if first_uid:
        t0 = time.perf_counter()
        op_id, _, prev = bench.begin_operation(
            tool="scan_parameter", category="SCAN", label="后腔臂长稳区扫描 (40..140 mm)",
            args_preview={"stage_uid": first_uid, "element_index": 5, "parameter": "length_mm", "start": 40.0, "stop": 140.0},
            action_kind="solve", stage_uid=first_uid, push=False,
        )
        scan = run_parameter_scan_atomic(
            bench, stage_uid=first_uid, element_index=5, parameter="length_mm", start=40.0, stop=140.0, count=21,
        )
        bench.finish_operation(
            op_id, duration_ms=max(12, int((time.perf_counter() - t0) * 1000)),
            result_summary=f"稳定区 {scan.get('stable_count', 0)}/{scan.get('grid_points', 0)} 点",
            study=build_study_telemetry("scan_parameter", {"parameter": "length_mm"}, scan),
            action_kind="solve", parent_rev=prev, stage_uid=first_uid,
        )
        first_els = stages[0].get("elements") or []
        oc_idx = next((i for i, e in enumerate(first_els) if e.get("kind") == "mirror" and e.get("radius_mm") is not None), None)
        if oc_idx is not None:
            t0 = time.perf_counter()
            op_id, _, prev = bench.begin_operation(
                tool="scan_parameter", category="SCAN", label="2D 稳定区图 · 腔内空气 × 输出镜曲率 R",
                args_preview={"stage_uid": first_uid, "element_index": 5, "parameter": "length_mm", "element_index2": oc_idx, "parameter2": "radius_mm"},
                action_kind="solve", stage_uid=first_uid, push=False,
            )
            scan2d = run_parameter_scan_atomic(
                bench,
                stage_uid=first_uid,
                element_index=5,
                parameter="length_mm",
                start=20.0,
                stop=240.0,
                count=11,
                element_index2=oc_idx,
                parameter2="radius_mm",
                start2=120.0,
                stop2=420.0,
                count2=11,
            )
            bench.finish_operation(
                op_id, duration_ms=max(18, int((time.perf_counter() - t0) * 1000)),
                result_summary=f"双平面稳定 {scan2d.get('stable_count', 0)}/{scan2d.get('grid_points', 0)} 格",
                study=build_study_telemetry("scan_parameter", {"parameter": "length_mm", "parameter2": "radius_mm"}, scan2d),
                action_kind="solve", parent_rev=prev, stage_uid=first_uid,
            )
    return bench


def _cmd_viewer(args: argparse.Namespace) -> int:
    from .bench import OpticalBench
    from .viewer import LiveViewerServer

    initial = None
    bench_path = args.bench
    auto_solve = args.solve
    if args.demo is not None:
        demo_path = _builtin_demo_path(args.demo)
        print(f"Building & solving built-in demo '{demo_path.stem}' with Mission Control Flow...", flush=True)
        bench = _build_demo_with_flow(demo_path)
        initial = bench.viewer_snapshot(include_snapshots=True)
    elif bench_path:
        bench = OpticalBench.load_json(bench_path)
        if auto_solve:
            print(f"Solving optical bench '{bench.title}' (including 2D spatial walkoff)...", flush=True)
            bench.solve()
        initial = bench.viewer_snapshot(include_snapshots=True)

    server = LiveViewerServer(host=args.host, port=args.port, initial_state=initial)
    url = server.start(open_browser=not args.no_browser)
    print(f"BeamWeft {__version__} Live 3D/2D Viewer running at {url}", flush=True)
    print("Press Ctrl+C to stop.", flush=True)
    try:
        while True:
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.stop()
    return 0


def _cmd_solve(args: argparse.Namespace) -> int:
    from .bench import OpticalBench

    bench = OpticalBench.load_json(args.bench)
    summary = bench.solve(include_spatial=not args.no_spatial)
    if args.out:
        Path(args.out).write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if getattr(args, "bom", None):
        bench.export_bom_csv(args.bom)
    if getattr(args, "profile", None):
        bench.export_beam_profile_csv(args.profile)
    if getattr(args, "report", None):
        bench.export_report_html(args.report)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


def _cmd_export(args: argparse.Namespace) -> int:
    from .bench import OpticalBench

    bench = OpticalBench.load_json(args.bench)
    if args.solve:
        bench.solve(include_spatial=not args.no_spatial)
    outputs: dict[str, str] = {}
    if args.bom:
        outputs["bom"] = bench.export_bom_csv(args.bom)
    if args.profile:
        outputs["profile"] = bench.export_beam_profile_csv(args.profile)
    if args.report:
        outputs["report"] = bench.export_report_html(args.report)
    if not outputs:
        stem = Path(args.bench).with_suffix("")
        outputs["bom"] = bench.export_bom_csv(str(stem) + "-bom.csv")
        outputs["profile"] = bench.export_beam_profile_csv(str(stem) + "-beam-radius-z.csv")
        outputs["report"] = bench.export_report_html(str(stem) + "-report.html")
    print(json.dumps(outputs, indent=2, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="beamweft", description="BeamWeft 2.0 laser optics simulation CLI")
    parser.add_argument("--version", action="version", version=f"beamweft {__version__}")
    sub = parser.add_subparsers(dest="command")

    sub.add_parser("info", help="Print BeamWeft core environment info")

    mcp_p = sub.add_parser("mcp", help="Manage or run the 15-tool BeamWeft Headless MCP server")
    mcp_sub = mcp_p.add_subparsers(dest="mcp_action", required=True)

    p_status = mcp_sub.add_parser("status", help="Detect AI clients and show MCP registration status")
    p_status.add_argument("--server-name", default="beamweft")

    p_cfg = mcp_sub.add_parser("config", help="Print universal MCP JSON & Codex TOML config for any host")
    p_cfg.add_argument("--server-name", default="beamweft")
    p_cfg.add_argument("--viewer", action="store_true", help="Auto-open live 3D/2D viewer when MCP starts")
    p_cfg.add_argument("--bench", default=None, help="Optional default bench JSON path")

    p_inst = mcp_sub.add_parser("install", help="Safely register BeamWeft MCP in Antigravity / Claude Code / Cursor")
    p_inst.add_argument("--client", action="append", choices=["antigravity", "claude-code", "claude-desktop", "cursor", "windsurf", "all"],
                        help="Target client(s); omit to auto-detect installed clients")
    p_inst.add_argument("--server-name", default="beamweft")
    p_inst.add_argument("--viewer", action="store_true", help="Auto-open live 3D/2D viewer when MCP starts")
    p_inst.add_argument("--bench", default=None, help="Optional default bench JSON path")
    p_inst.add_argument("--dry-run", action="store_true", help="Preview changes without writing files")

    p_uninst = mcp_sub.add_parser("uninstall", help="Remove BeamWeft MCP registration safely")
    p_uninst.add_argument("--client", action="append", choices=["antigravity", "claude-code", "claude-desktop", "cursor", "windsurf", "all"])
    p_uninst.add_argument("--server-name", default="beamweft")
    p_uninst.add_argument("--dry-run", action="store_true")

    p_serve = mcp_sub.add_parser("serve", help="Run the 15-tool Headless MCP stdio server")
    p_serve.add_argument("--bench", default=None, help="Optional bench JSON file to load on startup")
    p_serve.add_argument("--viewer", action="store_true", help="Auto-open live 3D/2D viewer")
    p_serve.add_argument("--port", type=int, default=0, help="Live viewer port (0 = auto)")

    v_p = sub.add_parser("viewer", help="Launch the live local 3D/2D optical bench viewer")
    v_p.add_argument("--bench", default=None, help="Optional bench JSON file to load")
    v_p.add_argument("--demo", nargs="?", const="355nm", default=None,
                     help="Load and solve a built-in demo laser (default: 355nm composite Q-switch THG)")
    v_p.add_argument("--solve", action="store_true", help="Solve loaded bench immediately")
    v_p.add_argument("--host", default="127.0.0.1")
    v_p.add_argument("--port", type=int, default=8765)
    v_p.add_argument("--no-browser", action="store_true", help="Do not auto-open the system browser")

    s_p = sub.add_parser("solve", help="Solve a saved unified bench JSON file headlessly")
    s_p.add_argument("bench", help="Path to bench JSON file")
    s_p.add_argument("--out", default=None, help="Write JSON summary to file")
    s_p.add_argument("--bom", default=None, help="Also export optical BOM CSV")
    s_p.add_argument("--profile", default=None, help="Also export beam-radius w(z) CSV")
    s_p.add_argument("--report", default=None, help="Also export white-paper HTML/PDF report")
    s_p.add_argument("--no-spatial", action="store_true", help="Skip 2D spatial walkoff field snapshot")

    e_p = sub.add_parser("export", help="Export white-paper HTML/PDF report, w(z) CSV, and BOM CSV from a bench JSON")
    e_p.add_argument("bench", help="Path to bench JSON file")
    e_p.add_argument("--bom", default=None, help="BOM CSV output path")
    e_p.add_argument("--profile", default=None, help="Beam-radius w(z) CSV output path")
    e_p.add_argument("--report", default=None, help="HTML/PDF report output path")
    e_p.add_argument("--solve", action="store_true", help="Run full physics solve before exporting")
    e_p.add_argument("--no-spatial", action="store_true", help="Skip 2D spatial walkoff during solve")

    args = parser.parse_args(argv)
    if args.command == "info":
        return _cmd_info(args)
    if args.command == "mcp":
        return _cmd_mcp(args)
    if args.command == "viewer":
        return _cmd_viewer(args)
    if args.command == "solve":
        return _cmd_solve(args)
    if args.command == "export":
        return _cmd_export(args)
    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
