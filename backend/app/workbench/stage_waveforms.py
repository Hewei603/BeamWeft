"""Time-domain adapters used by the stage compiler and editable DAGs."""
import math

import numpy as np
from pydantic import Field
from scipy.special import wrightomega
from typing import Literal

from ..study_api import Port, StrictInput, Study
from .nonlinear_power import PowerWaveform, WAVEFORM_PORT
from .project_outputs import OUTGOING_POWER, WAVELENGTH


class ContinuousWave(StrictInput):
    power_w: float = Field(ge=0)
    wavelength_nm: float = Field(gt=0)
    channel_uid: str = "fundamental"
    window_ns: float = Field(default=1, gt=0)


class InputPulse(StrictInput):
    wavelength_nm: float = Field(gt=0)
    energy_j: float = Field(gt=0)
    fwhm_fs: float = Field(gt=0)
    channel_uid: str = "fundamental"
    shape: Literal["gaussian", "sech2"] = "gaussian"
    samples: int = Field(default=257, ge=17, le=4097)


def continuous_wave(p):
    return {"status":"completed","waveform":{"time_ns":[0.,p.window_ns],"channels":[
        {"uid":p.channel_uid,"wavelength_nm":p.wavelength_nm,"power_w":[p.power_w,p.power_w]}]}}


def input_pulse(p):
    t = np.linspace(-6*p.fwhm_fs, 6*p.fwhm_fs, p.samples)
    width = 2 * np.arccosh(np.sqrt(2)) / p.fwhm_fs
    power = (1/np.cosh(width*t)**2 if p.shape == "sech2" else np.exp(-4*math.log(2)*(t/p.fwhm_fs)**2))
    power *= p.energy_j / np.trapezoid(power, t*1e-15)
    return {"status":"completed","waveform":{"time_ns":(t*1e-6).tolist(),"channels":[
            {"uid":p.channel_uid,"wavelength_nm":p.wavelength_nm,"power_w":power.tolist()}]}}


class AmplifyCW(StrictInput):
    waveform: PowerWaveform
    small_signal_power_gain: float = Field(default=2, ge=1)
    saturation_power_w: float = Field(default=2, gt=0)


def cw_gain(p):
    rows = []
    for channel in p.waveform.channels:
        power = np.asarray(channel.power_w)
        if np.ptp(power) > 1e-12 * max(1., power.max()):
            raise ValueError("连续波放大输入应为稳态光功率。")
        ratio = power / p.saturation_power_w
        with np.errstate(divide="ignore"):
            out = p.saturation_power_w * wrightomega(np.log(ratio)+ratio+math.log(p.small_signal_power_gain))
        rows.append({**channel.model_dump(), "power_w":out.tolist()})
    return {"status":"completed","waveform":{"time_ns":p.waveform.time_ns,"channels":rows}}


GAIN_RATIO = Port(quantity="laser.small-signal-power-gain",label="小信号增益",unit="1",scale=1)
STAGE_WAVEFORMS = (
    Study("continuous_power_waveform","连续功率波形","1","将稳态功率置于所选时间窗口。",
          ContinuousWave,continuous_wave,input_ports={
              "power_w":OUTGOING_POWER.model_copy(update={"power_basis":"steady","label":"稳态光功率"}),"wavelength_nm":WAVELENGTH},
          output_ports={"waveform":WAVEFORM_PORT}),
    Study("transform_limited_input","变换极限脉冲","1","由输入能量、脉宽与波长生成归一化功率波形。",
          InputPulse,input_pulse,input_ports={"wavelength_nm":WAVELENGTH},output_ports={"waveform":WAVEFORM_PORT}),
    Study("cw_traveling_amplifier","稳态饱和放大","1","按行波饱和增益方程积分连续波放大。",
          AmplifyCW,cw_gain,input_ports={"waveform":WAVEFORM_PORT},output_ports={"waveform":WAVEFORM_PORT}),
)
