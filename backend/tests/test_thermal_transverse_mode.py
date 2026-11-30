"""Analytic Laguerre modes and independent FFT of an aberrated test superposition."""
import math
import numpy as np
import pytest
from scipy.special import eval_genlaguerre, eval_laguerre, roots_laguerre
from app.physics.thermal_transverse_mode import _moments


@pytest.mark.parametrize("coeff", ([1], [0,1], [0,0,1], [.8, .3j, -.18+.19j]))
def test_laguerre_moments_match_cartesian_fourier_observables(coeff):
    c = np.asarray(coeff,dtype=complex)
    nodes, weights = roots_laguerre(60)
    basis = np.array([eval_laguerre(i,nodes) for i in range(len(c))])
    deriv = np.array([np.zeros_like(nodes) if i==0 else -eval_genlaguerre(i-1,1,nodes) for i in range(len(c))])
    result = _moments(c,basis,deriv,nodes,weights)
    n, dx = 256, 12/256
    x = (np.arange(n)-n//2)*dx
    R2 = x[:,None]**2+x[None,:]**2
    # Unit Gaussian radius, field in a flat-wavefront plane.
    u = sum(a*eval_laguerre(i,2*R2)*np.exp(-R2) for i,a in enumerate(c))
    slope = np.fft.ifft(np.fft.fft(u,axis=1)*(1j*math.tau*np.fft.fftfreq(n,dx)),axis=1)
    norm = np.sum(abs(u)**2)
    xx = np.sum(abs(u*x)**2)/norm
    pp = np.sum(abs(slope)**2)/norm
    xp = np.sum((u.conj()*x*slope).imag)/norm
    assert result == pytest.approx(2*math.sqrt(xx*pp-xp**2),abs=2e-11)
    if np.count_nonzero(c)==1:
        assert result == pytest.approx(2*(len(c)-1)+1)
