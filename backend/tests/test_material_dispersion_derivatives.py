"""Independent frequency-domain differences of the published Malitson Sellmeier law."""
from decimal import Decimal as D, localcontext

import pytest

from app.physics.materials import group_index, gvd_fs2_per_mm, tod_fs3_per_mm


@pytest.mark.parametrize("wavelength_nm", [480, 800, 1200, 1550, 2100])
def test_bulk_silica_phase_derivatives_in_frequency(wavelength_nm):
    # k(ω) in rad/mm. This oracle differentiates in angular frequency,
    # independently of the production wavelength derivatives and unit conversions.
    with localcontext() as ctx:
        ctx.prec = 65
        c = D("0.000299792458")  # mm/fs
        tau = 2 * D("3.141592653589793238462643383279502884197169399375105820974944592")
        omega = tau * c / (D(wavelength_nm) / 10**6)
        strengths = (D("0.6961663"), D("0.4079426"), D("0.8974794"))
        poles_um = (D("0.0684043"), D("0.1162414"), D("9.896161"))

        def k(w):
            wl2 = (1000 * tau * c / w) ** 2
            n2 = 1 + sum(b * wl2 / (wl2 - pole**2) for b, pole in zip(strengths, poles_um))
            return n2.sqrt() * w / c

        h = omega / 10**6
        left2, left, center, right, right2 = [k(omega + j*h) for j in range(-2, 3)]
        ng = c * (right - left) / (2*h)
        gvd = (right - 2*center + left) / h**2
        tod = (right2 - 2*right + 2*left - left2) / (2*h**3)
    assert group_index("fused_silica", wavelength_nm) == pytest.approx(float(ng), rel=1e-8)
    assert gvd_fs2_per_mm("fused_silica", wavelength_nm) == pytest.approx(float(gvd), rel=1e-7)
    assert tod_fs3_per_mm("fused_silica", wavelength_nm) == pytest.approx(float(tod), rel=1e-7)
