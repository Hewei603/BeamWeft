"""Pure paraxial optical element transfer matrices and lightweight cavity analysis.

Zero dependencies outside Python stdlib, numpy, pydantic, and ``app.physics``.
Shared by both ``app.physics`` (thermal resonator, transverse modes, cavity
misalignment, case physics) and ``app.workbench.optics`` so there is only one
source of truth for element ABCD matrices.
"""
from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from . import beam as B
from .materials import MaterialError, index_info


@dataclass(frozen=True)
class UniformSection:
    length_mm: float
    index: float
    tangential_scale: float = 1.0

    def matrix(self, plane: str) -> np.ndarray:
        scale = self.tangential_scale if plane == "tangential" else 1.0
        return B.free_space(self.length_mm / self.index * scale)


@dataclass(frozen=True)
class QuadraticSurface:
    """Signed C coefficients in reduced ray coordinates, in reciprocal millimetres."""

    tangential: float
    sagittal: float
    tangential_magnification: float = 1.0

    def matrix(self, plane: str) -> np.ndarray:
        m = self.tangential_magnification if plane == "tangential" else 1.0
        c = self.sagittal if plane == "sagittal" else self.tangential
        return np.array([[m, 0.0], [c / m, 1.0 / m]], dtype=np.float64)


def paraxial_sections(element: Any, wavelength_nm: float | None = None, *, length: float | None = None, index: float | None = None):
    """Physical sections shared by the ray and scalar field solvers, in propagation order."""
    n = element.n if index is None else index
    distance = element.length_mm if length is None else length
    if element.kind == "space" or (element.kind == "grin" and not element.gradient_per_mm):
        angle = math.atan(n) if element.brewster and not element.aoi_deg else math.radians(element.aoi_deg)
        return (UniformSection(distance, n, math.cos(angle) ** 2 / (1.0 - (math.sin(angle) / n) ** 2)),)
    if element.kind == "thick_lens":
        incident = getattr(element, "_previous_index", 1.0)
        outgoing = getattr(element, "_next_index", 1.0)
        angle = math.radians(element.aoi_deg)
        invariant = incident * math.sin(angle)
        ci = math.cos(angle)
        if abs(invariant) >= n:
            raise ValueError(
                f"「{element.name}」前表面在入射角 {element.aoi_deg:g}° 下发生全反射或掠射"
                f"（n_in sin θ = {abs(invariant):.4g} ≥ n = {n:g}）。"
            )
        if abs(invariant) >= outgoing:
            raise ValueError(
                f"「{element.name}」后表面在入射角 {element.aoi_deg:g}° 下发生全反射或掠射"
                f"（n_in sin θ = {abs(invariant):.4g} ≥ n_out = {outgoing:g}）。"
            )
        ct = math.sqrt(1.0 - (invariant / n) ** 2)
        co = math.sqrt(1.0 - (invariant / outgoing) ** 2)
        front = (incident * ci - n * ct) / element.front_radius_mm if element.front_radius_mm else 0.0
        back = (n * ct - outgoing * co) / element.back_radius_mm if element.back_radius_mm else 0.0
        return (
            QuadraticSurface(front / (ci * ci), front),
            UniformSection(distance, n, (ci / ct) ** 2),
            QuadraticSurface(back / (ci * ci), back, co / ci),
        )
    if element.kind == "lens":
        return (
            QuadraticSurface(
                *(B.thin_lens(element.focal_mm, element.aoi_deg, axis)[1, 0] for axis in ("tangential", "sagittal"))
            ),
        )
    if element.kind == "mirror":
        if element.radius_mm is None:
            return (QuadraticSurface(0.0, 0.0),)
        return (
            QuadraticSurface(
                *(B.mirror_curved(element.radius_mm, element.aoi_deg, axis)[1, 0] for axis in ("tangential", "sagittal"))
            ),
        )
    if (
        element.kind == "registered"
        and element.prescription is not None
        and element.prescription.definition("ray_matrix").element_law.scalar_transfer == "quadratic_phase"
    ):
        transfer = element.prescription.evaluate("ray_matrix", wavelength_nm, distance)
        return (QuadraticSurface(transfer["matrix_t"][2], transfer["matrix_s"][2]),)
    return None


def element_matrix(element: Any, plane: str, wavelength_nm: float | None = None) -> np.ndarray:
    """2x2 reduced paraxial ray transfer matrix for one optical element."""
    if element.kind == "registered":
        values = element.prescription.evaluate("ray_matrix", wavelength_nm, element.length_mm)
        return np.asarray(values["matrix_s" if plane == "sagittal" else "matrix_t"], dtype=np.float64).reshape(2, 2)
    if element.kind == "matrix":
        raw = element.matrix_s if plane == "sagittal" and element.matrix_s is not None else element.matrix_t
        return np.asarray(raw, dtype=np.float64).reshape(2, 2)
    if element.kind == "grin":
        g, n, length = element.gradient_per_mm, element.n, element.length_mm
        if g:
            c, s = math.cos(g * length), math.sin(g * length)
            return np.array([[c, s / (n * g)], [-n * g * s, c]], dtype=np.float64)
    sections = paraxial_sections(element, wavelength_nm)
    if sections:
        if len(sections) == 1:
            return sections[0].matrix(plane)
        return B.system_matrix(section.matrix(plane) for section in sections)
    raise ValueError(f"未注册元件模型 {element.kind} 的近轴传播矩阵。")


# Backward-compatible alias used across physics and workbench modules.
_matrix = element_matrix


class ParaxialAperture(BaseModel):
    model_config = ConfigDict(extra="ignore")
    shape: Literal["ellipse", "rectangle"] = "ellipse"
    width_mm: float = Field(gt=0)
    height_mm: float | None = Field(default=None, gt=0)
    center_t_mm: float = 0.0
    center_s_mm: float = 0.0
    angle_deg: float = 0.0


class ParaxialIndexReference(BaseModel):
    model_config = ConfigDict(extra="ignore")
    wavelength_nm: float | None = None
    model: str | None = None


class ParaxialElement(BaseModel):
    """Lightweight, zero-workbench-dependency paraxial element model."""

    model_config = ConfigDict(extra="ignore")
    uid: str = ""
    name: str = "element"
    kind: Literal["space", "lens", "mirror", "thick_lens", "grin", "matrix", "registered"]
    length_mm: float = Field(default=0.0, ge=0.0)
    n: float | None = Field(default=1.0, ge=1.0, le=5.0)
    focal_mm: float | None = None
    radius_mm: float | None = None
    aoi_deg: float = Field(default=0.0, ge=0.0, lt=85.0)
    brewster: bool = False
    front_radius_mm: float | None = None
    back_radius_mm: float | None = None
    gradient_per_mm: float = 0.0
    matrix_t: list[float] | None = None
    matrix_s: list[float] | None = None
    medium_role: str | None = None
    clear_aperture: ParaxialAperture | None = None
    index_reference: ParaxialIndexReference | None = None
    prescription: Any = None
    _previous_index: float = PrivateAttr(default=1.0)
    _next_index: float = PrivateAttr(default=1.0)


class ParaxialSystem(BaseModel):
    """Lightweight paraxial system model for pure-core analysis."""

    model_config = ConfigDict(extra="ignore")
    mode: Literal["single_pass", "standing_wave", "ring"]
    wavelength_nm: float = Field(gt=0.0, le=1e6)
    elements: list[ParaxialElement] = Field(min_length=1)
    input_radius_mm: float | None = Field(default=None, gt=0.0)
    input_curvature_mm: float | None = None
    beam_quality_m2: float = Field(default=1.0, ge=1.0, le=10000.0)

    def model_post_init(self, __context: Any) -> None:
        for i, el in enumerate(self.elements):
            if el.index_reference and el.index_reference.model and el.kind == "space":
                try:
                    info = index_info(el.index_reference.model, float(self.wavelength_nm))
                    if math.isfinite(info.n):
                        el.n = info.n
                except (MaterialError, TypeError, ValueError):
                    pass
            if el.kind == "thick_lens":
                prev_el = self.elements[i - 1] if (i > 0 or self.mode == "ring") else None
                next_el = self.elements[(i + 1) % len(self.elements)] if (i + 1 < len(self.elements) or self.mode == "ring") else None
                el._previous_index = (prev_el.n or 1.0) if prev_el and prev_el.kind in {"space", "thick_lens", "grin"} else 1.0
                el._next_index = (next_el.n or 1.0) if next_el and next_el.kind in {"space", "thick_lens", "grin"} else 1.0
        if self.mode == "standing_wave":
            if len(self.elements) < 3 or self.elements[0].kind != "mirror" or self.elements[-1].kind != "mirror":
                raise ValueError("驻波腔需要首尾两面端镜，中间包含传播光路。")
        if self.mode != "single_pass" and not any(e.length_mm > 0 for e in self.elements):
            raise ValueError("腔的往返光路需要正的传播长度。")


class ParaxialCavity(ParaxialSystem):
    mode: Literal["standing_wave", "ring"] = "standing_wave"


def _reduced_drift(paths: list[Any], plane: str) -> Fraction | None:
    if any(getattr(e, "aoi_deg", 0.0) or getattr(e, "brewster", False) for e in paths):
        return None
    length = Fraction(0)
    for e in paths[1:-1]:
        if e.kind == "matrix":
            values = e.matrix_s if plane == "sagittal" and e.matrix_s is not None else e.matrix_t
            if values is None or values[0] != 1 or values[2] != 0 or values[3] != 1:
                return None
            length += Fraction(str(values[1]))
            continue
        if not (
            e.kind == "space"
            or (e.kind == "grin" and not e.gradient_per_mm)
            or (e.kind == "thick_lens" and e.front_radius_mm is None and e.back_radius_mm is None)
        ):
            return None
        ref = getattr(e, "index_reference", None)
        if e.n is None or (ref is not None and (ref.model != "air" or e.n != 1)):
            return None
        length += Fraction(str(e.length_mm)) / Fraction(str(e.n))
    return length if length > 0 else None


def _point(q: complex, z: float, wl: float, n: float = 1.0) -> dict[str, Any]:
    physical_q = n * q
    radius = B.radius_from_q(physical_q)
    return {
        "z_mm": float(z),
        "radius_mm": B.w_from_q(physical_q, wl, n),
        "curvature_mm": float(radius) if math.isfinite(radius) else None,
        "q_real_mm": float(physical_q.real),
        "q_imag_mm": float(physical_q.imag),
        "n": n,
    }


def analyze_paraxial_system(config: Any) -> dict[str, Any]:
    """Pure-core paraxial ABCD analysis for standing-wave, ring, and single-pass systems."""
    if isinstance(config, dict):
        system = ParaxialSystem.model_validate(config)
    else:
        system = config
    paths = system.elements
    outward = paths[1:] if system.mode == "standing_wave" else paths
    axes = ("tangential", "sagittal")
    effective_wl = system.wavelength_nm * (getattr(system, "beam_quality_m2", 1.0) if system.mode == "single_pass" else 1.0)

    result: dict[str, Any] = {
        "status": "completed",
        "engine": "BeamWeft Python/NumPy ABCD",
        "mode": system.mode,
        "wavelength_nm": system.wavelength_nm,
        "effective_wavelength_nm": effective_wl,
        "scope": [
            "Paraxial, coplanar tangential/sagittal axes; M²=1 eigenmodes, equivalent M² single-pass",
            "No gain, output-power, diffraction/aperture, or thermal-field prediction",
        ],
        "planes": {},
    }

    for plane in axes:
        forward = [element_matrix(el, plane, system.wavelength_nm) for el in outward]
        matrices = list(forward)
        if system.mode == "standing_wave":
            for m in reversed(matrices[:-1]):
                a, b, c, d = m.ravel()
                matrices.append(np.array([[d, b], [c, a]], dtype=np.float64))
            matrices.append(element_matrix(paths[0], plane, system.wavelength_nm))
        rt = B.system_matrix(matrices)
        info: dict[str, Any] = {"matrix": rt.tolist()}
        q: complex | None = None
        if system.mode == "single_pass":
            r_in = getattr(system, "input_radius_mm", None)
            c_in = getattr(system, "input_curvature_mm", None)
            if r_in is not None:
                q = B.q_from_beam(r_in, c_in, effective_wl)
        else:
            info.update(B.stability(rt))
            two_mirrors = system.mode == "standing_wave" and len(paths) >= 3 and paths[0].kind == paths[-1].kind == "mirror"
            length = _reduced_drift(paths, plane) if two_mirrors else None
            if length is not None:
                product, q = B.two_mirror_mode(paths[0].radius_mm, paths[-1].radius_mm, length, solve_mode=True)
                info["stable"] = 0 < product < 1
                info["m"] = float(2 * product - 1)
                info["marginal"] = abs(abs(info["m"]) - 1.0) < 1e-9
            elif info["stable"]:
                q = B.cavity_mode_q(rt)

        if q is None:
            info.update({"elements": [], "message": "No confined Gaussian eigenmode (unstable or marginal)."})
            result["planes"][plane] = info
            continue

        info["input"] = _point(q, 0.0, effective_wl)
        z = 0.0
        nodes = []
        if system.mode == "standing_wave":
            nodes.append({"name": paths[0].name, "kind": "mirror", **_point(q, 0.0, system.wavelength_nm)})
        for element, face_matrix in zip(outward, forward, strict=True):
            q = B.propagate_q(face_matrix, q)
            z += element.length_mm
            nodes.append({"name": element.name, "kind": element.kind, **_point(q, z, effective_wl)})
        info["output"] = _point(q, z, effective_wl)
        info["elements"] = nodes
        result["planes"][plane] = info

    if system.mode != "single_pass":
        result["stable_both_planes"] = all(p.get("stable") for p in result["planes"].values())
    return result
