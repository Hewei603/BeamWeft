"""Typed evidence adapters; no laser/nonlinear numerical model is duplicated here."""
from dataclasses import replace
import math
from typing import Literal

from pydantic import Field, create_model, model_validator

from ..study_api import Condition, ConditionMatch, Port, StrictInput, Study
from ..study_compat import MODEL_REVISION
from .beam_source import MEDIUM_BEAM, MediumBeamState
from .chain_ports import ABSORPTION_FRACTION, PUMP_BUDGET, PUMP_RADIUS, PUMP_STATE, Note, PumpBudgetSample, PumpOperatingPoints
from .layout_prefix import LayoutPrefixes
from .nonlinear_power import PowerWaveform, WAVEFORM_PORT, _integral
from .observation import OpticalLayout, _incident_power, _primary_power, host_positions, locate_planes
from .project_outputs import LAYOUT, OUTGOING_POWER, WAVELENGTH, at_wavelength
from .saved_thermal_cavity import RodLaserConditions, SAVED_THERMAL_CAVITY, SavedCavityStudy, scan_saved_cavity
from .gain_medium import MediumPresetInput
from .shared_media import resolved_host_route


class PumpBudgetAdapter(StrictInput):
    budget: PumpBudgetSample = Field(title="冻结的增益段泵浦预算")
    nominal_power_w: float | None = Field(default=None,ge=0,le=1e5,title="区间内指定的名义入射功率 / W",
        description="预算已是单值时不必填；非单值区间不自动取中点。该值是所选增益段外侧入面的功率，不是光源额定功率。")
    nominal_basis: str | None = Field(default="", max_length=2000,title="选择名义值的测量/假设依据")
    relative_factors: list[float] = Field(default_factory=lambda:[1.],min_length=1,max_length=81,title="相对名义功率的扫描倍率")
    scan_basis: str | None = Field(default="", max_length=2000,title="扫描中吸收及光斑保持不变的依据")
    beam: MediumBeamState | None = Field(default=None,title="可选：实际取样面的泵浦光束状态")
    beam_registration: str = Field(default="", max_length=500,title="光束取样面与晶体热源半径的对应依据")
    beam_radius_model: Literal["strict_gaussian","calibrated_gaussian_equivalent"] = Field(default="strict_gaussian",
        title="泵半径模型",description="默认只接受Gaussian 1/e²宽度；使用等效/二阶矩宽度须显式校准为Gaussian热源近似，并保留依据。")
    equivalent_radius_basis: str | None = Field(default="", max_length=2000,title="等效宽度用于Gaussian热源的校准/假设依据")

    @model_validator(mode="after")
    def scales(self):
        if any(f<0 for f in self.relative_factors):
            raise ValueError("泵浦扫描倍率必须非负。")
        return self


def adapt_pump_budget(p):
    b=p.budget
    notes=["入射功率口径为增益段外侧入面；体吸收份额包括已登记的入面保留率，不包括未归因损耗。"]
    bounds=b.incident_w
    if bounds is not None and bounds[0]>bounds[1]:
        raise ValueError("冻结预算功率区间次序错误。")
    if p.nominal_power_w is None:
        if bounds is None or bounds[0]!=bounds[1]:
            raise ValueError("泵浦预算没有唯一名义入射功率；请提供区间内名义值及依据，不自动取中点。")
        nominal=bounds[0]
    else:
        nominal=p.nominal_power_w
        if bounds is not None and not bounds[0]<=nominal<=bounds[1]:
            raise ValueError("名义泵浦功率不在所选冻结预算的入射范围内。")
        if p.nominal_basis:
            notes.append(p.nominal_basis)
    absorption=b.local_absorbed_fraction
    if absorption is None or absorption[0]!=absorption[1]:
        raise ValueError("该段没有唯一、已归因为体吸收的入射吸收份额；净保留率不能替代吸收率。")
    radius=None
    if p.beam is not None:
        if not math.isclose(p.beam.wavelength_nm,b.wavelength_nm,rel_tol=1e-12):
            raise ValueError("泵浦光束与预算波长不一致。")
        axes=[p.beam.axis(a) for a in ("tangential","sagittal")]
        if any(a.radius_mm is None for a in axes):
            raise ValueError("泵浦光束状态含未知宽度，不能自动生成热源半径。")
        if any(a.width_basis()!="gaussian" for a in axes):
            if p.beam_radius_model!="calibrated_gaussian_equivalent":
                raise ValueError("等效/二阶矩宽度不是已验证Gaussian热源；须显式选择校准的Gaussian等效模型并填写依据。")
            notes.append("Gaussian等效热源近似（非原始光束真实性证明）："+(p.equivalent_radius_basis or ""))
        if not math.isclose(axes[0].radius_mm,axes[1].radius_mm,rel_tol=1e-6):
            raise ValueError("椭圆光斑不能自动压成圆对称泵浦半径。")
        radius=axes[0].radius_mm
        notes.extend([p.beam_registration,*p.beam.model_warnings])
    if p.scan_basis:
        notes.append(p.scan_basis)
    notes.extend(b.incomplete)
    state=PumpOperatingPoints(revision=b.revision,path_uid=b.path_uid,scope=b.scope,element_uid=b.element_uid,
        length_mm=b.length_mm,pump_nm=b.wavelength_nm,pump_power_w=nominal,
        pump_powers_w=[nominal*f for f in p.relative_factors],absorption_fraction=absorption[0],
        pump_radius_mm=radius,radius_basis=(p.beam_registration+("；"+p.equivalent_radius_basis if p.equivalent_radius_basis else "")) if radius is not None else None,assumptions=notes)
    return {"status":"completed",**state.model_dump(),"pump":state.model_dump(),
            "summary":f"泵浦预算生成{len(state.pump_powers_w)}个工作点；体吸收份额{state.absorption_fraction:.6g}。"}


BOUND_PUMP_FIELDS={"pump_powers_w","pump_nm","absorption_fraction","pump_radius_mm"}
BoundRodConditions=create_model("BoundRodConditions",__base__=MediumPresetInput,**{
    k:(v.annotation,v) for k,v in RodLaserConditions.model_fields.items() if k not in BOUND_PUMP_FIELDS})


class BoundThermalCavity(StrictInput):
    layout: OpticalLayout = Field(title="冻结的谐振腔工程")
    gain_uid: Note = Field(title="增益晶体标识")
    pump: PumpOperatingPoints = Field(title="已适配的泵浦工况")
    conditions: BoundRodConditions = Field(default_factory=BoundRodConditions,title="开关、材料、冷却及腔损耗")
    fallback_pump_radius_mm: float | None = Field(default=None,gt=0,title="无光斑证据时明确假设的泵浦半径 / mm")
    fallback_radius_basis: str | None = Field(default="", max_length=2000,title="假设半径依据")


def scan_bound_cavity(p):
    if p.pump.scope!="host" or p.pump.element_uid!=p.gain_uid:
        raise ValueError("所选泵浦预算不是该主腔增益晶体的同一实体段。")
    rod=next((e for e in p.layout.system.elements if e.uid==p.gain_uid),None)
    if rod is None or not math.isclose(rod.length_mm,p.pump.length_mm,rel_tol=1e-12):
        raise ValueError("泵浦预算与谐振腔的增益段长度不符；请重算同一工程版本的预算。")
    radius=p.pump.pump_radius_mm
    if radius is not None and p.fallback_pump_radius_mm is not None:
        raise ValueError("已有泵浦光斑证据时不能同时提供备用半径，避免重复覆盖。")
    if radius is None:
        if p.fallback_pump_radius_mm is None:
            raise ValueError("泵浦状态无可用Gaussian半径；请明确给出备用半径及假设依据。")
        radius=p.fallback_pump_radius_mm
    conditions=RodLaserConditions(**p.conditions.model_dump(exclude_unset=True),pump_powers_w=p.pump.pump_powers_w,
        pump_nm=p.pump.pump_nm,absorption_fraction=p.pump.absorption_fraction,pump_radius_mm=radius)
    result=scan_saved_cavity(SavedCavityStudy(layout=p.layout,gain_uid=p.gain_uid,conditions=conditions))
    result["resolved_material"]["field_sources"]["pump_nm"]="pump_budget"
    result["resolved_conditions"]=conditions.model_dump()
    result["pump_source"]=p.pump.model_dump()
    result["assumptions"].extend(p.pump.assumptions)
    if p.fallback_radius_basis:
        result["assumptions"].append("备用泵浦半径假设："+p.fallback_radius_basis)
    return result


class WaveformReceiver(StrictInput):
    waveform: PowerWaveform = Field(title="上游实际多通道功率波形")
    channel_uid: Note = Field(title="唯一接收通道标识",description="相同波长的不同偏振/空间通道仍分别选择，禁止隐式相加。")
    wavelength_nm: float = Field(gt=0,title="接收波长 / nm")
    layout: OpticalLayout | None = Field(default=None,title="可选：绑定冻结的光学工程")
    plane_uid: str | None = Field(default=None,title="实际观察面标识")
    path_uid: str = Field(default="primary",title="该束光在工程内的路径标识")
    receiver_label: str | None = Field(default=None,title="未绑定工程时的接收面名称")
    registration: str = Field(default="", title="波形参考面、接收面及通道的对应依据")
    transfer: Literal["at_receiver","passive_path"] = Field(default="at_receiver",title="读取位置",
        description="at_receiver：输入已在接收面，不再扣光路损耗；passive_path：输入在选定路径源面，显式采用该工程预算到观察面的线性保留率。")
    full_period_ns: float | None = Field(default=None,gt=0,title="完整重复周期 / ns（可选）")
    spectral_transmission: float = Field(default=1,ge=0,le=1,title="所选通道滤光透过率")
    publish_waveform: bool = Field(default=False,title="发布接收波形")


def receiver_readout(p):
    channel=next((c for c in p.waveform.channels if c.uid==p.channel_uid),None)
    if channel is None or not math.isclose(channel.wavelength_nm,p.wavelength_nm,rel_tol=1e-12):
        raise ValueError("接收通道不存在或其实际波长与指定接收波长不符。")
    span=p.waveform.time_ns[-1]-p.waveform.time_ns[0]
    if p.full_period_ns is not None and not math.isclose(span,p.full_period_ns,rel_tol=1e-8):
        raise ValueError("输入时间窗口不等于声明的完整重复周期，不能换算周期平均功率。")
    notes=[p.registration,"单一标识通道的理想全口径功率读数；未模拟探测器响应、带宽、空间积分孔径或相位。"]
    location={"label":p.receiver_label}
    retained=1.
    if p.layout is not None:
        if not p.plane_uid:
            raise ValueError("绑定工程后必须指定实际观察面。")
        _,location=LayoutPrefixes.from_document(p.layout.model_dump()).project(p.plane_uid,p.path_uid)
        if not math.isclose(location["wavelength_nm"],p.wavelength_nm,rel_tol=1e-12):
            raise ValueError("实际工程路径在该观察面的波长与接收波长不符。")
        if p.transfer=="passive_path":
            anchors=host_positions(p.layout.system)
            located=locate_planes(p.layout,anchors)
            planes=[plane for plane,error in located.values() if plane is not None and not error]
            if p.path_uid=="primary":
                budgets=_primary_power(p.layout,planes)
                budget=budgets[0] if budgets else None
            else:
                path=next((v for v in p.layout.incident_paths if v.uid==p.path_uid),None)
                if path is None or path.power_budget is None:
                    raise ValueError("该路径未登记波长对应的无源功率预算。")
                route,issue=resolved_host_route(path,anchors,p.layout.system.wavelength_nm)
                budget=_incident_power(path,[(e,z,index["n"]) for e,z,index in route],issue,planes)
            sampled=next((v for v in (budget or {}).get("planes",[]) if v["plane_uid"]==p.plane_uid),None)
            if sampled is None:
                raise ValueError("没有该实际观察面处的无源功率预算，不能猜测传播损耗。")
            fraction=sampled["forward"]["fraction"]
            if fraction[0]!=fraction[1]:
                raise ValueError("该观察面的无源保留率仍是区间；不能静默选值或宣称确定接收读数。")
            retained=fraction[0]
            notes.extend([sampled["note"],"已显式应用冻结工程的线性无源保留率；移出所选支路的能量不自动认定为热。"])
    elif p.transfer=="passive_path" or p.plane_uid or not (p.receiver_label or "").strip():
        raise ValueError("无源路径或观察面标识必须绑定工程；独立读数需明确接收面名称。")
    retained *= p.spectral_transmission
    powers=[v*retained for v in channel.power_w]
    energy=_integral(p.waveform.time_ns,powers)
    incoming=_integral(p.waveform.time_ns,channel.power_w)
    return {"status":"completed","channel_uid":p.channel_uid,"wavelength_nm":p.wavelength_nm,
        "location":location,"transfer":p.transfer,"retained_fraction":retained,
        "time_ns":p.waveform.time_ns,"power_w":powers,"energy_j":energy,"peak_power_w":max(powers),
        **({"waveform":{"time_ns":p.waveform.time_ns,"channels":[{**channel.model_dump(),"power_w":powers,
                  "phase_rad":channel.phase_rad if p.transfer=="at_receiver" else None}]}} if p.publish_waveform else {}),
        "window_mean_power_w":energy/(span*1e-9),
        "average_power_w":energy/(p.full_period_ns*1e-9) if p.full_period_ns is not None else None,
        "input_channel_energy_j":incoming,"removed_from_path_energy_j":incoming-energy,
        "assumptions":notes,"summary":f"接收通道{p.channel_uid}，{p.wavelength_nm:g}nm；窗口能量{energy:.6g}J。"}


PUMP_ADAPTER=Study("pump_budget_operating_points","泵浦预算到激光工况","1",
    "从同一冻结增益段预算提取名义功率和体吸收份额，可按明确倍率扫描；只有已配准圆对称Gaussian光斑才提供热源半径。",
    PumpBudgetAdapter,adapt_pump_budget,metrics={"pump_power_w":"名义入射 / W","absorption_fraction":"体吸收份额","pump_radius_mm":"泵半径 / mm"},
    input_ports={"budget":PUMP_BUDGET,"beam":MEDIUM_BEAM},
    registration_inputs={"beam":"beam_registration"},
    output_ports={"pump":PUMP_STATE,"pump_power_w":at_wavelength(OUTGOING_POWER,"pump_nm"),
        "pump_powers_w":at_wavelength(OUTGOING_POWER.model_copy(update={"shape":"series"}),"pump_nm"),
        "pump_nm":WAVELENGTH,"absorption_fraction":ABSORPTION_FRACTION,"pump_radius_mm":PUMP_RADIUS})
BOUND_CAVITY=replace(SAVED_THERMAL_CAVITY,name="scan_bound_thermal_cavity",title="已连接泵浦的谐振腔光热扫描",
    inputs=BoundThermalCavity,compute=scan_bound_cavity,input_ports={"layout":LAYOUT,"pump":PUMP_STATE.model_copy(update={
        "conditions":{MODEL_REVISION:Condition(path="pump.revision",label="泵浦来源工程版本",value_type="text")}})},
    condition_matches=(ConditionMatch(anchor="layout",other="pump",keys={MODEL_REVISION:"工程版本"}),),
    report={"kind":"laser_system","layout":"inputs.layout","conditions":"output.resolved_conditions","rows":"output.rows"})
RECEIVER=Study("waveform_receiver_readout","指定波长与观察面的波形读数","1",
    "显式选择单一波长/通道，在实际工程观察面读取功率与窗口能量；可选择应用该路径已有无源预算，平均功率须有完整周期。",
    WaveformReceiver,receiver_readout,metrics={"energy_j":"窗口光能 / J","peak_power_w":"峰值 / W","average_power_w":"周期平均 / W"},
    input_ports={"waveform":WAVEFORM_PORT,"layout":LAYOUT,"wavelength_nm":WAVELENGTH},
    registration_inputs={"waveform":"registration","layout":"registration"},
    output_ports={"waveform":WAVEFORM_PORT,"peak_power_w":at_wavelength(
            OUTGOING_POWER.model_copy(update={"label":"接收峰值功率","power_basis":"peak"})),
        "energy_j":at_wavelength(Port(quantity="optics.time-window-energy",label="接收窗口光能",unit="J",scale=1)),
        "average_power_w":at_wavelength(Port(quantity="laser.time-averaged-output-power",label="接收周期平均功率",unit="W",scale=1))},
    chart=("原始时间 / ns","接收功率 / W",[("所选通道","time_ns","power_w","lines")]))
CHAIN_ADAPTER_STUDIES=(PUMP_ADAPTER,BOUND_CAVITY,RECEIVER)
