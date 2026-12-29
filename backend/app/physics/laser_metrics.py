"""Laser characterization metrics from measured data.

Deterministic analysis of the lab's core measurement — output power vs pump
power — plus the classical multi-curve loss analyses:

- :func:`fit_power_curve`  — threshold pump power + slope efficiency from one
  measured (P_pump, P_out) series, with automatic linear-region detection.
- :func:`findlay_clay`     — round-trip passive loss L from thresholds measured
  with different output-coupler transmissions (P_th linear in T + L).
- :func:`caird`            — intrinsic slope efficiency and loss from slopes
  measured with different output couplings (1/eta linear in 1/T).

Pure numpy; all fits are ordinary least squares with explicit quality metrics.
Reference: Koechner, *Solid-State Laser Engineering*; Findlay & Clay,
Phys. Lett. 20, 277 (1966); Caird et al., IEEE JQE 24, 1077 (1988).
"""
from __future__ import annotations

import numpy as np


def _as_float(value) -> float | None:
    """Coerce a user/JSON-supplied value to float, or None if it is not numeric."""
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if np.isfinite(result) else None


def _as_pct(value) -> float | None:
    """Validate the input percentage without rounding its inter-level differences."""
    pct = _as_float(value)
    if pct is None or not (0.0 <= pct <= 100.0):
        return None
    return pct


def _linear_fit(x: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    """OLS y = a*x + b.  Returns (a, b, r_squared)."""
    # Center *before* taking means. A large common offset can otherwise
    # dominate the slope, and a constant signal can acquire spurious gain.
    dx, dy = x - x[0], y - y[0]
    mx, my = dx.mean(), dy.mean()
    dx -= mx
    dy -= my
    scale = np.max(np.abs(dx))
    if not scale:
        raise ValueError("线性拟合至少需要两个不同的横坐标。")
    u = dx / scale
    a = ((u @ dy) / (u @ u)) / scale
    b = (y[0] - a * x[0]) + (my - a * mx)
    ss_res = float(np.sum((dy - a * dx) ** 2))
    ss_tot = float(dy @ dy)
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else 0.0
    return float(a), float(b), r2


def fit_power_curve(pump: list[float], output: list[float]) -> dict:
    """Fit threshold and slope efficiency from a measured power curve.

    The series has a below-threshold region (output ~ 0) and an above-threshold
    linear region.  The split is chosen by a **piecewise (hockey-stick) fit**:
    for every candidate split the total squared error over ALL points is scored
    as ``sum(y^2)`` below the split (the sub-threshold model is y = 0) plus the
    linear-fit residual above it, and the split minimizing that total wins.

    Scoring every point for every candidate is what keeps the choice unbiased.
    Selecting on the upper segment's R^2 alone is not: a shorter segment always
    fits a line more easily, so that rule drifts to a 3-4 point tail and can
    report a confidently wrong threshold (R^2 = 1 on a spurious collinear tail).

    Returns an honest result: fit quality (``r_squared`` of the upper segment,
    ``model_r_squared`` of the whole piecewise model), the number of points
    used, and warnings for a short linear region, poor linearity, a negative
    threshold, or sub-threshold points that are not actually near zero.
    """
    p = np.asarray(pump, dtype=float)
    o = np.asarray(output, dtype=float)
    if p.size != o.size or p.size < 3:
        return {"status": "failed", "message": "需要至少 3 个 (泵浦, 输出) 数据点"}
    if p.ndim != 1 or o.ndim != 1 or not np.all(np.isfinite(p)) or not np.all(np.isfinite(o)):
        return {"status": "failed", "message": "功率数据必须为成对的一维有限数值，不能包含 NaN 或 Infinity。"}
    # Break ties deterministically for reproducible sums. All observations
    # retain equal weight, but a given pump power can only belong to one side
    # of the threshold, regardless of acquisition order.
    order = np.lexsort((o, p))
    p, o = p[order], o[order]
    _, starts = np.unique(p, return_index=True)
    if len(starts) < 3:
        return {"status": "failed", "message": "需要至少 3 个不同的泵浦功率，不能对相同横坐标拟合阈值。"}

    best = None  # (total_sse, a, b, r2, first fitted level)
    for level, split in enumerate(starts[:-2]):
        xs, ys = p[split:], o[split:]
        a, b, r2 = _linear_fit(xs, ys)
        if a <= 0:
            continue
        upper_sse = float(np.sum((ys - (a * xs + b)) ** 2))
        lower_sse = float(np.sum(o[:split] ** 2))  # below threshold the model is y = 0
        total_sse = upper_sse + lower_sse
        if best is None or total_sse < best[0]:
            best = (total_sse, a, b, r2, level)
    if best is None:
        return {"status": "failed", "message": "未找到正斜率的线性区(输出未随泵浦增长)"}

    total_sse, a, b, r2, level = best
    upper_levels = starts[level:]
    split = int(upper_levels[0])
    threshold = -b / a

    ss_tot = float(np.sum((o - np.mean(o)) ** 2))
    model_r2 = 1.0 - total_sse / ss_tot if ss_tot > 0 else 0.0

    warnings = []
    if len(upper_levels) < 4:
        warnings.append("线性区不同泵浦功率少于 4 个，阈值和斜率不确定度较大。")
    if r2 < 0.98:
        warnings.append(f"线性拟合 R²={r2:.3f} 偏低,检查数据或热效应翻卷")
    if model_r2 < 0.95:
        warnings.append(f"整体折线模型 R²={model_r2:.3f} 偏低,数据可能不是典型阈值曲线")
    if split > 0:
        below_max = float(np.max(np.abs(o[:split])))
        if below_max > 0.05 * float(np.max(o)):
            warnings.append("阈值以下的点并非接近零,阈值判定可疑")

    # Slope consistency: a real single-slope region has the same slope in its
    # lower and upper halves.  A mismatch means thermal roll-over or a kinked
    # curve, where a single line silently biases the extrapolated threshold.
    if len(upper_levels) >= 6:
        # Keep the entire middle level in both ranges, including repeats.
        mid = len(upper_levels) // 2
        left_end, right_start = upper_levels[mid + 1], upper_levels[mid]
        a_lo, _, _ = _linear_fit(p[split:left_end], o[split:left_end])
        a_hi, _, _ = _linear_fit(p[right_start:], o[right_start:])
        if a_lo > 0 and a_hi > 0:
            ratio = max(a_lo, a_hi) / min(a_lo, a_hi)
            if ratio > 1.15:
                warnings.append(
                    f"高低泵浦段斜率不一致({a_lo * 100:.1f}% vs {a_hi * 100:.1f}%),"
                    "曲线可能存在热翻卷或双斜率,单直线外推的阈值仅供参考"
                )
    if threshold < 0:
        warnings.append("拟合阈值为负 — 数据可能全部远高于阈值,阈值外推不可靠")

    return {
        "status": "completed",
        # These values feed plots and cross-series calculations in watts. Fixed
        # decimal rounding here can erase a valid micro-watt measurement.
        "threshold_pump": float(threshold),
        "slope_efficiency": float(a),
        "slope_efficiency_pct": float(a) * 100.0,
        "r_squared": r2,
        "model_r_squared": model_r2,
        "points_total": int(p.size),
        "points_in_fit": int(p.size - split),
        "fit_line": {"a": float(a), "b": float(b)},
        "max_output": float(o.max()),
        "at_max_pump": float(p.max()),
        "warnings": warnings,
    }


_TWO_LEVEL_WARNING = "仅 2 组不同透过率，重复测量可估计离散度，但即使 R²=1 也无法检验线性。建议增加另一种透过率。"


def _coupler_resolution(levels):
    # A conservative numerical floor, independent of measurement uncertainty.
    # With a span of only tens of ulps, even rounded exact data can give a
    # percent-scale error in the extrapolated loss and an excellent R².
    lo, hi = min(levels), max(levels)
    if hi - lo <= 64 * np.spacing(hi) or hi/100.0 - lo/100.0 <= 64 * np.spacing(hi/100.0):
        return {"applicable": False, "note": "透过率差异接近浮点分辨率，无法可靠辨识损耗。请增大透过率间隔。"}
    return None


def _loss_diagnostics(result, levels):
    # This is fractional passive power loss, not logarithmic attenuation.
    # As with negative loss, allow for reciprocal-fit uncertainty at the boundary.
    if result["round_trip_loss_pct"] >= 100 - 1e-10:
        result.update(applicable=False, note="被动往返损耗达到、超过或无法可靠区分于 100%，无法据此判断能维持振荡。请核对模型与标定，拟合值仅供诊断。")
    if len(levels) == 2:
        result["warning"] = _TWO_LEVEL_WARNING
    # Fewer than half of the floating-point significand bits resolve this span.
    if max(levels) - min(levels) <= np.sqrt(np.finfo(float).eps) * max(levels):
        result["warning"] = result.get("warning", "") + "透过率间隔极小，外推损耗对标定和舍入高度敏感，请扩大间隔后验证。"
    return result


def findlay_clay(series: list[dict]) -> dict | None:
    """Findlay-Clay round-trip loss from thresholds at different output couplings.

    Each entry: ``{"output_coupler_T_pct": T, "threshold_pump": P_th}``.
    Model: P_th = K * (T + L) with T, L as fractional round-trip quantities
    (small-loss approximation, -ln(R) ~ T).  Needs >= 2 distinct T values.
    Returns the loss estimate L (in %) or None when not applicable.
    """
    pts = []
    for s in series:
        t = _as_pct(s.get("output_coupler_T_pct"))
        pth = _as_float(s.get("threshold_pump"))
        if t is not None and pth is not None:
            pts.append((t, pth))
    levels = {t for t, _ in pts}
    if len(levels) < 2:
        return None
    if problem := _coupler_resolution(levels):
        return problem
    t = np.array([x for x, _ in pts])
    pth = np.array([y for _, y in pts])
    a, b, r2 = _linear_fit(t, pth)
    if a <= 0:
        return {"applicable": False, "note": "阈值未随 T 增大,Findlay-Clay 假设不成立"}
    loss_pct = b / a  # Center in the supplied percent units before any conversion.
    result = {
        "applicable": True,
        "round_trip_loss_pct": float(f"{loss_pct:.14g}"),
        "r_squared": r2,
        "n_points": len(pts),
        "assumptions": "小损耗近似 (-ln R ≈ T);各曲线除输出镜外腔况一致",
        "fit": {"x":[float(t.min()),float(t.max())],
                "y":[float(a*t.min()+b),float(a*t.max()+b)]},
    }
    if loss_pct < -1e-10:
        result.update(applicable=False, note="拟合得到负被动损耗，模型不适用；请核对单位、测量条件及输出镜透过率。保留拟合值供诊断，未钳制为零。")
    return _loss_diagnostics(result, levels)


def caird(series: list[dict]) -> dict | None:
    """Caird analysis: intrinsic slope and loss from slopes vs output coupling.

    Each entry: ``{"output_coupler_T_pct": T, "slope_efficiency": eta}``.
    Model: 1/eta = (1/eta0) * (1 + L/T).  Needs >= 2 distinct T values.
    """
    pts = []
    for s in series:
        t = _as_pct(s.get("output_coupler_T_pct"))
        eta = _as_float(s.get("slope_efficiency"))
        # T = 0 (no output coupling) would divide by zero in the 1/T model.
        if t is not None and t > 0.0 and eta is not None and eta > 0.0:
            pts.append((t, eta))
    levels = {t for t, _ in pts}
    if len(levels) < 2:
        return None
    if problem := _coupler_resolution(levels):
        return problem
    t, eta = np.asarray(pts).T
    t0, eta0 = t.min(), eta.min()
    if t0 < np.finfo(float).tiny * 100 or eta0 < np.finfo(float).tiny:
        return {"applicable": False, "note": "透过率或斜率效率接近浮点下限，无法可靠拟合倒数。"}
    inv_t, inv_eta = 100.0 / t, 1.0 / eta
    # Affine rescaling preserves the reciprocal OLS objective. Subtract
    # before division to retain close observations: x = t0/t - 1,
    # y = eta0/eta - 1. Recover coefficients in physical fraction units.
    slope, intercept, r2 = _linear_fit((t0 - t) / t, (eta0 - eta) / eta)
    b0 = (1.0 + intercept - slope) / eta0
    b1 = slope * (t0 / 100.0) / eta0
    if b0 <= 0:
        return {"applicable": False, "note": "拟合截距非正,Caird 模型不适用于该数据"}
    result = {
        "applicable": True,
        "intrinsic_slope_pct": 100.0 / float(b0),
        "round_trip_loss_pct": float(f"{b1 / b0 * 100.0:.14g}"),
        "r_squared": r2,
        "n_points": len(pts),
        "assumptions": "1/η = (1/η0)(1 + L/T);各曲线泵浦/模式匹配一致",
        "reciprocal":{"x":inv_t.tolist(),"y":inv_eta.tolist()},
        "fit":{"x":[float(inv_t.min()),float(inv_t.max())],
               "y":[float(b0+b1*inv_t.min()),float(b0+b1*inv_t.max())]},
    }
    if b1 / b0 < -1e-12 or 1.0 / b0 > 1.0 + 1e-12:
        result.update(applicable=False, note="拟合得到负被动损耗或超过100%的本征斜率效率，模型不适用；请核对单位和测量条件。保留原拟合值供诊断。")
    return _loss_diagnostics(result, levels)
