"""Analytic zero net phase and the limiting complex substrate wavevector."""
import pytest

from app.physics.tmm import Layer, Stack, solve_stack


@pytest.mark.parametrize("pairs", [18, 21, 26])
@pytest.mark.parametrize("pol", ["s", "p"])
def test_quarter_wave_stack_followed_by_its_reverse_is_identity(pairs, pol):
    # Exact quarter-wave matrices square to -I. Cancel from the center out.
    half = [Layer(128, n=2), Layer(256, n=1)] * pairs
    result = solve_stack(Stack(half + half[::-1], 1, 1), 1024, 0, pol)
    assert result["R"] == pytest.approx(0., rel=0., abs=1e-20)
    assert result["t"] == pytest.approx(1., rel=0., abs=1e-14)


@pytest.mark.parametrize("pol,flux", [("s", 2.30940107409183647e-9), ("p", 9.237604264367346e-9)])
def test_complex_snell_cutoff(pol, flux):
    # n0 sin(30°)=1. Fresnel admittances use sqrt(-k²-2ik), k=1e-18.
    result = solve_stack(Stack([], 2, 1-1e-18j), 1070., 30., pol)
    assert result["T"] == pytest.approx(flux, rel=1e-12, abs=0.)
    assert result["R"] == pytest.approx(1-flux, rel=0., abs=1e-15)


@pytest.mark.parametrize("pol,flux", [("s", 8.8736552483582718e-16), ("p", 1.9965724308806101e-15)])
def test_bare_interface_resolves_last_degree_step(pol, flux):
    import math

    # 90-place Fresnel calculation with the exact degree input.
    result = solve_stack(Stack([], 1, 1.5), 532., math.nextafter(90., 0.), pol)
    assert result["T"] == pytest.approx(flux, rel=2e-12, abs=0.)
