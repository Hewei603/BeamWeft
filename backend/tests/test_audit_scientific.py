"""Independent small counterexamples for ABCD, dimensional and inference failures."""
import math
from io import BytesIO

import numpy as np
import pytest

from app.api.case_modules import _load_curve_csv
from app.physics import beam
from app.physics.laser_metrics import caird, fit_power_curve, findlay_clay
from app.physics.measurement_data import read_named_csv_columns
from app.workbench.optics import analyze_system


@pytest.mark.parametrize("estimate", [caird, findlay_clay])
def test_loss_fit_requires_independent_transmissions(estimate):
    def data(transmissions):
        return [{"output_coupler_T_pct": t, "threshold_pump": 32 * (t/100 + .009),
                 "slope_efficiency": .42 * t/(t + .9)} for t in transmissions]

    result = estimate(data([2., 4., 4.]))
    assert result["round_trip_loss_pct"] == pytest.approx(.9)
    assert result["warning"] and result["n_points"] == 3
    close = estimate(data([2., 2. + 1e-14, 2. + 2e-14]))
    assert not close["applicable"] and "round_trip_loss_pct" not in close
    assert "透过率" in close["note"]


@pytest.mark.parametrize("r,length", [(500., 500.), (250., 500.), (300., 0.)])
def test_marginal_cavity_never_reports_stable(r, length):
    result = beam.two_mirror_cavity(r, r, length, 1064.)
    assert result["marginal"] and not result["stable"]
    assert math.isnan(result["waist_w0_mm"])


@pytest.mark.parametrize("offset", [1e-5, -1e-5, 1e-6, -1e-6])
def test_near_confocal_physical_waist_and_api_spot(offset):
    # Symmetric cavity. At each mirror R = L/2 + 2 z_R^2/L.
    length, radius = 500., 500. + offset
    zr = math.sqrt(length/2 * (radius - length/2))
    waist = math.sqrt(zr * 1064e-6 / math.pi)
    mirror = waist * math.hypot(1., length / (2*zr))
    result = beam.two_mirror_cavity(radius, radius, length, 1064.)
    assert result["waist_w0_mm"] == pytest.approx(waist, rel=2e-7)
    solved = analyze_system({"mode": "standing_wave", "wavelength_nm": 1064, "elements": [
        {"kind": "mirror", "name": "HR", "radius_mm": radius},
        {"kind": "space", "name": "air", "length_mm": length},
        {"kind": "mirror", "name": "OC", "radius_mm": radius}]})
    assert solved["stable_both_planes"]
    for plane in solved["planes"].values():
        assert plane["input"]["radius_mm"] == pytest.approx(mirror, rel=2e-7)
        assert plane["input"]["q_imag_mm"] == pytest.approx(zr, rel=2e-7)


def test_scaled_unimodular_eigenmode_and_unstable_neighbor():
    # Phase-space quarter turn under coordinate scaling. q = -b²/q.
    b = 2.0**52
    assert beam.cavity_mode_q(np.array([[0., b], [-1/b, 0.]])) == pytest.approx(1j*b)
    assert not beam.stability(np.array([[-1., 2e-6], [2e-11, -1.]]))["stable"]


@pytest.mark.parametrize("plane", ["tangential", "sagittal"])
def test_index_matched_slab_is_free_space(plane):
    # y, physical slope y' in an external medium with no index contrast.
    assert beam.slab(8., 1.6, 22., plane, n_env=1.6) == pytest.approx(np.array([[1., 8.], [0., 1.]]))


def test_flat_response_is_not_threshold_evidence():
    assert fit_power_curve([0, 1, 2, 3, 4], [1]*5)["status"] == "failed"
    assert not findlay_clay([{"threshold_pump": 1., "output_coupler_T_pct": x}
                             for x in [1, 2, 3, 4]])["applicable"]


def test_parts_per_million_passive_loss_is_not_zero():
    loss = 1e-6
    series = [dict(output_coupler_T_pct=100*t, threshold_pump=150*(t + loss),
                   slope_efficiency=.4*t/(t + loss)) for t in [1e-4, 2e-4, 3e-4, 4e-4, 5e-4]]
    for method in (findlay_clay, caird):
        assert method(series)["round_trip_loss_pct"] == pytest.approx(100*loss, rel=1e-10, abs=0)


def test_thread_selection_changes_fresh_process_receipt():
    import os
    import subprocess
    import sys
    from pathlib import Path

    source = ("from app.solver_receipt import solver_receipt; "
              "print(solver_receipt('probe','BeamWeft','1')['sha256'])")
    hashes = [subprocess.check_output([sys.executable, "-c", source], cwd=Path(__file__).resolve().parents[1],
                                      env={**os.environ, "OPENBLAS_NUM_THREADS": str(n)}) for n in (1, 2, 1)]
    assert hashes[0] != hashes[1] and hashes[0] == hashes[2]


def test_large_common_offset_does_not_destroy_slope():
    x = [1e12 + i for i in range(6)]
    result = fit_power_curve(x, [0.125*i for i in range(6)])
    assert result["slope_efficiency"] == pytest.approx(0.125, rel=1e-12)
    assert result["threshold_pump"] == 1e12


@pytest.mark.parametrize("unit", ["mW sr⁻¹", "W sr-1", "mW Hz⁻¹", "W nm⁻¹", "W cm-2 sr-1"])
def test_radiometric_density_is_not_integrated_power(unit):
    with pytest.raises(ValueError):
        read_named_csv_columns(BytesIO(f"pump_W,output [{unit}]\n1,0.2".encode()))


@pytest.mark.parametrize("header", ["wavelength_um,R,T", "wavelength_nm,T,R", "wl_nm,R,R",
                                    "wl_nm,R_pct,T_pct", "wl_nm,R,T,extra", "wl_nm,R", "wl_nm,R_dB,T"])
def test_coating_does_not_reinterpret_axis_or_rt(tmp_path, header):
    file = tmp_path / "透射率.csv"
    file.write_text(header + "\n500,.10,.80\n600,.11,.81\n", encoding="utf8")
    with pytest.raises(ValueError):
        _load_curve_csv(file, "fraction")

