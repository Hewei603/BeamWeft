"""One-pulse four-level Frantz-Nodvik study with native waveform connections."""
import math
from pydantic import Field,model_validator
from ..study_api import StrictInput,Study,Port
from ..physics.pulse_amplifier import amplify_pulse
from .nonlinear_power import PowerWaveform,WAVEFORM_PORT
from .gain_medium import GainMedium
from .stage_waveforms import GAIN_RATIO
from .project_outputs import LENGTH


class FrantzNodvik(GainMedium):
    waveform:PowerWaveform=Field(title="入射单波长功率波形")
    gain_wavelength_nm:float=Field(default=1064,gt=0,title="受激截面所对应信号波长 / nm")
    small_signal_power_gain:float=Field(default=3,ge=1,le=1e12,title="脉冲到达时小信号功率增益 G₀")
    area_mm2:float=Field(default=math.pi*.3**2,gt=0,le=1e5,title="均匀有效面积 / mm²")
    emission_cm2:float=Field(default=2.8e-19,gt=0,le=1e-14,title="有效受激截面 / cm²")
    gain_length_mm:float=Field(default=10,gt=0,le=1e4,title="增益介质长度 / mm")
    ion_density_cm3:float=Field(default=1.38e20,gt=0,le=1e23,title="有效激光离子密度 / cm⁻³")
    lifetime_us:float=Field(default=230,gt=0,le=1e7,title="上能级寿命 / µs")
    lower_state_relaxation_ns:float=Field(default=.2,gt=0,le=1e6,title="所采用下能级弛豫时间 / ns",description="用于四能级近似的适用性检查；实际材料需有依据。")
    input_transmission:float=Field(default=1,ge=0,le=1,title="增益段入口被动功率透过率")
    output_transmission:float=Field(default=1,ge=0,le=1,title="增益段出口被动功率透过率")
    pump_during_pulse_w:float=Field(default=0,ge=0,title="脉冲期间补泵 / W",description="本方法不含补泵，只接受0；初始储能由G₀给定。")
    repetition_rate_hz:float|None=Field(default=None,gt=0,title="重复频率 / Hz")
    equilibrium_power_gain:float|None=Field(default=None,ge=1,title="脉冲间泵浦平衡增益")
    energy_tolerance:float=Field(default=1e-5,ge=1e-7,le=1e-3,title="输出波形能量积分相对容差")
    basis: str = Field(default="", max_length=3000,title="材料与初始反转依据")

    @model_validator(mode="after")
    def scope(self):
        if len(self.waveform.channels)!=1:
            raise ValueError("本放大级只接受一个波长通道；不假定其他波长透明或共享同一增益。")
        if not math.isclose(self.gain_wavelength_nm,self.waveform.channels[0].wavelength_nm,rel_tol=1e-9):
            raise ValueError("输入波形波长与增益截面所对应波长不一致；请提供该波长的材料参数，不能沿用其他波长截面。")
        if self.pump_during_pulse_w!=0:
            raise ValueError("Frantz–Nodvik 短脉冲模型不含补泵，请使用含泵浦恢复的动态放大模型。")
        return self


AMPLIFIER_STUDY=Study("frantz_nodvik_amplifier","Frantz–Nodvik 短脉冲放大","1",
    "接收真实单通道波形，按累积通量求增益饱和和波形畸变，输出可继续接非线性晶体的波形、剩余反转与能量账本。",
    FrantzNodvik,amplify_pulse,
    {"input_energy_j":"入射能量 / J","output_energy_j":"输出能量 / J","peak_output_w":"峰值输出 / W",
     "remaining_stored_energy_j":"剩余储能 / J","energy_gain":"能量放大倍数","remaining_small_signal_gain":"剩余小信号增益"},
    chart=("上游迟延时间坐标 / ns","功率 / W",[("输入","profile.time_ns","profile.input_power_w","lines"),
                                             ("输出","profile.time_ns","profile.output_power_w","lines")]),
    plots={"增益耗尽":("时间 / ns","瞬时功率增益",[("增益","profile.time_ns","profile.instantaneous_gain","lines")]),
           "剩余储能":("时间 / ns","储能 / J",[("储能","profile.time_ns","profile.remaining_stored_j","lines")])},
    table=("convergence_log",{"iteration":"细分轮次","samples":"波形点数","relative_energy_quadrature_error":"能量积分相对误差"}),
    input_ports={"waveform":WAVEFORM_PORT,"small_signal_power_gain":GAIN_RATIO,"gain_length_mm":LENGTH},output_ports={"waveform":WAVEFORM_PORT,
        "remaining_small_signal_gain":GAIN_RATIO,
        "output_energy_j":Port(quantity="laser.predicted-pulse-energy",label="放大后脉冲能量",unit="J",scale=1)},
    keywords=("amplifier","放大器","Frantz","Nodvik","饱和放大","储能提取","MOPA"))
