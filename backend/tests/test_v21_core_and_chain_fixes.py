"""Milestone 1 verification: zero-dependency physics core, composite endcap thermal physics, and chain_builder fixes."""
import ast
import math
from pathlib import Path
import subprocess
import sys

import pytest

from app.physics.thermo_resonator import (
    effective_thermo_optic,
    intracavity_probes,
    resolve_thermal_boundary,
    thermal_power,
    thermal_profile,
)
from app.workbench.chain_builder import CONVERT, DETECT, OSC, compile_laser_chain
from app.workbench.crystal_drive import LinearPolarization
from app.workbench.saved_thermal_cavity import SavedCavityStudy, scan_saved_cavity
from app.workbench.thermo_laser_study import CoupledLaserScan
from beamweft.bench import OpticalBench


PHYSICS_DIR = Path(__file__).resolve().parents[1] / "app" / "physics"


def test_physics_package_has_zero_upward_or_web_imports():
    forbidden_roots = ("fastapi", "sqlalchemy", "alembic", "matplotlib", "PIL", "app.workbench", "app.design", "app.api", "app.models")
    violations = []
    for path in sorted(PHYSICS_DIR.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8-sig"))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                if node.level >= 2:
                    violations.append(f"{path.name}:L{node.lineno} relative upward import level={node.level} ({node.module})")
                elif node.level == 0 and node.module:
                    if any(node.module == f or node.module.startswith(f + ".") for f in forbidden_roots):
                        # Lazy PIL import inside read_pixels() is allowed; reject only module-level imports.
                        if node.module == "PIL" and node.col_offset > 0:
                            continue
                        violations.append(f"{path.name}:L{node.lineno} imports {node.module}")
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    if any(alias.name == f or alias.name.startswith(f + ".") for f in forbidden_roots):
                        violations.append(f"{path.name}:L{node.lineno} imports {alias.name}")
    assert violations == [], "Physics core isolation violated:\n" + "\n".join(violations)


def test_beamweft_core_imports_cleanly_in_isolated_subprocess():
    code = (
        "import sys, beamweft.core; "
        "bad = [m for m in ('fastapi', 'sqlalchemy', 'app.workbench', 'app.design', 'matplotlib', 'PIL') if m in sys.modules]; "
        "assert not bad, f'Unexpected modules loaded: {bad}'; "
        "print('OK')"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert "OK" in proc.stdout


def test_no_sp2_overfitting_string_in_thermo_resonator():
    source = (PHYSICS_DIR / "thermo_resonator.py").read_text(encoding="utf-8")
    assert "SP2" not in source
    p = CoupledLaserScan(operation="cw", pump_powers_w=[10.0], probe_positions_mm=[10.0])
    probes = intracavity_probes(p, 1.0, 2.0)
    assert probes and "SP2" not in probes[0]["power_convention"]


def test_composite_crystal_endcap_boundary_first_principles():
    bare = CoupledLaserScan(
        operation="cw",
        gain_length_mm=10.0,
        rod_radius_mm=1.5,
        pump_radius_mm=0.32,
        absorption_fraction=0.90,
        pump_powers_w=[20.0],
    )
    bonded = bare.model_copy(update={"front_endcap_mm": 5.0, "rear_endcap_mm": 5.0})

    b_bare = resolve_thermal_boundary(bare)
    b_bonded = resolve_thermal_boundary(bonded)

    # Free rod recovers exact classic dn/dT + (n-1)*alpha_T.
    expected_free = bare.dn_dt_per_k + (bare.crystal_index - 1.0) * bare.expansion_per_k
    assert b_bare["end_face_boundary"] == "free_end"
    assert b_bare["end_bulge_factor"] == pytest.approx(1.0)
    assert effective_thermo_optic(bare) == pytest.approx(expected_free, rel=1e-12)

    # 5+10+5 mm YAG composite rod suppresses end-face bulging by ~1 - exp(-5/1.5) ≈ 96.4%.
    assert b_bonded["end_face_boundary"] == "bonded_endcap"
    assert b_bonded["end_bulge_factor"] == pytest.approx(math.exp(-5.0 / 1.5), rel=1e-9)
    assert b_bonded["bulge_suppression_pct"] > 90.0
    ratio = effective_thermo_optic(bare) / effective_thermo_optic(bonded)
    assert 1.65 < ratio < 1.95

    # Thermal lens dioptric power at same heat drops proportionally, and peak temperature drops via axial conduction.
    heat_w = 5.0
    d_bare = thermal_power(bare, heat_w, 0.30)
    d_bonded = thermal_power(bonded, heat_w, 0.30)
    assert d_bare / d_bonded == pytest.approx(ratio, rel=1e-12)

    prof_bare = thermal_profile(bare, heat_w)
    prof_bonded = thermal_profile(bonded, heat_w)
    assert prof_bonded["axis_k"] < prof_bare["axis_k"]
    assert prof_bonded["surface_k"] < prof_bare["surface_k"]
    assert prof_bonded["elongation_relative_to_rim_um"][0] < 0.1 * prof_bare["elongation_relative_to_rim_um"][0]

    # Monotonicity with endcap thickness: 0 -> 1 -> 3 -> 5 -> 20 mm converges to pure dn/dT limit.
    powers = [
        thermal_power(bare.model_copy(update={"front_endcap_mm": t, "rear_endcap_mm": t}), heat_w, 0.30)
        for t in (0.0, 1.0, 3.0, 5.0, 20.0)
    ]
    assert all(a > b for a, b in zip(powers, powers[1:]))
    pure_dndt = bare.model_copy(update={"expansion_per_k": 0.0})
    assert powers[-1] == pytest.approx(thermal_power(pure_dndt, heat_w, 0.30), rel=1e-5)

    # Single-end pumping asymmetry: front endcap suppresses bulge much more than rear endcap alone.
    front_only = bare.model_copy(update={"front_endcap_mm": 5.0, "rear_endcap_mm": 0.0})
    rear_only = bare.model_copy(update={"front_endcap_mm": 0.0, "rear_endcap_mm": 5.0})
    assert resolve_thermal_boundary(front_only)["end_bulge_factor"] < 0.15
    assert resolve_thermal_boundary(rear_only)["end_bulge_factor"] > 0.85


def test_saved_composite_layout_auto_detects_bonded_endcaps():
    composite_elements = [
        {"uid": "m1", "kind": "mirror", "name": "M1"},
        {"uid": "air1", "kind": "space", "name": "前空气", "length_mm": 15.0, "n": 1.0},
        {"uid": "cap1", "kind": "space", "name": "5 mm YAG 前端帽", "length_mm": 5.0, "n": 1.82, "medium_role": "undoped_endcap"},
        {"uid": "gain", "kind": "space", "name": "10 mm Nd:YAG", "length_mm": 10.0, "n": 1.82, "medium_role": "gain"},
        {"uid": "cap2", "kind": "space", "name": "5 mm YAG 后端帽", "length_mm": 5.0, "n": 1.82, "medium_role": "undoped_endcap"},
        {"uid": "air2", "kind": "space", "name": "后空气", "length_mm": 65.0, "n": 1.0},
        {"uid": "m2", "kind": "mirror", "name": "OC", "radius_mm": 300.0},
    ]
    layout = {"system": {"mode": "standing_wave", "wavelength_nm": 1064.0, "elements": composite_elements}}
    auto_res = scan_saved_cavity(SavedCavityStudy(
        layout=layout, gain_uid="gain",
        conditions={"operation": "cw", "pump_powers_w": [20.0], "rod_radius_mm": 1.5, "pump_radius_mm": 0.315},
    ))
    free_res = scan_saved_cavity(SavedCavityStudy(
        layout=layout, gain_uid="gain",
        conditions={"operation": "cw", "pump_powers_w": [20.0], "rod_radius_mm": 1.5, "pump_radius_mm": 0.315,
                    "end_face_constraint": "free"},
    ))
    assert auto_res["status"] == "completed" and free_res["status"] == "completed"
    assert auto_res["thermal_boundary_model"]["end_face_boundary"] == "bonded_endcap"
    assert auto_res["thermal_boundary_model"]["front_endcap_mm"] == pytest.approx(5.0)
    assert auto_res["thermal_boundary_model"]["rear_endcap_mm"] == pytest.approx(5.0)
    assert auto_res["rows"][0]["thermal_power_dioptres"] < free_res["rows"][0]["thermal_power_dioptres"] * 0.70


def test_chain_builder_convert_custom_elements_and_relay_lens_no_500(client):
    # 1. Custom elements with non-default uid and medium_role='nonlinear_shg' must NOT raise StopIteration / HTTP 500.
    spec_custom = {
        "title": "Custom CONVERT elements",
        "stages": [
            {"type": OSC, "thermal": False},
            {
                "type": CONVERT,
                "uid": "shg_ktp",
                "operation": "shg",
                "crystal": {"material": "KTP", "length_mm": 5.0, "plane": "xy", "pm_type": "II", "temperature_c": 25.0},
                "elements": [
                    {"uid": "pre_air", "kind": "space", "name": "前置空气", "length_mm": 20.0},
                    {"uid": "f_lens", "kind": "lens", "name": "聚焦镜", "focal_mm": 120.0},
                    {"uid": "mid_air", "kind": "space", "name": "聚焦间距", "length_mm": 100.0},
                    {"uid": "ktp_rod", "kind": "space", "name": "KTP 5 mm", "length_mm": 5.0, "n": 1.778, "medium_role": "nonlinear_shg"},
                    {"uid": "post_air", "kind": "space", "name": "后置空气", "length_mm": 25.0},
                ],
            },
            {"type": DETECT},
        ],
    }
    graph = compile_laser_chain(spec_custom)
    shg_node = next(n for n in graph.nodes if n.uid == "shg_ktp")
    assert [e.uid for e in shg_node.project.system.elements] == ["pre_air", "f_lens", "mid_air", "ktp_rod", "post_air"]

    # 2. Invalid custom elements without any nonlinear crystal returns 422 (ValueError), NEVER HTTP 500.
    cid = client.post("/api/cases", json={"title": "convert validation"}).json()["id"]
    bad_spec = {
        "stages": [
            {"type": OSC, "thermal": False},
            {
                "type": CONVERT,
                "operation": "shg",
                "crystal": {"material": "KTP", "length_mm": 5.0, "plane": "xy", "pm_type": "II"},
                "elements": [{"uid": "only_air", "kind": "space", "name": "空气", "length_mm": 20.0}],
            },
        ]
    }
    resp = client.post(f"/api/cases/{cid}/chains", json={"graph": bad_spec})
    assert resp.status_code == 422, resp.text

    # 3. Auto-generated CONVERT honors crystal material name, non-zero air gaps, and explicit relay_focal_mm.
    spec_auto = {
        "stages": [
            {"type": OSC, "thermal": False},
            {"type": CONVERT, "uid": "ktp_stage", "operation": "shg", "relay_focal_mm": 120.0,
             "crystal": {"material": "KTP", "length_mm": 5.0, "plane": "xy", "pm_type": "II"}},
            {"type": CONVERT, "uid": "lbo_stage", "operation": "thg",
             "crystal": {"material": "LBO", "length_mm": 12.0, "plane": "yz", "pm_type": "II"}},
        ]
    }
    auto_graph = compile_laser_chain(spec_auto)
    ktp_els = next(n for n in auto_graph.nodes if n.uid == "ktp_stage").project.system.elements
    lbo_els = next(n for n in auto_graph.nodes if n.uid == "lbo_stage").project.system.elements
    assert any(e.kind == "lens" and e.focal_mm == pytest.approx(120.0) for e in ktp_els)
    assert next(e for e in ktp_els if e.medium_role == "nonlinear").name == "KTP (5 mm)"
    assert ktp_els[0].length_mm > 0 and ktp_els[-1].length_mm > 0
    assert next(e for e in lbo_els if e.medium_role == "nonlinear").name == "LBO (12 mm)"
    assert lbo_els[0].length_mm > 0 and lbo_els[-1].length_mm > 0


@pytest.mark.parametrize("names", [{}, {"x_channel": "horizontal", "y_channel": "vertical"}])
def test_compiled_drive_carries_resolved_polarization(names):
    projection = {"angle_deg": 38, **names}
    stage = {"type": CONVERT, "operation": "shg", "crystal": {"pm_type": "II"}, "projection": projection}
    spec = {"stages": [{"type": OSC, "operation": "injected"}, stage]}
    graph = compile_laser_chain(spec)
    drive, = [n for n in graph.nodes if n.kind == "study" and n.method == "prepare_crystal_drive"]
    assert drive.inputs["projection"] == LinearPolarization.model_validate(projection).model_dump()
    del projection["angle_deg"]
    with pytest.raises(ValueError, match="angle_deg"):
        compile_laser_chain(spec)


def test_stage_pump_routes_coaxially_through_front_mirror_and_endcap():
    elements = [
        {"uid": "m1", "kind": "mirror", "name": "M1"},
        {"uid": "air1", "kind": "space", "name": "前空气", "length_mm": 15.0},
        {"uid": "cap1", "kind": "space", "name": "5 mm YAG 前端帽", "length_mm": 5.0, "n": 1.82, "medium_role": "undoped_endcap"},
        {"uid": "gain", "kind": "space", "name": "10 mm Nd:YAG", "length_mm": 10.0, "n": 1.82, "medium_role": "gain"},
        {"uid": "cap2", "kind": "space", "name": "5 mm YAG 后端帽", "length_mm": 5.0, "n": 1.82, "medium_role": "undoped_endcap"},
        {"uid": "air2", "kind": "space", "name": "后空气", "length_mm": 65.0},
        {"uid": "m2", "kind": "mirror", "name": "M2", "radius_mm": 300.0},
    ]
    spec = {
        "stages": [
            {
                "type": OSC,
                "uid": "osc",
                "operation": "cw",
                "elements": elements,
                "pump": {
                    "wavelength_nm": 808.0,
                    "power_w": 25.0,
                    "core_diameter_um": 105.0,
                    "fiber_na": 0.22,
                    "target_n": 1.824,
                    "alpha_per_mm": 0.23,
                    "elements": [
                        {"uid": "p_air1", "kind": "space", "name": "准直前距", "length_mm": 20.0},
                        {"uid": "p_l1", "kind": "lens", "name": "准直镜", "focal_mm": 20.0},
                        {"uid": "p_mid", "kind": "space", "name": "镜间空气", "length_mm": 30.0},
                        {"uid": "p_l2", "kind": "lens", "name": "聚焦镜", "focal_mm": 120.0},
                        {"uid": "p_air2", "kind": "space", "name": "镜到M1距", "length_mm": 99.5},
                    ],
                },
            }
        ]
    }
    graph = compile_laser_chain(spec)
    inc = graph.nodes[0].project.incident_paths[0]
    assert inc.target_uid == "m1"
    assert inc.through_uid == "gain"
    assert inc.shared_interactions == {"m1": "transmit_thin"}
    assert [seg.target_uid for seg in inc.downstream] == ["air1", "cap1", "gain"]
    assert inc.downstream[1].n == pytest.approx(1.824)
    assert inc.tangential.radius_mm == pytest.approx(0.0525)
    assert inc.tangential.m2 == pytest.approx(math.pi * 0.0525 * 0.22 / 0.000808, rel=1e-6)


@pytest.mark.parametrize("operation", ["cw", "active_q"])
def test_headless_operating_point_follows_the_routed_thermal_port(operation):
    bench = OpticalBench()
    bench.auto_discover_viewer = False
    powers = [8., 24.]
    rate = 13500.
    bench.add_stage({"type": OSC, "operation": operation, "pump_row": 1,
                     "inputs": {"pump_powers_w": powers, "pump_radius_mm": .3, "repetition_rate_hz": rate}})
    bench.add_stage({"type": DETECT})
    result = bench.solve(include_spatial=False)
    osc, receiver = result["oscillator"], result["receivers"][0]
    point = bench.records[osc["node_uid"]]["output"]["rows"][1]
    assert result["status"] == "completed"
    assert osc["pump_w"] == powers[1]
    assert osc["average_power_w"] == point["output_w"]
    assert receiver["average_power_w"] == pytest.approx(point["output_w"], rel=1e-4)
    expected_rate = rate / 1000 if operation == "active_q" else None
    assert osc["repetition_rate_khz"] == receiver["repetition_rate_khz"] == expected_rate
    assert (receiver["fwhm_ns"] is None) == (operation == "cw")
    overlap = bench.probe()["mode_matching"]
    assert overlap["cavity_mode_radius_um"] == round(point["mode_radius_mm"] * 1000, 2)


@pytest.mark.parametrize("window_ns", [1., 7.5])
def test_headless_continuous_conversion_preserves_mean_power_independent_of_window(window_ns):
    bench = OpticalBench()
    bench.auto_discover_viewer = False
    power = 3.5
    bench.add_stage({"type": OSC, "operation": "injected", "inputs": {"power_w": power, "window_ns": window_ns}})
    bench.add_stage({"type": CONVERT, "operation": "shg"})
    bench.add_stage({"type": DETECT})
    result = bench.solve(include_spatial=False)
    channels, receiver = result["conversions"][0]["channels"], result["receivers"][0]
    assert all(ch["fwhm_ns"] is None for ch in [*channels, receiver])
    assert sum(ch["average_power_w"] for ch in channels) == pytest.approx(power)
    assert receiver["average_power_w"] == pytest.approx(receiver["peak_power_kw"] * 1000, abs=0.)
    assert receiver["repetition_rate_khz"] is None


@pytest.mark.parametrize("operation", ["cw", "active_q"])
@pytest.mark.parametrize(("powers", "row", "error"), [([12.], 1, "pump_row"), (None, 0, "pump_powers_w")])
def test_headless_invalid_pump_row_is_rejected_even_without_receiver(operation, powers, row, error):
    bench = OpticalBench()
    bench.auto_discover_viewer = False
    with pytest.raises(ValueError, match=error):
        bench.add_stage({"type": OSC, "operation": operation, "inputs": {"pump_powers_w": powers}, "pump_row": row})
