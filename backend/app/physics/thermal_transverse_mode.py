"""Axisymmetric scalar standing-wave resonator in a Laguerre–Gaussian basis.

Each arm propagates its matched LG basis exactly by the arm's ABCD/Gouy phase.
The real radial thermal phase minus its fitted quadratic and an effective
Gaussian gain distribution are applied at each crystal crossing.
"""
import math

import numpy as np
from scipy.special import exp1, roots_legendre

from . import beam
from .thermo_resonator import effective_thermo_optic, cavity_arms


def _moments(coeff, *quadrature):
    # Exact LG second moments over the full observation plane (unit-normalized basis).
    orders = np.arange(len(coeff))
    diagonal = np.dot(2*orders+1, abs(coeff)**2)
    off_diagonal = np.dot(orders[1:], coeff[:-1].conj()*coeff[1:])
    return float(math.sqrt(max(0.,diagonal**2-4*abs(off_diagonal)**2))/np.vdot(coeff,coeff).real)


def _radial_modes(u, order):
    """Generate exp(-u/2) L_p(u) directly, avoiding overflow in the LG tails."""
    basis = np.empty((order,len(u)))
    basis[0] = np.exp(-.5*u)
    basis[1] = (1-u)*basis[0]
    for j in range(2, order):
        basis[j] = ((2*j-1-u)*basis[j-1]-(j-1)*basis[j-2])/j
    return basis


def resonant_m2(p, row, rates):
    w = row["mode_radius_mm"]*.001
    pump = p.pump_radius_mm*.001
    dioptres = row["thermal_power_dioptres"]
    k = math.tau/(p.signal_nm*1e-9)
    lens = beam.matrix(1.,0.,-dioptres/1000,1.)
    gouy_values, output_gouys, output_radii = [], [], []
    limits = [[],[]]
    for plane in ("tangential","sagittal"):
        left,right,to_output = cavity_arms(p,plane)
        right_arm,left_arm = right @ lens,left if p._cavity_passes==1 else left @ lens
        q = beam.cavity_mode_q(left_arm @ right_arm)
        if q is None:
            return {"status":"unstable"}
        q_return = beam.propagate_q(right_arm,q)
        to_output = to_output @ lens
        output_radii.append(beam.w_from_q(beam.propagate_q(to_output,q),p.signal_nm))
        output_gouys.append(np.angle(to_output[0,0] + to_output[0,1]/q))
        gouy_values.append([np.angle(mat[0,0]+mat[0,1]/qin) for mat,qin in ((right_arm,q),(left_arm,q_return))])
        if p._apertures:
            for side, apertures in enumerate(p._apertures[plane]):
                launched = beam.propagate_q(lens,q_return if side == 0 else q)
                for transfer, ap in apertures:
                    width = ap.width_mm if plane == "tangential" else (ap.height_mm or ap.width_mm)
                    local_w = beam.w_from_q(beam.propagate_q(transfer,launched),p.signal_nm)
                    limits[side].append(width / (2*local_w))
    gouy = np.mean(gouy_values,axis=0)
    output_gouy = np.mean(output_gouys)
    output_radius = math.sqrt(math.prod(output_radii))
    # Average logarithmic gain at the CW operating point / pulsed power peak.
    loss = -math.log1p(-p.output_transmission)-math.log1p(-p.roundtrip_passive_loss)
    waveform = rates.get("waveform")
    if waveform:
        i = int(np.argmax(waveform["power_w"]))
        loss = -math.log1p(-waveform["roundtrip_loss"][i])
    gain = loss*(1+(w/pump)**2)/p._cavity_passes
    norm = -math.expm1(-2*(p.rod_radius_mm/p.pump_radius_mm)**2)
    amplitude = effective_thermo_optic(p)*row["heat_w"]/(4*math.pi*p.conductivity_w_mk*norm)
    def estimate(order):
        nodes, weights = roots_legendre(4*order+48)
        # Integrate the continuous screen on its exact aperture domain. The LG
        # tail beyond the largest turning point plus 120 is exponentially small.
        extent = min(2*(p.rod_radius_mm*.001/w)**2, 4*order+120.)
        t = (nodes+1)*(extent/2)
        r2 = w*w*t/2
        z = 2*r2/pump**2
        opd = -amplitude*(np.euler_gamma+np.log(z)+exp1(z))
        multiplier = np.exp(.5*gain*np.exp(-z)+1j*k*(opd+.5*dioptres*r2))
        if p.rod_edge_width_mm:
            distance = p.rod_radius_mm - np.sqrt(r2)*1000
            fraction = np.clip(distance/p.rod_edge_width_mm,0.,1.)
            multiplier *= np.sin(.5*math.pi*fraction)**2
        orders = np.arange(order)
        basis = _radial_modes(t,order)
        screen = (basis*(weights*extent/2*multiplier)) @ basis.T
        right_phase, left_phase = [np.exp(1j*(2*orders+1)*g) for g in gouy]
        def pupil(side):
            if not limits[side]:
                return np.eye(order)
            upper = min(2*min(limits[side])**2,4*order+120.)
            u = (nodes+1)*upper/2
            polynomials = _radial_modes(u,order)
            return (polynomials*(weights*upper/2)) @ polynomials.T
        forward = (right_phase[:,None]*pupil(1)) @ screen
        trip = forward if p._cavity_passes==1 else (left_phase[:,None]*pupil(0)) @ screen @ forward
        eigenvalues, modes = np.linalg.eig(trip)
        dominant = int(np.argmax(abs(eigenvalues)))
        emitted = np.exp(1j*(2*orders+1)*output_gouy)*(screen @ modes[:,dominant])
        emitted /= np.linalg.norm(emitted)
        return {"radial_basis_size":order,"m2":_moments(emitted),
                "tem00_power_fraction":float(abs(emitted[0])**2),
                "basis_edge_fraction":float(np.sum(abs(emitted[-3:])**2)),
                "roundtrip_amplitude_eigenvalue_abs":float(abs(eigenvalues[dominant]))}, emitted
    first, _ = estimate(16)
    history = [first]
    # A differentiable finite edge has a finite angular second moment. Strong
    # phase aberration can still require finer radial resolution. A hard edge
    # illuminated at finite amplitude has no full-plane angular variance.
    orders = (28,44,64,80,96,128,160,200,240,280,320)
    if p.rod_edge_width_mm:
        orders += (400,500,640,800)
    for order in orders:
        current, coefficients = estimate(order)
        previous = history[-1]
        error = abs(current["m2"]-previous["m2"])/current["m2"]
        history.append(current)
        if error < .005 and current["basis_edge_fraction"] < .0002:
            radius_mm = np.linspace(0, output_radius*math.sqrt(2*order+5), 501)
            u = 2*(radius_mm/output_radius)**2
            superposition = coefficients @ _radial_modes(u,order)
            intensity = 2/(math.pi*output_radius**2)*abs(superposition)**2
            return {"status":"converged","rod_edge_width_mm":p.rod_edge_width_mm,"m2":current["m2"],"relative_basis_change":error,"history":history,
                    "profile":{"radius_mm":radius_mm.tolist(),"intensity_per_mm2":intensity.tolist(),
                               "plane":"output coupler","basis_radius_mm":output_radius}}
    return {"status":"basis_not_converged","relative_basis_change":error,"history":history,
            "rod_edge_width_mm":p.rod_edge_width_mm,
            "reason":"未达到基阶加密收敛判据。照亮的理想硬孔会使全空间角度二阶矩发散。"}
