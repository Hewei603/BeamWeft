from pydantic import Field,model_validator
from ..study_api import StrictInput, Study,Port
from ..physics.resonant_conversion import intracavity_shg,nanosecond_opo
from .nonlinear_power import WAVEFORM_PORT,PowerWaveform
from .project_outputs import LENGTH


class IntracavitySHG(StrictInput):
    small_signal_log_gain: float = Field(default=.3,ge=0)
    reabsorption_log_loss: float = Field(default=0.,ge=0)
    saturation_power_w: float = Field(default=10.,gt=0)
    passive_loss: float = Field(default=.01,gt=0,lt=1)
    output_transmission: float = Field(default=0.,ge=0,lt=1)
    coefficient_per_w: float = Field(default=.001,ge=0)
    coherent_double_pass: bool = True
    return_phase_rad: float = 0.
    harmonic_extraction: float = Field(default=1.,ge=0,le=1)


class OPO(StrictInput):
    pump_nm: float = Field(default=1064.,gt=0)
    signal_nm: float = Field(default=1550.,gt=0)
    pump_energy_j: float = Field(default=.001,ge=0)
    waveform: PowerWaveform | None = None
    duration_ns: float = Field(default=8.,gt=0)
    area_mm2: float = Field(default=1.,gt=0)
    length_mm: float = Field(default=10.,gt=0)
    d_eff_pm_per_v: float = Field(default=4.,gt=0)
    n_pump: float = Field(default=2.,gt=0)
    n_signal: float = Field(default=2.,gt=0)
    n_idler: float = Field(default=2.,gt=0)
    phase_mismatch_per_mm: float = 0.
    signal_reflectivity: float = Field(default=.9,gt=0,lt=1)
    cavity_length_mm: float = Field(default=50.,gt=0,description="单程光程 / mm")
    signal_loss_per_mm: float = Field(default=0.,ge=0)
    buildup_power_ratio: float = Field(default=1e8,gt=1)
    seed_photons: float = Field(default=1.,gt=0)

    @model_validator(mode="after")
    def validate_waves(self):
        if self.waveform:
            if len(self.waveform.channels)!=1:
                raise ValueError("需要一个泵浦波形通道。")
            self.pump_nm=self.waveform.channels[0].wavelength_nm
        if self.signal_nm<=self.pump_nm:
            raise ValueError("信号波长须长于泵浦波长。")
        return self


RESONANT_CONVERSION=(
    Study("nanosecond_opo_model","单谐振参量振荡","1","Brosnan–Byer 脉冲阈值与延迟逐程泵浦耗尽。",
          OPO,nanosecond_opo,input_ports={"waveform":WAVEFORM_PORT,"length_mm":LENGTH},output_ports={"power_waveform":WAVEFORM_PORT,
              "idler_energy_j":Port(quantity="laser.predicted-pulse-energy",label="闲频能量",unit="J",scale=1)},
          chart=("时间 / ns","功率 / W",[(name,"time_ns",key,"lines") for name,key in (("泵浦","pump_w"),("信号","signal_w"),("闲频","idler_w"))])),
    Study("intracavity_shg_cw","连续腔内倍频","1","饱和增益、线性损耗及二次转换损耗的自洽功率平衡。",
          IntracavitySHG,intracavity_shg,metrics={"harmonic_output_w":"倍频输出 / W","circulating_w":"循环功率 / W"},
          output_ports={"harmonic_output_w":Port(quantity="optics.power",label="倍频输出功率",unit="W",scale=1)},
          chart=("单通转换系数 / W⁻¹","倍频输出 / W",[("倍频","curve.*.single_pass_coefficient_per_w","curve.*.harmonic_output_w","lines")]))
)
