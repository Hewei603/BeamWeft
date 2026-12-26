"""Explicit nonlinear crystal parameters and reusable power-waveform cascade studies."""
import math
from typing import Annotated, Literal
from typing_extensions import TypedDict

from pydantic import Field, model_validator

from ..physics.crystal_orientation import crystal_temperature_evidence
from ..physics.nonlinear_power import propagate, single_pass, wavelengths
from ..study_api import Port, RowOutputs, StrictInput, Study
from .project_outputs import LENGTH, OUTGOING_POWER, at_wavelength


Positive = Annotated[float, Field(gt=0, le=1e18)]
Power = Annotated[float, Field(ge=0, le=1e18)]
Index = Annotated[float, Field(ge=.01, le=100)]
Loss = Annotated[float, Field(ge=0, le=1e6)]
Note = Annotated[str, Field(min_length=1, max_length=2400, pattern=r"\S")]


class TemperatureEvidence(TypedDict):
    evaluated_c: float
    calibration_range_c: list[float] | None
    guard_range_c: list[float]
    warnings: list[str]


class CrystalParameters(StrictInput):
    material: Note = Field(title="晶体/材料标识")
    parameter_basis: str = Field(default="", title="材料参数来源与适用依据", description="给出测量或文献出处；试算须明确标为假设。不得只凭材料名称推定系数。")
    polarization_basis: str = Field(default="", title="偏振、切向与有效系数依据", description="注明各波偏振、传播方向和 d_eff/gR 所适用的投影；QPM系数需含傅里叶占空比因子。")
    length_mm: float = Field(gt=0, le=1e6, title="单程晶体长度 / mm")
    walkoff_xy_mrad: list[tuple[float,float]] | None = Field(default=None, exclude_if=lambda v:v is None,
        title="各通道走离角 (x, y) / mrad")
    effective_area_mm2: float = Field(ge=1e-12, le=1e12, title="恒定有效横截面积 / mm²", description="完全重叠均匀波的共同面积。非均匀光束需有可验证的有效面积近似；本模型不传播衍射/聚焦。")
    temperature_c: float = Field(gt=-273.15, le=1e4, title="本次晶体温度 / °C")
    valid_temperature_c: tuple[float, float] | None = Field(title="所填系数的有效温度下限/上限 / °C",
        description="手工参数须声明适用温区。自动求值且缺少材料标定范围时为 null，仅可在冻结工况使用。")
    temperature_evidence: TemperatureEvidence | None = Field(default=None, exclude_if=lambda value:value is None,
        title="晶体温度求值记录", description="由晶体方向计算生成。更改温度请重新计算折射率和张量投影。")
    valid_wavelength_nm: tuple[Positive, Positive] = Field(title="所填参数的有效波长下限/上限 / nm", description="须覆盖每个参与波，包括输出波。此范围是参数依据的适用范围，不是自动材料色散计算。")
    relative_tolerance: float = Field(default=1e-8, ge=1e-11, le=1e-5, title="积分相对容差")

    @model_validator(mode="after")
    def applicable(self):
        if self.temperature_evidence is not None:
            if self.temperature_evidence.get("evaluated_c") != self.temperature_c:
                raise ValueError("晶体温度与冻结工况不一致，请重新计算晶体方向和折射率。")
            # Never trust a copied warning flag as the execution-time assessment.
            self.temperature_evidence = crystal_temperature_evidence(self.temperature_c)
        if self.valid_temperature_c is not None:
            low, high = self.valid_temperature_c
            if low <= -273.15 or not low <= self.temperature_c <= high:
                raise ValueError("当前温度必须位于已声明的材料参数有效温度区间内。")
        elif self.temperature_evidence is None:
            raise ValueError("请声明材料参数有效温度区间，或关联已冻结的晶体方向计算。")
        low, high = self.valid_wavelength_nm
        if low > high or any(not low <= w <= high for w in wavelengths(self)):
            raise ValueError("参与波及生成波的波长必须位于已声明的参数有效波长区间内。")
        return self


class Chi2Parameters(CrystalParameters):
    d_eff_pm_per_v: float = Field(ge=-1e5, le=1e5, title="带符号有效非线性系数 d_eff / (pm/V)", description="d=χ²/2；含偏振投影及QPM傅里叶因子，不能把张量最大元素直接代入。")
    qpm_wavevector_per_mm: float = Field(default=0, title="带符号准相位匹配倒格矢 / mm⁻¹", description="均匀晶体填0；Δk=k输出−Σk输入−K，K=2πm/Λ。不会自动选择温度/切角。")


class SHGParameters(Chi2Parameters):
    process: Literal["shg"] = "shg"
    fundamental_nm: Positive = Field(title="基频真空波长 / nm")
    n_fundamental: Index = Field(title="基频有效折射率")
    n_harmonic: Index = Field(title="倍频有效折射率")
    fundamental_loss_per_mm: Loss = Field(default=0, title="基频功率吸收系数 / mm⁻¹")
    harmonic_loss_per_mm: Loss = Field(default=0, title="倍频功率吸收系数 / mm⁻¹")


class SHGInput(SHGParameters):
    fundamental_w: Power = Field(title="基频入射功率 / W")
    harmonic_seed_w: Power = Field(default=0, title="倍频种子入射功率 / W")
    fundamental_phase_rad: float = Field(default=0, title="基频入口相位 / rad")
    harmonic_phase_rad: float = Field(default=0, title="倍频入口相位 / rad")
    samples: int = Field(default=101, ge=21, le=2001, title="轴向输出点数")


class SFGParameters(Chi2Parameters):
    process: Literal["sfg"] = "sfg"
    first_nm: Positive = Field(title="第一输入模式真空波长 / nm")
    second_nm: Positive = Field(title="第二输入模式真空波长 / nm", description="两输入视为不同模式；同频正交偏振也必须用两个独立通道及对应张量投影。单一同频模式请用SHG。")
    n_first: Index = Field(title="第一模式有效折射率")
    n_second: Index = Field(title="第二模式有效折射率")
    n_sum: Index = Field(title="和频模式有效折射率")
    first_loss_per_mm: Loss = Field(default=0, title="第一模式功率吸收系数 / mm⁻¹")
    second_loss_per_mm: Loss = Field(default=0, title="第二模式功率吸收系数 / mm⁻¹")
    sum_loss_per_mm: Loss = Field(default=0, title="和频功率吸收系数 / mm⁻¹")


class SFGInput(SFGParameters):
    first_w: Power = Field(title="第一模式入射功率 / W")
    second_w: Power = Field(title="第二模式入射功率 / W")
    sum_seed_w: Power = Field(default=0, title="和频种子入射功率 / W")
    first_phase_rad: float = Field(default=0, title="第一模式入口相位 / rad")
    second_phase_rad: float = Field(default=0, title="第二模式入口相位 / rad")
    sum_phase_rad: float = Field(default=0, title="和频入口相位 / rad")
    samples: int = Field(default=101, ge=21, le=2001, title="轴向输出点数")


class DFGParameters(Chi2Parameters):
    process: Literal["dfg"] = "dfg"
    pump_nm: Positive
    signal_nm: Positive
    n_pump: Index
    n_signal: Index
    n_idler: Index
    pump_loss_per_mm: Loss = 0
    signal_loss_per_mm: Loss = 0
    idler_loss_per_mm: Loss = 0


class DFGInput(DFGParameters):
    pump_w: Power
    signal_w: Power
    idler_seed_w: Power = 0
    pump_phase_rad: float = 0
    signal_phase_rad: float = 0
    idler_phase_rad: float = 0
    samples: int = Field(default=101, ge=21, le=2001)


class RamanParameters(CrystalParameters):
    dephasing_time_ps: Positive | None = None
    process: Literal["raman"] = "raman"
    pump_nm: Positive = Field(title="泵浦真空波长 / nm")
    raman_shift_cm1: Positive = Field(title="所选Stokes拉曼位移 / cm⁻¹")
    gain_m_per_w: float = Field(ge=0, le=1, title="该频移/偏振/温度下受激拉曼增益 gR / (m/W)", description="必须注明测量或文献来源、泵浦波长、线宽与偏振条件；1 cm/GW = 1e-11 m/W。")
    pump_loss_per_mm: Loss = Field(default=0, title="泵浦功率吸收系数 / mm⁻¹")
    stokes_loss_per_mm: Loss = Field(default=0, title="Stokes功率吸收系数 / mm⁻¹")

    @model_validator(mode="before")
    @classmethod
    def positive_stokes_frequency(cls, values):
        if isinstance(values, dict):
            pump, shift = values.get("pump_nm"), values.get("raman_shift_cm1")
            if isinstance(pump, (int, float)) and isinstance(shift, (int, float)) and pump > 0 and shift >= 1e7 / pump:
                raise ValueError("拉曼位移须小于泵浦波数，Stokes频率必须为正。")
        return values


class RamanInput(RamanParameters):
    pump_w: Power = Field(title="泵浦入射功率 / W")
    stokes_seed_w: Power = Field(title="Stokes入射种子功率 / W", description="须显式输入；零种子意味着本受激模型没有Stokes产生，不添加虚构噪声。")
    samples: int = Field(default=101, ge=21, le=2001, title="轴向输出点数")


class WaveChannel(StrictInput):
    uid: str = Field(min_length=1, max_length=100, pattern=r"\S")
    wavelength_nm: Positive
    power_w: list[Power] = Field(min_length=2, max_length=4097)
    phase_rad: list[float] | None = Field(default=None, min_length=2, max_length=4097,
                                        description="慢变场相位；未指定时取0并在结果记录。不是相位测量。")


class PowerWaveform(StrictInput):
    time_ns: list[float] = Field(min_length=2, max_length=4097, title="时间样本 / ns", description="严格递增；保留上游真实功率样本，积分不以平均功率替代。")
    channels: list[WaveChannel] = Field(min_length=1, max_length=16)

    @model_validator(mode="after")
    def aligned(self):
        if any(a >= b for a, b in zip(self.time_ns, self.time_ns[1:])):
            raise ValueError("波形时间样本必须严格递增。")
        if len({c.uid for c in self.channels}) != len(self.channels):
            raise ValueError("波形通道标识必须唯一。")
        for channel in self.channels:
            if len(channel.power_w) != len(self.time_ns) or (channel.phase_rad is not None and len(channel.phase_rad) != len(self.time_ns)):
                raise ValueError("每个波形通道的功率/相位长度必须与共享时间网格一致。")
        return self


Parameters = Annotated[SHGParameters | SFGParameters | DFGParameters | RamanParameters, Field(discriminator="process")]


class CascadeStage(StrictInput):
    model: Parameters = Field(title="晶体过程与材料参数")
    ports: list[str] = Field(min_length=2, max_length=3,
        title="各波的输入与输出通道",description="SHG 为[基频,倍频]，SFG 为[第一,第二,和频]，DFG 为[泵浦,信号,闲频]，Raman 为[泵浦,Stokes]。最后一个可新建零种子通道。")

    @model_validator(mode="after")
    def channels(self):
        if len(self.ports) != len(wavelengths(self.model)) or len(set(self.ports)) != len(self.ports) or any(not s.strip() for s in self.ports):
            raise ValueError("级联端口必须按过程列出互不相同的输入和输出通道标识。")
        return self


class NonlinearCascade(StrictInput):
    waveform: PowerWaveform = Field(title="上游多频功率波形", description="可直接连接上游研究的同类型波形输出。")
    stages: list[CascadeStage] = Field(min_length=1, max_length=12, title="依次传播的晶体")
    length_mm: Positive | None = Field(default=None,exclude_if=lambda v:v is None,title="单晶体绑定长度")
    quasi_cw_basis: str = Field(default="", title="准连续近似依据", description="确认包络变化时间远大于各晶体群速度走离与Raman响应时间，并给出依据。该模型不适用于飞秒或瞬态Raman脉冲。")
    full_period_ns: Positive | None = Field(default=None, title="完整重复周期 / ns（可选）",
        description="仅当输入包含一个完整、重复的周期时填写；此时各晶体独立发布周期平均沉积热供后续热计算。")

    @model_validator(mode="after")
    def check_complete_period(self):
        if self.length_mm is not None:
            if len(self.stages) != 1:
                raise ValueError("单个几何长度只可绑定一个晶体。")
            self.stages[0].model = self.stages[0].model.model_copy(update={"length_mm":self.length_mm})
        span = self.waveform.time_ns[-1] - self.waveform.time_ns[0]
        if self.full_period_ns is not None and not math.isclose(span, self.full_period_ns, rel_tol=1e-8):
            raise ValueError("所填重复周期与输入时间窗口不符，请提供完整的单周期波形。")
        return self


class CrystalReference(StrictInput):
    reference: Literal["ktp_1064_type_ii", "barium_nitrate_532_steady", "kgw_1064_901_transient"] = Field(
        default="ktp_1064_type_ii", title="有出处的晶体工况")


def crystal_reference(args):
    """Return sourced facts separately from unspecified operating assumptions."""
    eksma = ("https://cdn.eksmaoptics.com/rails/active_storage/blobs/proxy/"
             "eyJfcmFpbHMiOnsiZGF0YSI6MjcyNSwicHVyIjoiYmxvYl9pZCJ9fQ==--713b68f3248a243c2ce167adbc79c0ab6f3c2feb/"
             "EKSMA_Optics_KTP_Crystals.pdf?disposition=attachment")
    optogama = "https://4lasers.com/storage/app/media/ItemGroups/KGW/Raman%20Crystals%20White%20Papaer%20Optogama%204Lasers_(2025).pdf"
    if args.reference == "ktp_1064_type_ii":
        phi = math.radians(23.5)
        values = [("基频/倍频", "1064 / 532 nm", "Type II, xy平面"), ("切角", "θ=90°, φ=23.5°", "厂商目录切角"),
                  ("|d15|=|d31|", "1.95 pm/V", "张量投影与符号须对应所用轴约定"),
                  ("|d24|=|d32|", "3.9 pm/V", "不能用d33代替此切向系数"),
                  ("有效系数公式", "d15 sin²φ + d24 cos²φ", "eoe/oee"),
                  ("同号假设下 |d_eff|", f"{1.95*math.sin(phi)**2+3.9*math.cos(phi)**2:.6g} pm/V", "派生值；同号是显式假设，需核对轴约定"),
                  ("走离", "4 mrad", "此功率模型不传播走离；需验证横向重叠近似")]
        missing = ["该温度和切向的三个有效折射率及相位失配", "所填参数的温度有效范围", "两正交输入偏振的功率/相位", "损耗、有效面积与长度"]
        source, material, model = eksma, "KTP", "single_pass_sfg（两独立同频正交偏振通道）"
        supplied = {"first_nm":1064., "second_nm":1064., "theta_deg":90., "phi_deg":23.5,
                    "d15_abs_pm_per_v":1.95, "d24_abs_pm_per_v":3.9}
    elif args.reference == "barium_nitrate_532_steady":
        values = [("泵浦波长", "532 nm", "增益测量/目录适用波长"), ("主拉曼位移", "1048 cm⁻¹", "白皮书表2；表1较精确读数1048.6"),
                  ("稳态增益", "47 cm/GW = 4.7e-10 m/W", "稳态、纳秒工况"), ("声子退相干时间", "28 ps", "包络须远慢于此时间"),
                  ("偏振", "未给出分辨的增益测量偏振", "不得自动声称任意偏振有相同增益"),
                  ("温度有效范围", "未给出", "使用时须补文献/测量或明确试算假设")]
        missing = ["增益适用的偏振与温度范围", "实测/明确假设的吸收系数", "实际Stokes种子、有效面积与长度"]
        source, material, model = optogama, "Ba(NO3)2", "single_pass_raman"
        supplied = {"pump_nm":532., "raman_shift_cm1":1048., "gain_m_per_w":4.7e-10, "dephasing_time_ps":28.}
    else:
        values = [("泵浦波长", "1064 nm", "所引增益数据"), ("主拉曼位移", "901 cm⁻¹", "p(mm)p偏振几何"),
                  ("目录增益", "3 cm/GW = 3e-11 m/W", "原表标为transient regime；不能直接作为准连续增益"),
                  ("拉曼线宽", "5.4 cm⁻¹", "901 cm⁻¹分支"), ("声子退相干时间", "2 ps", "不能单凭此值推导稳态增益"),
                  ("温度有效范围", "未给出", "需补数据")]
        missing = ["与实际脉宽对应的稳态gR（当前求解器不支持瞬态声子动力学）", "温度有效范围", "损耗、种子、有效面积与长度"]
        source, material, model = optogama, "KGW", "需补稳态增益后使用single_pass_raman"
        supplied = {"pump_nm":1064., "raman_shift_cm1":901., "transient_gain_m_per_w":3e-11, "dephasing_time_ps":2.}
    return {"status":"completed", "material":material, "reference":args.reference, "source_url":source,
            "source_accessed":"2026-11-28", "solver_ready":False, "recommended_study":model,
            "published_parameters":supplied, "required_inputs":missing,
            "properties":[{"property":key,"value":value,"condition":condition} for key,value,condition in values],
            "summary":f"已读取{material}指定工况的厂商参考；未注明的温度/偏振范围保持未知，不自动填成材料常数。",
            "assumptions":["此记录是材料参考，不是转换效率仿真或本机实测。参数更新需保留来源和工况。"]}


def _integral(time_ns, power):
    return math.fsum((b - a) * (x + y) * .5e-9 for a, b, x, y in zip(time_ns, time_ns[1:], power, power[1:]))


def nonlinear_cascade(args):
    time = args.waveform.time_ns
    channels = {c.uid: c.model_dump() for c in args.waveform.channels}
    notes = [args.quasi_cw_basis, "逐时刻准连续传播，时域积分采用原始共享网格梯形法；未模拟群延迟、色散或瞬态非线性响应。"]
    for channel in channels.values():
        if channel["phase_rad"] is None:
            channel["phase_rad"] = [0.] * len(time)
            notes.append(f"通道 {channel['uid']} 的未给定慢变相位取0。")
    initial = sum(_integral(time, c["power_w"]) for c in channels.values())
    initial_trace = [math.fsum(c["power_w"][i] for c in channels.values()) for i in range(len(time))]
    records, absorbed_total, heat_total, evaluations = [], 0., 0., 0
    warnings = []
    for index, stage in enumerate(args.stages):
        p = stage.model
        temperature = crystal_temperature_evidence(p.temperature_c)
        warnings.extend(f"第 {index + 1} 级 {p.material}：{item}" for item in temperature["warnings"])
        wl = wavelengths(p)
        for i, uid in enumerate(stage.ports):
            if uid not in channels:
                if i != len(wl) - 1:
                    raise ValueError(f"第 {index + 1} 级缺少输入通道 {uid}，不能假定输入功率。")
                channels[uid] = {"uid": uid, "wavelength_nm": wl[i], "power_w": [0.] * len(time), "phase_rad": [0.] * len(time)}
            if not math.isclose(channels[uid]["wavelength_nm"], wl[i], rel_tol=1e-9, abs_tol=1e-6):
                raise ValueError(f"第 {index + 1} 级通道 {uid} 波长与晶体过程不一致。")
        if len(channels) > 16:
            raise ValueError("级联新增通道后超过16个频率/偏振通道，请拆分研究。")
        powers = [channels[uid]["power_w"] for uid in stage.ports]
        phases = [channels[uid]["phase_rad"] for uid in stage.ports]
        before = sum(_integral(time, row) for row in powers)
        seed_energy = _integral(time, powers[-1])
        solved = propagate(p, powers, phases, axial_samples=2)
        evaluations += solved["convergence"]["function_evaluations"]
        if evaluations > 400000:
            raise ValueError("级联总方程求值超过400000次，尚未完成，不能标为收敛。")
        for i, uid in enumerate(stage.ports):
            channels[uid]["power_w"] = solved["powers_w"][i, :, -1].tolist()
            channels[uid]["phase_rad"] = solved["phases_rad"][i, :, -1].tolist()
        after = sum(_integral(time, channels[uid]["power_w"]) for uid in stage.ports)
        absorbed = _integral(time, solved["absorbed_w"][:, -1])
        heat = _integral(time, solved["phonon_heat_w"][:, -1])
        absorbed_total += absorbed
        heat_total += heat
        generated = (_integral(time, channels[stage.ports[-1]]["power_w"])
                     + _integral(time, solved["absorbed_by_channel_w"][-1, :, -1]) - seed_energy)
        records.append({"stage": index + 1, "process": p.process, "material": p.material, "ports": stage.ports,
                        "temperature_evidence":temperature,
                        "input_energy_j": before, "output_energy_j": after, "absorbed_energy_j": absorbed,
                        "phonon_heat_j": heat, "total_heat_j": absorbed + heat,
                        "energy_residual_j": before - after - absorbed - heat,
                        "net_generated_energy_j":generated,
                        "net_conversion_efficiency":generated/(before-seed_energy) if before > seed_energy else None,
                        "convergence": solved["convergence"], "parameters": p.model_dump()})
        if args.full_period_ns is not None:
            records[-1]["mean_deposited_heat_w"] = (absorbed + heat) / (args.full_period_ns * 1e-9)
        if p.process == "raman" and not any(powers[1]):
            notes.append(f"第{index + 1}级Raman的Stokes入口种子为0，因此无受激Stokes产生；未添加自发噪声。")
    final = sum(_integral(time, c["power_w"]) for c in channels.values())
    metrics = [{"uid": c["uid"], "wavelength_nm": c["wavelength_nm"], "energy_j": _integral(time, c["power_w"]),
                "peak_power_w": max(c["power_w"])} for c in channels.values()]
    wave = {"time_ns": time, "channels": list(channels.values())}
    final_trace = [math.fsum(c["power_w"][i] for c in channels.values()) for i in range(len(time))]
    # Keep this published state valid for an immediate second cascade.
    PowerWaveform.model_validate(wave)
    return {"status": "partial" if warnings else "completed", "warnings": warnings,
            "waveform": wave, "input_energy_j": initial, "output_energy_j": final,
            "waveform_plot": {"time_ns": time, "input_total_w":initial_trace, "output_total_w":final_trace,
                              "last_converted_w":channels[args.stages[-1].ports[-1]]["power_w"]},
            "absorbed_energy_j": absorbed_total, "phonon_heat_j": heat_total, "total_heat_j": absorbed_total + heat_total,
            "energy_residual_j": initial - final - absorbed_total - heat_total,
            "stages": records, "channels": metrics, "converged": all(s["convergence"]["converged"] for s in records),
            "temporal_quadrature": {"method":"trapezoidal_on_original_samples", "samples":len(time),
                                    "continuous_time_convergence_verified":False,
                                    "scope":"轴向复算通过不等于上游时间采样已收敛；输入波形时间分辨率由上游求解/测量负责。"},
            "summary": f"{len(records)} 级晶体轴向积分通过步长核验。能量取自原网格的 {len(time)} 个时间样本、{len(channels)} 个通道；时间采样精度依赖上游波形。",
            "assumptions": notes}


WAVEFORM_PORT = Port(quantity="laser.power-waveform", label="多频功率波形", unit="W", scale=1, shape="state",
                     registration_label="原时间网格、通道标识/偏振与晶体入口的对应关系")
POWER_PORT = OUTGOING_POWER.model_copy(update={"label": "指定频率光功率"})
SCOPES = {
    "dfg": "共线耗尽三波差频与参量增益，给出闲频功率、光子通量收支和小信号相位失配容差。",
    "shg": "共线窄带单模式倍频；含基频耗尽、入口相位、折射率确定的失配、QPM及线性吸收。均匀有效面积，材料系数显式输入。",
    "sfg": "两个独立共线窄带模式的和频；含双输入耗尽、相位/失配、QPM和吸收，按频率比满足Manley–Rowe关系。",
    "raman": "共线窄带单阶受激Raman，显式种子和该工况gR；含泵浦耗尽、吸收和声子热。没有自发散射或瞬态声子模型。",
}


def _study(name, title, cls, series):
    process = cls.model_fields["process"].default
    input_names = {"shg": {"fundamental_w": "fundamental_nm"},
                   "dfg": {"pump_w": "pump_nm", "signal_w": "signal_nm"},
                   "sfg": {"first_w": "first_nm", "second_w": "second_nm"},
                   "raman": {"pump_w": "pump_nm"}}[process]
    return Study(name, title, "1", SCOPES[cls.model_fields["process"].default], cls, single_pass,
                 {"converted_power_w": "目标频率出射（含种子）/ W", "output_fraction_including_seed": "末端目标频率份额（含种子）",
                  "net_generated_power_w":"目标频率净生成 / W", "net_conversion_efficiency":"净转换效率（允许反转换为负）",
                  "absorbed_power_w": "吸收 / W", "phonon_heat_w": "声子热 / W", "total_heat_w": "晶体沉积热功率 / W",
                  "energy_residual_w": "能量残差 / W",
                  "convergence.max_relative_refinement_change": "步长/容差复算相对变化"},
                 chart=("晶体内位置 / mm", "光功率 / W", [(label, "profile.z_mm", f"profile.{key}_w", "lines") for key, label in series]),
                 plots={"小信号相位失配容差":("Δk / mm⁻¹","归一化效率",[("转换","small_signal_acceptance.mismatch_per_mm",
                       "small_signal_acceptance.normalized_efficiency","lines")])} if process=="dfg" else {},
                 input_ports={key: at_wavelength(POWER_PORT, wl) for key, wl in input_names.items()},
                 output_ports={"converted_power_w": at_wavelength(POWER_PORT, "converted_wavelength_nm"),
                               "total_heat_w": Port(quantity="thermal.deposited-power", label="晶体沉积热功率", unit="W", scale=1),
                               **{f"{key}_output_w": at_wavelength(POWER_PORT, f"{key}_wavelength_nm") for key, _ in series}})


NONLINEAR_POWER_STUDIES = (
    Study("lookup_nonlinear_crystal", "非线性与拉曼晶体工况参考", "1",
          "按来源列出KTP切向张量、硝酸钡稳态拉曼与KGW瞬态参考，区分文献量、假设和未给出的适用范围。", CrystalReference, crystal_reference,
          table=("properties", {"property":"参数", "value":"数值/公式", "condition":"适用条件"}),
          keywords=("KTP","Ba(NO3)2","KGW","拉曼","Raman","d_eff","晶体","material")),
    _study("single_pass_shg", "单程倍频功率与耗尽", SHGInput, [("fundamental", "基频"), ("harmonic", "倍频")]),
    _study("single_pass_sfg", "单程和频功率与耗尽", SFGInput, [("first", "第一模式"), ("second", "第二模式"), ("sum", "和频")]),
    _study("single_pass_dfg_opa", "单程差频与参量放大", DFGInput, [("pump", "泵浦"), ("signal", "信号"), ("idler", "闲频")]),
    _study("single_pass_raman", "单程受激拉曼与声子热", RamanInput, [("pump", "泵浦"), ("stokes", "Stokes")]),
    Study("nonlinear_waveform_cascade", "晶体级联与脉冲能量", "1",
          "沿真实共享时间网格逐时刻传播SHG/SFG/受激Raman，传递各级耗尽后的功率与相位并积分能量。只适用有依据的准连续近似。",
          NonlinearCascade, nonlinear_cascade,
          {"input_energy_j": "入射光能 / J", "output_energy_j": "出射光能 / J", "absorbed_energy_j": "吸收能量 / J",
           "phonon_heat_j": "声子热 / J", "total_heat_j": "输入时间窗口沉积热能 / J",
           "energy_residual_j": "总能量残差 / J", "converged": "各级轴向积分收敛"},
          input_ports={"waveform": WAVEFORM_PORT,"length_mm":LENGTH}, output_ports={"waveform": WAVEFORM_PORT},
          row_outputs={"stages": RowOutputs(columns={"mean_deposited_heat_w": Port(quantity="thermal.deposited-power",
                       label="本级晶体周期平均沉积热", unit="W", scale=1)}, coordinates={"stage":"晶体级"},
                       identity_fields=("stage",))},
          chart=("原始时间网格 / ns", "瞬时光功率 / W", [
              ("总入射", "waveform_plot.time_ns", "waveform_plot.input_total_w", "lines"),
              ("总出射", "waveform_plot.time_ns", "waveform_plot.output_total_w", "lines"),
              ("最后一级目标通道", "waveform_plot.time_ns", "waveform_plot.last_converted_w", "lines")]),
          table=("channels", {"uid": "通道", "wavelength_nm": "真空波长 / nm", "energy_j": "光能量 / J", "peak_power_w": "峰值功率 / W"})),
)
