"""Single-colour pulse fluence at a registered optical surface and condition-matched LIDT comparison."""
import math
from typing import Literal

import numpy as np
from pydantic import Field, model_validator

from ..study_api import StrictInput, Study
from .nonlinear_power import Note, Positive, PowerWaveform, WAVEFORM_PORT, _integral

Profile = Literal["gaussian_1e2", "uniform_ellipse"]


class Exposure(StrictInput):
    optic: Note = Field(title="受光面、材料和镀膜标识")
    profile: Profile = Field(title="光斑模型与半径定义")
    radius_x_mm: Positive = Field(title="样品面水平半径 / mm")
    radius_y_mm: Positive = Field(title="样品面垂直半径 / mm")
    repetition_hz: Positive = Field(title="重复频率 / Hz")
    pulses_per_site: int = Field(ge=1, title="每个位置照射脉冲数")
    incidence_deg: float = Field(ge=0,lt=90,title="入射角 / °")
    polarization: Note = Field(title="入射偏振和表面参考轴")


class Rating(Exposure):
    source: Note = Field(title="对应器件的测试记录或厂商依据")
    wavelength_nm: Positive = Field(title="测试波长 / nm")
    fwhm_ns: tuple[Positive,Positive] = Field(title="测试资料覆盖的强度 FWHM 范围 / ns")
    peak_fluence_j_cm2: Positive = Field(title="同一光斑定义下的峰值 LIDT / (J/cm²)")
    @model_validator(mode="after")
    def ordered(self):
        if self.fwhm_ns[1]<self.fwhm_ns[0]:
            raise ValueError("测试宽度上限必须大于或等于下限。")
        return self


class SurfaceLoad(StrictInput):
    waveform: PowerWaveform = Field(title="样品面的一次完整单色脉冲或单脉冲周期")
    operating: Exposure = Field(title="实际工况")
    threshold: Rating | None = Field(default=None,title="可选的同条件实测阈值")
    registration_basis: Note = Field(title="脉冲窗口、表面光斑、偏振、清洁状态及试验匹配依据")


def surface_load(p):
    waves = p.waveform.channels
    if len(waves) != 1:
        raise ValueError("本方法处理单色单通道表面负荷，多色共同损伤需对应的联合试验。")
    wave, op = waves[0], p.operating
    t=np.array(p.waveform.time_ns)
    power=np.array(wave.power_w)
    peak=float(power.max())
    if peak<=0 or power[0]>=.5*peak or power[-1]>=.5*peak:
        raise ValueError("输入必须包含单个非零完整脉冲和两侧半高点。")
    above=power>=.5*peak
    starts=np.flatnonzero(~above[:-1] & above[1:])
    ends=np.flatnonzero(above[:-1] & ~above[1:])
    if len(starts)!=1 or len(ends)!=1:
        raise ValueError("输入有多个脉冲或半高区域，需提供单个脉冲的确认窗口。")
    def crossing(i):
        return float(t[i]+(.5*peak-power[i])*(t[i+1]-t[i])/(power[i+1]-power[i]))
    fwhm=crossing(ends[0])-crossing(starts[0])
    energy=_integral(t,power)
    area=math.pi*op.radius_x_mm*op.radius_y_mm*.01
    multiplier=2 if op.profile=="gaussian_1e2" else 1
    fluence=energy*multiplier/area
    issues=[]
    threshold=p.threshold
    if threshold is None:
        issues.append("缺少该受光面与脉冲工况下的损伤阈值。")
    else:
        for field in Exposure.model_fields:
            operating_value, test_value=getattr(op,field),getattr(threshold,field)
            same=(math.isclose(operating_value,test_value,rel_tol=1e-8) if isinstance(operating_value,float)
                  else operating_value==test_value)
            if not same:
                issues.append(f"实际工况与阈值测试不匹配：{Exposure.model_fields[field].title}")
        if not math.isclose(wave.wavelength_nm,threshold.wavelength_nm,rel_tol=1e-8):
            issues.append("波长与阈值测试不匹配。")
        if not threshold.fwhm_ns[0]<=fwhm<=threshold.fwhm_ns[1]:
            issues.append("实算脉冲 FWHM 超出阈值资料的覆盖区间。")
    ratio=None if issues else fluence/threshold.peak_fluence_j_cm2
    return {"status":"partial" if issues else "completed", "pulse_energy_j":float(energy),"fwhm_ns":fwhm,
            "peak_fluence_j_cm2":float(fluence),"peak_irradiance_w_cm2":peak*multiplier/area,
            "threshold_ratio":ratio,"threshold_state":"unassessed" if issues else
            ("at_or_above_test_threshold" if ratio>=1 else "below_test_threshold"),
            "warnings":issues or (["计算峰值通量已达到或超过所给实测阈值。"] if ratio>=1 else []),
            "assumptions":[p.registration_basis,"光斑两半径在受光面定义，沿脉冲不变；按原时间网格积分。低于所给阈值只表示该试验条件下的数值比较。"]}


SURFACE_LOAD=Study("compare_pulse_surface_load","单脉冲表面通量与损伤阈值核对","1",
    "由样品面单色功率波形和椭圆光斑计算峰值通量、辐照度；对照相同器件及试验条件的LIDT。缺参或条件不符保留负荷，阈值比较留空。",
    SurfaceLoad,surface_load,metrics={"peak_fluence_j_cm2":"峰值通量 / J·cm⁻²","peak_irradiance_w_cm2":"峰值辐照度 / W·cm⁻²",
        "fwhm_ns":"实际 FWHM / ns","threshold_ratio":"实际通量 / 实测阈值","threshold_state":"阈值比较"},
    input_ports={"waveform":WAVEFORM_PORT},keywords=("LIDT","损伤","非线性晶体","阈值","峰值通量","脉冲","风险"))
