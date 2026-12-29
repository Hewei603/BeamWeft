"""A small extinction coefficient can dominate a narrow resonance."""
import math

import pytest

from app.physics.tmm import Layer, Stack, solve_stack


@pytest.mark.parametrize("gap,loss,pol,r,t", [
    (0., 1e-16, "s", .2636901994522584327071, .2366747186492504146665),
    (0., 1e-16, "p", .1625520668087190129032, .3561971404674235375803),
    (2800., 1e-16, "s", .1152289754092051879772, .4464024573115289659602),
    (2800., 1e-14, "s", .9604786319418782963939, .0003983996693572190492),
    (3200., 1e-16, "s", .9754874007633379349868, .0001626979978385542497),
])
def test_passive_resonance_has_physical_loss(gap, loss, pol, r, t):
    # Fresnel scattering recursion at 80 and 120 digits for exact binary inputs,
    # with propagation factors conjugated relative to the matrix convention.
    # Starting at the exit: r'=(rho+r*z**2)/(1+rho*r*z**2),
    # t'=t*(1+rho)*z/(1+rho*r*z**2), z=exp(i*kz*d).
    if gap:
        barrier = Layer(gap, n=math.sqrt(2.))
        stack = Stack(incident=2, substrate=2, layers=[barrier, Layer(250, n=2 - loss*1j), barrier])
        result = solve_stack(stack, 1000., 60., pol)
    else:
        stack = Stack(incident=1, substrate=1, layers=[Layer(532, n=1.25 - loss*1j)])
        result = solve_stack(stack, 798., math.nextafter(90., 0.), pol)
    assert min(result[key] for key in ("R", "T", "A")) >= 0
    assert (result["R"], result["T"], result["A"]) == pytest.approx((r, t, 1-r-t), rel=0., abs=1e-12)

