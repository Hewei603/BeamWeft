import math

import pytest

from app.workbench.resonator_devices import FiberInjection, fiber_injection


@pytest.mark.parametrize("power", [0, -512, -513, -514])
def test_gaussian_fiber_injection_angle_uses_dimensionless_exponent(power):
    scale = 2.**power
    p = FiberInjection(incident_radius_um=8*scale, mode_field_diameter_um=16*scale,
                       wavelength_nm=1250*scale, tilt_x_mrad=60, incident_w=1.)
    result = fiber_injection(p)
    # Fourier transform of the normalized intensity exp(-2r²/w²).
    assert result["guided_w"] == pytest.approx(math.exp(-(math.pi*8*.06/1.25)**2), rel=1e-13)
    assert result["coupling"][0] == pytest.approx(result["guided_w"] * math.exp(-4), rel=1e-13)
