"""Transport computed transverse fields through registered, ordered optical paths.

Complex samples are in sqrt(W/mm²), on a centered square Cartesian grid.
Their phase excludes the common axial carrier. Planar dielectric interfaces
use power-normalized envelopes and omit Fresnel reflection unless modeled
elsewhere. A sampled field is never reconstructed from its final spot size.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass
import math
import zlib
from typing import Literal

import numpy as np
from pydantic import Field, model_validator
from scipy.fft import fft2, fftfreq, ifft2

from ..physics import beam
from ..physics.scalar_field import magnify_field
from ..physics.apertures import aperture_mask
from ..physics.scalar_field import GaussianAxis, edge_fraction, fresnel_transfer
from ..study_api import MissingStudyInput, Port, StrictInput
from .forward_path import forward_path
from .observation import FixedObservationPlane
from .optics import OpticalElement, QuadraticSurface, UniformSection, axis_solution, paraxial_sections, trace_element


MAX_CELLS = 512
COORD_TOL_MM = 1e-8
SAMPLED_FIELD = Port(
    quantity="optics.sampled-transverse-field.v1",
    label="已计算的横向复光场",
    unit="centered-ts-mm.sqrt-w-per-mm2.v1",
    scale=1,
    shape="state",
    registration_label="确认同一物理面，以及光轴方向、T/S 坐标和介质侧。",
)


class SampledPlane(StrictInput):
    layout_uid: str = Field(min_length=1, max_length=100)
    path_uid: str = Field(default="primary", min_length=1, max_length=100)
    z_mm: float
    element_uid: str | None = Field(default=None, max_length=100)
    plane_uid: str | None = Field(default=None, max_length=100)
    face: Literal["entrance", "exit"] | None = None


class SampledField(StrictInput):
    schema_version: Literal[1] = 1
    wavelength_nm: float = Field(gt=0, le=1e6)
    spacing_mm: float = Field(gt=0, le=1e4)
    cells: int = Field(ge=16, le=MAX_CELLS)
    medium_n: float = Field(ge=1, le=5)
    plane: SampledPlane
    encoding: Literal["c64le-zlib-base64"] = "c64le-zlib-base64"
    samples: str = Field(min_length=1, max_length=3_000_000, repr=False)
    model_notes: tuple[str, ...] = Field(default=(), max_length=128)

    @model_validator(mode="after")
    def validate_samples(self):
        self.array()
        return self

    @classmethod
    def from_array(cls, array, *, wavelength_nm, spacing_mm, medium_n, plane, model_notes=()):
        values = np.asarray(array)
        if values.ndim != 2 or values.shape[0] != values.shape[1] or not 16 <= values.shape[0] <= MAX_CELLS:
            raise ValueError("横向光场需要 16 至 512 点的方形网格。")
        if not np.isfinite(values).all() or np.max(np.abs(values)) > np.finfo(np.float32).max:
            raise ValueError("横向光场包含无法存档的复振幅。")
        data = np.asarray(values, dtype="<c8", order="C").tobytes()
        return cls(wavelength_nm=wavelength_nm, spacing_mm=spacing_mm, cells=values.shape[0], medium_n=medium_n,
                   plane=plane, samples=base64.b64encode(zlib.compress(data, 3)).decode("ascii"),
                   model_notes=tuple(dict.fromkeys(model_notes)))

    def array(self):
        limit = self.cells * self.cells * 8
        try:
            compressed = base64.b64decode(self.samples, validate=True)
            stream = zlib.decompressobj()
            raw = stream.decompress(compressed, limit + 1)
        except (ValueError, zlib.error) as exc:
            raise ValueError("横向光场样本无法解码。") from exc
        if len(raw) != limit or not stream.eof or stream.unused_data:
            raise ValueError("横向光场样本长度与指定网格不符。")
        field = np.frombuffer(raw, dtype="<c8").reshape(self.cells, self.cells).astype(np.complex128)
        if not np.isfinite(field).all():
            raise ValueError("横向光场包含非有限复振幅。")
        return field

    def measurement(self, *, include_intensity=False):
        values = self.array()
        result = field_measurement(values, self.spacing_mm)
        result.update(wavelength_nm=self.wavelength_nm, medium_n=self.medium_n,
                      plane=self.plane.model_dump(mode="json"))
        if include_intensity:
            # Preserve the power integral when reducing a displayed raster.
            factors = [n for n in range(1, self.cells + 1) if self.cells % n == 0 and self.cells // n <= 128]
            factor = factors[0]
            count = self.cells // factor
            density = np.abs(values) ** 2
            density = density.reshape(count, factor, count, factor).mean(axis=(1, 3))
            edges = (np.arange(count + 1) - count / 2) * (self.spacing_mm * factor)
            result["intensity"] = {"edges_mm": edges.tolist(), "density_w_per_mm2": density.tolist()}
        return result


def field_measurement(values, spacing_mm):
    """ISO-style 2σ second-moment radius, with no Gaussian fit or assigned waist."""
    intensity = np.abs(values) ** 2
    marginal_t = intensity.sum(axis=0)
    marginal_s = intensity.sum(axis=1)
    total = float(marginal_t.sum())
    if not math.isfinite(total):
        raise ValueError("横向光场功率超出数值范围。")
    if total == 0:
        return {"power_w": 0., "grid_peak_w_per_mm2": 0., "radii_mm": None, "centers_mm": None, "edge_fraction": 0.,
                "width_basis": "second_moment"}
    coords = _coordinates(values.shape[0], spacing_mm)

    def measure(marginal):
        center = float(np.dot(marginal, coords) / total)
        radius = 2 * math.sqrt(float(np.dot(marginal, (coords - center) ** 2) / total))
        return center, radius

    center_t, radius_t = measure(marginal_t)
    center_s, radius_s = measure(marginal_s)
    # Read the actual sample maximum before any downsampling for display.
    # This is a grid value, not a Gaussian fit or a continuous peak estimate.
    return {"power_w": total * spacing_mm ** 2, "grid_peak_w_per_mm2": float(intensity.max()),
            "radii_mm": {"tangential": radius_t, "sagittal": radius_s},
            "centers_mm": {"tangential": center_t, "sagittal": center_s},
            "edge_fraction": edge_fraction(intensity), "width_basis": "second_moment"}


def _coordinates(cells, spacing_mm):
    return (np.arange(cells) + 0.5 - cells / 2) * spacing_mm


def registered_field(field, plane, *, medium_n=1., basis):
    """Move a field reference to a separately verified aligned, coincident plane."""
    if not isinstance(plane, SampledPlane) or not 1 <= medium_n <= 5:
        raise ValueError("横向场需要有效的重合面及介质折射率。")
    return field.model_copy(update={"plane": plane, "medium_n": medium_n,
                                   "model_notes": tuple(dict.fromkeys([*field.model_notes, basis]))})


def gaussian_source_field(source, wavelength_nm, power_w, *, cells, spacing_mm, plane, medium_n=1., model_notes=()):
    """Evaluate a truly specified coherent Gaussian; M²/width alone is insufficient."""
    from .wave_study import coherent_axes

    t, s = coherent_axes(wavelength_nm, "外部光源", source)
    return _gaussian_field(t, s, wavelength_nm, power_w, cells, spacing_mm, plane, medium_n, model_notes)


def _gaussian_field(t, s, wavelength_nm, power_w, cells, spacing_mm, plane, medium_n, model_notes):
    if not math.isfinite(power_w) or power_w <= 0:
        raise MissingStudyInput("该工况没有可发布的正值输出功率。")
    _check_gaussian_window(cells, spacing_mm, t.radius, s.radius, t.center, s.center)
    coords = _coordinates(cells, spacing_mm)
    amplitude = []
    for axis in (t, s):
        coord = coords - axis.center
        curvature = 1 / axis.curvature if axis.curvature is not None else 0.
        phase = math.tau * medium_n / (wavelength_nm * 1e-6) * (axis.slope * coord + .5 * curvature * coord ** 2)
        amplitude.append(np.exp(-(coord / axis.radius) ** 2 + 1j * phase))
    field = amplitude[1][:, None] * amplitude[0][None, :]
    field *= math.sqrt(power_w / (float(np.sum(np.abs(field) ** 2)) * spacing_mm ** 2))
    return SampledField.from_array(field, wavelength_nm=wavelength_nm, spacing_mm=spacing_mm, medium_n=medium_n,
                                   plane=plane, model_notes=model_notes)


def _hot_system(layout, gain_uid, thermal_power_dioptres):
    system = layout.system
    if system.mode not in {"standing_wave", "ring"}:
        raise MissingStudyInput("出射基模需要驻波或环形谐振腔。")
    if not thermal_power_dioptres:
        return system
    rod = next((e for e in system.elements if e.uid == gain_uid), None)
    if rod is None or rod.kind != "space" or not rod.length_mm:
        raise MissingStudyInput("热透镜须绑定到有限长的增益介质。")
    index = system.elements.index(rod)
    half = rod.model_copy(update={"length_mm": rod.length_mm / 2})
    lens = OpticalElement(kind="lens", name="中心热透镜", focal_mm=1000 / thermal_power_dioptres)
    return system.model_copy(update={"elements": [*system.elements[:index], half, lens, half, *system.elements[index+1:]]})


def _cavity_axis(system, plane, samples_per_segment=0):
    _, _, q = axis_solution(system, plane)
    if q is None:
        raise MissingStudyInput("当前热工况无稳定的谐振腔基模。")
    # The transmitted forward wave is the one immediately before reflection at the OC.
    train = system.elements[1:-1] if system.mode == "standing_wave" else system.elements
    if system.mode == "ring" and train[-1].kind == "mirror":
        train = train[:-1]
    wavelength = system.wavelength_nm
    z = 0.
    samples = [(z, beam.w_from_q(q, wavelength))]
    for element in train:
        q, face, points, _, _ = trace_element(element, plane, q, z, wavelength, wavelength, samples_per_segment)
        z = face["z_mm"]
        samples.extend((point["z_mm"], point["radius_mm"]) for point in points)
    return q, samples


def cavity_output_field(layout, gain_uid, thermal_power_dioptres, power_w, *, cells, spacing_mm, layout_uid):
    system = _hot_system(layout, gain_uid, thermal_power_dioptres)
    oc = system.elements[-1]
    wavelength = system.wavelength_nm
    axes = []
    for plane_name in ("tangential", "sagittal"):
        q, _ = _cavity_axis(system, plane_name)
        substrate = getattr(oc, "substrate_n", None)
        if oc.kind == "mirror" and substrate and substrate != 1 and oc.radius_mm:
            q = beam.propagate_q(beam.thin_lens(-oc.radius_mm / (substrate - 1)), q)
        curvature = beam.radius_from_q(q)
        axes.append(GaussianAxis(beam.w_from_q(q, wavelength), curvature if math.isfinite(curvature) else None))
    plane = SampledPlane(layout_uid=layout_uid, z_mm=math.fsum(e.length_mm for e in system.elements),
                         element_uid=oc.uid, face="exit")
    return _gaussian_field(*axes, wavelength, power_w, cells, spacing_mm, plane, 1.,
                           ("由两轴往返矩阵求解输出耦合镜反射前的正向基模。",))


def cavity_mode_profile(layout, gain_uid, thermal_power_dioptres, *, samples_per_segment=8):
    system = _hot_system(layout, gain_uid, thermal_power_dioptres)
    axes = {plane: np.asarray(_cavity_axis(system, plane, samples_per_segment)[1])
            for plane in ("tangential", "sagittal")}
    positions = np.unique(np.concatenate([trace[:, 0] for trace in axes.values()]))
    return [{"z_mm": float(z), "radii_mm": {plane: float(np.interp(z, trace[:, 0], trace[:, 1]))
                                           for plane, trace in axes.items()},
             "centers_mm": {"tangential": 0., "sagittal": 0.}, "width_basis": "gaussian",
             "power_w": None, "edge_fraction": None} for z in positions]


class FieldSamplingInputError(MissingStudyInput):
    """A valid optical model requires a different transverse sampling grid."""

    WINDOW = "field_window_too_small"
    SOURCE = "source_undersampled"
    PROPAGATION = "propagated_field_undersampled"

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _check_gaussian_window(cells, spacing_mm, radius_t, radius_s, center_t, center_s):
    if not 16 <= cells <= MAX_CELLS or not math.isfinite(spacing_mm) or spacing_mm <= 0:
        raise ValueError("横向光场网格尺寸或采样间距无效。")
    if min(radius_t, radius_s) < 3 * spacing_mm:
        raise FieldSamplingInputError(FieldSamplingInputError.SOURCE, "网格未充分解析出射光斑。请提高横向采样数或缩小计算窗口。")
    required = max(abs(center_t) + 3 * radius_t, abs(center_s) + 3 * radius_s)
    if cells * spacing_mm / 2 < required:
        raise FieldSamplingInputError(FieldSamplingInputError.WINDOW, "横向计算窗口未包含完整束宽。请增大窗口或提高采样数。")


@dataclass(frozen=True)
class _Boundary:
    index: int
    depth: float
    z: float
    element_uid: str | None = None
    face: Literal["entrance", "exit"] | None = None
    plane_uid: str | None = None


def _face_for(train, positions, uid, face):
    matches = [index for index, (element, _, _) in enumerate(train) if element.uid == uid]
    if len(matches) != 1:
        raise MissingStudyInput(f"光路中找不到唯一元件「{uid}」以登记横向场。")
    index = matches[0] + (face == "exit")
    return _Boundary(index, 0., positions[index], uid, face)


def _plane_for(layout, train, positions, uid):
    plane = next((p for p in layout.observation_planes if p.uid == uid), None)
    if plane is None:
        raise MissingStudyInput(f"找不到横向光场登记面「{uid}」。")
    if isinstance(plane, FixedObservationPlane):
        z = plane.z_mm
        boundaries = [i for i, where in enumerate(positions) if math.isclose(z, where, abs_tol=COORD_TOL_MM, rel_tol=0)]
        if len(boundaries) > 1 and not plane.boundary_side:
            # A single-pass stage's outer reference planes include its thin
            # entrance and exit optics. Interior or coincident ends need a side.
            first, last = boundaries[0] == 0, boundaries[-1] == len(train)
            if layout.system.mode != "single_pass" or first == last:
                raise MissingStudyInput("定轴坐标处连续有多个光学面，请选择上游或下游侧。")
            return _Boundary(0 if first else len(train), 0., positions[boundaries[0]], plane_uid=uid)
        if boundaries:
            index = boundaries[-1] if plane.boundary_side == "downstream" else boundaries[0]
            return _Boundary(index, 0., positions[index], plane_uid=uid)
        for index, (element, _, length) in enumerate(train):
            if positions[index] < z < positions[index + 1]:
                if element.kind != "space":
                    raise ValueError("观察面位于需求整件传输的元件内部。")
                return _Boundary(index, z - positions[index], z, element.uid, plane_uid=uid)
        raise MissingStudyInput("前向光路没有到达该固定坐标的观察面。")
    entry = _face_for(train, positions, plane.target_uid, "entrance")
    elem, _, length = train[entry.index]
    depth = plane.depth_mm
    if depth > length + COORD_TOL_MM:
        raise ValueError(f"观察面「{uid}」的深度超过实际元件长度。")
    if not length:
        side = "exit" if entry.index == len(train) - 1 else "entrance"
        exit_face = _face_for(train, positions, plane.target_uid, side)
        return _Boundary(exit_face.index, 0., exit_face.z, elem.uid, side, uid)
    if depth <= COORD_TOL_MM:
        return _Boundary(entry.index, 0., entry.z, elem.uid, "entrance", uid)
    if math.isclose(depth, length, abs_tol=COORD_TOL_MM, rel_tol=0):
        return _Boundary(entry.index + 1, 0., positions[entry.index + 1], elem.uid, "exit", uid)
    if elem.kind != "space":
        raise ValueError("观察面位于需求整件传输的元件内部。")
    return _Boundary(entry.index, depth, entry.z + depth, elem.uid, plane_uid=uid)


def _ordered_train(layout, path_uid, wavelength_nm):
    if path_uid == "primary" and layout.system.mode == "single_pass" and layout.system.wavelength_nm != wavelength_nm:
        # A newly generated color can traverse the same *physical* route to a
        # later element. Resolve each used segment at that color below.
        return 0., [(element, element.n, element.length_mm) for element in layout.system.elements], True
    route = forward_path(layout, path_uid, source_wavelength=wavelength_nm)
    return route.start_mm, route.elements, False


def _resolve_element(element, index, wavelength_nm, other_color):
    if not other_color:
        return element, index, None
    reference = element.index_reference
    if reference is not None and reference.model:
        if reference.model == "air":
            return element.model_copy(update={"n": 1.}), 1., None
        from ..physics.materials import index_info

        material = index_info(reference.model, wavelength_nm)
        if not material.in_range or not math.isfinite(material.n):
            raise MissingStudyInput(f"「{element.name}」的材料折射率不适用于 {wavelength_nm:g} nm。")
        return element.model_copy(update={"n": material.n}), material.n, None
    if element.kind == "space":
        if index == 1 and not element.medium_role:
            return element, index, None
        raise MissingStudyInput(f"「{element.name}」缺少 {wavelength_nm:g} nm 的材料折射率或独立波长路径。")
    if element.kind == "thick_lens" or element.kind == "grin":
        raise MissingStudyInput(f"「{element.name}」缺少 {wavelength_nm:g} nm 的折射率或波长模型。")
    if element.kind == "lens" or element.kind == "matrix":
        return element, index, f"「{element.name}」在 {wavelength_nm:g} nm 采用元件登记的固定近轴传输量。"
    return element, index, None


def propagate_sampled_field(
    field, layout, *, layout_uid, path_uid="primary",
    start_element_uid=None, start_face="entrance", start_plane_uid=None,
    end_element_uid=None, end_face="exit", end_plane_uid=None, samples_per_segment=6, require_resolved=False,
    sampling_diagnostics=None,
):
    """Continue one numerical field, retaining physical z and transverse samples."""
    if field.plane.layout_uid != layout_uid:
        raise MissingStudyInput("横向光场尚未配准到目标光路。")
    if field.plane.path_uid != path_uid:
        raise MissingStudyInput("横向光场尚未配准到目标支路。")
    if not 1 <= samples_per_segment <= 32:
        raise ValueError("每段横向测量采样数须在 1 至 32 之间。")
    if (start_plane_uid and start_element_uid) or (end_plane_uid and end_element_uid):
        raise ValueError("每端只能选择一个观察面或元件表面。")
    if start_face not in ("entrance", "exit") or end_face not in ("entrance", "exit"):
        raise ValueError("元件面必须为入口或出口。")
    origin, train, other_color = _ordered_train(layout, path_uid, field.wavelength_nm)
    positions = origin + np.r_[0., np.cumsum([length for _, _, length in train])]
    start = (_plane_for(layout, train, positions, start_plane_uid) if start_plane_uid else
             _face_for(train, positions, start_element_uid, start_face) if start_element_uid else
             _Boundary(0, 0., origin, face="entrance"))
    stop = (_plane_for(layout, train, positions, end_plane_uid) if end_plane_uid else
            _face_for(train, positions, end_element_uid, end_face) if end_element_uid else
            _Boundary(len(train), 0., positions[-1], face="exit"))
    if not math.isclose(field.plane.z_mm, start.z, abs_tol=COORD_TOL_MM, rel_tol=0):
        raise MissingStudyInput("上游横向场的参考坐标与本段起面不重合。")
    if (start.index, start.depth) > (stop.index, stop.depth):
        raise ValueError("横向场顺序传播的终止面位于起始面的上游。")
    if field.plane.element_uid and start.element_uid and field.plane.element_uid != start.element_uid:
        raise MissingStudyInput("同一坐标处的元件面不同，请明确登记场的输入侧。")
    if field.plane.face and start.face and field.plane.element_uid and start.element_uid and field.plane.face != start.face:
        raise MissingStudyInput("横向光场与目标元件的入口或出口侧不一致。")
    if field.plane.plane_uid and start.plane_uid and field.plane.plane_uid != start.plane_uid:
        raise MissingStudyInput("横向光场绑定的观察面与本段起面不同。")
    if start.depth:
        elem, n, _ = train[start.index]
        _, medium, _ = _resolve_element(elem, n, field.wavelength_nm, other_color)
        if medium is None or not math.isclose(field.medium_n, medium, rel_tol=1e-9):
            raise MissingStudyInput("均匀段内部起面需要在同一介质中登记上游光场。")

    values = field.array()
    dx = field.spacing_mm
    coords = _coordinates(field.cells, dx)
    x, y = coords[None, :], coords[:, None]
    frequencies = fftfreq(field.cells, dx)
    fx, fy = frequencies[None, :], frequencies[:, None]
    frequency_squared = fx ** 2 + fy ** 2
    frequency_max = np.maximum(np.abs(fx), np.abs(fy))
    wavelength_mm = field.wavelength_nm * 1e-6
    samples = []
    warnings = []
    sampling_issues = set()
    used_medium = field.medium_n

    def save(z, side=None):
        measurement = field_measurement(values, dx)
        if measurement["edge_fraction"] > 1e-3:
            sampling_issues.add(FieldSamplingInputError.WINDOW)
            warnings.append("横向网格边缘留有显著功率，有限窗口可能影响传播和光斑计量。")
        radii = measurement["radii_mm"]
        if radii and min(radii.values()) < 2 * dx:
            sampling_issues.add(FieldSamplingInputError.PROPAGATION)
            warnings.append("横向网格未充分解析最窄光斑的二阶矩。")
        samples.append({"z_mm": float(z), "side": side, **measurement})

    save(start.z, "entry")
    for i in range(start.index, min(len(train), stop.index + bool(stop.depth))):
        element, index, length = train[i]
        left = start.depth if i == start.index else 0.
        right = stop.depth if i == stop.index else length
        element, index, note = _resolve_element(element, index, field.wavelength_nm, other_color)
        if note:
            warnings.append(note)
        z = float(positions[i] + left)
        if element.clear_aperture and not left:
            values *= aperture_mask(element.clear_aperture, x, y)
            save(z, "after_aperture")
        if (left or right != length) and element.kind != "space":
            raise ValueError("当前横向场方法只能对均匀传播段做深度截取。")
        if right - left and index is None:
            raise MissingStudyInput(f"「{element.name}」缺少当前波长处的折射率。")
        identity = [1., 0., 0., 1.]
        identity_plane = (element.kind == "matrix" and not length and element.matrix_t == identity
                          and element.matrix_s in (None, identity))
        sections = () if identity_plane else paraxial_sections(
            element, field.wavelength_nm, length=right - left, index=index)
        if sections is None:
            raise MissingStudyInput(f"「{element.name}」没有已验证的相干横向场传输模型。")
        for section in sections:
            if isinstance(section, UniformSection):
                if not section.length_mm:
                    continue
                reduced = section.length_mm / section.index
                spectrum = fft2(values)
                spectral_energy = np.abs(spectrum) ** 2
                alias = wavelength_mm * reduced * frequency_max >= field.cells * dx / 2
                if float(spectral_energy[alias].sum()) > 1e-3 * float(spectral_energy.sum()):
                    warnings.append("频谱占据了长距离传播的未解析频率。请扩大横向窗口或提高网格采样。")
                for sample in range(1, samples_per_segment + 1):
                    distance = reduced * sample / samples_per_segment
                    effective_frequency = frequency_squared + (section.tangential_scale - 1) * fx**2
                    values = ifft2(spectrum * fresnel_transfer(effective_frequency, wavelength_mm, distance))
                    save(z + section.length_mm * sample / samples_per_segment)
                z += section.length_mm
                used_medium = section.index
            elif isinstance(section, QuadraticSurface):
                nyquist = wavelength_mm / (2 * dx)
                high_slope = np.maximum(np.abs(section.tangential * x), np.abs(section.sagittal * y)) >= min(nyquist, 0.15)
                density = np.abs(values) ** 2
                outside, total = float(density[high_slope].sum()), float(density.sum())
                if outside > 1e-3 * total:
                    warnings.append("二次相位超出受照区域的近轴或网格相位范围。")
                    # A later propagation may fail the edge test before warnings can be returned.
                    # Only a grid-limited slope offers evidence for retrying with finer sampling.
                    if sampling_diagnostics is not None and nyquist < 0.15:
                        sampling_diagnostics["phase_alias_fraction"] = max(
                            sampling_diagnostics.get("phase_alias_fraction", 0.), outside / total)
                values *= np.exp(1j * math.pi / wavelength_mm * (section.tangential * x ** 2 + section.sagittal * y ** 2))
                values = magnify_field(values,coords,section.tangential_magnification)
                save(z, "after_surface")
            else:
                raise ValueError("光路包含未支持的横向复场传输算子。")
    notes = tuple(dict.fromkeys([*field.model_notes, *warnings]))
    result = SampledField.from_array(values, wavelength_nm=field.wavelength_nm, spacing_mm=dx,
                                     medium_n=used_medium if stop.depth else 1.,
                                     plane=SampledPlane(layout_uid=layout_uid, path_uid=path_uid, z_mm=stop.z,
                                                        element_uid=stop.element_uid, face=stop.face, plane_uid=stop.plane_uid),
                                     model_notes=notes)
    # Standalone propagation returns diagnostics. Chain publication requires both
    # tests to pass, with the window check taking precedence if both failed.
    if require_resolved and FieldSamplingInputError.WINDOW in sampling_issues:
        raise FieldSamplingInputError(FieldSamplingInputError.WINDOW, "空间传播未通过横向采样和视场检查。光场抵达边缘。")
    if require_resolved and FieldSamplingInputError.PROPAGATION in sampling_issues:
        raise FieldSamplingInputError(FieldSamplingInputError.PROPAGATION, "空间传播未通过横向采样和视场检查。采样间距过大。")
    return result, samples, list(dict.fromkeys(warnings))
