import math

import pytest

from app.workbench.saved_thermal_cavity import SavedCavityStudy, resolve_cavity
from app.workbench.thermo_laser_study import run_coupled_scan


@pytest.mark.parametrize("front,back,fold", [(None, 250, False), (300, None, False), (None, 250, True)])
def test_38w_end_pump_reaches_a_self_consistent_converged_mode(front, back, fold):
    elements = [
        {"kind": "mirror", "uid": "hr", "name": "HR", "radius_mm": front},
        {"kind": "space", "uid": "entrance", "name": "air", "length_mm": 4 if not fold else 2},
        {"kind": "space", "uid": "rod", "name": "rod", "length_mm": 8, "medium_role": "gain", "n": 1.82},
        {"kind": "space", "uid": "gap", "name": "air", "length_mm": 68 if not fold else 40},
    ]
    if fold:
        elements.extend([{"kind": "mirror", "uid": "fold", "name": "fold", "aoi_deg": 12, "radius_mm": 1800},
                         {"kind": "space", "uid": "arm", "name": "arm", "length_mm": 10}])
    elements.append({"kind": "mirror", "uid": "oc", "name": "OC", "radius_mm": back})
    system = {"mode": "standing_wave", "wavelength_nm": 1064, "elements": elements}
    p = resolve_cavity(SavedCavityStudy(layout={"system": system}, gain_uid="rod",
                                       conditions={"operation": "cw", "pump_powers_w": [38]}))
    result = run_coupled_scan(p)
    row = result["rows"][0]
    assert result["status"] == "completed", row.get("transverse_mode", row)
    assert row["transverse_mode"]["status"] == "converged"
    assert math.isfinite(row["output_m2"]) and row["output_m2"] >= 1
    assert row["residual"] < 1e-9
    if fold:
        assert row["mode_radii_mm"]["tangential"] != row["mode_radii_mm"]["sagittal"]

def test_radial_heat_mean_matches_area_integral_and_accepts_truncated_gaussian():
    from app.workbench.thermo_laser_study import HeatedCrystal, heat_response
    import numpy as np
    p=HeatedCrystal(deposited_w=2,rod_radius_mm=.5,pump_radius_mm=.5,probe_radius_mm=.3)
    profile=heat_response(p)["profile"]
    r, t=np.array(profile["radius_mm"]),np.array(profile["temperature_k"])
    assert profile["mean_k"] == pytest.approx(np.trapezoid(2*r*t,r)/r[-1]**2, abs=.002)

@pytest.mark.parametrize("front,back", [(None,250),(300,None)])
def test_short_38w_cavity_distinguishes_ideal_hard_edge_from_finite_edge(front, back):
    from app.workbench.thermo_laser_study import CoupledLaserScan
    p=CoupledLaserScan(operation="cw",pump_powers_w=[38],cavity_length_mm=50,
                       crystal_start_mm=2,gain_length_mm=8,input_radius_mm=front,output_radius_mm=back)
    hard=run_coupled_scan(p)["rows"][0]
    assert hard["output_m2"] is None
    assert hard["transverse_mode"]["status"]=="basis_not_converged"
    soft=run_coupled_scan(p.model_copy(update={"rod_edge_width_mm":.15}))
    assert soft["status"]=="completed"
    assert soft["rows"][0]["transverse_mode"]["rod_edge_width_mm"]==.15
    assert soft["rows"][0]["transverse_mode"]["relative_basis_change"] < .005
