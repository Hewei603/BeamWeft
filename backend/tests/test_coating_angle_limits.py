"""Power is defined by normal flux. The one-sided response need not be a perfect reflector."""
import math

import pytest

from app.physics.coating_tool import evaluate_coating
from app.physics.tmm import Layer, Stack, solve_stack


@pytest.mark.parametrize("pol", ["s", "p", "avg"])
@pytest.mark.parametrize("theta", [90, 91, -0.01])
def test_exact_stack_requires_nonzero_incident_flux(pol, theta):
    # n cos(theta_layer) -> 3/4. At 798 nm this is a half-wave layer.
    result = evaluate_coating({
        "mode": "exact_stack", "query_wavelengths_nm": [798], "polarization": pol,
        "stack": {"incident": 1, "substrate": 1, "layers": [{"n": 1.25, "thickness_nm": 532}]},
        "aoi_deg": theta,
    })
    assert result["status"] == "failed"
    assert "90" in result["message"]
    assert not result.get("query_results")


@pytest.mark.parametrize("pol", ["s", "p"])
def test_half_wave_layer_is_not_a_grazing_mirror(pol):
    film = Stack(incident=1, substrate=1, layers=[Layer(532, n=1.25)])
    for angle in [89.99999, 89.9999999]:
        # Phase detuning is O(cos² θ), Airy coefficient O(1/cos² θ).
        result = solve_stack(film, 798, angle, pol)
        assert 0 <= result["R"] < 1e-10
        assert result["T"] == pytest.approx(1, abs=1e-10, rel=0)
    with pytest.raises(ValueError, match="90"):
        solve_stack(film, 798, 90., pol)


@pytest.mark.parametrize("pol", ["s", "p"])
@pytest.mark.parametrize("incident", [2., 3.125])
@pytest.mark.parametrize("film", [False, True])
def test_cutoff_has_no_outgoing_substrate_power(pol, incident, film):
    stack = Stack(incident=incident, substrate=incident / 2,
                  layers=[Layer(145, n=1.72)] if film else [])
    for angle in [30., math.nextafter(30., math.inf)]:
        result = solve_stack(stack, 1047, angle, pol)
        assert result["T"] == pytest.approx(0, abs=1e-15)
        assert result["R"] == pytest.approx(1, abs=2e-14, rel=0)


@pytest.mark.parametrize("pol", ["s", "p"])
@pytest.mark.parametrize("angle", [math.nextafter(30., 0.), 29.999999999, 29.9999999])
def test_transmission_just_below_critical_angle_is_resolved(pol, angle):
    # cos² θ_t = 4 [sin²(30°) − sin² θ] evaluated without cancellation.
    gap = math.radians(30. - angle)
    cs = 2 * math.sqrt(math.sin(math.pi / 3 - gap) * math.sin(gap))
    ci = math.cos(math.radians(angle))
    den = 2 * ci + cs if pol == "s" else ci + 2 * cs
    expected = 8 * ci * cs / den**2
    result = solve_stack(Stack(incident=2, substrate=1), 1064., angle, pol)
    assert result["T"] == pytest.approx(expected, abs=0, rel=5e-13)
    assert result["R"] == pytest.approx(1 - expected, rel=0, abs=2e-14)

