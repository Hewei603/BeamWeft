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


def _opt_coord_two_mirror(p, z: float) -> float:
    z_c = p.crystal_start_mm
    z_e = z_c + p.gain_length_mm
    if z <= z_c:
        return z
    if z <= z_e:
        return z_c + (z - z_c) / p.crystal_index
    return z_c + p.gain_length_mm / p.crystal_index + (z - z_e)


def _reverse_abcd(m: np.ndarray) -> np.ndarray:
    a, b, c, d = m.ravel()
    return np.array([[d, b], [c, a]], dtype=np.float64)


def _layout_interval_matrix(p, plane: str, z_a: float, z_b: float, direction: int) -> np.ndarray:
    """Exact ABCD transfer matrix between physical coordinates z_a and z_b on a saved optical layout."""
    from ..workbench.optics import _matrix
    elements, _gain_index = p._layout_elements
    lo, hi = (z_a, z_b) if z_a <= z_b else (z_b, z_a)
    if hi - lo <= 1e-12:
        return np.eye(2, dtype=np.float64)
    mat = np.eye(2, dtype=np.float64)
    cur_z = 0.0
    for idx, el in enumerate(elements):
        length = float(el.length_mm)
        next_z = cur_z + length
        # Skip end mirrors (handled explicitly at reflection points)
        if el.kind == "mirror" and (idx == 0 or idx == len(elements) - 1):
            continue
        if length <= 0.0:
            if lo + 1e-12 < cur_z < hi - 1e-12:
                mat = _matrix(el, plane, p.signal_nm) @ mat
        else:
            seg_lo = max(lo, cur_z)
            seg_hi = min(hi, next_z)
            if seg_hi > seg_lo + 1e-12:
                dz = seg_hi - seg_lo
                if math.isclose(dz, length, rel_tol=0.0, abs_tol=1e-12):
                    m_el = _matrix(el, plane, p.signal_nm)
                else:
                    m_el = _matrix(el.model_copy(update={"length_mm": dz}), plane, p.signal_nm)
                mat = m_el @ mat
        cur_z = next_z
    return mat if direction > 0 else _reverse_abcd(mat)


def _trace_aperture_roundtrip(p, dioptres: float) -> tuple[list[tuple[str, float]], list[dict]] | None:
    """Unfold one complete round trip of the hot cavity into ordered ('gouy', dphi) and ('pupil', u) events."""
    from .toolkit import _FLAT_ROC_MM, _cavity_mirror

    apertures = list(getattr(p, "intracavity_apertures", None) or ())
    if not apertures:
        return None
    L = float(p.cavity_length_mm)
    z_m = float(p.crystal_start_mm + p.gain_length_mm / 2.0)
    lens = beam.matrix(1.0, 0.0, -dioptres / 1000.0, 1.0)

    # Deduplicate coincident apertures at identical z by taking minimum diameter (idempotent projection).
    grouped: dict[int, tuple[float, float, list[str]]] = {}
    for ap in apertures:
        key = int(round(float(ap.z_mm) * 1e6))
        if key not in grouped:
            grouped[key] = (float(ap.z_mm), float(ap.diameter_mm), [str(ap.name)])
        else:
            z0, d0, names = grouped[key]
            grouped[key] = (z0, min(d0, float(ap.diameter_mm)), [*names, str(ap.name)])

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

    def interval_mat(plane: str, z_a: float, z_b: float, direction: int) -> np.ndarray:
        if abs(z_b - z_a) <= 1e-12:
            return np.eye(2, dtype=np.float64)
        if use_layout:
            return _layout_interval_matrix(p, plane, z_a, z_b, direction)
        d_opt = abs(_opt_coord_two_mirror(p, z_b) - _opt_coord_two_mirror(p, z_a))
        return beam.free_space(d_opt)

    events: list[tuple[str, float]] = []
    # Map aperture z-key -> observed local (w_t_mm, w_s_mm)
    ap_widths: dict[int, tuple[float, float]] = {}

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
        apply_step({pl: interval_mat(pl, z_a, z_b, direction) for pl in ("tangential", "sagittal")})

    def cross_aperture(key: int):
        z_ap, diam_mm, _names = grouped[key]
        wt = beam.w_from_q(q_state["tangential"], p.signal_nm)
        ws = beam.w_from_q(q_state["sagittal"], p.signal_nm)
        ap_widths[key] = (wt, ws)
        w_geom = math.sqrt(wt * ws)
        a_mm = 0.5 * diam_mm
        u_val = 2.0 * (a_mm / w_geom) ** 2 if w_geom > 0 else 1e9
        events.append(("pupil", u_val))

    if p._cavity_passes == 1:
        # Ring resonator: single pass around [0, L] starting and ending at z_m.
        apply_step({"tangential": lens, "sagittal": lens})
        keys_right = sorted((k for k, v in grouped.items() if v[0] >= z_m - 1e-9), key=lambda k: grouped[k][0])
        keys_left = sorted((k for k, v in grouped.items() if v[0] < z_m - 1e-9), key=lambda k: grouped[k][0])
        cur = z_m
        for k in keys_right:
            advance(cur, grouped[k][0], +1)
            cross_aperture(k)
            cur = grouped[k][0]
        advance(cur, L, +1)
        cur = 0.0
        for k in keys_left:
            advance(cur, grouped[k][0], +1)
            cross_aperture(k)
            cur = grouped[k][0]
        advance(cur, z_m, +1)
    else:
        # Standing-wave resonator: start at z_m^- going right -> OC -> z_m -> HR -> z_m^-.
        keys_hr = [k for k, v in grouped.items() if v[0] <= 1e-9]
        keys_oc = [k for k, v in grouped.items() if v[0] >= L - 1e-9]
        keys_mid = [k for k, v in grouped.items() if 1e-9 < v[0] < L - 1e-9]
        keys_right = sorted((k for k in keys_mid if grouped[k][0] >= z_m), key=lambda k: grouped[k][0])
        keys_left = sorted((k for k in keys_mid if grouped[k][0] < z_m), key=lambda k: grouped[k][0])

        if use_layout:
            from ..workbench.optics import _matrix
            elems = p._layout_elements[0]
            m_hr = {pl: _matrix(elems[0], pl, p.signal_nm) for pl in ("tangential", "sagittal")}
            m_oc = {pl: _matrix(elems[-1], pl, p.signal_nm) for pl in ("tangential", "sagittal")}
        else:
            m_hr = {pl: _cavity_mirror(p.input_radius_mm or _FLAT_ROC_MM) for pl in ("tangential", "sagittal")}
            m_oc = {pl: _cavity_mirror(p.output_radius_mm or _FLAT_ROC_MM) for pl in ("tangential", "sagittal")}

        # Forward leg: z_m -> OC
        apply_step({"tangential": lens, "sagittal": lens})
        cur = z_m
        for k in keys_right:
            advance(cur, grouped[k][0], +1)
            cross_aperture(k)
            cur = grouped[k][0]
        advance(cur, L, +1)
        for k in keys_oc:
            cross_aperture(k)
        apply_step(m_oc)

        # Backward leg 1: OC -> z_m
        cur = L
        for k in reversed(keys_right):
            advance(cur, grouped[k][0], -1)
            cross_aperture(k)
            cur = grouped[k][0]
        advance(cur, z_m, -1)

        # Backward leg 2: z_m -> HR
        apply_step({"tangential": lens, "sagittal": lens})
        cur = z_m
        for k in reversed(keys_left):
            advance(cur, grouped[k][0], -1)
            cross_aperture(k)
            cur = grouped[k][0]
        advance(cur, 0.0, -1)
        for k in keys_hr:
            cross_aperture(k)
        apply_step(m_hr)

        # Forward return leg: HR -> z_m
        cur = 0.0
        for k in keys_left:
            advance(cur, grouped[k][0], +1)
            cross_aperture(k)
            cur = grouped[k][0]
        advance(cur, z_m, +1)

    ap_diagnostics = []
    for ap in apertures:
        key = int(round(float(ap.z_mm) * 1e6))
        wt, ws = ap_widths[key]
        w_geom = math.sqrt(wt * ws)
        a_mm = 0.5 * float(ap.diameter_mm)
        u_val = 2.0 * (a_mm / w_geom) ** 2 if w_geom > 0 else 1e9
        clip_00 = math.exp(-u_val) if u_val < 700.0 else 0.0
        clip_01 = (1.0 + u_val) * math.exp(-u_val) if u_val < 700.0 else 0.0
        ap_diagnostics.append({
            "name": str(ap.name),
            "z_mm": float(ap.z_mm),
            "diameter_mm": float(ap.diameter_mm),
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
        u_cap = 4.0 * order + 120.0
        orders = np.arange(order, dtype=np.float64)

        def pupil_matrix(u_val: float, ell: int) -> np.ndarray:
            if u_val >= u_cap:
                return np.eye(order, dtype=np.float64)
            if u_val <= 0.0:
                return np.zeros((order, order), dtype=np.float64)
            u_grid = (nodes + 1.0) * (0.5 * u_val)
            w_grid = weights * (0.5 * u_val)
            basis = _radial_lg_modes(u_grid, order, ell)
            return (basis * w_grid) @ basis.T

        def roundtrip_eigs(ell: int) -> np.ndarray:
            pupil_cache: dict[float, np.ndarray] = {}
            op = np.eye(order, dtype=np.complex128)
            for kind, val in events:
                if kind == "gouy":
                    phase = np.exp(1j * (2.0 * orders + ell + 1.0) * val)
                    op = phase[:, None] * op
                else:
                    pmat = pupil_cache.get(val)
                    if pmat is None:
                        pmat = pupil_matrix(val, ell)
                        pupil_cache[val] = pmat
                    op = pmat @ op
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
        "applied_to_power_balance": bool(getattr(p, "apply_aperture_loss_to_power", False)),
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
