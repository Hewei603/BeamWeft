import math
import pytest
from app.workbench.pulse_surface_load import SurfaceLoad,surface_load

def exposure():
    return dict(optic="sample A, coating B",profile="gaussian_1e2",radius_x_mm=.5,radius_y_mm=.25,
                repetition_hz=1e4,pulses_per_site=100,incidence_deg=0.,polarization="linear x")

def args(threshold=False):
    op=exposure()
    d={"waveform":{"time_ns":[0,10,20],"channels":[{"uid":"signal","wavelength_nm":1064,"power_w":[0,1e5,0]}]},
       "operating":op,"registration_basis":"synthetic comparison; radii measured in the incidence plane"}
    if threshold:
        d["threshold"]={**op,"source":"synthetic regression threshold", "wavelength_nm":1064,
                        "fwhm_ns":[9,11],"peak_fluence_j_cm2":.1}
    return d

def test_fluence_convention_and_comparison():
    result=surface_load(SurfaceLoad(**args(True)))
    expected=.002/(math.pi*.5*.25*.01)
    assert result["peak_fluence_j_cm2"]==pytest.approx(expected)
    assert result["fwhm_ns"]==pytest.approx(10.)
    assert result["threshold_state"]=="at_or_above_test_threshold"
    assert result["threshold_ratio"]==pytest.approx(expected/.1)
    flat=args()
    flat["operating"]["profile"]="uniform_ellipse"
    lower=surface_load(SurfaceLoad(**flat))
    assert lower["peak_fluence_j_cm2"]==pytest.approx(expected/2)
    assert lower["threshold_ratio"] is None

def test_rating_mismatches_remain_unassessed():
    d=args(True)
    d["threshold"].update(repetition_hz=10,wavelength_nm=532, fwhm_ns=[20.,24.])
    result=surface_load(SurfaceLoad(**d))
    assert result["threshold_state"]=="unassessed" and result["threshold_ratio"] is None
    assert len(result["warnings"])==3

def test_multi_peak_is_not_published_as_single_pulse_fwhm():
    d=args()
    d["waveform"]["time_ns"]=[0,5,10,15,20]
    d["waveform"]["channels"][0]["power_w"]=[0,1e5,0,1e5,0]
    with pytest.raises(ValueError,match="多个"):
        surface_load(SurfaceLoad(**d))
