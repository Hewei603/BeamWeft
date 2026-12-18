"""Verification tests for intracavity hard-aperture Fox-Li mode selection, probe diameter conventions & material provenance."""
import math
import numpy as np
import pytest
from scipy.special import jv, roots_legendre

from app.physics.thermal_transverse_mode import aperture_diffraction_discrimination
from app.workbench.laser_dynamics_studies import SaturatedCW, cw_power_curve
from app.workbench.thermo_laser_study import CoupledLaserScan, IntracavityAperture, run_coupled_scan


def _slepian_circular_confocal_1pass_loss(fresnel_number: float, ell: int = 0, quad_n: int = 120) -> float:
    """Exact Slepian (1964) / Fox-Li (1961) circular confocal 1-pass diffraction loss via Hankel kernel."""
    c = 2.0 * math.pi * fresnel_number
    nodes, weights = roots_legendre(quad_n)
    x = 0.5 * (nodes + 1.0)
    w = 0.5 * weights
    kernel = c * jv(ell, c * np.outer(x, x)) * np.sqrt(np.outer(x, x))
    sw = np.sqrt(w)
    mat = (kernel * sw[:, None]) * sw[None, :]
    eigs = np.sort(np.abs(np.linalg.eigvalsh(mat)))[::-1]
    return float(1.0 - eigs[0] ** 2)


@pytest.mark.parametrize("fresnel_number", [0.50, 0.75, 1.00])
def test_confocal_aperture_matches_slepian_exact_integral_equation(fresnel_number: float):
    """Generalized LG (l=0,1) Fox-Li round-trip eigenmode solver matches Slepian (1964) confocal diffraction loss."""
    length_mm = 100.0
    lam_mm = 1064e-6
    radius_mm = math.sqrt(fresnel_number * lam_mm * length_mm)
    # Near-confocal limit (epsilon=1e-4) keeps the cold ABCD matrix strictly inside (-1, 1)
    # while matching the exact confocal waist/Gouy phase to O(epsilon^2) ~ 1e-8.
    cfg = CoupledLaserScan(
        operation="cw",
        pump_powers_w=[0.0],
        cavity_length_mm=length_mm,
        crystal_start_mm=45.0,
        gain_length_mm=10.0,
        crystal_index=1.0,
        group_index=1.0,
        input_radius_mm=length_mm * (1.0 + 1e-4),
        output_radius_mm=length_mm * (1.0 + 1e-4),
        intracavity_apertures=[
            IntracavityAperture(z_mm=0.0, diameter_mm=2.0 * radius_mm, name="M1"),
            IntracavityAperture(z_mm=length_mm, diameter_mm=2.0 * radius_mm, name="M2"),
        ],
    )
    res = aperture_diffraction_discrimination(cfg, 0.0)
    assert res is not None
    assert res["converged"] is True

    l00_1pass = 1.0 - math.sqrt(1.0 - res["tem00_roundtrip_diffraction_loss"])
    l01_1pass = 1.0 - math.sqrt(1.0 - res["tem01_star_roundtrip_diffraction_loss"])
    exact_00 = _slepian_circular_confocal_1pass_loss(fresnel_number, ell=0)
    exact_01 = _slepian_circular_confocal_1pass_loss(fresnel_number, ell=1)

    assert abs(l00_1pass - exact_00) < 5e-4
    assert abs(l01_1pass - exact_01) < 1e-3
    assert res["tem01_star_roundtrip_diffraction_loss"] > res["tem00_roundtrip_diffraction_loss"]
    assert res["tem10_roundtrip_diffraction_loss"] > res["tem00_roundtrip_diffraction_loss"]


def test_aperture_diffraction_asymptotic_zero_loss_limit():
    cfg = CoupledLaserScan(
        operation="cw",
        pump_powers_w=[0.0],
        cavity_length_mm=100.0,
        crystal_start_mm=45.0,
        gain_length_mm=10.0,
        crystal_index=1.0,
        group_index=1.0,
        input_radius_mm=150.0,
        output_radius_mm=150.0,
        intracavity_apertures=[IntracavityAperture(z_mm=50.0, diameter_mm=100.0, name="wide")],
    )
    res = aperture_diffraction_discrimination(cfg, 0.0)
    assert res is not None
    assert res["tem00_roundtrip_diffraction_loss"] < 1e-12
    assert res["tem01_star_roundtrip_diffraction_loss"] < 1e-12


def test_sp2_interior_hard_aperture_mode_selection_and_power_coupling():
    base = dict(
        operation="cw",
        medium_preset="Nd:YVO4",
        pump_powers_w=[15.0],
        cavity_length_mm=310.0,
        crystal_start_mm=2.0,
        gain_length_mm=8.0,
        rod_radius_mm=1.5,
        pump_radius_mm=0.35,
        output_radius_mm=2000.0,
        output_transmission=0.005,
        roundtrip_passive_loss=0.015,
        absorption_fraction=0.95,
        pump_yield=0.95,
        probe_positions_mm=[155.0],
    )
    # 1. Baseline without aperture
    res_plain = run_coupled_scan(CoupledLaserScan(**base))
    assert res_plain["medium_preset"] == "Nd:YVO4 (a-cut, 1 at%, π)"
    assert res_plain["resolved_material"]["preset"] == "Nd:YVO4 (a-cut, 1 at%, π)"
    assert math.isclose(res_plain["resolved_material"]["constants_used"]["conductivity_w_mk"], 5.23, rel_tol=1e-6)
    assert "constants_used" in res_plain["medium_preset_applied"]

    # Check unambiguous probe diameter definitions
    p0 = res_plain["rows"][0]["probes"][0]
    w_um = math.sqrt(p0["w_t_um"] * p0["w_s_um"])
    assert math.isclose(p0["d90_encircled_um"], math.sqrt(2.0 * math.log(10.0)) * w_um, rel_tol=1e-9)
    assert math.isclose(p0["d90_um"], p0["d90_encircled_um"], rel_tol=1e-12)
    assert math.isclose(p0["d_90pct_peak_um"], math.sqrt(-2.0 * math.log(0.90)) * w_um, rel_tol=1e-9)
    assert math.isclose(p0["d_fwhm_um"], math.sqrt(2.0 * math.log(2.0)) * w_um, rel_tol=1e-9)
    assert math.isclose(p0["d_1e2_um"], 2.0 * w_um, rel_tol=1e-9)
    assert p0["d90_encircled_um"] > 4.0 * p0["d_90pct_peak_um"]

    # 2. Diagnostic hard aperture (apply_aperture_loss_to_power=False leaves output_w unchanged)
    res_diag = run_coupled_scan(CoupledLaserScan(
        **base,
        intracavity_apertures=[IntracavityAperture(z_mm=12.0, diameter_mm=2.4, name="ModeIris")],
        apply_aperture_loss_to_power=False,
    ))
    assert math.isclose(res_diag["rows"][0]["output_w"], res_plain["rows"][0]["output_w"], rel_tol=1e-12)
    ap_24 = res_diag["rows"][0]["aperture_mode_selection"]
    assert ap_24["converged"] is True
    assert ap_24["tem01_star_roundtrip_diffraction_loss"] > ap_24["tem00_roundtrip_diffraction_loss"] > 0.0
    assert ap_24["mode_discrimination_ratio"] > 2.0

    # Tighter iris increases diffraction loss monotonically
    res_tight = run_coupled_scan(CoupledLaserScan(
        **base,
        intracavity_apertures=[IntracavityAperture(z_mm=12.0, diameter_mm=1.8, name="TightIris")],
        apply_aperture_loss_to_power=False,
    ))
    ap_18 = res_tight["rows"][0]["aperture_mode_selection"]
    assert ap_18["tem00_roundtrip_diffraction_loss"] > ap_24["tem00_roundtrip_diffraction_loss"]
    assert ap_18["tem01_star_roundtrip_diffraction_loss"] > ap_24["tem01_star_roundtrip_diffraction_loss"]

    # 3. Coupled power feedback reduces CW output power when enabled
    res_coupled = run_coupled_scan(CoupledLaserScan(
        **base,
        intracavity_apertures=[IntracavityAperture(z_mm=12.0, diameter_mm=2.0, name="ModeIris")],
        apply_aperture_loss_to_power=True,
    ))
    assert res_coupled["rows"][0]["aperture_mode_selection"]["applied_to_power_balance"] is True
    assert res_coupled["rows"][0]["output_w"] < res_plain["rows"][0]["output_w"]


def test_cw_saturated_output_writes_medium_preset_and_resolved_material():
    res = cw_power_curve(SaturatedCW(medium_preset="Nd:YVO4", pump_power_w=20.0))
    assert res["medium_preset"] == "Nd:YVO4 (a-cut, 1 at%, π)"
    assert res["resolved_material"]["preset"] == "Nd:YVO4 (a-cut, 1 at%, π)"
    assert res["resolved_material"]["constants_used"]["lifetime_us"] == pytest.approx(90.0)
