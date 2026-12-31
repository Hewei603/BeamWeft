"""BeamWeft 2.0 unified CLI (``beamweft info | mcp | viewer | solve``)."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import time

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


def _cmd_viewer(args: argparse.Namespace) -> int:
    from .bench import OpticalBench
    from .viewer import LiveViewerServer

    initial = None
    bench_path = args.bench
    auto_solve = args.solve
    if args.demo is not None:
        bench_path = str(_builtin_demo_path(args.demo))
        auto_solve = True
    if bench_path:
        bench = OpticalBench.load_json(bench_path)
        if auto_solve:
            print(f"Solving optical bench '{bench.title}' (including 2D spatial walkoff)...", flush=True)
            bench.solve()
        initial = bench.viewer_snapshot()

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
    print(json.dumps(summary, indent=2, ensure_ascii=False))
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
    s_p.add_argument("--no-spatial", action="store_true", help="Skip 2D spatial walkoff field snapshot")

    args = parser.parse_args(argv)
    if args.command == "info":
        return _cmd_info(args)
    if args.command == "mcp":
        return _cmd_mcp(args)
    if args.command == "viewer":
        return _cmd_viewer(args)
    if args.command == "solve":
        return _cmd_solve(args)
    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
