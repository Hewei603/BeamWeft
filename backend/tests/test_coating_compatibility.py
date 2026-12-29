"""Long, well-conditioned products and measured curves alongside incomplete prescriptions."""
import cmath
import math

import pytest

from app.physics.coating_tool import evaluate_coating
from app.physics.tmm import Layer, Stack, solve_stack


def _single_film_power(wavelength, thickness, n, substrate):
    # Normal incidence. Sum the geometric series of internal reflections.
    rho = (1 - n) / (1 + n)
    sigma = (n - substrate) / (n + substrate)
    z = cmath.exp(-1j * math.tau * n * thickness / wavelength)
    denominator = 1 + rho * sigma * z**2
    r = (rho + sigma * z**2) / denominator
    t = (1 + rho) * (1 + sigma) * z / denominator
    return abs(r)**2, substrate * abs(t)**2


@pytest.mark.parametrize("repeats,indices,wavelength,pol", [
    (25, (4, 2, 1.5, 3), 1200, "s"),
    (26, (4, 2, 1.5, 3), 1200, "s"),
    (31, (3, 1.5, 2, 4), 960, "p"),
])
def test_repeated_unit_cells_before_absorber(repeats, indices, wavelength, pol):
    # The four quarter-wave layers multiply to I when n1*n3 == n2*n4.
    layers = [{"n": n, "thickness_nm": wavelength / (4*n)} for n in indices] * repeats
    layers.append({"n": 2, "k": 1, "thickness_nm": 400})
    result = evaluate_coating({
        "mode": "exact_stack", "query_wavelengths_nm": [wavelength], "polarization": pol,
        "stack": {"incident": 1, "substrate": 1.5, "layers": layers},
    })
    assert result["status"] == "completed", result
    row = result["query_results"][0]
    r, t = _single_film_power(wavelength, 400, 2 - 1j, 1.5)
    assert (row["R"], row["T"], row["A"]) == pytest.approx((r, t, 1-r-t), abs=1e-10, rel=0)


@pytest.mark.parametrize("pol", ["s", "p"])
def test_oblique_subdivision_preserves_uniform_absorbing_film(pol):
    # The film is uniform. No interface reflections occur at internal subdivisions.
    whole = Layer(3700, n=2.3 - .12j)
    pieces = [Layer(25, n=whole.n)] * 148
    original = solve_stack(Stack([whole], 1.1, 1.6), 510, 37, pol)
    split = solve_stack(Stack(pieces, 1.1, 1.6), 510, 37, pol)
    for key in ("R", "T", "A", "r", "t"):
        assert split[key] == pytest.approx(original[key], rel=0, abs=1e-12)


def test_high_gain_mirror_pair_still_rejects_unresolved_cancellation():
    # Ideal identity at design wavelength, but a phase error in the middle
    # is amplified by 4**(2*80), beyond the working precision.
    mirror = [Layer(64, n=4), Layer(256, n=1)] * 80
    with pytest.raises(ValueError, match="相消"):
        solve_stack(Stack(mirror + mirror[::-1], 1, 1), 1024, 0, "s")


def _curve_request():
    return {"mode": "auto", "aoi_deg": 90, "stack": {"incident": 1},
            "vendor_curve": {"wl_nm": [1150, 1250], "R": [.3, .5]},
            "query_wavelengths_nm": [1200]}


def test_incomplete_prescription_uses_measured_curve_at_grazing():
    request = _curve_request()
    result = evaluate_coating(request)
    assert result["status"] == "completed" and result["mode_used"] == "vendor_curve"
    assert result["warnings"]
    assert result["query_results"] == evaluate_coating({**request, "mode": "vendor_curve"})["query_results"]
    assert result["query_results"][0]["R"] == .4
    result = evaluate_coating({**request, "query_wavelengths_nm": [1150, 1300]})
    assert result["status"] == "partial"
    assert [row["R"] for row in result["query_results"]] == [.3, None]


def test_measured_curve_does_not_override_explicit_mode_or_invalid_complete_model():
    request = _curve_request()
    explicit = evaluate_coating({**request, "mode": "exact_stack"})
    assert explicit["status"] in ("needs_input", "failed") and "query_results" not in explicit
    model = {**request, "stack": {"incident": 1, "substrate": 1.5, "layers": []}}
    for angle in (90., 91., -.1):
        result = evaluate_coating({**model, "aoi_deg": angle})
        assert result["status"] == "failed" and "90" in result["message"]
    assert evaluate_coating({**model, "aoi_deg": 60.})["mode_used"] == "exact_stack"
    invalid = evaluate_coating({**request, "vendor_curve": {"wl_nm": [1150, 1250], "R": [.4, 1.5]}})
    assert invalid["status"] == "failed" and "query_results" not in invalid
