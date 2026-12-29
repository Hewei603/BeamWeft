"""Axial relabeling cannot turn a converging wavefront into a waist."""
import math

import pytest

from app.workbench.beam_predictions import fitted_curvature
from app.workbench.contracts import CausticData
from app.workbench.medium_beam import MaterialPropagation, propagate_sections
from app.workbench.studies import _caustic


@pytest.mark.parametrize("origin", [0., 2.**36, 2.**48])
@pytest.mark.parametrize("offset", [-.5, -.125, 0., .125, .5])
def test_shifted_caustic_preserves_the_registered_wavefront(origin, offset):
    # Independent propagation of second moments. w0=20 um and theta=20 mrad
    # give z_R=1 mm. All sampled offsets are exact even at the large origin.
    fit = _caustic(CausticData(
        z_mm=[origin + i for i in range(-3, 4)],
        radius_mm=[.02 * math.hypot(1., i) for i in range(-3, 4)],
        wavelength_nm=940., medium_n=1.,
        register_plane=dict(axis="tangential", width_basis="second_moment", z_mm=origin + offset),
    ))
    beam = fit["registered_beam"]
    axis = beam["tangential"]
    if offset:
        assert axis["wavefront"] == "curved"
        assert axis["curvature_mm"] == pytest.approx(offset + 1 / offset, rel=1e-9)
    else:
        assert axis["wavefront"] == "waist"
        assert axis["curvature_mm"] is None
    result = propagate_sections(MaterialPropagation(input_beam=beam, sections=[{"length_mm": 1.}]))
    assert result["points"][-1]["radius_t_mm"] == pytest.approx(.02 * math.hypot(1., offset + 1.), rel=1e-9)


@pytest.mark.parametrize("rayleigh_mm", [.125, 1., 1024.])
def test_curvature_roundoff_scales_with_the_beam(rayleigh_mm):
    fit = dict(waist_z_mm=0., waist_radius_mm=rayleigh_mm/64, divergence_half_angle_rad=1/64)
    step = math.ulp(rayleigh_mm)
    for sign in (-1, 1):
        assert fitted_curvature(fit, sign * step) is None
        delta = sign * 64 * step
        assert fitted_curvature(fit, delta) == pytest.approx(delta + rayleigh_mm**2 / delta, rel=1e-12)
