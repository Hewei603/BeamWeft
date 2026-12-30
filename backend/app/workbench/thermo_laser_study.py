"""Self-consistent end-pumped rod resonator, usable from the study API and the workbench."""
from typing import Annotated, Literal

from pydantic import Field, PrivateAttr, model_validator

from ..physics.gain_medium import build_resolved_material
from ..physics.thermo_resonator import resolve_thermal_boundary, solve_operating_point, thermal_power, thermal_profile
from ..physics.thermal_transverse_mode import resonant_m2
from ..study_api import Port, RasterView, RowOutputs, StrictInput, Study
from .project_outputs import OUTGOING_POWER, at_wavelength
from .chain_ports import ABSORPTION_FRACTION, PUMP_RADIUS
from .gain_medium import GainMedium, MediumPresetInput
from .passive_q import AbsorberConditions,PassiveQSwitch


Positive = Annotated[float, Field(gt=0)]
Fraction = Annotated[float, Field(ge=0, le=1)]


class SideCooledRod(StrictInput):
    gain_length_mm: Positive = Field(default=8, title="晶体长度 / mm")
    crystal_index: float = Field(default=1.82, ge=1, title="晶体相折射率")
    rod_radius_mm: Positive = Field(default=1.5, title="圆棒外半径 / mm")
    rod_edge_width_mm: float = Field(default=0., ge=0, title="棒边缘振幅透过由全开至零的径向宽度 / mm",
                                     description="零宽度表示硬孔。非零宽度在外缘内侧按升余弦振幅模型过渡。")
    pump_radius_mm: Positive = Field(default=.32, title="高斯热源 1/e² 半径 / mm")
    conductivity_w_mk: Positive = Field(default=14, title="热导率 / W·m⁻¹·K⁻¹")
    cooling_w_m2k: Positive = Field(default=5000, title="侧壁换热系数 / W·m⁻²·K⁻¹")
    coolant_k: Positive = Field(default=293.15, title="冷却介质温度 / K")
    dn_dt_per_k: float = Field(default=7.3e-6, title="热光系数 dn/dT / K⁻¹")
    expansion_per_k: float = Field(default=7.8e-6, title="自由轴向线膨胀系数 / K⁻¹")
    stress_optic_per_k: float = Field(default=0., title="经标定的等效应力光学系数 / K⁻¹")
    front_endcap_mm: float = Field(default=0., ge=0, title="前端键合无掺杂端帽长度 / mm",
                                   description="端面键合无掺杂端帽（如 5 mm YAG）用于机械约束端面热鼓包并促进轴向散热；留 0 且挂接已存光路时将自动识别相邻端帽。")
    rear_endcap_mm: float = Field(default=0., ge=0, title="后端键合无掺杂端帽长度 / mm")
    end_face_constraint: Literal["auto", "free", "bonded_endcap"] = Field(
        default="auto",
        title="端面热机械边界",
        description="auto：存在显式或光路相邻端帽时自动启用键合端帽边界；free：强制自由端面全鼓包；bonded_endcap：强制端帽约束边界。",
    )

    @model_validator(mode="after")
    def check_edge_width(self):
        if self.rod_edge_width_mm > self.rod_radius_mm:
            raise ValueError("棒边缘过渡宽度 rod_edge_width_mm 不能大于圆棒外半径 rod_radius_mm。")
        return self



class HeatedCrystal(SideCooledRod):
    deposited_w: float = Field(ge=0,title="晶体内实际沉积的平均热功率 / W")
    probe_radius_mm: Positive = Field(title="探测光高斯半径 / mm")
    basis: str = Field(default="", title="晶体热物性、晶向和热源分布依据")


def _physical_dimension_warnings(p, *, probe_radius_mm=None) -> list[str]:
    warnings = []
    pump_exceeds_rod = p.pump_radius_mm > p.rod_radius_mm
    if pump_exceeds_rod:
        warnings.append(
            f"物理参数警告：晶体内泵浦 1/e² 半径 ({p.pump_radius_mm:g} mm) 大于晶体棒外半径 ({p.rod_radius_mm:g} mm)，"
            f"疑似将 µm 误填为 mm（例如 {p.pump_radius_mm:g} µm 应填为 {p.pump_radius_mm/1000:g} mm），请核对单位。"
        )
    if probe_radius_mm is not None and probe_radius_mm > p.rod_radius_mm:
        warnings.append(
            f"物理参数警告：探测光高斯半径 ({probe_radius_mm:g} mm) 大于晶体棒外半径 ({p.rod_radius_mm:g} mm)，"
            f"疑似将 µm 误填为 mm（例如 {probe_radius_mm:g} µm 应填为 {probe_radius_mm/1000:g} mm），请核对单位。"
        )
    if not pump_exceeds_rod and p.pump_radius_mm > 20:
        warnings.append(
            f"物理参数警告：晶体内泵浦 1/e² 半径 ({p.pump_radius_mm:g} mm) 异常偏大，"
            f"疑似将 µm 误填为 mm（例如 {p.pump_radius_mm:g} µm 应填为 {p.pump_radius_mm/1000:g} mm），请核对单位。"
        )
    if p.rod_radius_mm > 50:
        warnings.append(
            f"物理参数警告：晶体棒外半径 ({p.rod_radius_mm:g} mm) 异常偏大，"
            f"疑似将 µm 误填为 mm（例如 {p.rod_radius_mm:g} µm 应填为 {p.rod_radius_mm/1000:g} mm），请核对单位。"
        )
    return warnings


def heat_response(p):
    profile = thermal_profile(p,p.deposited_w)
    lens = thermal_power(p,p.deposited_w,p.probe_radius_mm)
    warnings = _physical_dimension_warnings(p, probe_radius_mm=p.probe_radius_mm)
    return {"status":"completed","profile":profile,"axis_k":profile["axis_k"],"surface_k":profile["surface_k"],
            "power_dioptres":lens,"focal_air_mm":1000/lens if lens else None,
            "thermal_boundary_model":profile["thermal_boundary_model"],
            **({"warnings": warnings} if warnings else {}),
            "assumptions":[p.basis,"轴对称高斯发热、轴向平均、常热导率及侧壁冷却；探测束加权拟合波前斜率。",
                           profile["thermal_boundary_model"]["note"]]}


CRYSTAL_HEATING = Study("side_cooled_crystal_response","晶体沉积热与热透镜","1",
    "接收放大、频率转换或吸收过程的实际沉积热，给出径向温度、端面伸长、OPD 与探测模式对应的空气等效光焦度。",
    HeatedCrystal,heat_response,metrics={"axis_k":"轴心 / K","surface_k":"侧壁 / K","focal_air_mm":"热焦距 / mm"},
    input_ports={"deposited_w":Port(quantity="thermal.deposited-power",label="晶体沉积热功率",unit="W",scale=1)},
    output_ports={"power_dioptres":Port(quantity="optics.dioptric-power",label="空气等效光焦度",unit="m⁻¹",scale=1)},
    chart=("半径 / mm","温度 / K",[("晶体温度","profile.radius_mm","profile.temperature_k","lines")]))


TRACKED_DEFAULT_FIELDS = (
    "operation", "conductivity_w_mk", "dn_dt_per_k", "expansion_per_k",
    "crystal_index", "group_index", "emission_cm2", "lifetime_us", "ion_density_cm3",
    "rod_radius_mm", "cooling_w_m2k", "pump_radius_mm", "output_transmission",
    "roundtrip_passive_loss", "absorption_fraction", "pump_yield",
    "fluorescence_escape_fraction", "cavity_length_mm", "crystal_start_mm",
    "gain_length_mm", "input_radius_mm", "output_radius_mm",
)
MATERIAL_DEFAULT_FIELDS = (
    "conductivity_w_mk", "dn_dt_per_k", "expansion_per_k", "crystal_index",
    "emission_cm2", "lifetime_us", "ion_density_cm3",
)


class IntracavityAperture(StrictInput):
    z_mm: float = Field(ge=0, title="圆形硬光阑轴向位置（距后镜 / mm）")
    diameter_mm: Positive = Field(title="圆形硬光阑内径 ID / mm")
    name: str = Field(default="aperture", min_length=1, max_length=64, title="光阑名称")


class CoupledLaserScan(SideCooledRod, GainMedium, MediumPresetInput):
    ion_density_cm3: Positive = 1.38e20
    medium_preset: str | None = Field(
        default=None,
        title="内置增益介质预设（如 'Nd:YVO4 (a-cut, 1 at%, π)'、'Nd:YAG'；显式填写的常数优先）",
    )
    probe_positions_mm: list[Annotated[float, Field(ge=0)]] = Field(
        default_factory=list,
        max_length=64,
        title="腔内探针轴向位置列表（自光路起点 / mm）",
        description="热腔收敛后在指定 z 处输出切向/弧矢光斑半径、单向/双向循环功率、空间中心光强（调 Q 按周期平均，非脉冲峰值）、d90_encircled_um 与 d_90pct_peak_um。",
    )
    intracavity_apertures: list[IntracavityAperture] = Field(
        default_factory=list,
        max_length=16,
        title="腔内圆形硬光阑（与元件通光孔径共同参与横模 M² 和选模损耗计算）",
    )
    apply_aperture_loss_to_power: bool = Field(
        default=False,
        title="是否将主模 TEM00 硬光阑往返衍射损耗叠加进热光功率闭环的腔损耗（默认关闭，仅影响横模和选模诊断）",
    )
    _arms: dict | None = PrivateAttr(default=None)
    _layout_elements: tuple | None = PrivateAttr(default=None)
    pump_powers_w: list[Annotated[float, Field(ge=0, le=1e5)]] = Field(default_factory=lambda: [30.], min_length=1, max_length=81, title="入射泵浦各工况 / W")
    _optical_length: float | None = PrivateAttr(default=None)
    _cavity_passes: int = PrivateAttr(default=2)
    operation: Literal["cw", "active_q", "passive_q"] = Field(default="active_q", title="运转方式")
    absorber: AbsorberConditions = Field(default_factory=AbsorberConditions, title="可饱和吸收体工况")
    cavity_length_mm: Positive = Field(default=80, title="两镜间物理长度 / mm")
    input_radius_mm: float | None = Field(default=None, title="后镜曲率 / mm（朝腔内凹为正，留空为平面）")
    output_radius_mm: float | None = Field(default=250, title="输出镜曲率 / mm（朝腔内凹为正）")
    output_transmission: float = Field(default=.3, gt=0, lt=1, title="输出镜功率透过率")
    crystal_start_mm: float = Field(default=4, ge=0, title="平面后镜至晶体入口 / mm")
    group_index: float = Field(default=1.84, ge=1, title="信号群折射率（光子寿命）")
    pump_radius_mm: Positive = Field(default=.32, title="晶体内泵浦 1/e² 半径 / mm")
    pump_nm: Positive = Field(default=808, title="泵浦波长 / nm")
    signal_nm: Positive = Field(default=1064, title="信号波长 / nm")
    absorption_fraction: Fraction = Field(default=.9, title="介质吸收的入射泵浦比例")
    pump_yield: Fraction = Field(default=.95, title="吸收泵浦的上能级激发产额")
    emission_cm2: Positive = Field(default=2.8e-19, title="受激发射截面 / cm²")
    lifetime_us: Positive = Field(default=230, title="上能级寿命 / µs")
    roundtrip_passive_loss: float = Field(default=.02, ge=0, lt=1, title="腔被动往返功率损耗")
    fluorescence_escape_fraction: Fraction = Field(default=.85, title="未被受激提取的激发能以荧光逸出比例")
    repetition_rate_hz: Positive = Field(default=10000, title="开关重复频率 / Hz")
    q_open_loss: float = Field(default=.01, ge=0, lt=1, title="Q 开关打开时往返损耗")
    q_closed_loss: float = Field(default=.99, gt=0, lt=1, title="Q 开关关闭时往返损耗")
    q_opening_ns: Positive = Field(default=5, title="开关打开用时 / ns")
    q_hold_open_ns: Positive = Field(default=450, title="保持低损耗用时 / ns")
    q_closing_ns: Positive = Field(default=5, title="开关关闭用时 / ns")
    max_iterations: int = Field(default=18, ge=1, le=60, title="每个工况最大光热迭代次数")
    relative_tolerance: float = Field(default=1e-10, gt=0, le=.015, title="热光焦度自洽残差容限")
    basis: str = Field(default="", title="材料数据和冷却工况依据")

    @model_validator(mode="after")
    def physical_domain(self):
        if self.crystal_start_mm + self.gain_length_mm > self.cavity_length_mm:
            raise ValueError("晶体超出两镜之间的空间。")
        if any(z > self.cavity_length_mm + 1e-9 for z in self.probe_positions_mm):
            raise ValueError(f"探针位置 probe_positions_mm 须落在 [0, {self.cavity_length_mm:g}] mm 腔内区间。")
        if any(ap.z_mm > self.cavity_length_mm + 1e-9 for ap in self.intracavity_apertures):
            raise ValueError(f"腔内光阑 intracavity_apertures.z_mm 须落在 [0, {self.cavity_length_mm:g}] mm 腔内区间。")
        if self.input_radius_mm == 0 or self.output_radius_mm == 0 or self.signal_nm <= self.pump_nm:
            raise ValueError("镜曲率半径须非零，四能级斯托克斯模型要求信号波长大于泵浦波长。")
        if self.operation == "active_q" and (self.q_open_loss >= self.q_closed_loss or
                self.q_opening_ns + self.q_hold_open_ns + self.q_closing_ns >= 1e9/self.repetition_rate_hz):
            raise ValueError("检查开关损耗顺序，以及打开、保持、关闭时间之和是否小于周期。")
        return self


def evaluate_rates(p, pump_w, area, fraction, refined=True):
    from ..physics.laser_dynamics import active_q_switch, saturated_cw, ideal_q_thermal_predictor
    from .laser_dynamics_studies import ActiveQSwitch, SaturatedCW

    common = dict(**{k:getattr(p,k) for k in GainMedium.model_fields}, ion_density_cm3=p.ion_density_cm3,
                  pump_power_w=pump_w, area_mm2=area, pump_mode_fraction=fraction,
                  cavity_optical_length_mm=p._optical_length or p.cavity_length_mm+(p.group_index-1)*p.gain_length_mm,
                  cavity_passes=p._cavity_passes,
                  output_coupler_transmission=p.output_transmission,
                  **{k:getattr(p,k) for k in ("absorption_fraction","pump_yield","emission_cm2",
                     "lifetime_us","pump_nm","signal_nm","roundtrip_passive_loss","gain_length_mm","basis")})
    if p.operation == "cw":
        data = saturated_cw(SaturatedCW(**common))
    elif p.operation == "passive_q":
        from ..physics.passive_q import passive_q_switch
        pq_params = PassiveQSwitch(**common, **p.absorber.model_dump())
        if refined:
            data = passive_q_switch(pq_params)
            data["rate_method"] = "passive_q_periodic_radau"
        else:
            data = passive_q_switch(
                pq_params,
                rtol=1e-4,
                atol=1e-7,
                periodic_tolerance=max(p.absorber.periodic_tolerance, 2e-3),
                max_periods=min(p.absorber.max_periods, 8),
            )
            data["rate_method"] = "passive_q_periodic_radau_coarse"
        data["converged"] = data["status"]=="completed"
    else:
        switch = {k:getattr(p,k) for k in ("repetition_rate_hz","q_open_loss","q_closed_loss",
                                            "q_opening_ns","q_hold_open_ns","q_closing_ns")}
        parameters = ActiveQSwitch(**common, **switch)
        gate_fraction = (p.q_opening_ns+p.q_hold_open_ns+p.q_closing_ns)*1e-9*p.repetition_rate_hz
        if refined:
            data = active_q_switch(parameters)
        elif gate_fraction <= .02 and not (p.signal_absorption_cm2 or p.lower_level_thermal_fraction or p.pump_absorption_cm2):
            data = ideal_q_thermal_predictor(parameters)
        else:
            # A long low-Q duty window is not an instantaneous extraction event.
            # Preserve the previous finite-switch intermediate solver there.
            data = active_q_switch(parameters.model_copy(update={"max_step_ns":12,"verify_numerics":False,"rtol":1e-6}))
            data["rate_method"] = "finite_switch_periodic_coarse"
        if refined:
            data["rate_method"] = "finite_switch_periodic_radau_verified"
    return {**data, "stimulated_w": data.get("energy_balance", {}).get("stimulated_optical_power_w"),
            "output_w": data.get("average_power_w", data.get("output_power_w")),
            "pulse_energy_mj": data["pulse_energy_j"]*1000 if data.get("pulse_energy_j") is not None else None}


def run_coupled_scan(p):
    rows = []
    for pump in p.pump_powers_w:
        try:
            row = solve_operating_point(p, pump, evaluate_rates)
            if row.get("publishable"):
                row["cw_output_w" if p.operation == "cw" else "cycle_average_w"] = row["output_w"]
            if row.get("publishable") and row.get("output_w", 0) > 0:
                modal = resonant_m2(p, row, row)
                row.update(transverse_mode=modal, output_m2=modal.get("m2"))
        except ValueError as exc:
            row = {"pump_w":pump, "status":"outside_model", "message":str(exc), "converged":False}
        rows.append(row)
    ok = [r for r in rows if r["status"] == "ok"]
    modal_missing = [r for r in ok if r.get("publishable") and r["output_w"] > 0 and r.get("output_m2") is None]
    loss_missing = [r for r in ok if "aperture_mode_selection" in r
                    and not (r["aperture_mode_selection"] or {}).get("converged")]
    explicit = p.configured_fields()
    defaults_used = [k for k in TRACKED_DEFAULT_FIELDS if k not in explicit]
    warnings = [
        *_physical_dimension_warnings(p),
        *(f"{r['pump_w']:g} W 光阑衍射损耗未收敛，仅供排查，未用于功率反馈。" for r in loss_missing),
        *(f"{r['pump_w']:g} W 主横模二阶矩随径向基函数加密尚未收敛，查看该行 transverse_mode.history。" for r in modal_missing),
    ]
    if "operation" not in explicit:
        warnings.append(
            "Default warning: 'operation' was omitted and defaulted to 'active_q' (Q-switched). "
            "Set operation='cw' explicitly for continuous-wave lasers."
        )
    defaulted_material = [k for k in MATERIAL_DEFAULT_FIELDS if k not in explicit]
    if defaulted_material and not p.medium_preset:
        warnings.append(
            "Default warning: omitted material fields used built-in Nd:YAG (1 at%) defaults "
            f"({', '.join(defaulted_material)}). Supply explicit crystal constants or medium_preset (e.g. 'Nd:YVO4 (a-cut, 1 at%, π)') for other gain media."
        )
    canonical_preset, resolved_material, preset_applied = build_resolved_material(p, p._preset_meta)
    if resolved_material.get("signal_warning"):
        warnings.append(resolved_material["signal_warning"])
    boundary_model = resolve_thermal_boundary(p)
    result = {"status": "completed" if len(ok) == len(rows) and all(r["publishable"] for r in ok) and not modal_missing and not loss_missing else "partial",
              "rows": rows, "basis": p.basis, "wavelength_nm": p.signal_nm,
              "medium_preset": canonical_preset,
              "resolved_material": resolved_material,
              "thermal_boundary_model": boundary_model,
              "defaults_used": defaults_used,
              **({"medium_preset_applied": preset_applied} if preset_applied else {}),
              "warnings": warnings,
              "attempted": len(rows), "converged_points": len(ok), "assumptions": [
        "调Q热根的中间迭代采用瞬时脉冲周期反转映射作预测，并在日志标注；最终重新积分有限开关完整周期、减半步长，再以真实受激提取量复核热平衡，预测波形不发布。",
        "右镜曲率朝腔内凹取正；稳定量为往返 ABCD 半迹，严格稳定区为 (-1,1)。",
        "稳态径向导热，高斯泵浦，侧壁对流；各点单独从冷腔跟踪。",
        boundary_model["note"],
        "均匀有效模体积，按受激发射和基态重吸收截面计算净增益；模内激发、受激提取和荧光逸出反馈到热源。默认材料及安装参数须按实物校准。",
        "每行 crystal_energy_balance 对整根增益棒的吸收泵浦、受激辐射、逸出荧光和沉积热结算。energy_balance 仅描述参与激射的有效模体积；其中的模外吸收已纳入整棒账本。腔内其他器件吸收的热量须分别计入。",
        "切向与弧矢 ABCD 分别求解；径向 LG 本征场采用两轴等效束宽和 Gouy 相位，有限孔径按内接圆近似。输出 M² 取该圆对称往返衍射算子的主本征场，在输出镜处计算二阶矩并增加径向基函数数目复核。假设横向增益呈高斯分布；调 Q 在脉冲峰值冻结增益，不含时间相关的多横模竞争。",
        "热相位屏 M² 单独给出，用于核对理想基模一次通过热像差后的二阶矩。"]}
    if ok:
        # Show the last converged operating point; all profiles are available on their rows.
        import numpy as np
        row = ok[-1]
        axis = np.linspace(-p.rod_radius_mm, p.rod_radius_mm, 65)
        radii = np.hypot(axis[:, None], axis[None, :])
        values = np.interp(radii, row["profile"]["radius_mm"], row["profile"]["temperature_k"])
        result["thermal_map"] = {"pump_w": row["pump_w"], "axis_mm": axis.tolist(),
                                 "temperature_k": [[float(v) if inside else None for v, inside in zip(line, mask)]
                                 for line, mask in zip(values, radii <= p.rod_radius_mm)]}
    return result


SCAN_COLUMNS = {"pump_w":"泵浦 / W", "output_w":"平均输出 / W", "pulse_fwhm_ns":"脉宽 / ns",
                "pulse_energy_mj":"单脉冲能量 / mJ", "thermal_focal_mm":"空气等效热焦距 / mm",
                "output_m2":"输出主横模 M²", "m2_phase_screen":"热相位屏 M²", "stability_half_trace":"往返半迹",
                "iterations":"迭代数", "residual":"相对残差", "status":"工况状态"}
COUPLED_LASER = Study("coupled_laser_scan", "端泵固体激光器光热闭环扫描", "1",
    "连续波或周期主动调Q，侧冷圆棒温度、自由端面形变、热透镜、双镜腔模及受激辐射反向更新热量。含完整迭代记录。",
    CoupledLaserScan, run_coupled_scan, metrics={"attempted":"计算工况数", "converged_points":"收敛工况数"},
    input_ports={"pump_powers_w":at_wavelength(OUTGOING_POWER.model_copy(update={"shape":"series"}),"pump_nm"),
                 "absorption_fraction":ABSORPTION_FRACTION,"pump_radius_mm":PUMP_RADIUS},
    row_outputs={"rows":RowOutputs(columns={"cw_output_w":at_wavelength(OUTGOING_POWER),
                         "cycle_average_w":at_wavelength(Port(quantity="laser.time-averaged-output-power",label="周期平均输出",unit="W",scale=1)),
                         "power_waveform":Port(quantity="laser.power-waveform", label="输出时域波形",unit="W",scale=1,shape="state")},
                 coordinates={"pump_w":"泵浦 W"}, identity_fields=("pump_w",), where={"publishable":True}, available_on_partial=True)},
    table=("rows", SCAN_COLUMNS),
    raster=RasterView(x="thermal_map.axis_mm", y="thermal_map.axis_mm", z="thermal_map.temperature_k",
                      label="末个收敛工况的晶体横截面温度 / K", x_label="x / mm", y_label="y / mm", equal_scale=True),
    plots={label:("入射泵浦 / W",label,[(label,"rows.*.pump_w",f"rows.*.{key}","lines+markers")])
           for key,label in SCAN_COLUMNS.items() if key in {"output_w","pulse_fwhm_ns","output_m2","thermal_focal_mm","stability_half_trace"}},
    keywords=("热透镜","热形变","热耦合","pump scan","Nd:YAG","调Q","M²","冷却","温度分布"))
