"""Axisymmetric scalar standing-wave resonator in a Laguerre–Gaussian basis.

Each arm propagates its matched LG basis exactly by the arm's ABCD/Gouy phase.
The real radial thermal phase minus its fitted quadratic and an effective
Gaussian gain distribution are applied at each crystal crossing.
"""
import math

import numpy as np
from scipy.special import exp1, roots_legendre

from . import beam
from .thermo_resonator import effective_thermo_optic, cavity_arms, cavity_transfer


def _moments(coeff, *quadrature):
    # Exact LG second moments over the full observation plane (unit-normalized basis).
    orders = np.arange(len(coeff))
    diagonal = np.dot(2*orders+1, abs(coeff)**2)
    off_diagonal = np.dot(orders[1:], coeff[:-1].conj()*coeff[1:])
    return float(math.sqrt(max(0.,diagonal**2-4*abs(off_diagonal)**2))/np.vdot(coeff,coeff).real)


def _radial_lg_modes(u: np.ndarray, order: int, ell: int = 0) -> np.ndarray:
    """Orthonormal radial Laguerre-Gaussian basis psi_{p,l}(u) on [0, inf), unit-normalized in du."""
    u_arr = np.asarray(u, dtype=np.float64)
    basis = np.empty((order, len(u_arr)), dtype=np.float64)
    base0 = np.exp(-0.5 * u_arr) / math.sqrt(math.factorial(ell))
    if ell:
        base0 = base0 * np.power(np.maximum(u_arr, 0.0), 0.5 * ell)
    basis[0] = base0
    if order > 1:
        basis[1] = ((1.0 + ell - u_arr) / math.sqrt(1.0 + ell)) * basis[0]
    for j in range(2, order):
        c1 = (2.0 * j - 1.0 + ell - u_arr) / math.sqrt(j * (j + ell))
        c2 = math.sqrt(((j - 1.0) * (j - 1.0 + ell)) / (j * (j + ell)))
        basis[j] = c1 * basis[j - 1] - c2 * basis[j - 2]
    return basis


def has_apertures(p):
    return bool(p.intracavity_apertures or (
        p._layout_elements and any(el.clear_aperture for el in p._layout_elements[0])))


def _aperture_planes(p):
    """One radial mask per physical plane, preserving all contributing sources."""
    masks = {}

    def add(z, diameter, name, source):
        # The origin and the end of a ring represent a single physical plane.
        if p._cavity_passes == 1 and abs(z - p.cavity_length_mm) < 1e-9:
            z = 0.
        key = round(z, 9)
        mask = masks.setdefault(key, dict(z_mm=z, diameter_mm=diameter, name=name, sources=[]))
        mask["diameter_mm"] = min(mask["diameter_mm"], diameter)
        mask["sources"].append(source)

    for ap in p.intracavity_apertures:
        add(ap.z_mm, ap.diameter_mm, ap.name, dict(origin="conditions", name=ap.name, diameter_mm=ap.diameter_mm))
    if p._layout_elements:
        z = 0.
        for el in p._layout_elements[0]:
            ap = el.clear_aperture
            if ap:
                if ap.center_t_mm or ap.center_s_mm:
                    raise ValueError(f"元件 {el.uid} 的偏心孔径超出轴对称横模模型适用范围。")
                add(z, min(ap.width_mm, ap.height_mm or ap.width_mm), el.name,
                    dict(origin="layout", uid=el.uid, **ap.model_dump()))
            z += el.length_mm
    return masks


def _reverse_abcd(m: np.ndarray) -> np.ndarray:
    a, b, c, d = m.ravel()
    return np.array([[d, b], [c, a]], dtype=np.float64)


def _trace_aperture_roundtrip(p, dioptres: float) -> tuple[list[tuple[str, float]], list[dict]] | None:
    """Unfold one complete round trip of the hot cavity into ordered ('gouy', dphi) and ('pupil', u) events."""
    from .toolkit import _FLAT_ROC_MM, _cavity_mirror

    grouped = _aperture_planes(p)
    if not grouped:
        return None
    L = float(p.cavity_length_mm)
    z_m = float(p.crystal_start_mm + p.gain_length_mm / 2.0)
    lens = beam.matrix(1.0, 0.0, -dioptres / 1000.0, 1.0)

    q_state = {}
    for plane in ("tangential", "sagittal"):
        left, right, _to_out = cavity_arms(p, plane)
        trip = right @ lens if p._cavity_passes == 1 else left @ lens @ right @ lens
        trace = float(np.trace(trip) / 2.0)
        q0 = beam.cavity_mode_q(trip) if abs(trace) < 1.0 else None
        if q0 is None:
            return None
        q_state[plane] = q0

    use_layout = getattr(p, "_layout_elements", None) is not None

    events: list[tuple[str, float]] = []
    # Map aperture z-key -> observed local (w_t_mm, w_s_mm)
    ap_widths: dict[float, tuple[float, float]] = {}

    def apply_step(mat_by_plane: dict[str, np.ndarray]):
        gouys = []
        for plane in ("tangential", "sagittal"):
            m = mat_by_plane[plane]
            qin = q_state[plane]
            gouys.append(float(np.angle(m[0, 0] + m[0, 1] / qin)))
            q_state[plane] = beam.propagate_q(m, qin)
        dphi = 0.5 * (gouys[0] + gouys[1])
        if abs(dphi) > 1e-15:
            if events and events[-1][0] == "gouy":
                events[-1] = ("gouy", events[-1][1] + dphi)
            else:
                events.append(("gouy", dphi))

    def advance(z_a: float, z_b: float, direction: int):
        if abs(z_b - z_a) <= 1e-12:
            return
        matrices = {}
        for plane in ("tangential", "sagittal"):
            matrix = cavity_transfer(p, plane, min(z_a, z_b), max(z_a, z_b))
            matrices[plane] = matrix if direction > 0 else _reverse_abcd(matrix)
        apply_step(matrices)

    def cross_aperture(key):
        diam_mm = grouped[key]["diameter_mm"]
        wt = beam.w_from_q(q_state["tangential"], p.signal_nm)
        ws = beam.w_from_q(q_state["sagittal"], p.signal_nm)
        ap_widths[key] = (wt, ws)
        w_geom = math.sqrt(wt * ws)
        a_mm = 0.5 * diam_mm
        u_val = 2.0 * (a_mm / w_geom) ** 2 if w_geom > 0 else 1e9
        events.append(("pupil", u_val))

    def gain():
        events.append(("gain", 0.))
        apply_step({"tangential": lens, "sagittal": lens})

    def travel(start, end, keys, direction):
        current = start
        for key in keys:
            z = grouped[key]["z_mm"]
            advance(current, z, direction)
            cross_aperture(key)
            current = z
        advance(current, end, direction)

    gain()
    if p._cavity_passes == 1:
        # The output plane is the entrance of the last element, as in cavity_arms.
        elements, gain_index = p._layout_elements
        output_z = L - elements[-1].length_mm if gain_index != len(elements)-1 else z_m
        keys = sorted(grouped)
        travel(z_m, output_z, [k for k in keys if z_m <= k <= output_z], 1)
        if output_z != z_m:
            events.append(("output", 0.))
        travel(output_z, L, [k for k in keys if k > output_z], 1)
        travel(0., z_m, [k for k in keys if k < z_m], 1)
        if output_z == z_m:
            events.append(("output", 0.))
    else:
        # End-mirror pupils are crossed once. Interior pupils are crossed on both passes.
        keys_mid = sorted(k for k in grouped if 1e-9 < k < L - 1e-9)
        keys_right = [k for k in keys_mid if k >= z_m]
        keys_left = [k for k in keys_mid if k < z_m]
        if use_layout:
            from ..workbench.optics import _matrix
            elems = p._layout_elements[0]
            m_hr = {pl: _matrix(elems[0], pl, p.signal_nm) for pl in ("tangential", "sagittal")}
            m_oc = {pl: _matrix(elems[-1], pl, p.signal_nm) for pl in ("tangential", "sagittal")}
        else:
            m_hr = {pl: _cavity_mirror(p.input_radius_mm or _FLAT_ROC_MM) for pl in ("tangential", "sagittal")}
            m_oc = {pl: _cavity_mirror(p.output_radius_mm or _FLAT_ROC_MM) for pl in ("tangential", "sagittal")}

        travel(z_m, L, keys_right, 1)
        for key in grouped:
            if key >= L - 1e-9:
                cross_aperture(key)
        events.append(("output", 0.))
        apply_step(m_oc)
        travel(L, z_m, reversed(keys_right), -1)
        gain()
        travel(z_m, 0., reversed(keys_left), -1)
        for key in grouped:
            if key <= 1e-9:
                cross_aperture(key)
        apply_step(m_hr)
        travel(0., z_m, keys_left, 1)

    ap_diagnostics = []
    for key, ap in sorted(grouped.items()):
        wt, ws = ap_widths[key]
        w_geom = math.sqrt(wt * ws)
        a_mm = 0.5 * ap["diameter_mm"]
        u_val = 2.0 * (a_mm / w_geom) ** 2 if w_geom > 0 else 1e9
        clip_00 = math.exp(-u_val) if u_val < 700.0 else 0.0
        clip_01 = (1.0 + u_val) * math.exp(-u_val) if u_val < 700.0 else 0.0
        ap_diagnostics.append({
            **ap,
            "crossings_per_roundtrip": 2 if p._cavity_passes == 2 and key in keys_mid else 1,
            "radius_mm": a_mm,
            "w_t_mm": wt,
            "w_s_mm": ws,
            "w_mm": w_geom,
            "a_over_w": a_mm / w_geom if w_geom > 0 else math.inf,
            "fresnel_parameter_u": u_val,
            "clipping_loss_tem00_1pass": clip_00,
            "clipping_loss_tem01_star_1pass": clip_01,
        })
    return events, ap_diagnostics


def _roundtrip_operator(events, order, ell, nodes, weights, screen=None):
    """Apply the same ordered masks to cold loss modes and the pumped hot mode."""
    orders = np.arange(order)
    pupils = {}
    op = np.eye(order, dtype=np.complex128)
    emitted = None
    for kind, val in events:
        if kind == "gouy":
            op = np.exp(1j * (2 * orders + ell + 1) * val)[:, None] * op
        elif kind == "pupil" and val < 4 * order + 120:
            if val not in pupils:
                basis = _radial_lg_modes((nodes + 1.) * (.5 * val), order, ell)
                pupils[val] = (basis * (weights * (.5 * val))) @ basis.T
            op = pupils[val] @ op
        elif kind == "gain" and screen is not None:
            op = screen @ op
        elif kind == "output":
            emitted = op
    return op, emitted


def aperture_diffraction_discrimination(p, dioptres: float) -> dict | None:
    """Compute exact Fox-Li round-trip diffraction losses for TEM00, TEM01* and TEM10 with intracavity hard apertures.

    Uses the orthonormal generalized Laguerre-Gaussian radial basis (l=0 for TEM00/TEM10,
    l=1 for TEM01* which is degenerate with HG10/HG01 in circular symmetry) with exact
    segment-by-segment Gouy phase propagation between every aperture crossing.
    """
    traced = _trace_aperture_roundtrip(p, dioptres)
    if traced is None:
        return None
    events, ap_diagnostics = traced

    def solve_order(order: int) -> dict:
        nodes, weights = roots_legendre(4 * order + 48)
        def roundtrip_eigs(ell: int) -> np.ndarray:
            op, _ = _roundtrip_operator(events, order, ell, nodes, weights)
            mags = np.sort(np.abs(np.linalg.eigvals(op)))[::-1]
            return np.clip(mags, 0.0, 1.0)

        eigs_l0 = roundtrip_eigs(0)
        eigs_l1 = roundtrip_eigs(1)
        g00 = float(eigs_l0[0])
        g10 = float(eigs_l0[1]) if len(eigs_l0) > 1 else 0.0
        g01 = float(eigs_l1[0])
        return {
            "order": order,
            "g00": g00,
            "g01": g01,
            "g10": g10,
            "loss_tem00": max(0.0, min(1.0, 1.0 - g00 * g00)),
            "loss_tem01_star": max(0.0, min(1.0, 1.0 - g01 * g01)),
            "loss_tem10": max(0.0, min(1.0, 1.0 - g10 * g10)),
        }

    prev = solve_order(24)
    converged = False
    max_change = math.inf
    rel_change = math.inf
    cur = prev
    for order in (40, 64, 96, 128, 160):
        cur = solve_order(order)
        d00 = abs(cur["loss_tem00"] - prev["loss_tem00"])
        d01 = abs(cur["loss_tem01_star"] - prev["loss_tem01_star"])
        max_change = max(d00, d01)
        rel00 = d00 / max(cur["loss_tem00"], 1e-4)
        rel01 = d01 / max(cur["loss_tem01_star"], 1e-4)
        rel_change = max(rel00, rel01)
        if rel_change < 1e-2 or max_change < 2e-4:
            converged = True
            break
        prev = cur

    l00 = cur["loss_tem00"]
    l01 = cur["loss_tem01_star"]
    l10 = cur["loss_tem10"]
    return {
        "tem00_roundtrip_diffraction_loss": l00,
        "tem01_star_roundtrip_diffraction_loss": l01,
        "tem10_roundtrip_diffraction_loss": l10,
        "mode_discrimination_loss_diff": l01 - l00,
        "mode_discrimination_ratio": (l01 / l00) if l00 > 1e-15 else None,
        "tem00_roundtrip_eigenvalue_abs": cur["g00"],
        "tem01_star_roundtrip_eigenvalue_abs": cur["g01"],
        "tem10_roundtrip_eigenvalue_abs": cur["g10"],
        "basis_order": cur["order"],
        "converged": converged,
        "max_loss_change": max_change,
        "relative_loss_change": rel_change,
        "applied_to_power_balance": converged and p.apply_aperture_loss_to_power,
        "included_in_transverse_operator": True,
        "apertures": ap_diagnostics,
        "note": (
            "Fox-Li round-trip diffraction eigenmodes in orthonormal generalized Laguerre-Gaussian basis "
            "(l=0 -> TEM00 & TEM10, l=1 -> TEM01* degenerate with HG10/HG01 in circular symmetry) "
            "with exact segment Gouy phases across all intracavity hard apertures."
        ),
    }


def _radial_modes(u, order):
    """Generate exp(-u/2) L_p(u) directly, avoiding overflow in the LG tails."""
    return _radial_lg_modes(u, order, 0)


def resonant_m2(p, row, rates):
    w = row["mode_radius_mm"]*.001
    pump = p.pump_radius_mm*.001
    dioptres = row["thermal_power_dioptres"]
    k = math.tau/(p.signal_nm*1e-9)
    lens = beam.matrix(1.,0.,-dioptres/1000,1.)
    gouy_values, output_gouys, output_radii = [], [], []
    traced = _trace_aperture_roundtrip(p, dioptres)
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
    gouy = np.mean(gouy_values,axis=0)
    output_gouy = np.mean(output_gouys)
    output_radius = math.sqrt(math.prod(output_radii))
    # Average logarithmic gain at the CW operating point / pulsed power peak.
    loss = -math.log1p(-p.output_transmission)-math.log1p(-p.roundtrip_passive_loss)
    selection = row.get("aperture_mode_selection")
    if selection and selection["applied_to_power_balance"]:
        loss -= math.log1p(-selection["tem00_roundtrip_diffraction_loss"])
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
        if traced:
            trip, to_output = _roundtrip_operator(traced[0], order, 0, nodes, weights, screen)
        else:
            right_phase, left_phase = [np.exp(1j*(2*orders+1)*g) for g in gouy]
            forward = right_phase[:,None]*screen
            trip = forward if p._cavity_passes==1 else (left_phase[:,None]*screen) @ forward
            to_output = np.exp(1j*(2*orders+1)*output_gouy)[:,None]*screen
        eigenvalues, modes = np.linalg.eig(trip)
        dominant = int(np.argmax(abs(eigenvalues)))
        emitted = to_output @ modes[:,dominant]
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
