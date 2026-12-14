import cmath
import math

import numpy as np
import pytest

from app.physics.misalignment import cavity_misalignment
from app.physics.materials import dispersion_derivatives
from app.physics.tmm import Layer, Stack, phase_dispersion
from app.physics.ultrafast import grating_dispersion, prism_dispersion, propagate_pulse
from app.workbench.alignment_study import Alignment
from app.workbench.ultrafast import PulsePropagation


@pytest.mark.parametrize("n", [2.4,40.,1000.])
def test_gires_tournois_mirror_phase_dispersion_against_closed_form(n):
    wl=829.
    thickness=1350. if n==2.4 else wl/(4*n)*(1+.5/n)
    # A perfect rear reflector as the limit of a lossless high-admittance boundary.
    stack = Stack([Layer(thickness,n=n)], incident=1., substrate=1e16)
    t = 2*n*thickness/299.792458
    w = math.tau*299.792458/wl
    r = (1-n)/(1+n)
    z = cmath.exp(-1j*w*t)
    # r_total=(r-z)/(1-r*z). Differentiate log(r_total) twice analytically.
    gdd = -(t**2*r*z*((r-z)**-2-(1-r*z)**-2)).imag
    assert phase_dispersion(stack, wl)["gdd_r_fs2"] == pytest.approx(gdd, rel=1e-6)


def test_treacy_and_brewster_prism_geometrical_gdd():
    wl, spacing, density = 830., 120., 1250.
    alpha = math.asin(wl*1e-6*density/2)
    expected = -(wl*1e-9)**3*(spacing*1e-3)*(density*1e3)**2/(math.tau*299792458**2*math.cos(alpha)**3)*1e30
    assert grating_dispersion(wl,density,spacing,math.degrees(alpha))[0] == pytest.approx(expected,rel=1e-9)
    dn = dispersion_derivatives("fused_silica",wl)[0]
    prism = -4*(spacing*1000)*(wl/1000)**3*dn**2/(math.tau*.299792458**2)
    assert prism_dispersion("fused_silica",wl,20,spacing,0)[0] == pytest.approx(prism,rel=1e-9)


def test_fundamental_sech_soliton_preserves_the_full_intensity_profile():
    t0, beta2, gamma = 45., -30., .002
    peak = abs(beta2)/(t0*t0*gamma)
    p = PulsePropagation(shape="sech2", pulse_fwhm_fs=2*np.arccosh(math.sqrt(2))*t0,
                         pulse_energy_j=2*t0*1e-15*peak, length_mm=t0*t0/abs(beta2),
                         beta2_fs2_per_mm=beta2, gamma_per_w_mm=gamma, steps=192)
    out = propagate_pulse(p)
    analytic = peak/np.cosh(np.array(out["time_fs"])/t0)**2
    assert np.max(abs(np.array(out["power_w"])-analytic))/peak < 1e-3
    assert out["pulse_energy_j"] == pytest.approx(p.pulse_energy_j,rel=1e-10)


def test_flat_mirror_tilt_in_plane_concave_cavity():
    length, roc, tilt = 60., 180., 250e-6
    args = Alignment(system={"mode":"standing_wave","wavelength_nm":1030,"elements":[
        {"kind":"mirror","name":"flat","uid":"m1"},
        {"kind":"space","length_mm":length,"name":"drift","uid":"gap"},
        {"kind":"mirror","name":"curved","uid":"m2","radius_mm":roc}]},
        errors=[{"uid":"m1","tilt_t_urad":tilt*1e6}])
    out = cavity_misalignment(args)
    offsets = [v["offset_t_mm"] for v in out["trajectory"]]
    assert offsets[0] == pytest.approx((roc-length)*tilt,abs=1e-12)
    assert offsets[-1] == pytest.approx(roc*tilt,abs=1e-12)
    assert out["output"]["offset_s_mm"] == 0.

def test_positive_group_delay_and_third_order_phase_use_optical_frequency():
    # Positive group delay shifts the generated wave toward later physical times.
    p=PulsePropagation(mode="shg",pulse_fwhm_fs=40,length_mm=1,gvm_fs_per_mm=50,
                       coupling_per_sqrt_w_mm=1e-6)
    harmonic=propagate_pulse(p)["harmonic"]
    assert np.average(harmonic["time_fs"],weights=harmonic["power_w"]) == pytest.approx(25.,abs=.01)
    # For even transform-limited spectra the centroid delay due to TOD
    # is the spectral-intensity mean of dφ/dω = TOD ω²/2.
    p=PulsePropagation(pulse_fwhm_fs=60,beta3_fs3_per_mm=20000,length_mm=1,steps=1)
    output=propagate_pulse(p)
    expected=p.beta3_fs3_per_mm*(2*math.log(2)/60**2)/2
    assert np.average(output["time_fs"],weights=output["power_w"]) == pytest.approx(expected,rel=1e-8)
