"""Milestone 2 verification: unified headless runtime, 15-tool MCP, safe mcp install, and live SSE viewer."""
import json
import math
from pathlib import Path
import subprocess
import sys
import urllib.request

import pytest

from app.mcp import external
from beamweft.bench import (
    OpticalBench,
    lookup_material_atomic,
    run_coating_atomic,
    run_misalignment_atomic,
    run_nonlinear_crystal_atomic,
    run_parameter_scan_atomic,
    run_thermal_cavity_atomic,
)
from beamweft.compact import compact_payload, score_search_match
from beamweft.mcp_install import detect_clients, install_mcp, uninstall_mcp
from beamweft.mcp_server import TOOL_NAMES, build_fastmcp_server
from beamweft.viewer import LiveViewerServer, push_to_viewer


def test_fastmcp_exposes_exact_15_atomic_tools():
    server, engine = build_fastmcp_server()
    try:
        registered = set(server._tool_manager._tools.keys())
        assert registered == set(TOOL_NAMES)
        assert len(registered) == 15
    finally:
        engine.shutdown()


def test_multiword_or_search_fixes_zero_hit_queries():
    # Previously `beamweft_tools(query="pump source fiber NA")` returned [] due to strict AND.
    res = external.catalogue(query="pump source fiber NA")
    names = [t["name"] for t in res["tools"]]
    assert "fiber_pump_imaging" in names
    assert "pump_budget_operating_points" in names
    assert "read_workspace" in external.READ
    assert "read_workspace" not in external.WRITE

    # Material/gain/crystal multi-word lookup also works with relevance ranking.
    mat = lookup_material_atomic("Nd YAG 1064 crystal", wavelength_nm=1064.0)
    assert any("Nd:YAG" in g["preset"] for g in mat["gain_media"])
    assert any(m["key"] == "yag" for m in mat["materials"])
    assert score_search_match("pump fiber NA", "fiber_pump_imaging 光纤泵浦成像", exact_name="fiber_pump_imaging") > 0


def test_compact_payload_prevents_100kb_context_bloat():
    raw_thermal = run_thermal_cavity_atomic({
        "operation": "cw",
        "gain_length_mm": 10.0,
        "front_endcap_mm": 5.0,
        "rear_endcap_mm": 5.0,
        "rod_radius_mm": 1.5,
        "pump_radius_mm": 0.315,
        "pump_powers_w": [20.0],
    }, include_profiles=False)
    serialized = json.dumps(raw_thermal, ensure_ascii=False)
    assert len(serialized) < 8000, f"Compact thermal response too large: {len(serialized)} chars"
    assert raw_thermal["thermal_boundary_model"]["end_face_boundary"] == "bonded_endcap"
    assert raw_thermal["rows"][0]["profile"]["axis_k"] > 293.15

    # Explicit array compaction check.
    big = {"samples": [{"z_mm": i, "radius_mm": 0.3} for i in range(500)], "output_w": 7.58}
    small = compact_payload(big)
    assert small["output_w"] == 7.58
    assert small["samples"]["_compacted_list"] is True
    assert small["samples"]["length"] == 500


def test_headless_bench_end_to_end_355nm_and_viewer_sse(tmp_path):
    viewer = LiveViewerServer(port=0, register=False)
    url = viewer.start(open_browser=False)
    try:
        bench = OpticalBench(title="355 nm Composite Q-Switch Benchmark", wavelength_nm=1064.0, viewer_url=url)
        bench.add_stage({
            "type": "oscillator",
            "uid": "osc_1064",
            "label": "1064 nm 复合晶体主动调Q腔",
            "operation": "active_q",
            "wavelength_nm": 1064.0,
            "elements": [
                {"uid": "m1", "kind": "mirror", "name": "M1 (HR@1064 / HT@808)"},
                {"uid": "air_front", "kind": "space", "name": "前空气", "length_mm": 15.0},
                {"uid": "cap_front", "kind": "space", "name": "5 mm YAG 前端帽", "length_mm": 5.0, "n": 1.82, "medium_role": "undoped_endcap"},
                {"uid": "nd_yag", "kind": "space", "name": "10 mm Nd:YAG", "length_mm": 10.0, "n": 1.82, "medium_role": "gain"},
                {"uid": "cap_rear", "kind": "space", "name": "5 mm YAG 后端帽", "length_mm": 5.0, "n": 1.82, "medium_role": "undoped_endcap"},
                {"uid": "air_rear", "kind": "space", "name": "后空气", "length_mm": 65.0},
                {"uid": "oc", "kind": "mirror", "name": "OC (R=300 mm, T=25%)", "radius_mm": 300.0},
            ],
            "pump": {
                "wavelength_nm": 808.0,
                "power_w": 25.0,
                "core_diameter_um": 105.0,
                "fiber_na": 0.22,
                "target_n": 1.824,
                "alpha_per_mm": 0.23,
                "elements": [
                    {"uid": "p_air1", "kind": "space", "name": "准直前距", "length_mm": 20.0},
                    {"uid": "p_l1", "kind": "lens", "name": "准直镜 L1", "focal_mm": 20.0},
                    {"uid": "p_mid", "kind": "space", "name": "镜间空气", "length_mm": 30.0},
                    {"uid": "p_l2", "kind": "lens", "name": "聚焦镜 L2", "focal_mm": 120.0},
                    {"uid": "p_air2", "kind": "space", "name": "镜到M1距", "length_mm": 99.5},
                ],
            },
            "inputs": {
                "output_transmission": 0.25,
                "repetition_rate_hz": 10000.0,
                "rod_radius_mm": 1.5,
                "roundtrip_passive_loss": 0.03,
            },
        })
        bench.add_stage({
            "type": "conversion",
            "uid": "shg_ktp",
            "label": "45° 转折 + KTP 倍频 532 nm",
            "operation": "shg",
            "crystal": {"material": "KTP", "length_mm": 5.0, "plane": "xy", "pm_type": "II", "temperature_c": 25.0},
            "elements": [
                {"uid": "air_oc_m3", "kind": "space", "name": "输出空气", "length_mm": 35.0},
                {"uid": "m3_fold", "kind": "mirror", "name": "45° 转折镜 M3", "aoi_deg": 45.0},
                {"uid": "air_m3_ktp", "kind": "space", "name": "转折后空气", "length_mm": 25.0},
                {"uid": "ktp", "kind": "space", "name": "KTP (5 mm)", "length_mm": 5.0, "n": 1.778, "medium_role": "nonlinear"},
                {"uid": "air_ktp_out", "kind": "space", "name": "532 nm 空气段", "length_mm": 30.0},
            ],
        })
        bench.add_stage({
            "type": "conversion",
            "uid": "sfg_lbo",
            "label": "LBO 和频 355 nm",
            "operation": "thg",
            "crystal": {"material": "LBO", "length_mm": 12.0, "plane": "yz", "pm_type": "II", "temperature_c": 25.0},
        })
        bench.add_stage({
            "type": "delivery",
            "uid": "uv_out",
            "label": "355 nm 紫外准直输出",
            "elements": [
                {"uid": "air_lbo_col", "kind": "space", "name": "355 空气段", "length_mm": 40.0},
                {"uid": "uv_col", "kind": "lens", "name": "UV 准直镜", "focal_mm": 150.0},
                {"uid": "air_col_det", "kind": "space", "name": "准直输出段", "length_mm": 50.0},
            ],
        })

        summary = bench.solve(include_spatial=True)
        assert summary["status"] == "completed", summary
        assert len(json.dumps(summary, ensure_ascii=False)) < 12000

        osc = summary["oscillator"]
        assert osc["average_power_w"] > 4.0
        assert osc["thermal_boundary_model"]["end_face_boundary"] == "bonded_endcap"
        assert osc["thermal_boundary_model"]["bulge_suppression_pct"] > 90.0

        rec = summary["receivers"][-1]
        assert rec["wavelength_nm"] == pytest.approx(1064.0 / 3.0, rel=1e-3)
        assert rec["energy_uj"] > 0 and rec["average_power_w"] > 0 and rec["fwhm_ns"] > 0

        sp = summary["spatial"]
        assert sp["status"] == "completed" and sp["grid_converged"]
        assert len(sp["receivers"]) >= 1

        # Probe mode matching & scan parameter
        probed = bench.probe(z_mm=[0.0, 25.0, 100.0], stage_uid="osc_1064")
        assert probed["mode_matching"]["pump_to_mode_ratio"] > 0
        assert len(probed["hot_cavity_probes"]) == 3

        scanned = run_parameter_scan_atomic(bench, stage_uid="osc_1064", element_index=5, parameter="length_mm", start=40.0, stop=90.0, count=6)
        assert scanned["status"] == "completed"

        # Save & load JSON round-trip
        saved_file = tmp_path / "benchmark_355.beamweft.json"
        bench.save_json(saved_file)
        reloaded = OpticalBench.load_json(saved_file)
        assert len(reloaded.stages) == 4
        assert reloaded.title == bench.title

        # Live viewer HTTP state synced automatically (bypass any host HTTP proxy for loopback)
        assert push_to_viewer(bench.viewer_snapshot(), url=url)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url + "/api/state", timeout=3) as resp:
            live_state = json.loads(resp.read().decode("utf-8"))
        assert live_state["title"] == bench.title
        assert live_state["summary"]["status"] == "completed"
        assert len(live_state["receiverIntensity"]) >= 1
    finally:
        viewer.stop()


def test_atomic_physics_tools_standalone():
    pm = run_nonlinear_crystal_atomic({"crystal": "lbo", "lambda1_nm": 1064.0, "lambda2_nm": 532.0, "pm_type": "II"})
    assert pm["matched"] >= 1
    coat = run_coating_atomic({
        "nominal": {"function": "HR", "design_wavelength_nm": 1064.0},
        "query_wavelengths_nm": [1064.0, 808.0],
        "aoi_deg": 0.0,
    })
    assert coat["status"] == "completed"
    mis = run_misalignment_atomic({
        "system": {
            "mode": "standing_wave",
            "wavelength_nm": 1064.0,
            "elements": [
                {"uid": "hr", "kind": "mirror", "name": "HR"},
                {"uid": "air", "kind": "space", "name": "Air", "length_mm": 100.0},
                {"uid": "oc", "kind": "mirror", "name": "OC", "radius_mm": 250.0},
            ],
        },
        "errors": [{"uid": "hr", "tilt_t_urad": 50.0}],
    })
    assert mis["status"] == "completed"
    assert math.isfinite(mis["output"]["offset_t_um"])


def test_mcp_install_and_uninstall_safe_backup_and_malformed_guard(tmp_path):
    fake_home = tmp_path / "home"
    ag_cfg = fake_home / ".gemini" / "config" / "mcp_config.json"
    ag_cfg.parent.mkdir(parents=True)
    ag_cfg.write_text(json.dumps({"mcpServers": {"existing-tool": {"command": "foo", "args": []}}}, indent=2), encoding="utf-8")

    # Malformed Cursor config must NOT be overwritten
    cur_cfg = fake_home / ".cursor" / "mcp.json"
    cur_cfg.parent.mkdir(parents=True)
    cur_cfg.write_text("{ broken json,, }", encoding="utf-8")

    # Dry run does not modify files
    dry = install_mcp(clients=["antigravity"], home=fake_home, dry_run=True)
    assert dry["results"][0]["status"] == "dry_run"
    assert "beamweft" not in json.loads(ag_cfg.read_text(encoding="utf-8"))["mcpServers"]

    # Real install writes atomically, preserves existing server, creates .bak, refuses broken Cursor file
    res = install_mcp(clients=["antigravity", "cursor"], home=fake_home, with_viewer=True)
    by_client = {r["client"]: r for r in res["results"]}
    assert by_client["antigravity"]["status"] == "installed"
    assert by_client["antigravity"]["backup_path"] is not None
    assert by_client["cursor"]["status"] == "error"
    assert cur_cfg.read_text(encoding="utf-8") == "{ broken json,, }"

    updated = json.loads(ag_cfg.read_text(encoding="utf-8"))
    assert "existing-tool" in updated["mcpServers"]
    assert "beamweft" in updated["mcpServers"]
    assert "--viewer" in updated["mcpServers"]["beamweft"]["args"]

    # Status detection confirms installation
    statuses = {s["client"]: s for s in detect_clients(home=fake_home)}
    assert statuses["antigravity"]["installed"] is True

    # Uninstall removes only beamweft and keeps existing-tool
    removed = uninstall_mcp(clients=["antigravity"], home=fake_home)
    assert removed["results"][0]["status"] == "removed"
    after = json.loads(ag_cfg.read_text(encoding="utf-8"))
    assert "existing-tool" in after["mcpServers"]
    assert "beamweft" not in after["mcpServers"]


def test_headless_core_imports_zero_web_orm_imaging_deps():
    """Guarantee Headless runtime never pulls Desktop-only deps (sqlalchemy, fastapi, PIL, openpyxl, etc.)."""
    code = (
        "import sys; "
        "import beamweft.core, beamweft.bench, beamweft.viewer, beamweft.mcp_install, beamweft.cli; "
        "bad = ['sqlalchemy', 'fastapi', 'PIL', 'openpyxl', 'pydantic_settings', 'dotenv', 'matplotlib', 'alembic', 'pypdf']; "
        "leaked = [b for b in bad if any(m == b or m.startswith(b + '.') for m in sys.modules)]; "
        "assert not leaked, f'Leaked non-core imports: {leaked}'"
    )
    res = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert res.returncode == 0, f"Subprocess failed:\nSTDOUT:{res.stdout}\nSTDERR:{res.stderr}"


def test_builtin_demo_355nm_loads_cleanly():
    from beamweft.cli import _build_demo_with_flow, _builtin_demo_path

    demo = _builtin_demo_path("355nm")
    assert demo.is_file()
    bench = OpticalBench.load_json(demo)
    assert len(bench.stages) == 4
    assert "355" in bench.title

    # Demo Mission Control flow populates operations, Time-Travel snapshots, active probe, and scan oscilloscope study
    flow_bench = _build_demo_with_flow(demo)
    snap = flow_bench.viewer_snapshot(include_snapshots=True)
    assert len(snap["operations"]) >= 7
    assert len(snap["historyIndex"]) >= 5
    assert len(snap["_snapshots"]) >= 5
    assert snap["activeProbe"] is not None
    assert any(s["kind"] == "scan_parameter" for s in snap["studies"])
    assert any(s["kind"] == "lookup_material" for s in snap["studies"])


def test_mission_control_viewer_event_snapshot_and_export_endpoints():
    from beamweft.cli import _build_demo_with_flow, _builtin_demo_path
    from beamweft.viewer import push_viewer_event

    bench = _build_demo_with_flow(_builtin_demo_path("355nm"))
    viewer = LiveViewerServer(port=0, register=False, initial_state=bench.viewer_snapshot(include_snapshots=True))
    url = viewer.start(open_browser=False)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        # 1) Incremental POST /api/event patches activeOp without dropping heavy state
        ok = push_viewer_event({
            "clientName": "Codex CLI",
            "activeOp": {"op_id": "op_live", "tool": "probe_bench", "category": "PROBE", "status": "running"},
        }, url=url)
        assert ok
        with opener.open(url + "/api/state", timeout=3) as resp:
            st = json.loads(resp.read().decode("utf-8"))
        assert st["clientName"] == "Codex CLI"
        assert st["activeOp"]["op_id"] == "op_live"
        assert st["summary"]["status"] == "completed"

        # 2) GET /api/snapshot/<id> serves historical Time-Travel snapshot
        first_sid = st["historyIndex"][0]["snapshot_id"]
        with opener.open(url + f"/api/snapshot/{first_sid}", timeout=3) as resp:
            hist = json.loads(resp.read().decode("utf-8"))
        assert hist["snapshot_id"] == first_sid
        assert hist["graph"] is not None

        # 3) GET /api/export.json serves valid portable bench JSON
        with opener.open(url + "/api/export.json", timeout=3) as resp:
            exported = json.loads(resp.read().decode("utf-8"))
        assert exported["format"] == "beamweft.bench.v1"
        assert len(exported["stages"]) == 4
    finally:
        viewer.stop()


def test_mcp_tracked_telemetry_records_diffs_and_studies():
    from beamweft.mcp_server import build_study_telemetry, compute_stage_diff

    before = [{"uid": "osc", "type": "oscillator", "elements": [{"uid": "l1", "kind": "lens", "name": "L1", "focal_mm": 100.0}]}]
    after = [
        {"uid": "osc", "type": "oscillator", "elements": [{"uid": "l1", "kind": "lens", "name": "L1", "focal_mm": 125.0}]},
        {"uid": "shg", "type": "conversion", "label": "KTP SHG", "elements": []},
    ]
    diffs = compute_stage_diff(before, after)
    assert any(d["kind"] == "changed" and d["before"] == "100.0 mm" and d["after"] == "125.0 mm" for d in diffs)
    assert any(d["kind"] == "added" and d["stage"] == "shg" for d in diffs)

    pm = run_nonlinear_crystal_atomic({"crystal": "lbo", "lambda1_nm": 1064.0, "lambda2_nm": 532.0, "pm_type": "II"})
    study = build_study_telemetry("solve_nonlinear_crystal", {"crystal": "lbo"}, pm)
    assert study is not None and study["kind"] == "solve_nonlinear_crystal" and len(study["table"]) >= 1


def test_headless_2d_stability_atlas_and_deliverable_exports(tmp_path):
    from beamweft.cli import _builtin_demo_path
    from beamweft.mcp_server import build_study_telemetry

    bench = OpticalBench.load_json(_builtin_demo_path("355nm"))
    oc_idx = next(i for i, e in enumerate(bench.stages[0]["elements"]) if e.get("kind") == "mirror" and e.get("radius_mm") is not None)
    scan2d = run_parameter_scan_atomic(
        bench,
        stage_uid="osc_1064",
        element_index=5,
        parameter="length_mm",
        start=40.0,
        stop=120.0,
        count=5,
        element_index2=oc_idx,
        parameter2="radius_mm",
        start2=150.0,
        stop2=400.0,
        count2=5,
    )
    assert scan2d["mode"] == "2d"
    assert scan2d["grid_points"] == 25
    assert scan2d["stable_count"] > 0

    study2d = build_study_telemetry("scan_parameter", {"parameter": "length_mm", "parameter2": "radius_mm"}, scan2d)
    assert study2d is not None and study2d["kind"] == "stability_2d"
    assert len(study2d["heatmap"]["z"]) == 5

    bench.solve(include_spatial=True)
    bom_path = tmp_path / "demo-bom.csv"
    profile_path = tmp_path / "demo-profile.csv"
    rep_path = tmp_path / "demo-report.html"
    bench.export_bom_csv(bom_path)
    bench.export_beam_profile_csv(profile_path)
    bench.export_report_html(rep_path)
    bom_raw = bom_path.read_text(encoding="utf-8-sig")
    assert "Nd:YAG" in bom_raw and "\n\n" not in bom_raw
    prof_lines = [ln for ln in profile_path.read_text(encoding="utf-8-sig").splitlines() if ln.strip()]
    assert prof_lines[0] == "Stage,Channel,Wavelength (nm),Axis,z (mm),Radius w (um),Diameter 2w (um),Basis"
    assert len(prof_lines) > 200 and any("1064" in ln for ln in prof_lines[1:]) and any("532" in ln for ln in prof_lines[1:])
    html_text = rep_path.read_text(encoding="utf-8")
    assert "Optical Bill of Materials" in html_text and "window.print()" in html_text and "uv_out-receiver" in html_text


def test_desktop_runtime_manifest_has_no_missing_files():
    scripts_dir = Path(__file__).resolve().parents[1] / "scripts"
    sys.path.insert(0, str(scripts_dir))
    try:
        import build_desktop_trial as bdt

        sources = list(bdt.runtime_sources())
        missing = [str(p) for p in sources if not p.is_file()]
        assert not missing, f"Desktop runtime manifest references missing files: {missing}"
        names = {p.name for p in sources}
        assert "demo_355nm.beamweft.json" in names
        assert "chain_schema.py" in names
        assert "project_schema.py" in names
    finally:
        sys.path.remove(str(scripts_dir))
