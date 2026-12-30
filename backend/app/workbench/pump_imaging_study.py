"""Fiber-coupled pump imaging study wrapping the desktop design propagation model."""
from __future__ import annotations

import math

from pydantic import Field, model_validator

from ..physics import beam
from ..study_api import Port, StrictInput, Study
from .chain_ports import PUMP_RADIUS
from .project_outputs import LENGTH, WAVELENGTH


def pump_prediction(values, f1, f2, *, observation_z_mm=None):
    """Axisymmetric paraxial second-moment pump propagation through two thin lenses and flat crystal faces."""
    radius = values["pump_exit_waist_radius_um"] / 1000
    angle = values["pump_farfield_half_angle_mrad"] / 1000
    effective_wavelength = math.pi * radius * angle * 1e6
    actual_wavelength = values["pump_wavelength_nm"]
    quality = effective_wavelength / actual_wavelength
    if quality < 1 - 8 * math.ulp(1.0):
        return None, "实测束腰半径与发散半角给出的 M² 小于 1，请核对半径／直径、半角／全角及测量平面。"
    quality = max(1.0, quality)
    effective_wavelength = quality * actual_wavelength
    z = values["source_z_mm"]
    front = values["crystal_front_mm"]
    rear = front + values["crystal_length_mm"]
    if not z < values["collimator_z_mm"] < values["focus_lens_z_mm"] < front:
        return None, "固定元件位置没有沿传播方向依次经过出光端、准直镜、聚焦镜与晶体。"
    n = values["pump_index"]
    q = complex(0, radius / angle)
    medium = 1
    rows = [{"z_mm": z, "w_mm": radius}]
    observed_radius = None
    for plane, transform, next_index in (
        (values["collimator_z_mm"], beam.thin_lens(f1), 1),
        (values["focus_lens_z_mm"], beam.thin_lens(f2), 1),
        (front, beam.interface_flat(1, n), n),
        (rear, beam.interface_flat(n, 1), 1),
    ):
        offsets = {i * (plane - z) / 32 for i in range(1, 33)}
        if 0 < -q.real < plane - z:
            offsets.add(-q.real)
        if observation_z_mm is not None and z <= observation_z_mm <= plane:
            observed_radius = beam.w_from_q(q + (observation_z_mm - z), effective_wavelength, medium)
        for dz in sorted(offsets):
            rows.append({"z_mm": plane if dz == plane - z else z + dz,
                         "w_mm": beam.w_from_q(q + dz, effective_wavelength, medium)})
        q = beam.propagate_q(transform, q + (plane - z))
        z, medium = plane, next_index
    prediction = {"points": rows, "m2": quality,
                  "minimum_inside_crystal": min((row for row in rows if front <= row["z_mm"] <= rear),
                                                key=lambda row: row["w_mm"])}
    if observation_z_mm is not None:
        prediction["radius_at_observation_mm"] = observed_radius
    return prediction, None


class FiberPumpImaging(StrictInput):
    pump_wavelength_nm: float = Field(default=808.0, gt=0, title="泵浦波长 / nm")
    core_diameter_um: float | None = Field(
        default=None, gt=0,
        title="光纤纤芯直径 / µm（满芯填充近似：出射半径 = core/2，远场半角 = NA）",
    )
    fiber_na: float | None = Field(default=None, gt=0, lt=1, title="光纤数值孔径 NA")
    exit_waist_radius_um: float | None = Field(
        default=None, gt=0,
        title="出射端等效二阶矩束腰半径 / µm（留空时由 core_diameter_um / 2 给出）",
    )
    farfield_half_angle_mrad: float | None = Field(
        default=None, gt=0,
        title="出射端远场发散半角 / mrad（留空时由 fiber_na × 1000 给出）",
    )
    source_z_mm: float = Field(default=0.0, title="光纤出光端面位置 z / mm")
    collimator_z_mm: float = Field(title="准直镜位置 z / mm")
    collimator_f_mm: float = Field(gt=0, title="准直镜焦距 f1 / mm")
    focus_lens_z_mm: float = Field(title="聚焦镜位置 z / mm")
    focus_f_mm: float = Field(gt=0, title="聚焦镜焦距 f2 / mm")
    crystal_front_mm: float = Field(title="晶体前端面位置 z / mm")
    crystal_length_mm: float = Field(gt=0, title="晶体长度 / mm")
    pump_index: float = Field(default=1.82, ge=1.0, title="晶体在泵浦波长下的折射率 n")
    observation_z_mm: float | None = Field(default=None, title="可选观察面轴向位置 z / mm")

    @model_validator(mode="after")
    def check_launch_and_order(self):
        if self.exit_waist_radius_um is None and self.core_diameter_um is None:
            raise ValueError("请提供光纤纤芯直径 core_diameter_um 或出射束腰半径 exit_waist_radius_um。")
        if self.farfield_half_angle_mrad is None and self.fiber_na is None:
            raise ValueError("请提供光纤数值孔径 fiber_na 或远场发散半角 farfield_half_angle_mrad。")
        if not (self.source_z_mm < self.collimator_z_mm < self.focus_lens_z_mm < self.crystal_front_mm):
            raise ValueError(
                "元件轴向位置须满足 source_z_mm < collimator_z_mm < focus_lens_z_mm < crystal_front_mm。"
            )
        return self


def run_fiber_pump_imaging(args: FiberPumpImaging) -> dict:
    w0_um = args.exit_waist_radius_um if args.exit_waist_radius_um is not None else args.core_diameter_um / 2.0
    angle_mrad = args.farfield_half_angle_mrad if args.farfield_half_angle_mrad is not None else args.fiber_na * 1000.0
    values = {
        "pump_wavelength_nm": args.pump_wavelength_nm,
        "pump_exit_waist_radius_um": w0_um,
        "pump_farfield_half_angle_mrad": angle_mrad,
        "source_z_mm": args.source_z_mm,
        "collimator_z_mm": args.collimator_z_mm,
        "focus_lens_z_mm": args.focus_lens_z_mm,
        "crystal_front_mm": args.crystal_front_mm,
        "crystal_length_mm": args.crystal_length_mm,
        "pump_index": args.pump_index,
    }
    pred, err = pump_prediction(
        values,
        args.collimator_f_mm,
        args.focus_f_mm,
        observation_z_mm=args.observation_z_mm,
    )
    if err:
        raise ValueError(err)

    front = args.crystal_front_mm
    rear = front + args.crystal_length_mm
    points = pred["points"]
    front_row = min(points, key=lambda r: abs(r["z_mm"] - front))
    rear_row = min(points, key=lambda r: abs(r["z_mm"] - rear))
    min_row = pred["minimum_inside_crystal"]
    magnification = args.focus_f_mm / args.collimator_f_mm
    geom_radius_um = w0_um * magnification

    result = {
        "status": "completed",
        "w_min_mm": min_row["w_mm"],
        "w_min_um": min_row["w_mm"] * 1000.0,
        "z_min_mm": min_row["z_mm"],
        "w_front_mm": front_row["w_mm"],
        "w_front_um": front_row["w_mm"] * 1000.0,
        "w_rear_mm": rear_row["w_mm"],
        "w_rear_um": rear_row["w_mm"] * 1000.0,
        "m2": pred["m2"],
        "magnification": magnification,
        "geometric_core_image_radius_mm": geom_radius_um / 1000.0,
        "geometric_core_image_radius_um": geom_radius_um,
        "launch_used": {
            "exit_waist_radius_um": w0_um,
            "farfield_half_angle_mrad": angle_mrad,
            "model": (
                "filled_core_paraxial (w0 = core_diameter/2, theta = NA)"
                if args.exit_waist_radius_um is None and args.farfield_half_angle_mrad is None
                else "explicit_second_moment_launch"
            ),
        },
        "profile": {
            "z_mm": [r["z_mm"] for r in points],
            "w_mm": [r["w_mm"] for r in points],
            "w_um": [r["w_mm"] * 1000.0 for r in points],
        },
        "assumptions": [
            "轴对称近轴二阶矩传输，空气中两片薄透镜与平面晶体端面（n=pump_index）。",
            "与桌面端泵浦成像模型 assessment.pump_prediction 共用同一套求解器，不含球差、色差与孔径衍射。",
        ],
    }
    if args.observation_z_mm is not None and pred.get("radius_at_observation_mm") is not None:
        result["radius_at_observation_mm"] = pred["radius_at_observation_mm"]
        result["radius_at_observation_um"] = pred["radius_at_observation_mm"] * 1000.0
    return result


FIBER_PUMP_IMAGING = Study(
    "fiber_pump_imaging",
    "光纤耦合泵浦双透镜成像",
    "1",
    "由光纤芯径/NA（或出射束腰与发散半角）、准直镜与聚焦镜焦距及晶体位置，计算晶体内泵浦光斑包络、最小束腰位置、前端面半径与 M²。",
    FiberPumpImaging,
    run_fiber_pump_imaging,
    metrics={
        "w_min_um": "晶体内最小泵浦半径 / µm",
        "z_min_mm": "最小束腰位置 / mm",
        "w_front_um": "晶体前端面半径 / µm",
        "m2": "泵浦光束 M²",
    },
    input_ports={"pump_wavelength_nm": WAVELENGTH},
    output_ports={
        "w_min_mm": PUMP_RADIUS,
        "z_min_mm": LENGTH,
        "w_front_mm": Port(quantity="optics.pump-front-radius", label="晶体前端面泵浦半径", unit="mm", scale=0.001),
    },
    chart=("轴向位置 z / mm", "泵浦光斑半径 / µm", [("泵浦半径", "profile.z_mm", "profile.w_um", "lines")]),
    keywords=("fiber", "pump", "NA", "光纤", "泵浦", "成像", "耦合", "准直", "聚焦", "core"),
)
