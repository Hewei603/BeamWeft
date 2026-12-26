"""Depleted, collinear CW/quasi-CW three-wave mixing and seeded Raman transport.

Powers are in W, z in mm, area in mm². Electric power amplitudes satisfy
|a|²=P. d_eff uses SI d=chi^(2)/2 and includes polarization projection and,
when applicable, the grating Fourier coefficient. For SHG,
g²=2*omega1²*d²/(epsilon0*c³*n1²*n2*A). For distinct-mode SFG,
g3²=2*omega3²*d²/(epsilon0*c³*n1*n2*n3*A), g1,2=g3*omega1,2/omega3.
This distinction includes the degenerate-wave combinatorial factor.

Raman: dPs/dz=(gR/A)*Pp*Ps-alpha_s*Ps,
dPp/dz=-(nu_p/nu_s)*(gR/A)*Pp*Ps-alpha_p*Pp.
The frequency difference goes to phonons; optical absorption is kept separate.

Sources: MIT 6.453 lecture 20, classical coupled-mode/Manley-Rowe equations;
R. Paschotta, RP Photonics, Raman Gain (coupled pump/Stokes equations).
No material constants, spontaneous seed, focusing or thermal feedback are inferred.
"""
import math

import numpy as np
from scipy.integrate import solve_ivp

from .constants import C_LIGHT, EPSILON_0
from .crystal_orientation import crystal_temperature_evidence


def wavelengths(p):
    if p.process == "dfg":
        if p.signal_nm <= p.pump_nm:
            raise ValueError("差频信号波长须长于泵浦波长。")
        return [p.pump_nm, p.signal_nm, p.signal_nm * p.pump_nm / (p.signal_nm - p.pump_nm)]
    if p.process == "shg":
        return [p.fundamental_nm, p.fundamental_nm / 2]
    if p.process == "sfg":
        return [p.first_nm, p.second_nm, 1 / (1 / p.first_nm + 1 / p.second_nm)]
    return [p.pump_nm, 1e7 / (1e7 / p.pump_nm - p.raman_shift_cm1)]


def coefficients(p):
    """Convert explicit parameter values to mm-based equations; never select a crystal default."""
    wl = wavelengths(p)
    area = p.effective_area_mm2 * 1e-6
    if p.process == "raman":
        return {"coupling": p.gain_m_per_w / area / 1000, "ratio": wl[1] / wl[0],
                "mismatch": 0., "loss": [p.pump_loss_per_mm, p.stokes_loss_per_mm]}
    d = p.d_eff_pm_per_v * 1e-12
    omega = math.tau * C_LIGHT / (wl[2 if p.process == "sfg" else 0] * 1e-9)
    if p.process == "dfg":
        ns = [p.n_pump, p.n_signal, p.n_idler]
    elif p.process == "shg":
        ns = [p.n_fundamental, p.n_fundamental, p.n_harmonic]
    else:
        ns = [p.n_first, p.n_second, p.n_sum]
    g = d * omega * math.sqrt(2 / (EPSILON_0 * C_LIGHT**3 * math.prod(ns) * area)) / 1000
    if p.process == "shg":
        dk = math.tau * 1e6 * (p.n_harmonic / wl[1] - 2 * p.n_fundamental / wl[0])
        losses = [p.fundamental_loss_per_mm, p.harmonic_loss_per_mm]
    elif p.process == "dfg":
        dk = math.tau * 1e6 * (ns[0] / wl[0] - ns[1] / wl[1] - ns[2] / wl[2])
        losses = [p.pump_loss_per_mm, p.signal_loss_per_mm, p.idler_loss_per_mm]
    else:
        dk = math.tau * 1e6 * (p.n_sum / wl[2] - p.n_first / wl[0] - p.n_second / wl[1])
        losses = [p.first_loss_per_mm, p.second_loss_per_mm, p.sum_loss_per_mm]
    dk -= p.qpm_wavevector_per_mm
    return {"coupling": g, "mismatch": dk, "loss": losses}


def propagate(p, powers_w, phases_rad=None, *, axial_samples=101):
    """Propagate one or many independent time slices; shape=(number of waves, samples).

    Each time slice is scaled by its own input power. A second solve tightens
    tolerances and halves the maximum axial step. Both conservation and maximum
    per-slice refinement errors must pass before a result is called converged.
    """
    powers = np.asarray(powers_w, dtype=float)
    wl = wavelengths(p)
    nw = len(wl)
    if powers.ndim == 1:
        powers = powers[:, None]
    if powers.ndim != 2 or powers.shape[0] != nw or not np.isfinite(powers).all() or (powers < 0).any():
        raise ValueError("各频率功率须为有限非负值，且通道数须与所选过程一致。")
    phases = np.zeros_like(powers) if phases_rad is None else np.asarray(phases_rad, dtype=float)
    if phases.shape != powers.shape or not np.isfinite(phases).all():
        raise ValueError("相位数组必须与功率数组同形，且所有相位为有限弧度数。")
    nt = powers.shape[1]
    scale = powers.sum(axis=0)
    safe_scale = np.where(scale > 0, scale, 1.)
    # One absorption accumulator per frequency distinguishes converted photons from a surviving seed.
    state_count = 2 * nw + 1
    y0 = np.zeros((state_count, nt), dtype=complex)
    y0[:nw] = np.sqrt(powers / safe_scale) * np.exp(1j * np.remainder(phases, math.tau))
    c = coefficients(p)
    loss = np.asarray(c["loss"])[:, None]
    length = p.length_mm
    max_strength = (abs(c["coupling"]) * (scale.max() if p.process == "raman" else math.sqrt(scale.max())))
    if not math.isfinite(max_strength) or max_strength * length > 1e4 or abs(c["mismatch"]) * length > 1e5 or loss.max() * length > 1e4:
        raise ValueError("非线性强度、吸收或相位失配超出本次有界积分范围；请核对单位或缩短所计算段。")
    grid = np.linspace(0, length, axial_samples)
    nonlinear = c["coupling"] * (safe_scale if p.process == "raman" else np.sqrt(safe_scale))
    calls = 0

    def rhs(z, flat):
        nonlocal calls
        calls += 1
        if calls > 200000:
            raise ValueError("非线性传播超过 200000 次方程求值，尚未收敛；请核对强度、失配和长度。")
        y = flat.reshape(state_count, nt)
        a = y[:nw]
        intensity = abs(a)**2
        out = np.zeros_like(y)
        out[:nw] = -loss * a / 2
        out[nw:2*nw] = loss * intensity
        if p.process == "raman":
            transfer = nonlinear * intensity[0] * intensity[1]
            out[0] -= .5 * c["ratio"] * nonlinear * intensity[1] * a[0]
            out[1] += .5 * nonlinear * intensity[0] * a[1]
            out[2*nw] = (c["ratio"] - 1) * transfer
        else:
            phase = np.exp(1j * c["mismatch"] * z)
            if p.process == "shg":
                out[0] -= 1j * nonlinear * a[0].conjugate() * a[1] / phase
                out[1] -= 1j * nonlinear * a[0]**2 * phase
            else:
                i, j, k = (1, 2, 0) if p.process == "dfg" else (0, 1, 2)
                out[i] -= 1j * nonlinear * (wl[k] / wl[i]) * a[j].conjugate() * a[k] / phase
                out[j] -= 1j * nonlinear * (wl[k] / wl[j]) * a[i].conjugate() * a[k] / phase
                out[k] -= 1j * nonlinear * a[i] * a[j] * phase
        return out.ravel()

    runs = []
    # Resolve the mismatch oscillation even when generated fields are initially zero.
    base_step = min(length / 32, .5 / max(abs(c["mismatch"]), 1e-300))
    for factor in (1., .1):
        before = calls
        solution = solve_ivp(rhs, (0, length), y0.ravel(), method="DOP853", rtol=p.relative_tolerance * factor,
                             atol=p.relative_tolerance * factor * .01, max_step=base_step if factor == 1 else base_step / 2,
                             t_eval=grid)
        if not solution.success or not np.isfinite(solution.y).all():
            raise ValueError("非线性传播积分未成功或出现非有限值，不能发布转换效率。")
        y = solution.y.reshape(state_count, nt, len(grid))
        energy = (abs(y[:nw])**2).sum(axis=0) + y[nw:].real.sum(axis=0)
        residual = float(np.max(abs(energy - (scale > 0)[:, None])))
        runs.append((y, {"rtol": p.relative_tolerance * factor, "atol": p.relative_tolerance * factor * .01,
                         "max_step_mm": base_step if factor == 1 else base_step / 2,
                         "function_evaluations": calls - before, "max_relative_energy_residual": residual}))
    coarse, fine = runs[0][0], runs[1][0]
    amplitude_difference = float(np.max(abs(coarse[:nw] - fine[:nw])))
    difference = max(float(np.max(abs(abs(coarse[:nw])**2 - abs(fine[:nw])**2))),
                     float(np.max(abs(coarse[nw:].real - fine[nw:].real))), amplitude_difference)
    limit = max(1e-8, 50 * p.relative_tolerance)
    if difference > limit or runs[-1][1]["max_relative_energy_residual"] > limit:
        raise ValueError(f"非线性传播未达到收敛/守恒阈值 {limit:g}；不得采用该效率结果。")
    out_power = abs(fine[:nw])**2 * safe_scale[None, :, None]
    absorbed_by_channel = fine[nw:2*nw].real * safe_scale[None, :, None]
    absorbed = absorbed_by_channel.sum(axis=0)
    heat = fine[2*nw].real * safe_scale[:, None]
    return {"z_mm": grid, "powers_w": out_power, "phases_rad": np.angle(fine[:nw]),
            "absorbed_w": absorbed, "absorbed_by_channel_w":absorbed_by_channel,
            "phonon_heat_w": heat, "wavelengths_nm": wl,
            "convergence": {"converged": True, "runs": [r[1] for r in runs], "acceptance_relative": limit,
                            "max_relative_refinement_change": difference,
                            "max_scaled_complex_amplitude_change": amplitude_difference,
                            "max_relative_energy_residual": runs[-1][1]["max_relative_energy_residual"],
                            "function_evaluations": calls}, "coefficients": c}


def single_pass(p):
    if p.process == "shg":
        powers, names = [p.fundamental_w, p.harmonic_seed_w], ["fundamental", "harmonic"]
        phases = [p.fundamental_phase_rad, p.harmonic_phase_rad]
    elif p.process == "sfg":
        powers, names = [p.first_w, p.second_w, p.sum_seed_w], ["first", "second", "sum"]
        phases = [p.first_phase_rad, p.second_phase_rad, p.sum_phase_rad]
    elif p.process == "dfg":
        powers, names = [p.pump_w, p.signal_w, p.idler_seed_w], ["pump", "signal", "idler"]
        phases = [p.pump_phase_rad, p.signal_phase_rad, p.idler_phase_rad]
    else:
        powers, names = [p.pump_w, p.stokes_seed_w], ["pump", "stokes"]
        phases = [0., 0.]
    solved = propagate(p, powers, np.asarray(phases)[:, None], axial_samples=p.samples)
    final = solved["powers_w"][:, 0, -1]
    absorbed, heat = float(solved["absorbed_w"][0, -1]), float(solved["phonon_heat_w"][0, -1])
    total = sum(powers)
    net_generated = float(final[-1] + solved["absorbed_by_channel_w"][-1, 0, -1] - powers[-1])
    convertible = sum(powers[:-1])
    temperature = crystal_temperature_evidence(p.temperature_c)
    result = {"status": "partial" if temperature["warnings"] else "completed",
              "temperature_evidence":temperature, "warnings":temperature["warnings"],
              "process": p.process, "input_power_w": total,
              "output_power_w": float(final.sum()), "converted_power_w": float(final[-1]),
              "conversion_efficiency": float(final[-1] / total) if total else None,
              "output_fraction_including_seed": float(final[-1] / total) if total else None,
              "net_generated_power_w": net_generated,
              "net_conversion_efficiency": net_generated / convertible if convertible else None,
              "target_absorbed_power_w": float(solved["absorbed_by_channel_w"][-1, 0, -1]),
              "absorbed_power_w": absorbed, "phonon_heat_w": heat, "total_heat_w": absorbed + heat,
              "energy_residual_w": float(total - final.sum() - absorbed - heat),
              "convergence": solved["convergence"], "coefficients": solved["coefficients"],
              "wavelengths_nm": solved["wavelengths_nm"],
              "profile": {"z_mm": solved["z_mm"].tolist(), "absorbed_w": solved["absorbed_w"][0].tolist(),
                          "phonon_heat_w": solved["phonon_heat_w"][0].tolist()},
              "summary": f"单程 {p.process.upper()}：目标频率出射 {final[-1]:.6g} W；能量收支与步长/容差复算通过。",
              "assumptions": [p.parameter_basis, p.polarization_basis,
                  "共线、窄带、均匀有效横截面，传播期间参数固定在输入工况。",
                  "功率为晶体内端面功率；未加入界面反射、聚焦走离、热反馈、损伤或腔增强。",
                  "末端输出份额=目标频率末端功率/全部频率总入射功率，包含种子；conversion_efficiency为该兼容字段。",
                  "净生成=目标频率出射+该频率吸收−该频率入射种子；净转换效率以低频输入(SHG/SFG)或Raman泵浦为分母，可因反转换为负。分母为0时效率未定义。"]}
    for i, name in enumerate(names):
        result[f"{name}_output_w"] = float(final[i])
        result[f"{name}_wavelength_nm"] = solved["wavelengths_nm"][i]
        result["profile"][f"{name}_w"] = solved["powers_w"][i, 0].tolist()
    result["converted_wavelength_nm"] = solved["wavelengths_nm"][-1]
    if p.process == "dfg":
        result["signal_gain"] = float(final[1] / powers[1]) if powers[1] else None
        result["pump_depletion_w"] = float(powers[0] - final[0])
        delta = (final + solved["absorbed_by_channel_w"][:, 0, -1] - powers) * solved["wavelengths_nm"]
        result["manley_rowe_relative_residual"] = float(max(abs(delta[0] + delta[1]), abs(delta[0] + delta[2])) / max(p.pump_nm * total, 1e-300))
        mismatch = np.linspace(-2 * math.tau, 2 * math.tau, 121) / p.length_mm
        result["small_signal_acceptance"] = {"mismatch_per_mm": mismatch.tolist(),
            "normalized_efficiency": np.square(np.sinc(mismatch * p.length_mm / math.tau)).tolist()}
    if p.process == "raman":
        result["assumptions"].append("仅单阶受激Stokes；无自发散射、噪声种子、反Stokes、级联高阶或瞬态声子动力学。零种子不产生Stokes。")
    return result
