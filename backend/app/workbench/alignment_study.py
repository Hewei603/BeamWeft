from typing import Annotated, Literal
from pydantic import Field, model_validator
from ..physics.misalignment import cavity_misalignment
from ..physics.laser_metrics import findlay_clay,caird
from ..study_api import StrictInput,Study
from .optics import OpticalSystem
from .thermo_laser_study import CoupledLaserScan, run_coupled_scan

# Bind coupled-scan runner on CoupledLaserScan so app.physics.misalignment stays zero-workbench-dependency.
CoupledLaserScan._run_coupled_scan = staticmethod(run_coupled_scan)


class Cavity(OpticalSystem):
    mode: Literal["standing_wave","ring"] = "standing_wave"


class Perturbation(StrictInput):
    uid: str = Field(title="失调元件 uid（使用 thermal_cavity 时后镜为 'hr'、输出镜为 'oc'、热透镜为 'thermal_lens'）")
    tilt_t_urad: float = Field(default=0., title="切向倾斜 / µrad")
    tilt_s_urad: float = Field(default=0., title="弧矢倾斜 / µrad")
    tilt_t_mrad: float = Field(default=0., title="切向倾斜 / mrad（与 tilt_t_urad 叠加）")
    tilt_s_mrad: float = Field(default=0., title="弧矢倾斜 / mrad（与 tilt_s_urad 叠加）")
    decenter_t_um: float = Field(default=0., title="切向偏心 / µm")
    decenter_s_um: float = Field(default=0., title="弧矢偏心 / µm")


class Alignment(StrictInput):
    system: Cavity | None = Field(default=None, title="谐振腔光路模型（提供 thermal_cavity 时可留空）")
    thermal_cavity: CoupledLaserScan | None = Field(
        default=None,
        title="可选热腔工况（自动求解收敛热透镜，并在晶体中点插入热透镜后算热态失调；元件 uid 为 'hr'、'oc'、'thermal_lens'）",
    )
    thermal_pump_index: int = Field(default=0, ge=0, title="采用 thermal_cavity 中第几个泵浦工况（默认 0）")
    thermal_focal_mm: float | None = Field(default=None, title="可选：在 system 增益晶体中点注入的热透镜空气等效焦距 / mm")
    gain_uid: str | None = Field(default=None, title="配合 thermal_focal_mm 使用的增益晶体元件 uid")
    errors: list[Perturbation] = Field(default_factory=list, title="失调扰动列表")
    probe_positions_mm: list[Annotated[float, Field(ge=0)]] = Field(
        default_factory=list, max_length=64,
        title="任意轴向探针位置列表（距后镜 / mm），直接输出光轴横向偏移量（mm 与 µm）",
    )
    output_uid: str | None = Field(default=None, title="灵敏度输出参考元件 uid（默认末元件）")

    @model_validator(mode="after")
    def require_system_or_thermal(self):
        if self.system is None and self.thermal_cavity is None:
            raise ValueError("请提供谐振腔光路 system，或提供热腔工况 thermal_cavity。")
        return self


class ThresholdPoint(StrictInput):
    output_coupler_T_pct: float = Field(ge=0,lt=100)
    threshold_pump: float = Field(ge=0)


class SlopePoint(StrictInput):
    output_coupler_T_pct: float = Field(gt=0,lt=100)
    slope_efficiency: float = Field(gt=0,le=1)


class Thresholds(StrictInput):
    series: list[ThresholdPoint] = Field(min_length=2)


class Slopes(StrictInput):
    series: list[SlopePoint] = Field(min_length=2)


def _metrics(p,func):
    series=[item.model_dump() for item in p.series]
    result=func(series)
    return {"status":"completed" if result and result.get("applicable") else "partial","series":series,**(result or {})}


def findlay(p):return _metrics(p,findlay_clay)


def caird_loss(p):return _metrics(p,caird)


def _run_misalignment(p):
    return cavity_misalignment(p, coupled_scan_fn=run_coupled_scan, cavity_cls=Cavity)


ALIGNMENT_STUDIES=(
    Study("analyze_cavity_misalignment","腔轴失调灵敏度","1","增广射线矩阵计算闭轨光轴、指向灵敏度和高斯截光。",
          Alignment,_run_misalignment,
          chart=("腔镜与轴","输出偏移灵敏度 / (mm/µrad)",[("灵敏度","sensitivity_plot.labels","sensitivity_plot.value","bar")]),
          plots={"透镜偏心":("透镜与轴","输出偏移灵敏度 / (mm/µm)",[("灵敏度","decenter_plot.labels","decenter_plot.value","bar")]),
                 "闭轨光轴":("位置 / mm","光轴偏移 / mm",[(s,"trajectory.*.z_mm",f"trajectory.*.offset_{s}_mm","lines") for s in ("t","s")])},
          table=("sensitivity",{"uid":"元件","axis":"轴","parameter":"物理量","offset_mm_per_unit":"偏移灵敏度","angle_mrad_per_unit":"指向灵敏度"})),
    Study("findlay_clay_analysis","阈值损耗拟合","1","Findlay–Clay 多输出镜阈值分析。",Thresholds,findlay,
          chart=("透过率 / %","泵浦阈值 / W",[("阈值","series.*.output_coupler_T_pct","series.*.threshold_pump","markers"),
                                                   ("拟合","fit.x","fit.y","lines")])),
    Study("caird_analysis","斜率损耗拟合","1","Caird 多输出镜斜率效率分析。",Slopes,caird_loss,
          chart=("透过率 / %","斜率效率",[("效率","series.*.output_coupler_T_pct","series.*.slope_efficiency","markers")]),
          plots={"Caird 拟合":("1/T","1/η",[("测量","reciprocal.x","reciprocal.y","markers"),
                                           ("拟合","fit.x","fit.y","lines")])})
)
