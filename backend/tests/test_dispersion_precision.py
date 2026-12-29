"""Traceable material coefficients and temporal phase at a zero-dispersion crossing.

Malitson (1965), doi:10.1364/JOSA.55.001205. Formula 1 in the CC0
refractiveindex.info SiO2/Malitson record at 20 °C. Tests of the stated
material model only. The coating entry uses a representative bulk proxy.
"""
from decimal import Decimal as D, localcontext

import pytest

from app.physics.materials import group_index, gvd_fs2_per_mm, index_of, load_materials, tod_fs3_per_mm
from app.physics.ultrafast import compress
from app.workbench.ultrafast import Compressor


POLES = ("0.0684043", "0.1162414", "9.896161")


def reference(wavelength_nm):
    # Direct real-axis curvature of n² in micrometres.
    with localcontext() as ctx:
        ctx.prec = 75
        x = D(str(wavelength_nm))/1000
        f = D(1)
        first = second = D(0)
        for strength, pole in zip(("0.6961663", "0.4079426", "0.8974794"), POLES, strict=True):
            b, p = D(strength), D(pole)**2
            gap = x*x-p
            f += b*x*x/gap
            first -= 2*b*p*x/gap**2
            second += 2*b*p*(3*x*x+p)/gap**3
        n = f.sqrt()
        curvature = (2*f*second-first**2)/(4*n**3)
        tau = D("6.283185307179586476925286766559005768394338798750211641949889")
        return float(n), float(1000*x**3*curvature/(tau*D("0.299792458")**2))


@pytest.mark.parametrize("key", ["fused_silica", "sio2_film"])
def test_published_poles_are_squared_before_rounding_to_binary64(key):
    assert load_materials()[key]["C"] == [float(D(p)**2) for p in POLES]


@pytest.mark.parametrize("key", ["fused_silica", "sio2_film"])
@pytest.mark.parametrize("nm", [480., 587.6, 800., 1200., 1272.65, 1272.7539322062069, 1272.85, 1550., 2100.])
def test_curvature_across_the_bulk_model_zero(key, nm):
    n, gvd = reference(nm)
    assert abs(index_of(key, nm, 20.).real - n) <= 2e-15
    observed = gvd_fs2_per_mm(key, nm, 20.)
    # Fixed absolute budget in fs²/mm. A relative test is singular at the zero.
    assert abs(observed-gvd) <= 3e-9
    if abs(gvd) > 3e-9:
        assert gvd*observed > 0.


@pytest.mark.parametrize("temp", [20., 10., 0., -40., -100., -190.])
def test_constant_thermal_offset_adds_only_linear_phase(temp):
    data = compress(Compressor(wavelength_nm=587.6, elements=[{
        "kind": "material", "material": "fused_silica", "length_mm": 1., "temperature_c": temp,
    }]))
    # Angular-frequency five-point stencil for 1 mm, refined through h/ω = 1e-12.
    assert abs(data["gdd_fs2"]/57.54058607778579 - 1.) <= 2e-9
    assert abs(data["tod_fs3"]/24.36470742299689 - 1.) <= 2e-7
    assert data["stages"][0]["gdd_fs2"] == data["gdd_fs2"]
    assert data["stages"][0]["tod_fs3"] == data["tod_fs3"]


@pytest.mark.parametrize(("key", "nm", "ng", "gvd", "tod"), [
    ("fused_silica", 213.5, 1.7519540675207352, 345.8386542203269, 120.85979201346694),
    ("nbk7", 1321.98735657366, 1.5193711361536456, .0012625063497027359, 88.60397752498756),
    ("sapphire_o", 2850., 1.7997049719732719, -457.04730591116185, 2488.059162643885),
    ("znse", 9370., 2.4628567094172246, -954.1873671383443, 18001.812635843254),
])
def test_frequency_derivatives_across_materials(key, nm, ng, gvd, tod):
    # Independent frequency-domain reference for 1 mm, from derivatives of
    # ω n(2πc/ω) L/c with c = 0.299792458 µm/fs. Includes near-zero curvature.
    assert abs(group_index(key, nm, 20.) - ng) <= 2e-11 + 2e-11*abs(ng)
    assert abs(gvd_fs2_per_mm(key, nm, 20.) - gvd) <= 2e-7 + 2e-9*abs(gvd)
    assert abs(tod_fs3_per_mm(key, nm, 20.) - tod) <= 2e-6 + 2e-9*abs(tod)

