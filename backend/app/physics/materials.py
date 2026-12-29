"""Refractive-index dispersion engine.

Evaluates a material's complex refractive index ``n - i k`` at a given
wavelength from a bundled, offline dispersion snapshot (``data/materials.json``).

All published dispersion formulas here use wavelength in **micrometres**; public
APIs take **nanometres** and convert internally.

Supported models (see ``data/materials.json`` ``_meta.models``):

- ``sellmeier_b``   : n^2 = 1 + sum_i B_i L2 / (L2 - C_i)
- ``sellmeier_a``   : n^2 = A + B/(L2 - C) - D L2 (+ E L2^2 + F L2^3 if given)
- ``sellmeier_a_plus``: n^2 = A + sum_j Bj L2 / (L2 - Cj)
- ``sellmeier_yag`` : n^2 = 1 + B1 L2/(L2 - C1) + B2 L2/(L2 - C2)
- ``cauchy``        : n = A + B / L2
- ``constant``      : n = value

where ``L2 = lambda_um^2``.

Uncertainty is explicit: :func:`index_info` reports an ``in_range`` flag and the
material's ``confidence`` and never raises.  :func:`index_of` evaluates the raw
formula and will raise ``ValueError`` if a query falls on/beyond a Sellmeier pole
(where ``n**2 < 0``); callers that may probe far out of range should prefer
:func:`index_info`, which returns ``nan`` with ``in_range=False`` instead.
"""
from __future__ import annotations

import json
import math
import cmath
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

_DATA_PATH = Path(__file__).resolve().parent / "data" / "materials.json"


@lru_cache(maxsize=1)
def load_materials() -> dict:
    """Load and cache the bundled dispersion snapshot."""
    with open(_DATA_PATH, encoding="utf-8") as fh:
        return json.load(fh)


@lru_cache(maxsize=1)
def _alias_map() -> dict:
    """Map lowercase aliases -> canonical material key."""
    data = load_materials()
    amap: dict[str, str] = {}
    for key, entry in data.items():
        if key.startswith("_"):
            continue
        amap[key.lower()] = key
        for alias in entry.get("aliases", []):
            amap[alias.lower()] = key
    return amap


class MaterialError(KeyError):
    """Raised when a material name is unknown."""


def resolve_material(name: str) -> str:
    """Return the canonical material key for a name or alias (case-insensitive)."""
    key = _alias_map().get(str(name).strip().lower())
    if key is None:
        available = ", ".join(sorted(k for k in load_materials() if not k.startswith("_")))
        raise MaterialError(f"Unknown material '{name}'. Available: {available}")
    return key


def _n_real_from_model(entry: dict, lambda_um: float, temperature_c: float = 20.):
    model = entry["model"]
    l2 = lambda_um * lambda_um
    sqrt = cmath.sqrt if isinstance(lambda_um, complex) else math.sqrt

    if model == "gayer":
        a1,a2,a3,a4,a5,a6 = entry["a"]
        b1,b2,b3,b4 = entry["b"]
        f = (temperature_c - 24.5) * (temperature_c + 570.82)
        return sqrt(a1+b1*f + (a2+b2*f)/(l2-(a3+b3*f)**2) + (a4+b4*f)/(l2-a5*a5) - a6*l2)
    if model == "pujol":
        return entry["A"] + entry["B"]/(1-entry["C"]/l2) - entry["D"]*l2
    if model == "general_sellmeier":
        n2 = entry["offset"]
        for strength, power, pole in entry["resonances"]:
            n2 += strength * lambda_um**power / (l2 - pole)
        return sqrt(n2 + sum(c * lambda_um**p for c,p in entry.get("polynomial", ())))
    if model == "cauchy_series":
        return sum(c * lambda_um**p for c,p in entry["terms"])

    if model == "constant":
        return float(entry["value"])

    if model == "cauchy":
        return entry["A"] + entry["B"] / l2

    if model == "sellmeier_b":
        n2 = 1.0
        for b, c in zip(entry["B"], entry["C"]):
            n2 += b * l2 / (l2 - c)
        return sqrt(n2)

    if model == "sellmeier_yag":
        n2 = 1.0 + entry["B1"] * l2 / (l2 - entry["C1"]) + entry["B2"] * l2 / (l2 - entry["C2"])
        return sqrt(n2)

    if model == "sellmeier_a":
        n2 = entry["A"] + entry["B"] / (l2 - entry["C"]) - entry["D"] * l2
        if "E" in entry:
            n2 += entry["E"] * l2 * l2
        if "F" in entry:
            n2 += entry["F"] * l2 * l2 * l2
        return sqrt(n2)

    if model == "sellmeier_a_plus":
        n2 = entry["A"]
        for b, c in entry["terms"]:
            n2 += b * l2 / (l2 - c)
        return sqrt(n2)

    raise ValueError(f"Unsupported dispersion model '{model}'")


def validate_temperature(temperature_c):
    if not math.isfinite(temperature_c) or temperature_c <= -273.15:
        raise ValueError("材料温度必须为有限数并高于绝对零度（−273.15 °C）。")


def index_of(material: str, wavelength_nm: float, temperature_c: float = 20.) -> complex:
    """Complex refractive index ``n - i k`` of *material* at *wavelength_nm*.

    ``k`` is taken as the (currently constant) absorption index from the data
    file; a positive ``k`` denotes loss with the ``n - ik`` sign convention used
    by the TMM solver.
    """
    validate_temperature(temperature_c)
    entry = load_materials()[resolve_material(material)]
    lambda_um = wavelength_nm * 1e-3
    n_real = _n_real_from_model(entry, lambda_um, temperature_c)
    n_real += _thermal_correction(entry, lambda_um, temperature_c)
    k = float(entry.get("k", 0.0))
    return complex(n_real, -k)


def _thermal_correction(entry, wavelength_um, temperature_c):
    coefficients = entry.get("dn_dt_coefficients")
    slope = (sum(c / wavelength_um**i for i,c in enumerate(coefficients)) if coefficients
             else entry.get("thermo_mechanical", {}).get("dn_dt_per_k", 0.))
    if "dn_dt_polynomial" in entry:
        slope = sum(c*wavelength_um**i for i,c in enumerate(entry["dn_dt_polynomial"]))
    return slope * (temperature_c - entry.get("reference_temperature_c", 20.))


def n_real(material: str, wavelength_nm: float, temperature_c: float = 20.) -> float:
    """Real part of the refractive index (convenience wrapper)."""
    return index_of(material, wavelength_nm, temperature_c).real


def dispersion_derivatives(material, wavelength_nm, temperature_c=20.):
    """Cauchy derivatives of the analytic dispersion law, in powers of micrometres."""
    entry = load_materials()[resolve_material(material)]
    w = wavelength_nm / 1000
    n_real(material, wavelength_nm, temperature_c)  # Validate the real centre and material domain.
    radius = w * .006
    samples = 24
    # Real Taylor coefficients give Im n(w + r exp(it)) = Σ a_k r^k sin(kt).
    # Project onto the sine modes directly. This avoids differencing two
    # rounded real indices near unity to recover small second derivatives.
    values = []
    for j in range(samples):
        angle = math.tau * j / samples
        x = w + radius * cmath.exp(1j * angle)
        value = _n_real_from_model(entry, x, temperature_c) + _thermal_correction(entry, x, temperature_c)
        values.append((value.imag, angle))
    return tuple(2 * math.factorial(i) * math.fsum(v * math.sin(i * t) for v, t in values)
                 / (samples * radius**i) for i in (1, 2, 3))


def group_index(material, wavelength_nm, temperature_c=20.):
    return n_real(material,wavelength_nm,temperature_c) - wavelength_nm/1000*dispersion_derivatives(material,wavelength_nm,temperature_c)[0]


def gvd_fs2_per_mm(material, wavelength_nm, temperature_c=20.):
    wavelength = wavelength_nm / 1000
    return 1000*wavelength**3*dispersion_derivatives(material,wavelength_nm,temperature_c)[1]/(math.tau*.299792458**2)


def tod_fs3_per_mm(material, wavelength_nm, temperature_c=20.):
    wavelength = wavelength_nm / 1000
    _, second, third = dispersion_derivatives(material,wavelength_nm,temperature_c)
    return -1000*wavelength**4*(3*second+wavelength*third)/(math.tau**2*.299792458**3)


def _temperature_note(entry, key, temperature_c):
    """Flag an unverified operating temperature separately from spectral coverage."""
    reference = entry.get("reference_temperature_c", 20.)
    if temperature_c == reference:
        return ""
    if entry["model"] == "gayer":
        basis = "采用材料模型内置的温度项"
    elif ("dn_dt_polynomial" in entry or entry.get("dn_dt_coefficients")
          or entry.get("thermo_mechanical", {}).get("dn_dt_per_k")):
        basis = f"折射率按 {reference:g} °C 参考值作线性热光修正"
    else:
        basis = "缺少热光修正，按参考温度折射率估算"
    return f"{key} 在 {temperature_c} °C 时{basis}，未核实该温区的标定，仅供试算。"


@dataclass(frozen=True)
class IndexInfo:
    material: str
    wavelength_nm: float
    n: float
    k: float
    in_range: bool
    confidence: str
    source: str
    temperature_note: str = ""


def index_info(material: str, wavelength_nm: float, temperature_c: float = 20.) -> IndexInfo:
    """Return the index plus provenance / validity metadata for honest reporting.

    The ``in_range`` flag tests the wavelength alone, without thermal calibration.
    It is determined from the declared range
    *before* evaluating, and if the dispersion formula fails (out past a
    Sellmeier pole) ``n``/``k`` come back as ``nan`` rather than propagating the
    exception.
    """
    key = resolve_material(material)
    entry = load_materials()[key]
    lambda_um = wavelength_nm * 1e-3
    lo, hi = entry.get("valid_range_um", [0.0, math.inf])
    in_range = lo <= lambda_um <= hi
    try:
        validate_temperature(temperature_c)
    except ValueError as exc:
        return IndexInfo(key, wavelength_nm, math.nan, math.nan, False,
                         "invalid", entry.get("source", ""), str(exc))
    note = _temperature_note(entry, key, temperature_c)
    try:
        val = index_of(material, wavelength_nm, temperature_c)
        n, k = val.real, -val.imag
    except (ValueError, ZeroDivisionError):
        n = k = float("nan")
        in_range = False
    return IndexInfo(
        material=key,
        wavelength_nm=wavelength_nm,
        n=n,
        k=k,
        in_range=in_range,
        confidence="temperature_unverified" if note else entry.get("confidence", "unknown"),
        temperature_note=note,
        source=entry.get("source", ""),
    )


def available_materials() -> list[str]:
    """Sorted list of canonical material keys."""
    return sorted(k for k in load_materials() if not k.startswith("_"))
