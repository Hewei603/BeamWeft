"""Axisymmetric side-cooled rod. SI internally; ABCD propagation uses mm.

The circulating Gaussian samples the wavefront over its full cross section.
The heat amplitude follows the rate-equation energy balance at that mode size.
"""
import math

import numpy as np
from scipy.integrate import quad
from scipy.special import exp1

from . import beam
from .design import _round_trip_with_lens, thermal_lens_margin
from .toolkit import _FLAT_ROC_MM


def rod_mode(p, dioptres):
    crystal = {"position_mm": p.crystal_start_mm, "thickness_mm": p.gain_length_mm, "n": p.crystal_index}
    # The ABCD lens acts on slope inside the rod; its in-medium focal length is n*f_air.
    focal = 1000 * p.crystal_index / dioptres if dioptres else None
    matrix = _round_trip_with_lens(p.cavity_length_mm, p.input_radius_mm or _FLAT_ROC_MM, p.output_radius_mm, crystal, focal)
    half_trace = float(np.trace(matrix) / 2)
    q = beam.cavity_mode_q(matrix)
    if q is None or abs(half_trace) >= 1 - 1e-12:
        return None, half_trace
    # Planar entrance face preserves radius. Evaluate just before the thermal screen.
    q_center = (q + p.crystal_start_mm) * p.crystal_index + p.gain_length_mm / 2
    return beam.w_from_q(q_center, p.signal_nm, p.crystal_index), half_trace


def effective_thermo_optic(p):
    return p.dn_dt_per_k + (p.crystal_index - 1) * p.expansion_per_k + p.stress_optic_per_k


def thermal_power(p, heat_w, mode_mm):
    """Least-squares wavefront slope over a Gaussian mode far inside the rod."""
    norm = -math.expm1(-2 * (p.rod_radius_mm / p.pump_radius_mm) ** 2)
    area = (p.pump_radius_mm**2 + mode_mm**2) * 1e-6
    return effective_thermo_optic(p) * heat_w / (math.pi * p.conductivity_w_mk * norm * area)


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
    return {"radius_mm": (r*1000).tolist(), "temperature_k": (wall_k+delta).tolist(),
            "elongation_relative_to_rim_um": (length*p.expansion_per_k*delta*1e6).tolist(),
            "opd_relative_to_rim_um": (length*effective_thermo_optic(p)*delta*1e6).tolist(),
            "surface_k": wall_k, "axis_k": wall_k + float(delta[0])}


def solve_operating_point(p, pump, dynamics):
    # Feed the extracted optical power back into the deposited heat. Keep all
    # uncoupled upper-state excitation in the fluorescence/nonradiative budget.
    absorbed = pump * p.absorption_fraction
    excited = absorbed * p.pump_yield * p.pump_nm / p.signal_nm
    dioptres = 0.0
    log = []
    previous = None
    sign = 1 if effective_thermo_optic(p) >= 0 else -1
    crystal = {"position_mm":p.crystal_start_mm, "thickness_mm":p.gain_length_mm, "n":p.crystal_index}
    margin = thermal_lens_margin(p.cavity_length_mm, p.input_radius_mm or _FLAT_ROC_MM,
                                 p.output_radius_mm, crystal, ceiling_dioptre=1e9,direction=sign)
    bound = p.crystal_index*margin["thermal_lens_tolerance_dioptre"]
    bracket = None
    refined = p.operation == "cw"
    for index in range(1, p.max_iterations + 1):
        radius, half_trace = rod_mode(p, dioptres)
        row = {"pump_w": pump, "iterations": index, "stability_half_trace": half_trace,
               "stability_equivalent_g_product": (1+half_trace)/2, "iteration_log": log}
        if index > 1 and (radius is None or radius*2.5 > p.rod_radius_mm):
            # A trial iterate outside the domain does not prove there is no fixed
            # point inside. Backtrack and preserve the cold-connected branch.
            bracket = dioptres
            dioptres = .5*(dioptres + previous[0])
            continue
        if radius is None or radius * 2.5 > p.rod_radius_mm:
            return {**row, "status": "unstable" if radius is None else "mode_clipped",
                    "message": "冷态连续跟踪分支失稳或模式超出本模型可忽略截断的孔径。"}
        # Integrate the normalized Gaussian pump over the equivalent uniform
        # active cylinder of radius w. Its area and intercepted power vary together.
        norm = -math.expm1(-2*(p.rod_radius_mm / p.pump_radius_mm)**2)
        mode_fraction = -math.expm1(-2*(radius / p.pump_radius_mm)**2) / norm
        rates = dynamics(p, pump, math.pi * radius**2, mode_fraction, refined)
        if not rates["converged"]:
            return {**row, "status": "rate_not_converged", "rate_status": rates.get("status"),
                    "rate_log": rates.get("convergence_log", [])}
        stimulated = rates["stimulated_w"]
        if stimulated < -1e-8 or stimulated > excited + max(1e-8, 1e-4*excited):
            raise ValueError("受激辐射超出吸收泵浦可提供的激发能量，请核对周期能量账本。")
        heat = absorbed - excited + (1 - p.fluorescence_escape_fraction) * max(0., excited - stimulated)
        target = thermal_power(p, heat, radius)
        mismatch = target - dioptres
        residual = abs(mismatch) / max(1., abs(target))
        log.append({"iteration": index, "power_dioptres": dioptres, "mode_radius_mm": radius,
                    "output_w": rates["output_w"], "heat_w": heat, "target_dioptres": target,
                    "relative_residual": residual, "rate_periods": rates.get("periods"),"final_rate_precision":refined,
                    "rate_method":rates.get("rate_method", "analytic_cw" if p.operation == "cw" else "finite_switch_periodic"),
                    "stage":"final_physics_correction" if refined else "thermal_root_prediction"})
        row.update(residual=residual, heat_w=heat, mode_radius_mm=radius, output_w=rates["output_w"],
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
            row.update(status="ok", converged=True, profile=thermal_profile(p, heat),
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
    return {**row, "status": "thermal_not_converged", "converged": False}
