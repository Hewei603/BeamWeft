"""At grazing incidence, the Airy linewidth shrinks while the layer phase approaches a resonance."""
import math

import pytest

from app.physics.tmm import Layer, Stack, solve_stack
from app.physics.coating_tool import evaluate_coating


@pytest.mark.parametrize("angle", [89.9999999999, math.nextafter(90., 0.)])
@pytest.mark.parametrize("pol", ["s", "p"])
def test_airy_detuning_is_resolved_at_grazing(angle, pol):
    # At 90 degrees, the normal layer index is 3/4 and the optical thickness
    # is one half-wave. Rationalize q-3/4 to keep the angular detuning.
    c = math.sin(math.radians(90 - angle))
    q = math.hypot(.75, c)
    adm = q if pol == "s" else q / 1.25**2
    detuning = math.pi * c**2 / (.75 * (q + .75))
    airy = ((adm/c - c/adm) * math.sin(detuning) / 2)**2
    expected = airy / (1. + airy)
    result = solve_stack(Stack(incident=1, substrate=1, layers=[Layer(532, n=1.25)]), 798, angle, pol)
    assert result["R"] == pytest.approx(expected, rel=1e-10, abs=1e-40)
    assert result["T"] == pytest.approx(1., rel=0., abs=1e-13)


@pytest.mark.parametrize("pol", ["s", "p"])
def test_unequal_quarter_wave_pair_at_last_finite_angle(pol):
    # Product of two quarter-wave transformers. The matching factor is
    # the squared admittance ratio. Equal terminal media do not imply R=0.
    ratio = .75 / 1.875
    if pol == "p":
        ratio *= (2.125/1.25)**2
    expected = ((1-ratio**2)/(1+ratio**2))**2
    result = evaluate_coating({
        "aoi_deg": math.nextafter(90., 0.), "polarization": pol, "query_wavelengths_nm": [1200.],
        "stack": {"incident": 1., "substrate": 1., "layers": [
            {"n": 1.25, "thickness_nm": 400.}, {"n": 2.125, "thickness_nm": 160.},
        ]},
    })
    assert result["status"] == "completed"
    row = result["query_results"][0]
    assert row["R"] == pytest.approx(expected, rel=0., abs=2e-13)
    assert row["T"] == pytest.approx(1 - expected, rel=0., abs=2e-13)

