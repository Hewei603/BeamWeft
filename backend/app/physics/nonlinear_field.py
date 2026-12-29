"""Transverse paraxial split-step propagation of local nonlinear envelopes.

The input and output envelopes are sampled on the same co-registered
cell-centred grid. |A|² is in W/mm². Frequencies and power-normalized coupling
follow the existing plane-wave equations (Armstrong et al.,
https://doi.org/10.1103/PhysRev.127.1918). Removing their effective area yields
the local intensity interaction. The linear step adds Fresnel diffraction,
power absorption and optional, explicitly specified transverse walk-off.

Each solve is one CW operating point or one quasi-CW time slice. Interfaces,
longitudinal dispersion, group delay, thermal feedback and spontaneous Raman
are not included. Refined axial steps and transverse sampling diagnostics
gate publication. These checks do not establish transverse-grid convergence.
"""

from collections.abc import Mapping
import math
from types import SimpleNamespace

import numpy as np
from scipy.fft import fft2, fftfreq, ifft2

from .crystal_orientation import crystal_temperature_evidence
from .nonlinear_power import coefficients, wavelengths
from .scalar_field import edge_fraction


class NonlinearFieldSamplingError(ValueError):
    """The transverse grid failed its boundary or spatial bandwidth check."""

    code = "nonlinear_field_sampling"


def _crystal(model, refractive_indices):
    if isinstance(model, Mapping):
        model = SimpleNamespace(**model)
    process = getattr(model, "process", None)
    if process not in {"shg", "sfg", "dfg", "raman"}:
        raise ValueError("未知的非线性过程。")
    try:
        # A spatial snapshot can read a partial scalar run. Never publish a
        # receiver field from coefficients marked for extrapolation only.
        if hasattr(model, "temperature_c"):
            temperature = crystal_temperature_evidence(model.temperature_c)
            if temperature["warnings"]:
                raise ValueError(" ".join(temperature["warnings"]))
        wl = np.asarray(wavelengths(model), dtype=float)
        length = float(model.length_mm)
        area = float(model.effective_area_mm2)
        if not math.isfinite(length) or not 0 < length <= 1e6 or not math.isfinite(area) or area <= 0:
            raise ValueError("晶体长度和参考有效面积须是有限正数。")
        if not np.isfinite(wl).all() or (wl <= 0).any():
            raise ValueError("参与波长和非线性生成波长必须是有限正数。")
        raw = coefficients(model)
        if process == "shg":
            model_n = [model.n_fundamental, model.n_harmonic]
        elif process == "sfg":
            model_n = [model.n_first, model.n_second, model.n_sum]
        elif process == "dfg":
            model_n = [model.n_pump, model.n_signal, model.n_idler]
        else:
            model_n = None
    except (AttributeError, TypeError, ArithmeticError) as exc:
        raise ValueError("晶体参数不完整，请提供已验证的非线性材料系数。") from exc

    if model_n is None and refractive_indices is None:
        raise ValueError("拉曼横向衍射需要给出泵浦和 Stokes 各自的折射率。")
    n = np.asarray(model_n if refractive_indices is None else refractive_indices, dtype=float)
    if n.shape != wl.shape or not np.isfinite(n).all() or (n <= 0).any():
        raise ValueError("每个参与波均须有有限、正的有效折射率。")
    if model_n is not None and not np.allclose(n, model_n, rtol=1e-12, atol=0):
        raise ValueError("横向折射率与用于计算相位失配的晶体色散不一致。")
    coupling = raw["coupling"] * (area if process == "raman" else math.sqrt(area))
    loss = np.asarray(raw["loss"], dtype=float)
    mismatch = raw["mismatch"]
    if not math.isfinite(coupling) or not math.isfinite(mismatch) or not np.isfinite(loss).all() or (loss < 0).any():
        raise ValueError("非线性系数、失配和损耗必须有限，损耗须非负。")
    if process == "raman" and coupling < 0:
        raise ValueError("受激拉曼增益须非负。")
    return process, wl, length, n, coupling, mismatch, loss


def _initial_fields(fields, count):
    if len(fields) != count or any(field is None for field in fields[:-1]):
        raise ValueError("按晶体端口顺序提供全部输入场，只有最后的种子场可省略。")
    origin = np.asarray(fields[0], dtype=np.complex128)
    shape = origin.shape
    if origin.ndim != 2 or shape[0] != shape[1] or not 16 <= shape[0] <= 512:
        raise ValueError("横向传播使用每边 16 到 512 点的方形复数网格。")
    prepared = [np.zeros_like(origin) if row is None else np.asarray(row, dtype=np.complex128) for row in fields]
    if any(row.shape != shape or not np.isfinite(row).all() for row in prepared):
        raise ValueError("各输入场的网格尺寸须相同，场值须有限。")
    return np.stack(prepared)


def propagate_field(model, fields, dx_mm, *, walkoff_xy_mrad=None, refractive_indices=None, profile_samples=0):
    """Propagate complex SHG/SFG or externally seeded steady Raman envelopes.

    The selected port order is [fundamental, harmonic seed] for SHG,
    [first, second, sum seed] for SFG (including two-polarization Type-II SHG),
    or [pump, Stokes seed] for Raman. Pass None for a zero output seed.
    The optional profile retains up to the requested number of accepted
    fine-grid axial sample planes (including both faces), without storing grids.
    """
    process, wl, length, n, coupling, mismatch, loss = _crystal(model, refractive_indices)
    initial = _initial_fields(fields, len(wl))
    if not math.isfinite(dx_mm) or dx_mm <= 0:
        raise ValueError("横向采样间距须是有限正毫米数。")
    if type(profile_samples) is not int or (profile_samples != 0 and not 2 <= profile_samples <= 65):
        raise ValueError("晶体场剖面可关闭，或请求 2 到 65 个轴向采样面。")
    walk = np.zeros((len(wl), 2)) if walkoff_xy_mrad is None else np.asarray(walkoff_xy_mrad, dtype=float)
    if walk.shape != (len(wl), 2) or not np.isfinite(walk).all() or (np.linalg.norm(walk, axis=1) > 150).any():
        raise ValueError("逐波走离须为有限 x/y 毫弧度分量，并在近轴范围内。")

    cell_area = dx_mm**2

    def powers(values):
        return np.sum(np.abs(values)**2, axis=(-2, -1)) * cell_area

    initial_w = powers(initial)
    total = float(initial_w.sum())
    if not math.isfinite(total):
        raise ValueError("横向场归一化超出数值范围。")
    scale = max(total, 1e-300)
    peak_amplitude = float(np.abs(initial).max())
    strength = abs(coupling) * (peak_amplitude**2 if process == "raman" else peak_amplitude)
    bounds = max(strength / .15, abs(mismatch) / .35, float(loss.max()) / .25) * length
    if not math.isfinite(bounds) or bounds > 1024:
        raise ValueError("非线性强度、相位失配或吸收超出本次横向有界积分范围。")
    steps = max(12, math.ceil(bounds))

    freq = fftfreq(initial.shape[-1], dx_mm)
    fx, fy = freq[None, :], freq[:, None]
    freq2 = fx**2 + fy**2
    angles = wl[:, None, None] * 1e-6 / n[:, None, None] * np.sqrt(freq2)
    high_band = (np.maximum(np.abs(fx), np.abs(fy)) > .8 / (2 * dx_mm)) | (angles > .15)
    ratio = wl[1] / wl[0]

    def sample(values, z_mm):
        coords = (np.arange(values.shape[-1]) + .5 - values.shape[-1] / 2) * dx_mm
        channels = []
        for channel in values:
            intensity = np.abs(channel)**2
            total = float(intensity.sum())
            centers = radii = None
            if total > 0:
                centers, radii = {}, {}
                for axis, marginal in (("tangential", intensity.sum(axis=0)), ("sagittal", intensity.sum(axis=1))):
                    center = float(np.dot(marginal, coords) / total)
                    centers[axis] = center
                    radii[axis] = 2 * math.sqrt(float(np.dot(marginal, (coords-center)**2) / total))
            channels.append({"power_w": total*cell_area, "radii_mm": radii, "centers_mm": centers,
                             "width_basis": "second_moment"})
        return {"z_mm": z_mm, "channels": channels}

    def nonlinear_rhs(a, z):
        if process == "raman":
            p, s = a
            return np.stack((-.5 * ratio * coupling * np.abs(s)**2 * p,
                             .5 * coupling * np.abs(p)**2 * s))
        phase = np.exp(1j * mismatch * z)
        if process == "shg":
            x, harmonic = a
            return -1j * coupling * np.stack((x.conj() * harmonic * phase.conjugate(), x*x*phase))
        i, j, k = (1, 2, 0) if process == "dfg" else (0, 1, 2)
        rhs = np.empty_like(a)
        rhs[i] = wl[k] / wl[i] * a[j].conj() * a[k] * phase.conjugate()
        rhs[j] = wl[k] / wl[j] * a[i].conj() * a[k] * phase.conjugate()
        rhs[k] = a[i] * a[j] * phase
        return -1j * coupling * rhs

    def solve(count, requested_samples=0):
        step = length / count
        half = step / 2
        # Positive walk-off means translation towards increasing Cartesian x/y.
        transfer = np.exp(-1j * np.pi * wl[:, None, None] * 1e-6 * half / n[:, None, None] * freq2
                          -2j * np.pi * half * 1e-3 * (walk[:, 0, None, None]*fx + walk[:, 1, None, None]*fy))
        attenuation = np.exp(-loss * step / 4)
        absorbed = np.zeros(len(wl))
        heat = edge_peak = spectrum_peak = 0.0
        energy_floor = scale * 1e-9
        sample_indices = set(np.rint(np.linspace(0, count, requested_samples)).astype(int))
        profile = []

        def edge_check(a):
            nonlocal edge_peak
            for field in a:
                density = np.abs(field)**2
                if float(density.sum()) * cell_area > energy_floor:
                    edge_peak = max(edge_peak, edge_fraction(density))

        def linear(a):
            nonlocal spectrum_peak
            spectral = fft2(a, axes=(-2, -1))
            for channel, valid in zip(spectral, high_band):
                density = np.abs(channel)**2
                amount = float(density.sum())
                if amount * (cell_area / density.size) > energy_floor:
                    spectrum_peak = max(spectrum_peak, float(density[valid].sum()) / amount)
            if np.any(loss):
                absorbed[:] += powers(a) * -np.expm1(-loss * step / 2)
            result = ifft2(spectral * transfer, axes=(-2, -1)) * attenuation[:, None, None]
            edge_check(result)
            return result

        a = initial.copy()
        edge_check(a)
        if 0 in sample_indices:
            profile.append(sample(a, 0.))
        for index in range(count):
            a = linear(a)
            near_z = step * index
            before_stokes = powers(a)[1] if process == "raman" else 0
            k1 = nonlinear_rhs(a, near_z)
            k2 = nonlinear_rhs(a + half*k1, near_z + half)
            k3 = nonlinear_rhs(a + half*k2, near_z + half)
            k4 = nonlinear_rhs(a + step*k3, near_z + step)
            a += (step / 6) * (k1 + 2*k2 + 2*k3 + k4)
            if not np.isfinite(a).all():
                raise ValueError("非线性横向积分出现非有限场值，不能发布该结果。")
            if process == "raman":
                heat += (ratio - 1) * (powers(a)[1] - before_stokes)
            a = linear(a)
            if index + 1 in sample_indices:
                profile.append(sample(a, length * ((index + 1) / count)))
        return a, absorbed, heat, edge_peak, spectrum_peak, profile

    coarse = solve(steps)
    fine = solve(2 * steps, profile_samples)
    result, absorbed, heat, edge_peak, spectrum_peak, profile = fine
    final_w = powers(result)
    difference = np.sqrt(powers(result - coarse[0]))
    denominator = np.maximum(np.sqrt(final_w), math.sqrt(scale) * 1e-6)
    refinement = float(np.max(difference / denominator))
    residual = float(total - final_w.sum() - absorbed.sum() - heat)
    energy_error = abs(residual) / scale
    if process in ("sfg", "dfg"):
        i, j, k = (1, 2, 0) if process == "dfg" else (0, 1, 2)
        flux_change = (final_w + absorbed - initial_w) * wl / wl[k]
        photon_error = float(max(abs(flux_change[i]+flux_change[k]), abs(flux_change[j]+flux_change[k]))) / scale
    elif process == "raman":
        change = final_w + absorbed - initial_w
        photon_error = float(abs(change[0] + ratio*change[1])) / scale
    else:
        # Degenerate two-wave SHG optical power balance is its Manley–Rowe invariant.
        photon_error = energy_error

    if edge_peak > .003 or spectrum_peak > .005:
        raise NonlinearFieldSamplingError("横向场抵达网格边缘或高频超出采样/近轴范围，请扩大视场并提高采样后复算。")
    if max(refinement, energy_error, photon_error) > .002:
        raise ValueError("横向非线性积分的轴向复算、能量收支或光子通量未通过，不能发布该场。")
    return {
        "fields": result, "wavelengths_nm": wl.tolist(), "refractive_indices": n.tolist(),
        "input_powers_w": initial_w.tolist(), "powers_w": final_w.tolist(),
        "absorbed_by_channel_w": absorbed.tolist(), "absorbed_w": float(absorbed.sum()),
        "phonon_heat_w": float(heat), "energy_residual_w": residual,
        "phase_mismatch_per_mm": float(mismatch), "walkoff_xy_mrad": walk.tolist(), "profile": profile,
        "convergence": {
            "converged": True, "coarse_steps": steps, "fine_steps": 2*steps,
            "max_relative_field_refinement_change": refinement,
            "relative_energy_residual": energy_error, "relative_manley_rowe_residual": photon_error,
            "max_boundary_power_fraction": edge_peak, "max_high_band_power_fraction": spectrum_peak,
            "transverse_grid_refinement_verified": False,
        },
    }
