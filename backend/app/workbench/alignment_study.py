from typing import Literal
from pydantic import Field
from ..physics.misalignment import cavity_misalignment
from ..physics.laser_metrics import findlay_clay,caird
from ..study_api import StrictInput,Study
from .optics import OpticalSystem


class Cavity(OpticalSystem):
    mode: Literal["standing_wave","ring"] = "standing_wave"


class Perturbation(StrictInput):
    uid: str
    tilt_t_urad: float = 0.
    tilt_s_urad: float = 0.
    decenter_t_um: float = 0.
    decenter_s_um: float = 0.


class Alignment(StrictInput):
    system: Cavity
    errors: list[Perturbation] = Field(default_factory=list)
    output_uid: str | None = None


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


ALIGNMENT_STUDIES=(
    Study("analyze_cavity_misalignment","腔轴失调灵敏度","1","增广射线矩阵计算闭轨光轴、指向灵敏度和高斯截光。",
          Alignment,cavity_misalignment,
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
