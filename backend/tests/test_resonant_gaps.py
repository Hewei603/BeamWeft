"""Lossless resonant tunnelling through two identical evanescent layers."""
import math

import pytest

from app.physics.tmm import Layer, Stack, solve_stack


@pytest.mark.parametrize("pol,thickness,transmission", [
    ("s", 2600, .999888169726888267735282),
    ("s", 2800, .983240165228559527219207),
    ("s", 3000, .277944596127392729347638),
    ("p", 2800, 1.24763374436033315643549e-30),
])
def test_evanescent_resonance(pol, thickness, transmission):
    # Reference from the geometric series of repeated internal reflections
    # computed at 140 decimal digits for the exact binary64 barrier index.
    # q^2 = 3 - n^2, Y = q (s) or q/n^2 (p), host admittance H=1 or 1/4.
    # r=(H-iY)/(H+iY), u=exp(-4πqd/λ), b=r(1-u)/(1-r²u).
    # Quarter-wave spacer gives T=(1-|b|²)²/|1+b²|².
    gap = Layer(thickness, n=math.sqrt(2.))
    stack = Stack(incident=2., substrate=2., layers=[gap, Layer(250, n=2.), gap])
    result = solve_stack(stack, 1000., 60., pol)
    assert result["T"] == pytest.approx(transmission, rel=2e-12, abs=0.)
    assert result["R"] == pytest.approx(1-transmission, abs=2e-13, rel=0.)
    assert abs(result["A"]) < 2e-14

