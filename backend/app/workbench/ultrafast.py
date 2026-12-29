from typing import Literal
from pydantic import Field,model_validator
from ..physics.ultrafast import compress,propagate_pulse
from ..study_api import Study,StrictInput,Port
from .nonlinear_power import PowerWaveform,WAVEFORM_PORT


class DispersionElement(StrictInput):
    kind: Literal["material","grating_pair","prism_pair","chirped_mirror","gti"]
    material: str = "fused_silica"
    temperature_c: float = Field(default=20., gt=-273.15, allow_inf_nan=False, title="材料温度 / °C")
    length_mm: float = Field(default=0.,ge=0)
    insertion_mm: float = Field(default=0.,ge=0)
    separation_mm: float = Field(default=10.,ge=0)
    aoi_deg: float = Field(default=30., gt=-90., lt=90.)
    line_density_per_mm: float = Field(default=1200.,gt=0)
    order: int = 1
    passes: int = Field(default=1,ge=1)
    gdd_fs2: float = 0.
    tod_fs3: float = 0.
    n2_m2_per_w: float | None = None
    spot_radius_mm: float = Field(default=1.,gt=0)
    polarization: Literal["s","p"] = "s"
    stack: dict | None = None


class Pulse(StrictInput):
    shape: Literal["gaussian","sech2"] = "gaussian"
    wavelength_nm: float = Field(default=800.,gt=0)
    pulse_fwhm_fs: float | None = Field(default=100.,gt=0)
    spectral_fwhm_nm: float | None = Field(default=None,gt=0)
    pulse_energy_j: float = Field(default=1e-9,gt=0)
    waveform: PowerWaveform | None = None
    window_fs: float | None = Field(default=None,gt=0)
    samples: int = Field(default=2048,ge=64,le=4096)

    @model_validator(mode="after")
    def pulse_spec(self):
        if self.waveform:
            if len(self.waveform.channels)!=1:
                raise ValueError("请指定单一超短脉冲通道。")
            self.wavelength_nm=self.waveform.channels[0].wavelength_nm
        elif self.pulse_fwhm_fs is None and self.spectral_fwhm_nm is None:
            raise ValueError("脉冲需要给出时宽或谱宽。")
        return self


class Compressor(Pulse):
    elements: list[DispersionElement] = Field(default_factory=list)


class PulsePropagation(Pulse):
    mode: Literal["gnlse","shg","sfg"] = "gnlse"
    length_mm: float = Field(default=1.,gt=0)
    steps: int = Field(default=128,ge=1,le=8192)
    beta2_fs2_per_mm: float = 0.
    beta3_fs3_per_mm: float = 0.
    gamma_per_w_mm: float = 0.
    loss_per_mm: float = Field(default=0.,ge=0)
    second_nm: float | None = Field(default=None,gt=0)
    second_energy_j: float = Field(default=1e-9,ge=0)
    second_gvm_fs_per_mm: float = 0.
    second_beta2_fs2_per_mm: float = 0.
    gvm_fs_per_mm: float = 0.
    harmonic_beta2_fs2_per_mm: float = 0.
    delta_k_per_mm: float = 0.
    coupling_per_sqrt_w_mm: float = 0.


def _study(name,title,params,fn):
    return Study(name,title,"1","频域色散传播与时域复包络。",params,fn,
        input_ports={"waveform":WAVEFORM_PORT},output_ports={"power_waveform":WAVEFORM_PORT,
            "pulse_energy_j":Port(quantity="laser.predicted-pulse-energy",label="脉冲能量",unit="J",scale=1)},
        metrics={"pulse_fwhm_fs":"脉宽 / fs","peak_power_w":"峰值 / W"},
        chart=("时间 / fs","功率 / W",[("包络","time_fs","power_w","lines")]),
        plots={"光谱":("频移 / THz","谱强度",[("光谱","frequency_offset_thz","spectral_density","lines")])})


ULTRAFAST = (_study("ultrafast_dispersion_compressor","超快色散压缩",Compressor,compress),
             _study("ultrafast_pulse_propagation","超短脉冲传播",PulsePropagation,propagate_pulse))
