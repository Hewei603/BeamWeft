"""Axisymmetric side-cooled rod. SI internally; ABCD propagation uses mm.

The circulating Gaussian samples the wavefront over its full cross section.
The heat amplitude follows the rate-equation energy balance at that mode size.
"""
import math

import numpy as np
from scipy.integrate import quad
from scipy.special import exp1

from . import beam
from .design import thermal_lens_margin
from .toolkit import _FLAT_ROC_MM, _cavity_mirror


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


def _reverse_abcd(m: np.ndarray) -> np.ndarray:
    a, b, c, d = m.ravel()
    return np.array([[d, b], [c, a]])


def _probe_radius_two_mirror(p, q_before, q_after, z_mm: float) -> float:
    z_c = p.crystal_start_mm
    z_e = z_c + p.gain_length_mm
    z_m = z_c + p.gain_length_mm / 2.0
    n = p.crystal_index
    if z_mm >= z_m:
        d_opt = (z_mm - z_m) / n if z_mm <= z_e else (p.gain_length_mm / (2.0 * n)) + (z_mm - z_e)
        return beam.w_from_q(q_after + d_opt, p.signal_nm)
    d_opt = (z_m - z_mm) / n if z_mm >= z_c else (p.gain_length_mm / (2.0 * n)) + (z_c - z_mm)
    return beam.w_from_q(q_before - d_opt, p.signal_nm)


def _probe_radius_layout(p, plane: str, q_after, q_left, z_mm: float) -> float:
    from ..workbench.optics import _matrix
    elements, gain_index = p._layout_elements
    rod = elements[gain_index]
    z_c = sum(e.length_mm for e in elements[:gain_index])
    z_e = z_c + rod.length_mm
    z_m = z_c + rod.length_mm / 2.0
    if z_mm >= z_m:
        q = q_after
        if z_mm <= z_e:
            m = _matrix(rod.model_copy(update={"length_mm": z_mm - z_m}), plane, p.signal_nm)
            return beam.w_from_q(beam.propagate_q(m, q), p.signal_nm)
        q = beam.propagate_q(_matrix(rod.model_copy(update={"length_mm": rod.length_mm / 2.0}), plane, p.signal_nm), q)
        cur_z = z_e
        for el in elements[gain_index + 1:]:
            if el.length_mm > 0 and z_mm <= cur_z + el.length_mm + 1e-12:
                dz = max(0.0, min(el.length_mm, z_mm - cur_z))
                m = _matrix(el.model_copy(update={"length_mm": dz}), plane, p.signal_nm)
                return beam.w_from_q(beam.propagate_q(m, q), p.signal_nm)
            if z_mm <= cur_z + 1e-12:
                return beam.w_from_q(q, p.signal_nm)
            q = beam.propagate_q(_matrix(el, plane, p.signal_nm), q)
            cur_z += el.length_mm
        return beam.w_from_q(q, p.signal_nm)
    # Propagate left from crystal centre toward HR (elements[0]).
    q = q_left
    if z_mm >= z_c:
        m = _reverse_abcd(_matrix(rod.model_copy(update={"length_mm": z_m - z_mm}), plane, p.signal_nm))
        return beam.w_from_q(beam.propagate_q(m, q), p.signal_nm)
    q = beam.propagate_q(_reverse_abcd(_matrix(rod.model_copy(update={"length_mm": rod.length_mm / 2.0}), plane, p.signal_nm)), q)
    cur_z = z_c
    for el in reversed(elements[1:gain_index]):
        if el.length_mm > 0 and z_mm >= cur_z - el.length_mm - 1e-12:
            dz = max(0.0, min(el.length_mm, cur_z - z_mm))
            m = _reverse_abcd(_matrix(el.model_copy(update={"length_mm": dz}), plane, p.signal_nm))
            return beam.w_from_q(beam.propagate_q(m, q), p.signal_nm)
        if z_mm >= cur_z - 1e-12:
            return beam.w_from_q(q, p.signal_nm)
        q = beam.propagate_q(_reverse_abcd(_matrix(el, plane, p.signal_nm)), q)
        cur_z -= el.length_mm
    return beam.w_from_q(q, p.signal_nm)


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
        q_left = beam.propagate_q(lens, beam.propagate_q(right, q_after)) if p._cavity_passes == 2 else q_before
        plane_q[plane] = (q_before, q_after, q_left)

    p_oneway = (output_w / p.output_transmission) if (output_w is not None and p.output_transmission > 0) else None
    is_standing = p._cavity_passes == 2
    p_twoway = (2.0 * p_oneway if is_standing else p_oneway) if p_oneway is not None else None
    p_backward_oc = ((1.0 - p.output_transmission) * p_oneway if is_standing else 0.0) if p_oneway is not None else None
    d90_encircled_factor = math.sqrt(2.0 * math.log(10.0))
    d_90pct_peak_factor = math.sqrt(-2.0 * math.log(0.90))
    d_fwhm_factor = math.sqrt(2.0 * math.log(2.0))
    diameter_note = (
        "d90_encircled = d90 = sqrt(2*ln(10))*w ≈ 2.146*w (90% encircled energy diameter); "
        "d_90pct_peak = sqrt(-2*ln(0.90))*w ≈ 0.459*w (full width at 90% peak irradiance, I(r)=0.90*I0, SP2 convention); "
        "d_fwhm = sqrt(2*ln(2))*w ≈ 1.177*w; d_1e2 = 2*w."
    )
    convention = (
        "standing_wave_incoherent_sum: P_1way = P_out / T_oc; P_2way = 2 * P_1way "
        "(incoherent sum of counter-propagating waves; exact mirror-side backward wave is (1 - T_oc) * P_1way); "
        f"I_peak = 2 * P / (pi * w_t * w_s); {diameter_note}"
        if is_standing else
        f"ring_unidirectional: P_1way = P_2way = P_out / T_oc; I_peak = 2 * P / (pi * w_t * w_s); {diameter_note}"
    )
    out = []
    for z_mm in positions:
        zf = float(z_mm)
        if getattr(p, "_layout_elements", None) is not None:
            w_t_mm = _probe_radius_layout(p, "tangential", plane_q["tangential"][1], plane_q["tangential"][2], zf)
            w_s_mm = _probe_radius_layout(p, "sagittal", plane_q["sagittal"][1], plane_q["sagittal"][2], zf)
        else:
            w_t_mm = _probe_radius_two_mirror(p, plane_q["tangential"][0], plane_q["tangential"][1], zf)
            w_s_mm = _probe_radius_two_mirror(p, plane_q["sagittal"][0], plane_q["sagittal"][1], zf)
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
        })
    return out


def rod_mode(p, dioptres):
    axes = rod_axes(p, dioptres)
    radii = [radius for radius,_ in axes.values()]
    limiting_trace = max((trace for _, trace in axes.values()), key=abs)
    return (math.sqrt(math.prod(radii)) if None not in radii else None), limiting_trace


def effective_thermo_optic(p):
    return p.dn_dt_per_k + (p.crystal_index - 1) * p.expansion_per_k + p.stress_optic_per_k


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
    radius = p.rod_radius_mm * 1e-3
    length = p.gain_length_mm * 1e-3
    r = np.linspace(0, radius, 101)
    a = 2 / (p.pump_radius_mm * 1e-3)**2
    outer = a * radius**2
    norm = -math.expm1(-outer)
    wall_k = p.coolant_k + heat_w / (math.tau * radius * length * p.cooling_w_m2k)
    # Integral from r to R of (1-exp(-a*s²))/s, including the regular axis limit.
    z = a * r[1:]**2
    integral = np.r_[0.5*(np.euler_gamma + math.log(outer) + exp1(outer)),
                     0.5*(np.log(outer/z) + exp1(outer) - exp1(z))]
    delta = integral * heat_w / (math.tau * length * p.conductivity_w_mk * norm)
    # Integrating r*log(R/r) analytically gives the area mean without a radial-grid error.
    mean_k = wall_k + heat_w/(2*math.tau*length*p.conductivity_w_mk*norm)*(1-norm/outer)
    return {"radius_mm": (r*1000).tolist(), "temperature_k": (wall_k+delta).tolist(), "mean_k":mean_k,
            "elongation_relative_to_rim_um": (length*p.expansion_per_k*delta*1e6).tolist(),
            "opd_relative_to_rim_um": (length*effective_thermo_optic(p)*delta*1e6).tolist(),
            "surface_k": wall_k, "axis_k": wall_k + float(delta[0])}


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
        if getattr(p, "intracavity_apertures", None) and getattr(p, "apply_aperture_loss_to_power", False):
            from .thermal_transverse_mode import aperture_diffraction_discrimination
            ap_info = aperture_diffraction_discrimination(p, dioptres)
            if ap_info is not None:
                ap_loss = ap_info["tem00_roundtrip_diffraction_loss"]
                eff_passive = min(0.9999, 1.0 - (1.0 - p.roundtrip_passive_loss) * (1.0 - ap_loss))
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
            row.update(mode_radii_mm={k: v[0] for k,v in axes.items()},
                       half_trace_by_axis={k: v[1] for k,v in axes.items()},
                       status="ok", converged=True, profile=thermal_profile(p, heat),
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
            if getattr(p, "intracavity_apertures", None):
                from .thermal_transverse_mode import aperture_diffraction_discrimination
                ap_sel = aperture_diffraction_discrimination(p, dioptres)
                if ap_sel is not None:
                    row["aperture_mode_selection"] = ap_sel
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
