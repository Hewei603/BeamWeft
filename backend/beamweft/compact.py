"""Compact payload formatting and relevance-ranked multi-word search for BeamWeft MCP."""
from __future__ import annotations

import math
import re
from typing import Any

# Keys that frequently hold 50-2000+ numerical samples and inflate MCP responses to 40-100 KB.
LARGE_ARRAY_KEYS = frozenset({
    "samples",
    "profile",
    "temperature_k",
    "radius_mm",
    "elongation_relative_to_rim_um",
    "opd_relative_to_rim_um",
    "time_ns",
    "power_w",
    "phase_rad",
    "density_w_per_mm2",
    "edges_mm",
    "intensity_per_mm2",
    "iteration_log",
    "rate_convergence_log",
    "history",
    "tuning",
    "center_profile",
    "thermal_map",
    "points",
    "stable_both",
})

# Synonyms that improve physics-oriented search recall without hurting precision.
_SYNONYMS: dict[str, tuple[str, ...]] = {
    "na": ("fiber", "pump", "divergence", "aperture", "m2"),
    "fiber": ("pump", "na", "core", "injection"),
    "pump": ("fiber", "thermal", "budget", "end", "absorption"),
    "source": ("beam", "input", "pump", "oscillator", "wave"),
    "shg": ("nonlinear", "conversion", "phase", "frequency", "doubling"),
    "sfg": ("nonlinear", "conversion", "phase", "frequency", "mixing", "thg"),
    "thg": ("nonlinear", "sfg", "conversion", "uv", "355"),
    "thermal": ("heat", "lens", "cavity", "rod", "endcap"),
    "qswitch": ("active_q", "passive_q", "pulse", "q_switch"),
    "q": ("active_q", "passive_q", "pulse", "q_switch"),
    "coating": ("tmm", "mirror", "hr", "ar", "reflectance"),
    "misalignment": ("tilt", "decenter", "alignment", "sensitivity"),
    "spot": ("beam", "radius", "waist", "receiver", "intensity"),
}


def _summarize_list(items: list[Any], *, max_inline: int = 8) -> Any:
    n = len(items)
    if n <= max_inline:
        return items
    if all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in items):
        return {
            "_compacted_array": True,
            "length": n,
            "min": min(items),
            "max": max(items),
            "first": items[0],
            "last": items[-1],
        }
    return {
        "_compacted_list": True,
        "length": n,
        "first": compact_payload(items[0], max_list=4) if n else None,
        "last": compact_payload(items[-1], max_list=4) if n > 1 else None,
    }


def compact_payload(value: Any, *, max_list: int = 12, depth: int = 0) -> Any:
    """Trim dense numerical arrays from MCP tool outputs while keeping every scalar metric intact."""
    if depth > 14:
        return "..."
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if k in ("iteration_log", "rate_convergence_log", "history") and isinstance(v, list):
                if len(v) > 2:
                    out[k] = {"_compacted_log": True, "count": len(v), "last": compact_payload(v[-1], max_list=4, depth=depth + 1)}
                    continue
            if k in LARGE_ARRAY_KEYS:
                if isinstance(v, list) and len(v) > max_list:
                    out[k] = _summarize_list(v, max_inline=max_list)
                    continue
                if isinstance(v, dict):
                    if k == "thermal_map":
                        out[k] = {"_compacted": True, "pump_w": v.get("pump_w"), "grid_n": len(v.get("axis_mm") or [])}
                        continue
                    if k == "profile" and "axis_k" in v:
                        out[k] = {
                            "axis_k": v.get("axis_k"),
                            "surface_k": v.get("surface_k"),
                            "mean_k": v.get("mean_k"),
                            "max_elongation_um": (v.get("elongation_relative_to_rim_um") or [None])[0],
                            "max_opd_um": (v.get("opd_relative_to_rim_um") or [None])[0],
                            "samples": len(v.get("radius_mm") or []),
                        }
                        continue
                    if k == "profile" and "intensity_per_mm2" in v:
                        out[k] = {
                            "plane": v.get("plane"),
                            "basis_radius_mm": v.get("basis_radius_mm"),
                            "samples": len(v.get("radius_mm") or []),
                        }
                        continue
                    if k == "tuning":
                        out[k] = {"_compacted": True, "points": len(v.get("angle_deg") or v.get("temperature_c") or [])}
                        continue
            if k == "waveform" and isinstance(v, dict) and isinstance(v.get("time_ns"), list) and len(v["time_ns"]) > max_list:
                channels = []
                for ch in v.get("channels") or []:
                    if isinstance(ch, dict):
                        pw = ch.get("power_w") or []
                        channels.append({
                            "uid": ch.get("uid"),
                            "wavelength_nm": ch.get("wavelength_nm"),
                            "peak_power_w": max(pw) if pw else None,
                            "samples": len(pw),
                        })
                out[k] = {
                    "_compacted_waveform": True,
                    "samples": len(v["time_ns"]),
                    "t_start_ns": v["time_ns"][0],
                    "t_end_ns": v["time_ns"][-1],
                    "channels": channels,
                }
                continue
            out[k] = compact_payload(v, max_list=max_list, depth=depth + 1)
        return out
    if isinstance(value, list):
        if len(value) > max(max_list, 24) and all(isinstance(x, (int, float)) for x in value[:10]):
            return _summarize_list(value, max_inline=max_list)
        if len(value) > 40:
            return _summarize_list(value, max_inline=max_list)
        return [compact_payload(item, max_list=max_list, depth=depth + 1) for item in value]
    return value


def tokenize_query(query: str) -> list[str]:
    """Split an English/Chinese/mixed query into normalized lowercase tokens."""
    if not query:
        return []
    raw = re.findall(r"[a-zA-Z0-9_]+|[\u4e00-\u9fff]+", query.casefold())
    tokens: list[str] = []
    for part in raw:
        if re.fullmatch(r"[\u4e00-\u9fff]+", part) and len(part) > 2:
            tokens.append(part)
            for i in range(len(part) - 1):
                tokens.append(part[i : i + 2])
        else:
            tokens.append(part)
    return list(dict.fromkeys(tokens))


def score_search_match(query: str, text: str, *, exact_name: str = "") -> float:
    """Relevance score for multi-word OR search (0.0 means no match).

    Avoids strong-AND zero-hit failures like ``query='pump source fiber NA'``
    while still ranking exact and multi-token matches highest.
    """
    q = (query or "").strip().casefold()
    if not q:
        return 1.0
    hay = (text or "").casefold()
    name_cf = (exact_name or "").casefold()
    if name_cf and q == name_cf:
        return 100.0
    if q in name_cf:
        return 60.0
    if q in hay:
        return 40.0

    tokens = tokenize_query(q)
    if not tokens:
        return 0.0

    direct_hits = 0
    name_hits = 0
    syn_hits = 0
    for tok in tokens:
        if tok in name_cf:
            name_hits += 1
            direct_hits += 1
        elif tok in hay:
            direct_hits += 1
        else:
            for syn in _SYNONYMS.get(tok, ()):
                if syn in name_cf or syn in hay:
                    syn_hits += 1
                    break

    if direct_hits == 0 and syn_hits == 0:
        return 0.0
    coverage = direct_hits / len(tokens)
    all_bonus = 12.0 if direct_hits == len(tokens) else 0.0
    return all_bonus + 8.0 * name_hits + 5.0 * direct_hits + 2.0 * syn_hits + 6.0 * coverage
