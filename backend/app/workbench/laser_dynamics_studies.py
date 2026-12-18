"""Discoverable deterministic four-level laser studies, shared by UI and Agent."""
import math
from pydantic import Field, PrivateAttr, model_validator
from typing import Literal
from ..study_api import Port, StrictInput, Study
from ..physics.gain_medium import (
    PRESET_TO_RATE_FIELDS,
    apply_medium_preset_to_input,
    build_resolved_material,
    resolve_medium_preset,
)
from ..physics.laser_dynamics import active_q_switch, saturated_cw
from .project_outputs import OUTGOING_POWER, WAVELENGTH, at_wavelength
from .chain_ports import ABSORPTION_FRACTION
from .gain_medium import GainMedium


class SaturatedCW(GainMedium):
    medium_preset: str | None = Field(default=None, title="内置增益介质预设（如 'Nd:YVO4 (a-cut, 1 at%, π)'、'Nd:YAG'；显式参数优先）")
    _preset_meta: dict | None = PrivateAttr(default=None)
    cavity_passes: Literal[1,2] = Field(default=2,title="每往返通过增益介质的次数")
    pump_power_w: float = Field(default=30,ge=0,le=1e5,title="入射连续泵浦功率 / W")
    absorption_fraction: float = Field(default=.8,ge=0,le=1,title="泵浦吸收份额")
    pump_mode_fraction: float = Field(default=1,ge=0,le=1,title="吸收功率中进入有效模体积的份额")
    pump_nm: float = Field(default=808,gt=0,le=1e6,title="泵浦波长 / nm")
    signal_nm: float = Field(default=1064,gt=0,le=1e6,title="激光波长 / nm")
    emission_cm2: float = Field(default=2.8e-19,gt=0,le=1e-14,title="受激发射截面 / cm²")
    lifetime_us: float = Field(default=230,gt=0,le=1e7,title="有效上能级寿命 / µs")
    pump_yield: float = Field(default=1,ge=0,le=1,title="吸收光子至上能级的量子产额")
    area_mm2: float = Field(default=math.pi*.3**2,gt=1e-8,le=1e5,title="均匀有效模面积 / mm²")
    gain_length_mm: float = Field(default=10,gt=0,le=1e4,title="增益介质长度 / mm")
    ion_density_cm3: float = Field(default=1.38e20,gt=0,le=1e23,title="有效激光离子密度 / cm⁻³")
    cavity_optical_length_mm: float = Field(default=200,gt=.1,le=1e6,title="谐振腔单程光程 / mm")
    output_coupler_transmission: float = Field(default=.1,gt=0,lt=1,title="输出镜功率透过率")
    roundtrip_passive_loss: float = Field(default=.02,ge=0,lt=1,title="其他往返功率损耗")
    basis: str = Field(default="", max_length=3000,title="工况、来源与默认假设")

    @model_validator(mode="wrap")
    @classmethod
    def _apply_preset(cls, data, handler):
        if isinstance(data, dict) and data.get("medium_preset"):
            updated, meta = apply_medium_preset_to_input(data, PRESET_TO_RATE_FIELDS, set(cls.model_fields))
            obj = handler(updated)
            obj._preset_meta = meta
            return obj
        return handler(data)

    @model_validator(mode="after")
    def valid_physics(self):
        if self.medium_preset and self._preset_meta is None:
            canonical, card = resolve_medium_preset(self.medium_preset)
            self._preset_meta = {
                "requested": self.medium_preset,
                "preset": canonical,
                "basis": card.get("basis", ""),
                "sources": list(card.get("sources") or []),
            }
        if self.signal_nm < self.pump_nm:
            raise ValueError("此单泵浦光子四能级模型要求激光波长不短于泵浦波长；不包含上转换。")
        if self.gain_length_mm > self.cavity_optical_length_mm:
            raise ValueError("增益介质物理长度不能超过谐振腔单程光程。")
        return self


class ActiveQSwitch(SaturatedCW):
    repetition_rate_hz: float = Field(default=1e4,gt=0,le=1e7,title="重复频率 / Hz")
    q_open_loss: float = Field(default=.01,ge=0,lt=1,title="开启时 Q 开关往返损耗")
    q_closed_loss: float = Field(default=.9,gt=0,lt=1,title="闭合时 Q 开关往返损耗")
    q_opening_ns: float = Field(default=10,gt=0,le=1e8,title="Q 开关开启时间 / ns")
    q_hold_open_ns: float = Field(default=400,gt=0,le=1e8,title="低损耗保持时间 / ns")
    q_closing_ns: float = Field(default=10,gt=0,le=1e8,title="Q 开关关闭时间 / ns")
    spontaneous_beta: float = Field(default=1e-8,ge=0,le=1,title="自发辐射耦合到该模的比例")
    seed_photons: float = Field(default=0,ge=0,le=1e20,title="每次开启注入的种子光子数",description="外来种子能量计入守恒账本；零种子且 β=0 时不会自启动。")
    max_periods: int = Field(default=60,ge=2,le=200,title="最大稳态迭代周期")
    periodic_tolerance: float = Field(default=1e-5,ge=1e-8,le=1e-2,title="周期边界与能量相对收敛阈值")
    rtol: float = Field(default=1e-7,ge=1e-10,le=1e-3,title="ODE 相对容差")
    max_step_ns: float = Field(default=2,ge=.02,le=20,title="Q 开启阶段最大步长 / ns")
    verify_numerics: bool = Field(default=True,title="最终周期步长减半复核",description="关闭时结果标为 partial，不可宣称最终数值收敛。")

    @model_validator(mode="after")
    def valid_switch(self):
        if self.q_closed_loss <= self.q_open_loss:
            raise ValueError("Q 开关闭态损耗必须大于开启损耗。")
        switching=self.q_opening_ns+self.q_hold_open_ns+self.q_closing_ns
        if switching>=1e9/self.repetition_rate_hz:
            raise ValueError("开启、保持、关闭的总时长必须短于一个重复周期，留出高损耗储能时间。")
        if switching/self.max_step_ns>25000:
            raise ValueError("单周期开关阶段超过 25000 个时间步；请合理增大步长或缩短开门时长。")
        return self


CW_MATERIAL_FIELDS = ("emission_cm2", "lifetime_us", "ion_density_cm3", "pump_nm", "signal_nm")
CW_TRACKED_DEFAULTS = (
    "emission_cm2", "lifetime_us", "ion_density_cm3", "pump_nm", "signal_nm",
    "absorption_fraction", "pump_mode_fraction", "pump_yield", "area_mm2",
    "gain_length_mm", "cavity_optical_length_mm", "output_coupler_transmission",
    "roundtrip_passive_loss",
)


def _attach_default_audit(args, result):
    explicit = set(args.model_fields_set)
    defaults_used = [k for k in CW_TRACKED_DEFAULTS if k in type(args).model_fields and k not in explicit]
    canonical_preset, resolved_material, preset_applied = build_resolved_material(args, getattr(args, "_preset_meta", None))
    out = dict(result)
    out["medium_preset"] = canonical_preset
    out["resolved_material"] = resolved_material
    out["defaults_used"] = defaults_used
    if preset_applied:
        out["medium_preset_applied"] = preset_applied
    defaulted_mat = [k for k in ("emission_cm2", "lifetime_us", "ion_density_cm3") if k not in explicit]
    if defaulted_mat and not getattr(args, "medium_preset", None):
        warnings = list(out.get("warnings") or [])
        warnings.append(
            "Default warning: omitted material fields used built-in Nd:YAG defaults "
            f"({', '.join(defaulted_mat)}). Pass explicit constants or medium_preset for other gain media."
        )
        out["warnings"] = warnings
    return out


def cw_power_curve(args):
    result = saturated_cw(args)
    # Keep the same material, temperature and cavity through the entire sweep.
    pump = [i * args.pump_power_w / 32 for i in range(33)]
    powers = [saturated_cw(args.model_copy(update={"pump_power_w": value}))["output_power_w"] for value in pump]
    return _attach_default_audit(args, {**result, "power_curve": {"pump_w": pump, "output_w": powers}})


def run_active_q_switch(args):
    return _attach_default_audit(args, active_q_switch(args))


CW_POWER=at_wavelength(OUTGOING_POWER.model_copy(update={"label":"连续波模型输出功率"}),"signal_nm")
AVERAGE_POWER=at_wavelength(Port(quantity="laser.time-averaged-output-power",label="调 Q 周期平均输出功率（不可替代瞬时功率）",unit="W",scale=1),"signal_nm")
LASER_DYNAMICS_STUDIES=(
    Study("cw_saturated_output","四能级连续波饱和输出","1",
          "由泵浦光子数、模体积、寿命、受激截面和腔损耗求阈值及反转钳制后的连续输出，附完整能量账本。",
          SaturatedCW,cw_power_curve,
          {"output_power_w":"连续输出 / W","threshold_pump_w":"入射泵浦阈值 / W","slope_efficiency":"模型斜率效率"},
          chart=("入射泵浦 / W", "输出功率 / W", [("连续输出", "power_curve.pump_w", "power_curve.output_w", "lines")]),
          input_ports={"pump_power_w":at_wavelength(OUTGOING_POWER,"pump_nm"),"pump_nm":WAVELENGTH,"signal_nm":WAVELENGTH,
                       "absorption_fraction":ABSORPTION_FRACTION},
          output_ports={"output_power_w":CW_POWER,"signal_nm":WAVELENGTH},keywords=("CW","连续","Nd:YAG","gain","saturation","饱和","输出功率","阈值")),
    Study("active_q_switch","四能级主动调 Q 周期动力学","1",
          "积分反转与腔内光子速率方程，求真实周期波形、峰值、FWHM 和脉冲能量；检查周期稳态、步长独立性与能量守恒。",
          ActiveQSwitch,run_active_q_switch,
          {"average_power_w":"平均输出 / W","pulse_energy_j":"单脉冲能量 / J","peak_power_w":"峰值功率 / W",
           "fwhm_ns":"脉宽 FWHM / ns","threshold_pump_w":"低损耗态泵浦阈值 / W","periods":"周期数"},
          chart=("相对 Q 开启时刻 / ns","输出功率 / W",[("脉冲局部波形","pulse_waveform.time_ns","pulse_waveform.power_w","lines")]),
          plots={"完整周期":("相对 Q 开启时刻 / ns","输出功率 / W",[("全周期波形","waveform.time_ns","waveform.power_w","lines")]),
                 "储能反转":("相对 Q 开启时刻 / ns","反转 / 低损耗阈值",[("反转","waveform.time_ns","waveform.inversion","lines")]),
                 "开关损耗":("相对 Q 开启时刻 / ns","往返损耗份额",[("损耗","waveform.time_ns","waveform.roundtrip_loss","lines")])},
          table=("convergence_log",{"period":"周期","boundary_relative_change":"状态变化",
                                    "pulse_energy_relative_change":"能量变化","cycle_output_energy_j":"周期能量 / J",
                                    "energy_relative_residual":"守恒残差"}),
          input_ports={"pump_power_w":at_wavelength(OUTGOING_POWER,"pump_nm"),"pump_nm":WAVELENGTH,"signal_nm":WAVELENGTH,
                       "absorption_fraction":ABSORPTION_FRACTION},
          output_ports={"average_power_w":AVERAGE_POWER,
                        "power_waveform":Port(quantity="laser.power-waveform",label="全周期输出功率波形",unit="W",scale=1,shape="state"),
                        "pulse_energy_j":Port(quantity="laser.predicted-pulse-energy",label="单脉冲能量",unit="J",scale=1),
                        "fwhm_ns":Port(quantity="laser.predicted-pulse-fwhm",label="调 Q 脉宽",unit="ns",scale=1e-9)},
          keywords=("Q-switch","主动调Q","调 Q","Nd:YAG","pulse","脉冲","波形","峰值","速率方程")),
)
