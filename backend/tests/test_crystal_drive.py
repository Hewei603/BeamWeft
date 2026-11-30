import math

import pytest
from pydantic import ValidationError

from app.workbench.crystal_drive import CrystalDrive, prepare_drive
from app.workbench.nonlinear_power import NonlinearCascade, nonlinear_cascade


def drive_input():
    return {"waveform":{"time_ns":[0., 10., 20.], "channels":[
        {"uid":"fundamental", "wavelength_nm":1064., "power_w":[0., 100., 0.], "phase_rad":[.1,.2,.3]}]},
        "basis":"Linear pump with separate, registered seed",
        "projection":{"angle_deg":135}, "seeds":[{"uid":"stokes","wavelength_nm":1100.,"power_w":1.}]}


def test_projection_sign_and_seed_energy_preserve_source_phase_grid():
    result = prepare_drive(CrystalDrive(**drive_input()))
    wave = result["waveform"]
    x, y, seed = wave["channels"]
    assert wave["time_ns"] == [0,10,20]
    assert x["power_w"] == pytest.approx(y["power_w"]) and y["power_w"] == pytest.approx([0,50,0])
    assert x["phase_rad"] == pytest.approx([math.pi+.1,math.pi+.2,math.pi+.3])
    assert y["phase_rad"] == [.1,.2,.3] and seed["power_w"] == [1.,1.,1.]
    assert result["added_seed_j"] == pytest.approx(20e-9)
    assert abs(result["energy_residual_j"]) < 1e-18


@pytest.mark.parametrize("changes",[{"x_channel":"same","y_channel":"same"}, {"source":"absent"},
                                   {"x_channel":"stokes"}])
def test_mode_names_must_resolve_without_overwriting(changes):
    p = drive_input()
    p["projection"].update(changes)
    with pytest.raises(ValueError):
        prepare_drive(CrystalDrive(**p))


def test_each_periodic_crystal_publishes_only_its_own_mean_heat():
    p = drive_input()
    model = {"process":"shg", "material":"synthetic", "parameter_basis":"synthetic equality test",
             "polarization_basis":"scalar", "length_mm":2., "effective_area_mm2":1., "temperature_c":20.,
             "valid_temperature_c":[20,20], "valid_wavelength_nm":[532,1064], "n_fundamental":1.5,
             "n_harmonic":1.5, "fundamental_nm":1064., "d_eff_pm_per_v":0., "fundamental_loss_per_mm":.01}
    stage = {"model":model, "ports":["fundamental","harmonic"]}
    inputs = {"waveform":p["waveform"], "stages":[stage,stage], "quasi_cw_basis":"synthetic absorption test"}
    assert all("mean_deposited_heat_w" not in s for s in nonlinear_cascade(NonlinearCascade(**inputs))["stages"])
    with pytest.raises(ValidationError):
        NonlinearCascade(**inputs,full_period_ns=10)
    stages = nonlinear_cascade(NonlinearCascade(**inputs,full_period_ns=20))["stages"]
    for i,row in enumerate(stages):
        expected = 50.*math.exp(-.02*i)*(-math.expm1(-.02))
        assert row["mean_deposited_heat_w"] == pytest.approx(expected)
