"""Axisymmetric side-cooled rod. SI internally; ABCD propagation uses mm.

The circulating Gaussian samples the wavefront over its full cross section.
The heat amplitude follows the rate-equation energy balance at that mode size.
"""
import math

import numpy as np
from scipy.integrate import quad
from scipy.optimize import brentq
from scipy.special import exp1, j0, j1

from . import beam
from .design import thermal_lens_margin
from .paraxial_elements import _matrix, paraxial_sections
from .toolkit import _FLAT_ROC_MM, _cavity_mirror

_ENDCAP_ROLES = frozenset({"undoped_endcap", "endcap", "bonded_endcap"})
_J0_FIRST_ZERO = 2.404825557695773


def cavity_arms(p, plane):
    """Cold matrices from the rod centre to either end mirror and back."""
    if p._arms is not None:
        return p._arms[plane]
    half = p.gain_length_mm/(2*p.crystal_index)
    left = beam.free_space(p.crystal_start_mm + half)
    right = beam.free_space(p.cavity_length_mm - p.crystal_start_mm - p.gain_length_mm + half)
    return (left @ _cavity_mirror(p.input_radius_mm or _FLAT_ROC_MM) @ left,
            right @ _cavity_mirror(p.output_radius_mm or _FLAT_ROC_MM) @ right, right)


def rod_axes(p, dioptres):
    lens = beam.matrix(1., 0., -dioptres/1000, 1.)
    axes = {}
    for plane in ("tangential", "sagittal"):
        left, right, to_output = cavity_arms(p, plane)
        matrix = right @ lens if p._cavity_passes==1 else left @ lens @ right @ lens
        trace = float(np.trace(matrix)/2)
        q = beam.cavity_mode_q(matrix) if abs(trace) < 1. else None
        axes[plane] = (beam.w_from_q(q, p.signal_nm) if q is not None else None, trace)
    return axes


def cavity_transfer(p, plane, start, end):
    """Forward cold transfer between physical planes. Thin optics belong to [start, end)."""
    if end <= start + 1e-12:
        return np.eye(2)
    if p._layout_elements is None:
        rod = p.crystal_start_mm
        inside = max(0., min(end, rod + p.gain_length_mm) - max(start, rod))
        return beam.free_space(end - start - inside + inside / p.crystal_index)

    elements, _ = p._layout_elements
    # The standing-wave end mirrors are reflections, not part of the path between them.
    path = elements if p._cavity_passes == 1 else elements[1:-1]
    transfer = np.eye(2)
    z = 0.
    for element in path:
        length = element.length_mm
        stop = z + length
        if length == 0:
            # Include any final optics before closing the ring.
            if z >= start - 1e-12 and (z < end - 1e-12 or end >= p.cavity_length_mm - 1e-12):
                transfer = _matrix(element, plane, p.signal_nm) @ transfer
        elif stop > start + 1e-12 and z < end - 1e-12:
            distance = min(stop, end) - max(start, z)
            if distance >= length - 1e-12:
                segment = _matrix(element, plane, p.signal_nm)
            elif element.kind == "thick_lens":
                # A cut inside the glass must not introduce an extra pair of surfaces.
                front, bulk, back = paraxial_sections(element, p.signal_nm, length=distance)
                segment = bulk.matrix(plane)
                if start <= z + 1e-12:
                    segment = segment @ front.matrix(plane)
                if end >= stop - 1e-12:
                    segment = back.matrix(plane) @ segment
            else:
                segment = _matrix(element.model_copy(update={"length_mm": distance}), plane, p.signal_nm)
            transfer = segment @ transfer
        z = stop
    return transfer


def intracavity_probes(p, dioptres: float, output_w: float | None) -> list[dict]:
    """Evaluate exact converged hot-cavity spot sizes, circulating power, peak irradiance and d90 at probe z planes."""
    positions = list(getattr(p, "probe_positions_mm", None) or ())
    if not positions:
        return []
    lens = beam.matrix(1.0, 0.0, -dioptres / 1000.0, 1.0)
    plane_q = {}
    for plane in ("tangential", "sagittal"):
        left, right, _to_output = cavity_arms(p, plane)
        matrix = right @ lens if p._cavity_passes == 1 else left @ lens @ right @ lens
        trace = float(np.trace(matrix) / 2.0)
        q_before = beam.cavity_mode_q(matrix) if abs(trace) < 1.0 else None
        if q_before is None:
            return []
        q_after = beam.propagate_q(lens, q_before)
        plane_q[plane] = (q_before, q_after)

    centre = p.crystal_start_mm + p.gain_length_mm / 2
    def radius(plane, z):
        before, after = plane_q[plane]
        if z >= centre:
            q = beam.propagate_q(cavity_transfer(p, plane, centre, z), after)
        else:
            # Undo forward propagation to the thermal lens. A reverse traversal
            # of the elements would require a counter-propagating beam.
            q = beam.propagate_q(np.linalg.inv(cavity_transfer(p, plane, z, centre)), before)
        return beam.w_from_q(q, p.signal_nm)

    p_oneway = (output_w / p.output_transmission) if (output_w is not None and p.output_transmission > 0) else None
    is_standing = p._cavity_passes == 2
    p_twoway = (2.0 * p_oneway if is_standing else p_oneway) if p_oneway is not None else None
    p_backward_oc = ((1.0 - p.output_transmission) * p_oneway if is_standing else 0.0) if p_oneway is not None else None
    d90_encircled_factor = math.sqrt(2.0 * math.log(10.0))
    d_90pct_peak_factor = math.sqrt(-2.0 * math.log(0.90))
    d_fwhm_factor = math.sqrt(2.0 * math.log(2.0))
    diameter_note = (
        "d90_encircled = d90 = sqrt(2*ln(10))*w ≈ 2.146*w (90% encircled energy diameter); "
        "d_90pct_peak = sqrt(-2*ln(0.90))*w ≈ 0.459*w (full width at 90% peak irradiance, I(r)=0.90*I0); "
        "d_fwhm = sqrt(2*ln(2))*w ≈ 1.177*w; d_1e2 = 2*w."
    )
    convention = (
        "standing_wave_incoherent_sum: P_1way = P_out / T_oc; P_2way = 2 * P_1way "
        "(incoherent sum of counter-propagating waves; exact mirror-side backward wave is (1 - T_oc) * P_1way); "
        f"I_peak = 2 * P / (pi * w_t * w_s); {diameter_note}"
        if is_standing else
        f"ring_unidirectional: P_1way = P_2way = P_out / T_oc; I_peak = 2 * P / (pi * w_t * w_s); {diameter_note}"
    )
    time_basis = "cw" if p.operation == "cw" else "cycle_average"
    if time_basis == "cycle_average":
        convention += " Power and spatial peak irradiance are cycle averages, not intra-pulse peaks."
    out = []
    for z_mm in positions:
        zf = float(z_mm)
        w_t_mm = radius("tangential", zf)
        w_s_mm = radius("sagittal", zf)
        w_t_um = w_t_mm * 1000.0
        w_s_um = w_s_mm * 1000.0
        w_geom_um = math.sqrt(w_t_um * w_s_um)
        area_cm2 = math.pi * (w_t_mm * 0.1) * (w_s_mm * 0.1)
        i_oneway = (2.0 * p_oneway / area_cm2) / 1000.0 if (p_oneway is not None and area_cm2 > 0) else None
        i_twoway = (2.0 * p_twoway / area_cm2) / 1000.0 if (p_twoway is not None and area_cm2 > 0) else None
        out.append({
            "z_mm": zf,
            "w_t_mm": w_t_mm,
            "w_s_mm": w_s_mm,
            "w_t_um": w_t_um,
            "w_s_um": w_s_um,
            "d_1e2_t_um": 2.0 * w_t_um,
            "d_1e2_s_um": 2.0 * w_s_um,
            "d_1e2_um": 2.0 * w_geom_um,
            "d_fwhm_t_um": d_fwhm_factor * w_t_um,
            "d_fwhm_s_um": d_fwhm_factor * w_s_um,
            "d_fwhm_um": d_fwhm_factor * w_geom_um,
            "d_90pct_peak_t_um": d_90pct_peak_factor * w_t_um,
            "d_90pct_peak_s_um": d_90pct_peak_factor * w_s_um,
            "d_90pct_peak_um": d_90pct_peak_factor * w_geom_um,
            "d90_encircled_t_um": d90_encircled_factor * w_t_um,
            "d90_encircled_s_um": d90_encircled_factor * w_s_um,
            "d90_encircled_um": d90_encircled_factor * w_geom_um,
            "d90_t_um": d90_encircled_factor * w_t_um,
            "d90_s_um": d90_encircled_factor * w_s_um,
            "d90_um": d90_encircled_factor * w_geom_um,
            "circulating_power_one_way_w": p_oneway,
            "circulating_power_two_way_w": p_twoway,
            "backward_power_at_oc_w": p_backward_oc,
            "peak_irradiance_one_way_kw_cm2": i_oneway,
            "peak_irradiance_two_way_kw_cm2": i_twoway,
            "power_convention": convention,
            "power_time_basis": time_basis,
        })
    return out


def rod_mode(p, dioptres):
    axes = rod_axes(p, dioptres)
    radii = [radius for radius,_ in axes.values()]
    limiting_trace = max((trace for _, trace in axes.values()), key=abs)
    return (math.sqrt(math.prod(radii)) if None not in radii else None), limiting_trace


def _is_bonded_endcap(element, gain_index_n: float) -> bool:
    if getattr(element, "kind", None) != "space":
        return False
    length = float(getattr(element, "length_mm", 0.0) or 0.0)
    n = getattr(element, "n", None)
    if length <= 0.0 or n is None or float(n) <= 1.1:
        return False
    role = (getattr(element, "medium_role", None) or "").strip().lower()
    if role in _ENDCAP_ROLES:
        return True
    if role == "gain":
        return False
    # Contiguous zero-gap solid dielectric matching the host crystal refractive index
    # (e.g. diffusion-bonded undoped YAG cap adjacent to Nd:YAG gain segment).
    return abs(float(n) - float(gain_index_n)) <= 0.08


def _detect_layout_endcaps(p) -> tuple[float, float, str]:
    """Detect contiguous bonded undoped endcaps flanking the gain segment in a saved layout."""
    layout = getattr(p, "_layout_elements", None)
    if not layout:
        return 0.0, 0.0, "none"
    elements, gain_index = layout
    if not (0 <= gain_index < len(elements)):
        return 0.0, 0.0, "none"
    gain_n = float(getattr(p, "crystal_index", None) or getattr(elements[gain_index], "n", 1.82) or 1.82)
    front_mm = 0.0
    i = gain_index - 1
    while i >= 0 and _is_bonded_endcap(elements[i], gain_n):
        front_mm += float(elements[i].length_mm)
        i -= 1
    rear_mm = 0.0
    j = gain_index + 1
    while j < len(elements) and _is_bonded_endcap(elements[j], gain_n):
        rear_mm += float(elements[j].length_mm)
        j += 1
    source = "layout_detected" if (front_mm > 0.0 or rear_mm > 0.0) else "none"
    return front_mm, rear_mm, source


def _radial_biot_eigenvalue(biot: float) -> float:
    """First positive root lambda_1 of lambda * J1(lambda) = Bi * J0(lambda) in (0, j_{0,1})."""
    if biot <= 0.0:
        return 0.0
    if biot < 1e-4:
        return math.sqrt(2.0 * biot)
    if biot > 1e5:
        return _J0_FIRST_ZERO
    return float(brentq(lambda x: x * j1(x) - biot * j0(x), 1e-9, _J0_FIRST_ZERO - 1e-9, xtol=1e-12))


def resolve_thermal_boundary(p) -> dict:
    """Resolve composite-crystal end-face mechanical constraint and axial fin conduction.

    First-principles axisymmetric rod model:
    - Free-end faces expand axially into air, contributing (n - 1) * alpha_T to OPD/dT.
    - Diffusion-bonded undoped endcaps of thickness L_cap mechanically constrain the
      localized end-face thermal bulge with Saint-Venant exponential decay exp(-L_cap / R_rod)
      and weight front/rear faces by Beer-Lambert single-end absorption (front: 1/(2-A),
      rear: (1-A)/(2-A)).
    - Axial heat conduction into side-cooled undoped endcaps spreads peak/wall heat load
      over effective cooling length L_eff = L_gain + L_th * tanh(L_front/L_th)
      + L_th * tanh(L_rear/L_th), where L_th = R_rod / lambda_1(Bi) is the fundamental
      radial Bessel-mode axial decay length, while conserving the axially integrated
      dn/dT optical path integral int dT dz for uniform-k host material.
    """
    constraint = getattr(p, "end_face_constraint", "auto") or "auto"
    explicit_front = float(getattr(p, "front_endcap_mm", 0.0) or 0.0)
    explicit_rear = float(getattr(p, "rear_endcap_mm", 0.0) or 0.0)

    if constraint == "free":
        front_mm, rear_mm, source = 0.0, 0.0, "explicit_free"
    elif explicit_front > 0.0 or explicit_rear > 0.0:
        front_mm, rear_mm, source = explicit_front, explicit_rear, "explicit_endcap"
    else:
        front_mm, rear_mm, source = _detect_layout_endcaps(p)

    has_endcap = (front_mm > 0.0 or rear_mm > 0.0) or constraint == "bonded_endcap"
    rod_r_mm = float(p.rod_radius_mm)
    gain_mm = float(p.gain_length_mm)

    if not has_endcap:
        end_bulge_factor = 1.0
        front_bulge = 1.0
        rear_bulge = 1.0
        axial_decay_mm = None
        front_eff_mm = 0.0
        rear_eff_mm = 0.0
        eff_length_mm = gain_mm
        mode_name = "free_end"
    else:
        if front_mm == 0.0 and rear_mm == 0.0 and constraint == "bonded_endcap":
            # User asserted bonded endcap boundary without explicit thickness: thick-cap clamp limit.
            front_bulge = 0.0
            rear_bulge = 0.0
        else:
            front_bulge = math.exp(-front_mm / rod_r_mm) if front_mm > 0.0 else 1.0
            rear_bulge = math.exp(-rear_mm / rod_r_mm) if rear_mm > 0.0 else 1.0
        absorption = getattr(p, "absorption_fraction", None)
        if absorption is not None and 0.0 <= float(absorption) < 1.0:
            a = float(absorption)
            w_front = 1.0 / (2.0 - a)
            w_rear = (1.0 - a) / (2.0 - a)
        elif absorption is not None and float(absorption) >= 1.0:
            w_front, w_rear = 1.0, 0.0
        else:
            w_front, w_rear = 0.5, 0.5
        end_bulge_factor = w_front * front_bulge + w_rear * rear_bulge

        biot = float(p.cooling_w_m2k) * (rod_r_mm * 1e-3) / float(p.conductivity_w_mk)
        lam1 = _radial_biot_eigenvalue(biot)
        axial_decay_mm = (rod_r_mm / lam1) if lam1 > 0.0 else math.inf
        if math.isfinite(axial_decay_mm) and axial_decay_mm > 0.0:
            front_eff_mm = axial_decay_mm * math.tanh(front_mm / axial_decay_mm) if front_mm > 0.0 else 0.0
            rear_eff_mm = axial_decay_mm * math.tanh(rear_mm / axial_decay_mm) if rear_mm > 0.0 else 0.0
        else:
            front_eff_mm, rear_eff_mm = front_mm, rear_mm
        eff_length_mm = gain_mm + front_eff_mm + rear_eff_mm
        mode_name = "bonded_endcap"

    dn_dt = float(p.dn_dt_per_k)
    bulge_free = (float(p.crystal_index) - 1.0) * float(p.expansion_per_k)
    stress = float(p.stress_optic_per_k)
    chi_free = dn_dt + bulge_free + stress
    chi_eff = dn_dt + end_bulge_factor * bulge_free + stress
    suppression_pct = (1.0 - end_bulge_factor) * 100.0
    if mode_name == "bonded_endcap":
        note = (
            f"键合复合晶体端帽热机械边界（前端帽 {front_mm:g} mm，后端帽 {rear_mm:g} mm，来源 {source}）："
            f"无掺杂端帽抑制自由端面热鼓包 (n-1)α_T 约 {suppression_pct:.1f}%（剩余系数 {end_bulge_factor:.3f}），"
            f"等效热光系数由自由端面 {chi_free*1e6:.2f}×10⁻⁶ K⁻¹ 降至 {chi_eff*1e6:.2f}×10⁻⁶ K⁻¹；"
            f"轴向导热将有效散热长度由 {gain_mm:g} mm 扩展至 {eff_length_mm:.2f} mm（降低轴心峰温，并守恒轴向积分 dn/dT 光程）。"
        )
    else:
        note = (
            f"自由端面热机械边界（无键合端帽）：计入完整端面鼓包项 (n-1)α_T = {bulge_free*1e6:.2f}×10⁻⁶ K⁻¹，"
            f"等效热光系数 {chi_eff*1e6:.2f}×10⁻⁶ K⁻¹。"
        )
    return {
        "end_face_boundary": mode_name,
        "endcap_source": source,
        "front_endcap_mm": front_mm,
        "rear_endcap_mm": rear_mm,
        "end_bulge_factor": end_bulge_factor,
        "front_bulge_factor": front_bulge,
        "rear_bulge_factor": rear_bulge,
        "bulge_suppression_pct": suppression_pct,
        "axial_decay_length_mm": axial_decay_mm,
        "axial_cooling_length_mm": eff_length_mm,
        "dn_dt_per_k": dn_dt,
        "free_end_bulge_per_k": bulge_free,
        "effective_thermo_optic_per_k": chi_eff,
        "free_end_thermo_optic_per_k": chi_free,
        "note": note,
    }


def effective_thermo_optic(p):
    return resolve_thermal_boundary(p)["effective_thermo_optic_per_k"]


def thermal_power(p, heat_w, mode_mm):
    """Intensity-weighted radial slope fit over the physical rod cross section."""
    from scipy.special import gammainc
    w2 = mode_mm**2
    ratio = w2/p.pump_radius_mm**2
    outer = 2*p.rod_radius_mm**2/w2
    norm = -math.expm1(-outer*ratio)
    if outer > 40:
        fit = 1/(p.pump_radius_mm**2+w2)
    else:
        scalar = quad(lambda u: math.exp(-u)*-math.expm1(-ratio*u),0,outer,
                      epsabs=0.,epsrel=1e-11)[0]
        fit = scalar/(w2*gammainc(2,outer))
    return effective_thermo_optic(p)*heat_w*fit/(math.pi*p.conductivity_w_mk*norm*1e-6)


def screen_m2(p, heat_w, mode_mm):
    """Single transmitted TEM00: coherent second moments of the residual radial phase."""
    ratio = (mode_mm / p.pump_radius_mm) ** 2
    norm = -math.expm1(-2 * (p.rod_radius_mm / p.pump_radius_mm) ** 2)
    amplitude = -effective_thermo_optic(p) * heat_w / (2 * math.pi * p.conductivity_w_mk * norm)
    # t = 2 r² / wm², normalized Gaussian radial probability density exp(-t).
    # Subtract the best quadratic locally to avoid subtracting two nearly equal variances.
    def residual(t):
        shape = -math.expm1(-ratio * t) - t * ratio / (1 + ratio)
        return math.exp(-t) * shape**2 / t if t else 0.0
    moment = quad(residual, 0, np.inf, epsabs=1e-12, epsrel=1e-9)[0]
    wavenumber = math.tau / (p.signal_nm * 1e-9)
    return math.sqrt(1 + (wavenumber * amplitude) ** 2 * moment)


def thermal_profile(p, heat_w):
    boundary = resolve_thermal_boundary(p)
    radius = p.rod_radius_mm * 1e-3
    eff_length = boundary["axial_cooling_length_mm"] * 1e-3
    r = np.linspace(0, radius, 101)
    a = 2 / (p.pump_radius_mm * 1e-3)**2
    outer = a * radius**2
    norm = -math.expm1(-outer)
    wall_k = p.coolant_k + heat_w / (math.tau * radius * eff_length * p.cooling_w_m2k)
    # Integral from r to R of (1-exp(-a*s²))/s, including the regular axis limit.
    z = a * r[1:]**2
    integral = np.r_[0.5*(np.euler_gamma + math.log(outer) + exp1(outer)),
                     0.5*(np.log(outer/z) + exp1(outer) - exp1(z))]
    # Axial heat conduction into bonded undoped endcaps lowers local peak delta-T by gain_length/eff_length
    # while conserving the axially integrated thermal path (eff_length * delta == gain_length * delta_bare).
    delta = integral * heat_w / (math.tau * eff_length * p.conductivity_w_mk * norm)
    # Integrating r*log(R/r) analytically gives the area mean without a radial-grid error.
    mean_k = wall_k + heat_w/(2*math.tau*eff_length*p.conductivity_w_mk*norm)*(1-norm/outer)
    bulge_factor = boundary["end_bulge_factor"]
    chi_eff = boundary["effective_thermo_optic_per_k"]
    return {"radius_mm": (r*1000).tolist(), "temperature_k": (wall_k+delta).tolist(), "mean_k":mean_k,
            "elongation_relative_to_rim_um": (eff_length*bulge_factor*p.expansion_per_k*delta*1e6).tolist(),
            "opd_relative_to_rim_um": (eff_length*chi_eff*delta*1e6).tolist(),
            "surface_k": wall_k, "axis_k": wall_k + float(delta[0]),
            "thermal_boundary_model": boundary}


def solve_operating_point(p, pump, dynamics):
    # Feed the extracted optical power back into the deposited heat. Keep all
    # uncoupled upper-state excitation in the fluorescence/nonradiative budget.
    absorbed = pump * p.absorption_fraction
    excited = absorbed * p.pump_yield * p.pump_nm / p.signal_nm
    dioptres = 0.0
    temperature_sensitive = bool(p.lower_level_energy_cm1 and (p.signal_absorption_cm2 or p.lower_level_thermal_fraction))
    mode_temperature = p.coolant_k
    log = []
    previous = None
    sign = 1 if effective_thermo_optic(p) >= 0 else -1
    crystal = {"position_mm":p.crystal_start_mm, "thickness_mm":p.gain_length_mm, "n":p.crystal_index}
    bound = math.inf
    if p._arms is None:
        margin = thermal_lens_margin(p.cavity_length_mm, p.input_radius_mm or _FLAT_ROC_MM,
                                     p.output_radius_mm or _FLAT_ROC_MM, crystal, ceiling_dioptre=1e9,direction=sign)
        bound = margin["thermal_lens_tolerance_dioptre"]
    if rod_mode(p, 0)[0] is None and pump and abs(rod_mode(p,0)[1]) <= 1 + 1e-12:
        # A plane-plane cavity can acquire a stable mode solely through the pump-induced lens.
        dioptres = thermal_power(p, absorbed-excited, p.pump_radius_mm)
        bound = math.inf
    bracket = None
    from .thermal_transverse_mode import aperture_diffraction_discrimination, has_apertures
    with_apertures = has_apertures(p)
    refined = p.operation != "active_q"
    for index in range(1, p.max_iterations + 1):
        radius, half_trace = rod_mode(p, dioptres)
        row = {"pump_w": pump, "iterations": index, "stability_half_trace": half_trace,
               "stability_equivalent_g_product": (1+half_trace)/2, "iteration_log": log}
        if previous is not None and radius is None:
            # A trial iterate outside the domain does not prove there is no fixed
            # point inside. Backtrack and preserve the cold-connected branch.
            bracket = dioptres
            dioptres = .5*(dioptres + previous[0])
            continue
        if radius is None:
            return {**row, "status": "unstable" if radius is None else "mode_clipped",
                    "message": "冷态连续跟踪分支失稳或模式超出本模型可忽略截断的孔径。"}
        # Integrate the normalized Gaussian pump over the equivalent uniform
        # active cylinder of radius w. Its area and intercepted power vary together.
        norm = -math.expm1(-2*(p.rod_radius_mm / p.pump_radius_mm)**2)
        mode_fraction = -math.expm1(-2*(radius / p.pump_radius_mm)**2) / norm
        hot = p.model_copy(update={"temperature_k":mode_temperature}) if temperature_sensitive else p
        ap_info = None
        if with_apertures and p.apply_aperture_loss_to_power:
            ap_info = aperture_diffraction_discrimination(p, dioptres)
            if not ap_info or not ap_info["converged"] or ap_info["tem00_roundtrip_diffraction_loss"] >= 1:
                return {**row, "status": "aperture_loss_unavailable", "publishable": False,
                        "converged": False, "aperture_mode_selection": ap_info,
                        "message": "光阑衍射损耗未收敛或无有效透射，无法用于功率反馈。"}
            ap_loss = ap_info["tem00_roundtrip_diffraction_loss"]
            eff_passive = 1.0 - (1.0 - p.roundtrip_passive_loss) * (1.0 - ap_loss)
            hot = hot.model_copy(update={"roundtrip_passive_loss": eff_passive})
        rates = dynamics(hot, pump, math.pi * radius**2, min(mode_fraction,1.), refined)
        if not rates["converged"]:
            return {**row, "status": "rate_not_converged", "rate_status": rates.get("status"),
                    "rate_log": rates.get("convergence_log", [])}
        stimulated = rates["stimulated_w"]
        if stimulated < -1e-8 or stimulated > excited + max(1e-8, 1e-4*excited):
            raise ValueError("受激辐射超出吸收泵浦可提供的激发能量，请核对周期能量账本。")
        # The rate solver supplies the actual matched absorption after pump bleaching.
        if p.pump_absorption_cm2 and rates.get("energy_balance"):
            cold_absorbed = pump*p.absorption_fraction
            outside = cold_absorbed*(1-min(mode_fraction,1.))
            absorbed = outside + rates["energy_balance"]["matched_absorbed_power_w"]
            excited = absorbed * p.pump_yield*p.pump_nm/p.signal_nm
        heat = absorbed - excited + (1 - p.fluorescence_escape_fraction) * max(0., excited - stimulated)
        target = thermal_power(p, heat, radius)
        mismatch = target - dioptres
        residual = abs(mismatch) / max(1., abs(target))
        if temperature_sensitive:
            target_temperature = thermal_profile(p,heat)["mean_k"]
            residual = max(residual, abs(target_temperature-mode_temperature)/target_temperature)
            mode_temperature = target_temperature
        log.append({"iteration": index, "power_dioptres": dioptres, "mode_radius_mm": radius,
                    "output_w": rates["output_w"], "heat_w": heat, "target_dioptres": target,
                    "relative_residual": residual, "rate_periods": rates.get("periods"),"final_rate_precision":refined,
                    "rate_method":rates.get("rate_method", "analytic_cw" if p.operation == "cw" else "finite_switch_periodic"),
                    "stage":"final_physics_correction" if refined else "thermal_root_prediction"})
        row.update(residual=residual, heat_w=heat, mode_radius_mm=radius, output_w=rates["output_w"],
                   gain_temperature_k=mode_temperature if temperature_sensitive else p.temperature_k,
                   absorbed_w=absorbed, stimulated_w=stimulated, pump_mode_fraction=mode_fraction,
                   thermal_power_dioptres=dioptres, thermal_focal_mm=1000/dioptres if dioptres else None,
                   pulse_fwhm_ns=rates.get("fwhm_ns"), pulse_energy_mj=rates.get("pulse_energy_mj"),
                   peak_power_w=rates.get("peak_power_w"), operating_state=rates.get("operating_state"))
        prediction_budget_used = (not refined and rates.get("rate_method") == "ideal_instantaneous_q_predictor"
                                  and index >= max(1,p.max_iterations//2))
        if residual <= p.relative_tolerance or prediction_budget_used:
            if not refined:
                # Re-evaluate the same proposed root with the independently refined
                # waveform and recheck the heat balance before accepting the point.
                refined = True
                # Approximate and full equations have different roots/derivatives.
                # Never form a secant from a mixed pair of model evaluations.
                previous = None
                continue
            axes = rod_axes(p, dioptres)
            profile = thermal_profile(p, heat)
            row.update(mode_radii_mm={k: v[0] for k,v in axes.items()},
                       half_trace_by_axis={k: v[1] for k,v in axes.items()},
                       status="ok", converged=True, profile=profile,
                       thermal_boundary_model=profile["thermal_boundary_model"],
                       m2_phase_screen=screen_m2(p, heat, radius) if rates["output_w"] > 0 else None,
                       energy_balance=rates.get("energy_balance"), waveform=rates.get("waveform"),
                       power_waveform=rates.get("power_waveform"), rate_warnings=rates.get("warnings", []),
                       rate_numerical_convergence=rates.get("numerical_convergence"),
                       rate_convergence_log=rates.get("convergence_log", []),
                       prediction_evaluations=sum(not item["final_rate_precision"] for item in log),
                       final_rate_evaluations=sum(item["final_rate_precision"] for item in log),
                       publishable=rates.get("status") == "completed")
            escaped = p.fluorescence_escape_fraction * max(0., excited - stimulated)
            row["crystal_energy_balance"] = {
                "absorbed_pump_w": absorbed, "stimulated_optical_w": stimulated,
                "escaped_fluorescence_w": escaped, "deposited_heat_w": heat,
                "balance_residual_w": absorbed - stimulated - escaped - heat,
            }
            probes = intracavity_probes(p, dioptres, rates["output_w"])
            if probes:
                row["probes"] = probes
            if with_apertures:
                row["aperture_mode_selection"] = ap_info or aperture_diffraction_discrimination(p, dioptres)
            return row
        # Relaxed first step then a safeguarded secant iteration on the physical
        # residual. Convergence always uses the *unrelaxed* imbalance above.
        step = mismatch * .65
        if previous and abs(mismatch - previous[1]) > 1e-14:
            proposal = -mismatch*(dioptres-previous[0])/(mismatch-previous[1])
            if 0 < proposal/mismatch < 1.75:
                step = proposal
        previous = dioptres, mismatch
        dioptres += step
        if sign*dioptres >= bound:
            dioptres = .5*(previous[0] + sign*bound)
        if bracket is not None and (dioptres-bracket)*(previous[0]-bracket) <= 0:
            dioptres = .5*(previous[0]+bracket)
    # A failed iterate is a diagnostic, not a steady-state operating point.
    # Keep its values in the existing iteration history, outside output ports.
    return {"pump_w": pump, "iterations": len(log), "iteration_log": log,
            "residual": log[-1]["relative_residual"] if log else None,
            "status": "thermal_not_converged", "converged": False, "publishable": False,
            "output_w": None, "peak_power_w": None, "pulse_energy_mj": None, "output_m2": None}
