"""Independent quadrature, limiting cases and saved-study entry point tests."""
import math

import numpy as np
import pytest
from scipy.integrate import quad

from app.models import ExperimentCase
from app.physics.thermo_resonator import rod_mode, screen_m2, thermal_power, thermal_profile
from app.workbench.resonator_devices import FiberInjection, Isolator, faraday_isolator, fiber_injection
from app.workbench.thermo_laser_study import CoupledLaserScan, run_coupled_scan
from app.workbench.thermo_laser_study import HeatedCrystal, heat_response
from app.workbench.resonator_devices import GateSnapshot, time_gate


def test_thermal_profile_against_integrated_flux_and_surface_balance():
    p = CoupledLaserScan()
    heat = 7.3
    out = thermal_profile(p, heat)
    norm = -math.expm1(-2*(p.rod_radius_mm/p.pump_radius_mm)**2)
    for i in [0, 10, 38, 100]:
        start = out["radius_mm"][i]
        flux_integral = quad(lambda r: -math.expm1(-2*(r/p.pump_radius_mm)**2)/r, start, p.rod_radius_mm)[0]
        dtemp = heat*flux_integral/(norm*2*math.pi*p.conductivity_w_mk*p.gain_length_mm*.001)
        assert out["temperature_k"][i]-out["surface_k"] == pytest.approx(dtemp, abs=1e-9)
        assert out["elongation_relative_to_rim_um"][i] == pytest.approx(1000*p.gain_length_mm*p.expansion_per_k*dtemp)
    assert (out["surface_k"]-p.coolant_k)*p.cooling_w_m2k*math.tau*p.rod_radius_mm*p.gain_length_mm*1e-6 == pytest.approx(heat)


def test_thermal_lens_against_wavefront_slope_and_cartesian_field_moments():
    p = CoupledLaserScan()
    heat, w = 6., .26
    x = np.linspace(-4*w, 4*w, 311)*1e-3
    X,Y = np.meshgrid(x,x)
    r2 = X**2+Y**2
    weight = np.exp(-2*r2/(w*1e-3)**2)
    weight /= weight.sum()
    norm = -math.expm1(-2*(p.rod_radius_mm/p.pump_radius_mm)**2)
    coefficient = (p.dn_dt_per_k + (p.crystal_index-1)*p.expansion_per_k)*heat/(math.tau*p.conductivity_w_mk*norm)
    gx = -coefficient * X * (-np.expm1(-2*r2/(p.pump_radius_mm*1e-3)**2))/np.maximum(r2,1e-30)
    xx, xs, ss = [np.sum(weight*a) for a in (X*X,X*gx,gx*gx)]
    assert thermal_power(p, heat, w) == pytest.approx(-xs/xx, rel=1e-10)
    expected = math.sqrt(1+4*(math.tau/(p.signal_nm*1e-9))**2*(xx*ss-xs**2))
    assert screen_m2(p, heat, w) == pytest.approx(expected, rel=5e-11)
    assert screen_m2(p, 0., w) == 1


def test_closed_loop_changes_mode_extraction_and_deposited_heat():
    p = CoupledLaserScan(operation="cw", cavity_length_mm=45, output_radius_mm=500, pump_radius_mm=.45, pump_powers_w=[0,10,30])
    cold, _ = rod_mode(p, 0)
    result = run_coupled_scan(p)
    zero, low, high = result["rows"]
    assert result["converged_points"] == 3 and zero["thermal_focal_mm"] is None and zero["output_w"] == 0
    assert high["thermal_focal_mm"] < low["thermal_focal_mm"]
    assert abs(high["mode_radius_mm"]-cold) > .005
    assert high["output_w"] != pytest.approx(high["iteration_log"][0]["output_w"], rel=.001)
    assert high["heat_w"] != pytest.approx(high["iteration_log"][0]["heat_w"], rel=.0001)
    assert all(r["residual"] < p.relative_tolerance for r in result["rows"])
    assert high["m2_phase_screen"] > 1 and high["profile"]["axis_k"] > p.coolant_k
    budget = high["crystal_energy_balance"]
    assert budget["absorbed_pump_w"] == pytest.approx(30*p.absorption_fraction)
    assert budget["balance_residual_w"] == pytest.approx(0, abs=1e-10)
    modal_profile = high["transverse_mode"]["profile"]
    radius = np.array(modal_profile["radius_mm"])
    density = np.array(modal_profile["intensity_per_mm2"])
    assert modal_profile["plane"] == "output coupler" and np.all(density >= 0)
    assert np.trapezoid(2*math.pi*radius*density,radius) == pytest.approx(1, rel=.001)
    # An ideal radiative escape fraction makes heating independent of mode extraction.
    radiative = run_coupled_scan(p.model_copy(update={"fluorescence_escape_fraction":1.}))["rows"][-1]
    assert radiative["heat_w"] == pytest.approx(30*p.absorption_fraction*(1-p.pump_yield*p.pump_nm/p.signal_nm))


def test_failure_preserves_rows_and_never_labels_transients_converged():
    unstable = CoupledLaserScan(operation="cw", cavity_length_mm=500, output_radius_mm=50)
    assert run_coupled_scan(unstable)["rows"][0]["status"] == "unstable"
    partial = run_coupled_scan(CoupledLaserScan(operation="cw",max_iterations=1,pump_powers_w=[0,20]))
    assert partial["status"] == "partial" and partial["converged_points"] == 1
    trial = partial["rows"][1]
    assert trial["status"] == "thermal_not_converged" and not trial["publishable"]
    assert trial["output_w"] is None and trial["iteration_log"][-1]["output_w"] is not None
    with pytest.raises(ValueError):
        CoupledLaserScan(pump_powers_w=[-1])


def test_faraday_nonreciprocity_passivity():
    result = faraday_isolator(Isolator(transmission=.9, extinction_ratio_db=40))
    assert result["forward_fraction"] == pytest.approx(.9)
    assert result["reverse_fraction"] == pytest.approx(.9e-4)
    matrix = np.array(result["transfer"]["matrix"])[:,:,0]
    assert np.linalg.svd(matrix, compute_uv=False)[0] <= 1
    assert not np.allclose(matrix, matrix.T)


def test_switch_stroboscopic_and_rod_heat_transfer():
    p = GateSnapshot()
    for time, expected in [(0,p.q_closed_loss),(p.q_opening_ns,p.q_open_loss),
                           (p.q_opening_ns+p.q_hold_open_ns,p.q_open_loss),(-1,p.q_closed_loss)]:
        data=time_gate(p.model_copy(update={"time_ns":time}))
        assert data["roundtrip_loss"] == pytest.approx(expected)
        assert data["transmission"]**2 == pytest.approx(1-expected)
    config = HeatedCrystal(deposited_w=1.115618,probe_radius_mm=.3,basis="explicit rod thermal conditions")
    hot=heat_response(config)
    assert hot["axis_k"]>hot["surface_k"]>config.coolant_k and hot["focal_air_mm"]>0


def test_fiber_end_projection_against_direct_complex_field_integral():
    p = FiberInjection(incident_w=2, incident_radius_um=4.2, mode_field_diameter_um=9.5,
                       incident_vergence_per_mm=5,offset_x_um=2.4,offset_y_um=-1.8,tilt_x_mrad=7.5,tilt_y_mrad=-19)
    X,Y = np.meshgrid(np.linspace(-25,25,301), np.linspace(-25,25,301))
    u,v = X-p.offset_x_um,Y-p.offset_y_um
    k = math.tau/(p.wavelength_nm*.001)
    incoming = np.exp(-(u*u+v*v)/p.incident_radius_um**2 + 1j*k*.001*((u*u+v*v)*p.incident_vergence_per_mm/2+X*p.tilt_x_mrad+Y*p.tilt_y_mrad))
    fiber = np.exp(-(X*X+Y*Y)/(p.mode_field_diameter_um/2)**2)
    expected = abs(np.vdot(fiber,incoming))**2 / (np.vdot(incoming,incoming).real*np.vdot(fiber,fiber).real)
    assert fiber_injection(p)["guided_w"] == pytest.approx(2*expected,rel=1e-10)


def test_cavity_hg_modes_have_correct_nodes_moments_and_saved_api(db,client):
    system = {"mode":"standing_wave","wavelength_nm":1064,"elements":[{"name":"HR","kind":"mirror"},
              {"name":"air","kind":"space","length_mm":200},{"name":"OC","kind":"mirror","radius_mm":500}]}
    case = ExperimentCase(title="cold cavity HG",cavity_type="custom",goal="Evaluate TEM01 and TEM10.")
    db.add(case)
    db.commit()
    root = f"/api/cases/{case.id}/studies"
    method = client.get(root+"/catalog/hermite_gaussian_cavity_mode").json()
    for m,n in [(1,0),(0,1)]:
        payload = {"layout":{"system":system},"m":m,"n":n}
        response = client.post(root+"/run/hermite_gaussian_cavity_mode",json={"inputs":payload,
                               "version":method["version"],"provider":method["provider"]})
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["study_record"]["id"] and result["m2_x"] == 2*m+1 and result["m2_y"] == 2*n+1
        intensity = np.array(result["intensity_per_mm2"])
        x,y = np.array(result["x_mm"]),np.array(result["y_mm"])
        assert np.sum(intensity)*(x[1]-x[0])*(y[1]-y[0]) == pytest.approx(1)
        assert np.max(intensity[:,75] if m else intensity[75,:]) < 1e-20
        assert result["radius_x_mm"] == pytest.approx(math.sqrt(.001064*math.sqrt(200*300)/math.pi))


def test_thermo_physical_dimension_warnings_catch_um_entered_as_mm():
    p = CoupledLaserScan(
        operation="cw",
        cavity_length_mm=45,
        output_radius_mm=500,
        rod_radius_mm=1.5,
        pump_radius_mm=300.0,
        pump_powers_w=[0.0],
    )
    result = run_coupled_scan(p)
    assert result["warnings"]
    assert "物理参数警告" in result["warnings"][0]
    assert "300 mm" in result["warnings"][0] and "0.3 mm" in result["warnings"][0]

    # Large mm dimensions where pump <= rod still warn:
    large = CoupledLaserScan(
        operation="cw",
        cavity_length_mm=45,
        output_radius_mm=500,
        rod_radius_mm=60.0,
        pump_radius_mm=25.0,
        pump_powers_w=[0.0],
    )
    large_warnings = run_coupled_scan(large)["warnings"]
    assert any("25 mm" in w and "异常偏大" in w for w in large_warnings)
    assert any("60 mm" in w and "异常偏大" in w for w in large_warnings)

    # Normal dimensions emit no physical sanity warning:
    normal = CoupledLaserScan(
        operation="cw",
        cavity_length_mm=45,
        output_radius_mm=500,
        rod_radius_mm=1.5,
        pump_radius_mm=0.32,
        pump_powers_w=[0.0],
    )
    assert not any("物理参数警告" in w for w in run_coupled_scan(normal)["warnings"])

    # side_cooled_crystal_response (heat_response) also warns on oversized pump/probe/rod:
    hot_bad = heat_response(HeatedCrystal(deposited_w=1.0, rod_radius_mm=1.5, pump_radius_mm=300.0, probe_radius_mm=2.0))
    assert len(hot_bad["warnings"]) == 2
    assert any("300 mm" in w for w in hot_bad["warnings"])
    assert any("探测光高斯半径 (2 mm)" in w for w in hot_bad["warnings"])

    hot_ok = heat_response(HeatedCrystal(deposited_w=1.0, rod_radius_mm=1.5, pump_radius_mm=0.32, probe_radius_mm=0.3))
    assert "warnings" not in hot_ok
