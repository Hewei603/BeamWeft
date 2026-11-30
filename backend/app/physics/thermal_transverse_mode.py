"""Axisymmetric scalar standing-wave resonator in a Laguerre–Gaussian basis.

Each arm propagates its matched LG basis exactly by the arm's ABCD/Gouy phase.
The real radial thermal phase minus its fitted quadratic and an effective
Gaussian gain distribution are applied at each crystal crossing.
"""
import math

import numpy as np
from scipy.special import eval_genlaguerre, eval_laguerre, exp1, roots_laguerre

from . import beam
from .thermo_resonator import effective_thermo_optic


def _moments(coeff, laguerre, deriv, nodes, weights):
    field = coeff @ laguerre
    slope = coeff @ deriv - .5*field
    norm = np.dot(weights, abs(field)**2)
    radial = weights*nodes/norm
    radius = np.dot(radial, abs(field)**2)
    angle = np.dot(radial, abs(slope)**2)
    mixed = np.dot(radial, (field.conj()*slope).imag)
    return 2*math.sqrt(max(0., radius*angle - mixed**2))


def resonant_m2(p, row, rates):
    from .toolkit import _cavity_mirror, _FLAT_ROC_MM
    w = row["mode_radius_mm"]*.001
    pump = p.pump_radius_mm*.001
    dioptres = row["thermal_power_dioptres"]
    k = math.tau/(p.signal_nm*1e-9)
    index = p.crystal_index
    left = p.crystal_start_mm + p.gain_length_mm/(2*index)
    right = p.cavity_length_mm - p.crystal_start_mm - p.gain_length_mm + p.gain_length_mm/(2*index)
    lens = beam.thin_lens(1000/dioptres) if dioptres else np.eye(2)
    def arm(length, mirror):
        space = beam.free_space(length)
        return space @ _cavity_mirror(mirror) @ space @ lens
    right_arm = arm(right,p.output_radius_mm)
    left_arm = arm(left,p.input_radius_mm or _FLAT_ROC_MM)
    q = beam.cavity_mode_q(left_arm @ right_arm)
    if q is None:
        return {"status":"unstable"}
    q_return = beam.propagate_q(right_arm,q)
    to_output = beam.free_space(right) @ lens
    output_radius = beam.w_from_q(beam.propagate_q(to_output,q),p.signal_nm)
    output_gouy = np.angle(to_output[0,0] + to_output[0,1]/q)
    gouy = [np.angle(mat[0,0]+mat[0,1]/q_in) for mat,q_in in ((right_arm,q),(left_arm,q_return))]
    # Average logarithmic gain at the CW operating point / pulsed power peak.
    loss = -math.log1p(-p.output_transmission)-math.log1p(-p.roundtrip_passive_loss)
    waveform = rates.get("waveform")
    if waveform:
        i = int(np.argmax(waveform["power_w"]))
        loss = -math.log1p(-waveform["roundtrip_loss"][i])
    gain = loss*(1+(w/pump)**2)/2
    norm = -math.expm1(-2*(p.rod_radius_mm/p.pump_radius_mm)**2)
    amplitude = effective_thermo_optic(p)*row["heat_w"]/(4*math.pi*p.conductivity_w_mk*norm)
    def estimate(order):
        t, weights = roots_laguerre(3*order+24)
        r2 = w*w*t/2
        z = 2*r2/pump**2
        opd = -amplitude*(np.euler_gamma+np.log(z)+exp1(z))
        multiplier = np.exp(.5*gain*np.exp(-z)+1j*k*(opd+.5*dioptres*r2))
        multiplier[r2 > (p.rod_radius_mm*.001)**2] = 0
        orders = np.arange(order)
        basis = np.array([eval_laguerre(i,t) for i in orders])
        deriv = np.vstack([np.zeros_like(t), *[-eval_genlaguerre(i-1,1,t) for i in orders[1:]]])
        screen = (basis*(weights*multiplier)) @ basis.T
        right_phase, left_phase = [np.exp(1j*(2*orders+1)*g) for g in gouy]
        trip = (left_phase[:,None]*screen) @ (right_phase[:,None]*screen)
        eigenvalues, modes = np.linalg.eig(trip)
        dominant = int(np.argmax(abs(eigenvalues)))
        emitted = np.exp(1j*(2*orders+1)*output_gouy)*(screen @ modes[:,dominant])
        emitted /= np.linalg.norm(emitted)
        return {"radial_basis_size":order,"m2":_moments(emitted,basis,deriv,t,weights),
                "tem00_power_fraction":float(abs(emitted[0])**2),
                "basis_edge_fraction":float(np.sum(abs(emitted[-3:])**2)),
                "roundtrip_amplitude_eigenvalue_abs":float(abs(eigenvalues[dominant]))}, emitted
    first, _ = estimate(10)
    history = [first]
    for order in (18,28,42):
        current, coefficients = estimate(order)
        previous = history[-1]
        error = abs(current["m2"]-previous["m2"])/current["m2"]
        history.append(current)
        if error < .005 and current["basis_edge_fraction"] < .0002:
            radius_mm = np.linspace(0, output_radius*math.sqrt(2*order+5), 501)
            u = 2*(radius_mm/output_radius)**2
            superposition = np.polynomial.laguerre.lagval(u,coefficients)
            intensity = 2/(math.pi*output_radius**2)*np.exp(-u)*abs(superposition)**2
            return {"status":"converged","m2":current["m2"],"relative_basis_change":error,"history":history,
                    "profile":{"radius_mm":radius_mm.tolist(),"intensity_per_mm2":intensity.tolist(),
                               "plane":"output coupler","basis_radius_mm":output_radius}}
    return {"status":"basis_not_converged","relative_basis_change":error,"history":history}
