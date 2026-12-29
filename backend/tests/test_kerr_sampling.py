"""Temporal sampling must resolve nonlinear phase before a port can be used."""
import math

import pytest

from app.workbench.studies import _available
from app.workbench.study_search import _value
from app.workbench.ultrafast import ULTRAFAST


def run(gamma, samples, steps):
    # P(t) linear on each half-pulse. For |gamma|=2e-5 the analytic Kerr
    # phase changes by 2pi per ps, giving opposite 1 THz frequency shifts.
    peak = 24 * math.tau / .02
    study = ULTRAFAST[1]
    params = study.inputs(
        length_mm=1000., gamma_per_w_mm=gamma, window_fs=256000., samples=samples, steps=steps,
        waveform={"time_ns": [-.128, -.024, 0., .024, .128], "channels": [
            {"uid": "fundamental", "wavelength_nm": 1030., "power_w": [0., 0., peak, 0., 0.]},
        ]},
    )
    return study.compute(params)


@pytest.mark.parametrize("gamma", [-2e-5, 2e-5])
@pytest.mark.parametrize("steps", [1, 8, 29])
def test_kerr_alias_hidden_by_energy_and_fft_edge_cannot_publish(gamma, steps):
    result = run(gamma, 256, steps)
    assert result["pulse_energy_j"] == pytest.approx(24e-12 * 24 * math.tau / .02, rel=1e-10, abs=0.)
    assert result["status"] == "partial"
    assert "混叠" in result["message"] and "samples" in result["message"]
    assert _available(ULTRAFAST[1], result) == {}
    with pytest.raises(ValueError, match="混叠"):
        _value({}, {"output": result}, "peak_power_w", {})


@pytest.mark.parametrize("gamma,samples,peak", [(0., 256, 0.), (-2e-5, 2048, 1.), (2e-5, 1024, 1.)])
def test_kerr_resolved_shift_and_null_controls(gamma, samples, peak):
    result = run(gamma, samples, 8)
    assert result["status"] == "completed"
    assert "power_waveform" in _available(ULTRAFAST[1], result)
    i = result["spectral_density"].index(max(result["spectral_density"]))
    assert abs(result["frequency_offset_thz"][i]) == pytest.approx(peak, abs=.01)
