"""Limits and physical invariants for transverse nonlinear beam propagation."""

import math

import numpy as np
import pytest

from app.physics.constants import C_LIGHT, EPSILON_0
from app.physics.nonlinear_field import NonlinearFieldSamplingError, propagate_field
from app.workbench.nonlinear_power import RamanParameters, SFGParameters, SHGParameters


DX = .025
CELLS = 128


def _parameters(**changes):
    return {**{
        "material": "Synthetic constant-index crystal",
        "parameter_basis": "Analytic limiting case",
        "polarization_basis": "Specified scalar tensor projection",
        "length_mm": 10.0, "effective_area_mm2": .17,
        "temperature_c": 20., "valid_temperature_c": [15., 25.],
        "valid_wavelength_nm": [300., 2200.],
    }, **changes}


def _shg(**changes):
    return SHGParameters(**_parameters(**{
        "fundamental_nm": 1064., "n_fundamental": 1.8, "n_harmonic": 1.8,
        "d_eff_pm_per_v": 3., **changes,
    }))


def _sfg(**changes):
    return SFGParameters(**_parameters(**{
        "first_nm": 1064., "second_nm": 1064., "n_first": 1.8, "n_second": 1.8,
        "n_sum": 1.8, "d_eff_pm_per_v": 3., **changes,
    }))


def _gaussian(power, radius=.3, x0=0., y0=0., phase=0.):
    grid = (np.arange(CELLS) + .5 - CELLS / 2) * DX
    beam = np.exp(-((grid[None, :] - x0)**2 + (grid[:, None] - y0)**2) / radius**2)
    return beam * math.sqrt(power / ((beam**2).sum() * DX**2)) * np.exp(1j*phase)


def _moment_x(field):
    grid = (np.arange(CELLS) + .5 - CELLS / 2) * DX
    marg = (np.abs(field)**2).sum(axis=0)
    center = np.average(grid, weights=marg)
    radius = 2 * np.sqrt(np.average((grid - center)**2, weights=marg))
    return center, radius


def test_weak_shg_matches_gaussian_source_width_power_and_mismatch():
    model = _shg(length_mm=.012, qpm_wavevector_per_mm=170)
    entering_w = 5.
    radius = .26
    result = propagate_field(model, [_gaussian(entering_w, radius), None], DX, profile_samples=9)
    assert result["wavelengths_nm"] == [1064., 532.]
    _, width = _moment_x(result["fields"][1])
    assert width == pytest.approx(radius / math.sqrt(2), rel=.0001)
    omega = math.tau * C_LIGHT / (model.fundamental_nm * 1e-9)
    g2 = 2 * omega**2 * (model.d_eff_pm_per_v * 1e-12)**2 / (
        EPSILON_0 * C_LIGHT**3 * model.n_fundamental**2 * model.n_harmonic
    )
    mismatch_half = model.qpm_wavevector_per_mm * model.length_mm / 2
    # Integral of I1^2 for a circular 1/e² Gaussian, with I1 in W/mm².
    predicted_w = g2 * (model.length_mm * entering_w)**2 / (math.pi * radius**2)
    predicted_w *= (math.sin(mismatch_half) / mismatch_half)**2
    assert result["powers_w"][1] == pytest.approx(predicted_w, rel=4e-5)
    assert result["convergence"]["max_relative_field_refinement_change"] < 1e-4
    profile = result["profile"]
    assert len(profile) == 9 and profile[0]["z_mm"] == 0 and profile[-1]["z_mm"] == model.length_mm
    assert profile[0]["channels"][1]["radii_mm"] is None
    assert profile[4]["channels"][1]["power_w"] > 0
    assert profile[-1]["channels"][1]["radii_mm"]["tangential"] == pytest.approx(width)


def test_type_two_shg_depletes_both_1064_inputs():
    entering = [30000., 22000.]
    result = propagate_field(_sfg(), [_gaussian(w) for w in entering] + [None], DX)
    assert result["wavelengths_nm"] == [1064., 1064., 532.]
    leaving = result["powers_w"]
    assert leaving[-1] > .1 * sum(entering)
    assert sum(leaving) == pytest.approx(sum(entering), rel=1e-5)
    for i in range(2):
        assert (entering[i] - leaving[i]) * 1064 == pytest.approx(leaving[2] * 532, rel=3e-5)
    assert result["convergence"]["relative_manley_rowe_residual"] < 1e-5


def test_sfg_frequency_and_transverse_overlap_control_output():
    model = _sfg(second_nm=1550., length_mm=2.)
    result = propagate_field(model, [_gaussian(600., .16), _gaussian(500., .16), None], DX)
    wl = result["wavelengths_nm"]
    assert 1 / wl[2] == pytest.approx(1 / wl[0] + 1 / wl[1], rel=1e-13)
    missed = propagate_field(model, [_gaussian(600., .16, x0=-.65), _gaussian(500., .16, x0=.65), None], DX)
    assert 0 < result["powers_w"][2]
    assert missed["powers_w"][2] < result["powers_w"][2] * 1e-10


def test_no_sources_no_generated_field_and_seed_phase_changes_transfer():
    model = _shg(length_mm=4.)
    dark = propagate_field(model, [np.zeros((CELLS, CELLS)), None], DX)
    assert dark["powers_w"] == [0, 0]
    assert not dark["fields"].any()
    before = _gaussian(8000.)
    gain = propagate_field(model, [before, _gaussian(250., phase=-math.pi / 2)], DX)
    reverse = propagate_field(model, [before, _gaussian(250., phase=math.pi / 2)], DX)
    assert gain["powers_w"][1] > reverse["powers_w"][1]


def test_diffraction_walkoff_and_absorption_apply_without_generation():
    model = _shg(d_eff_pm_per_v=0., fundamental_loss_per_mm=.024, length_mm=40.)
    result = propagate_field(model.model_dump(), [_gaussian(10., .12), None], DX, walkoff_xy_mrad=[[3., 0.], [0., 0.]])
    center, radius = _moment_x(result["fields"][0])
    expected_radius = .12*math.sqrt(1 + (40. * .001064 / (math.pi*1.8*.12**2))**2)
    expected_power = 10. * math.exp(-.024*40.)
    assert center == pytest.approx(.12, abs=1e-9)
    assert radius == pytest.approx(expected_radius, rel=1e-9)
    assert result["powers_w"] == pytest.approx([expected_power, 0], rel=1e-9)
    assert result["absorbed_w"] == pytest.approx(10. - expected_power, rel=1e-10)


def test_seeded_raman_transfers_pump_power_without_inventing_seed():
    model = RamanParameters(**_parameters(pump_nm=1064., raman_shift_cm1=901., gain_m_per_w=1e-10))
    pump = _gaussian(30000., .25)
    without = propagate_field(model, [pump, None], DX, refractive_indices=[1.9, 1.89])
    seeded = propagate_field(model, [pump, _gaussian(100., .25)], DX, refractive_indices=[1.9, 1.89])
    assert without["powers_w"] == pytest.approx([30000., 0])
    assert without["phonon_heat_w"] == 0
    assert 1e7 / seeded["wavelengths_nm"][1] == pytest.approx(1e7/1064 - 901)
    assert seeded["powers_w"][1] > 100.
    assert seeded["powers_w"][0] < 30000.
    assert seeded["phonon_heat_w"] > 0.
    assert sum(seeded["powers_w"]) + seeded["phonon_heat_w"] == pytest.approx(30100., rel=1e-6)
    with pytest.raises(ValueError, match="需要给出"):
        propagate_field(model, [pump, None], DX)


def test_clipped_or_unregistered_input_must_not_publish():
    with pytest.raises(ValueError, match="网格边缘") as error:
        propagate_field(_shg(), [_gaussian(1., x0=1.5), None], DX)
    assert isinstance(error.value, NonlinearFieldSamplingError)
    with pytest.raises(ValueError, match="尺寸"):
        propagate_field(_sfg(), [_gaussian(1.), np.ones((64, 64)), None], DX)
