"""Prepare the frequency and polarization channels at a collinear crystal entrance."""
import math
from typing import Annotated

from pydantic import Field, model_validator

from ..study_api import StrictInput, Study
from .nonlinear_power import Note, Positive, Power, PowerWaveform, WAVEFORM_PORT, _integral

ChannelId = Annotated[str, Field(min_length=1, max_length=100, pattern=r"\S")]


class LinearPolarization(StrictInput):
    source: ChannelId = Field(default="fundamental", title="入射线偏振通道")
    x_channel: ChannelId = Field(default="x", title="第一晶轴通道")
    y_channel: ChannelId = Field(default="y", title="第二晶轴通道")
    angle_deg: float = Field(title="已知入射线偏振相对第一晶轴的角度 / °")


class ContinuousSeed(StrictInput):
    uid: ChannelId = Field(title="另一路种子通道")
    wavelength_nm: Positive = Field(title="种子真空波长 / nm")
    power_w: Power = Field(title="晶体入口种子功率 / W")
    phase_rad: float = Field(default=0, title="种子入口慢变相位 / rad")


class CrystalDrive(StrictInput):
    waveform: PowerWaveform = Field(title="上游波形")
    projection: LinearPolarization | None = Field(default=None, title="已知线偏振在晶轴上的投影")
    seeds: list[ContinuousSeed] = Field(default_factory=list, max_length=15, title="共线连续种子")
    basis: str = Field(default="", title="入射偏振、种子及空间重叠依据")

    @model_validator(mode="after")
    def require_transform(self):
        if self.projection is None and not self.seeds:
            raise ValueError("请指定线偏振投影或附加入射种子。")
        return self


def prepare_drive(params):
    time = params.waveform.time_ns
    channels = {c.uid: c.model_dump() for c in params.waveform.channels}
    original = sum(_integral(time, c["power_w"]) for c in channels.values())
    projection = params.projection
    if projection:
        source = channels.pop(projection.source, None)
        if source is None:
            raise ValueError("入射波形没有指定的线偏振通道。")
        angle = math.radians(projection.angle_deg)
        for uid, coefficient in ((projection.x_channel, math.cos(angle)), (projection.y_channel, math.sin(angle))):
            if uid in channels:
                raise ValueError("投影晶轴通道名必须相异，并与已有通道区分。")
            phase = source["phase_rad"] or [0.] * len(time)
            shift = math.pi if coefficient < 0 else 0.
            channels[uid] = {**source, "uid": uid, "power_w": [p * coefficient**2 for p in source["power_w"]],
                             "phase_rad": [p + shift for p in phase]}
    seed_j = 0.
    for seed in params.seeds:
        if seed.uid in channels:
            raise ValueError("连续种子须占用一个独立频率或偏振通道。")
        channels[seed.uid] = {"uid": seed.uid, "wavelength_nm": seed.wavelength_nm,
                              "power_w": [seed.power_w] * len(time), "phase_rad": [seed.phase_rad] * len(time)}
        seed_j += seed.power_w * (time[-1] - time[0]) * 1e-9
    wave = PowerWaveform.model_validate({"time_ns": time, "channels": list(channels.values())})
    rows = [{"uid": c.uid, "wavelength_nm": c.wavelength_nm, "energy_j": _integral(time, c.power_w)}
            for c in wave.channels]
    return {"status": "completed", "waveform": wave.model_dump(), "channels": rows, "input_j": original,
            "added_seed_j": seed_j, "energy_residual_j": original + seed_j - sum(r["energy_j"] for r in rows),
            "assumptions": [params.basis, "理想正交基投影，传播损耗与走离忽略。缺省慢变相位为零。连续种子与上游共用时间网格。"]}


CRYSTAL_DRIVE = Study("prepare_crystal_drive", "晶轴偏振投影与拉曼种子注入", "1",
    "将单路已知线偏振脉冲投影到晶体两正交偏振，或在原时间网格加入指定的独立连续种子，供后续晶体级联。",
    CrystalDrive, prepare_drive, metrics={"input_j":"原入射能量 / J", "added_seed_j":"附加种子能量 / J",
    "energy_residual_j":"能量残差 / J"}, table=("channels", {"uid":"频率/偏振通道", "wavelength_nm":"真空波长 / nm",
    "energy_j":"能量 / J"}), input_ports={"waveform":WAVEFORM_PORT}, output_ports={"waveform":WAVEFORM_PORT},
    keywords=("type II","KTP","Raman","拉曼","种子","正交偏振","调Q","级联"))
