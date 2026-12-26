"""Workbench material/orientation adapter to the existing three-wave power solver."""
import math
from typing import Literal
from pydantic import Field,model_validator

from ..study_api import Port,StrictInput,Study
from ..physics.crystal_orientation import CONFIGURATIONS,phase_matched_coefficients,resolve_orientation
from ..physics.nonlinear_power import single_pass
from .nonlinear_power import SFGInput,SFGParameters,PowerWaveform,WAVEFORM_PORT,NonlinearCascade,nonlinear_cascade,NONLINEAR_POWER_STUDIES,Note,Positive
from .project_outputs import OUTGOING_POWER,at_wavelength


class DirectionalCrystal(StrictInput):
    material: str | None = Field(default=None,title="非线性晶体")
    plane: Literal["xy","yz","xz","qpm"] | None = None
    pm_type: Literal["I","II"] = "I"
    phi_deg: float | None = None
    tensor: list[list[float]] | None = None
    poling_period_um: float | None = Field(default=None,gt=0)
    configuration:Literal["ktp_1064_type_ii","lbo_1064_532_type_ii"]=Field(default="ktp_1064_type_ii",title="晶体与已核验偏振工况",
        json_schema_extra={"x-enum-labels":{"ktp_1064_type_ii":"KTP：1064+1064→532，Type II，xy平面",
                                          "lbo_1064_532_type_ii":"LBO：1064+532→354.667，Type II，yz平面"}})
    angle_deg:float|None=Field(default=None,ge=0,le=90,title="主平面角度 / °（留空求相位匹配角）",
        description="KTP为φ，从+x向+y且θ=90°；LBO为θ，从+z向+y且φ=90°。指定角度按真实失配计算，不自动改回匹配角。")
    temperature_c:float=Field(default=20,title="条件工况温度 / °C",description="用于主轴折射率热光修正。")
    first_nm:float=Field(default=1064,gt=0,title="第一输入真空波长 / nm",description="第一输入光波长。")
    second_nm:float|None=Field(default=None,gt=0,title="第二输入真空波长 / nm",description="留空时沿用所选示例的第二输入波长。")
    first_w:float=Field(default=.5,ge=0,le=1e18,title="第一本征偏振输入功率 / W",description="KTP沿z；LBO沿x。是该模式分量功率，不能把总功率同时填到两输入。")
    second_w:float=Field(default=.5,ge=0,le=1e18,title="第二本征偏振输入功率 / W",description="KTP位于xy面；LBO位于yz面。输入面功率，未自动加入偏振器或界面损失。")
    sum_seed_w:float=Field(default=0,ge=0,le=1e18,title="和频种子输入功率 / W")
    first_phase_rad:float=Field(default=0,title="第一模式入口相位 / rad")
    second_phase_rad:float=Field(default=0,title="第二模式入口相位 / rad")
    sum_phase_rad:float=Field(default=0,title="和频种子入口相位 / rad")
    length_mm:float=Field(default=10,gt=0,le=1e4,title="晶体长度 / mm")
    effective_area_mm2:float=Field(default=math.pi*.5**2,ge=1e-12,le=1e12,title="共同均匀有效面积 / mm²")
    first_loss_per_mm:float=Field(default=0,ge=0,le=1e6,title="第一模式功率吸收 / mm⁻¹",description="默认0为理想化假设，不是厂商保证。")
    second_loss_per_mm:float=Field(default=0,ge=0,le=1e6,title="第二模式功率吸收 / mm⁻¹",description="默认0为理想化假设，不是厂商保证。")
    sum_loss_per_mm:float=Field(default=0,ge=0,le=1e6,title="和频模式功率吸收 / mm⁻¹",description="默认0为理想化假设，不是厂商保证。")
    relative_tolerance:float=Field(default=1e-8,ge=1e-11,le=1e-5,title="传播积分相对容差")
    samples:int=Field(default=101,ge=21,le=2001,title="轴向显示点数")

    @model_validator(mode="after")
    def supported_conditions(self):
        spec=CONFIGURATIONS[self.configuration]
        if self.second_nm is None:
            self.second_nm=self.first_nm if self.material else spec["second_nm"]
        return self


def directional_conversion(args):
    if args.material:
        orientation=phase_matched_coefficients(args.material,args.first_nm,args.second_nm,args.temperature_c,
            args.pm_type,args.plane,angle_deg=args.angle_deg,phi_deg=args.phi_deg,tensor=args.tensor,poling_period_um=args.poling_period_um)
        basis=orientation["tensor_source"]
        polarization=" + ".join(orientation["assignment"][:2])+" → "+orientation["assignment"][2]
        orientation.update(angle_mode="specified_angle" if args.angle_deg is not None else "phase_matched",
            validity={"basis":basis},waves=[{"wave":label,"wavelength_nm":orientation[wave+"_nm"],
            "polarization":pol,"effective_index":orientation["n_"+wave]} for wave,pol,label in zip(
            ("first","second","sum"),orientation["assignment"],("第一输入","第二输入","和频输出"))])
    else:
        orientation=resolve_orientation(args.configuration,args.angle_deg,args.first_nm,args.second_nm,args.temperature_c)
        spec=CONFIGURATIONS[args.configuration]
        basis=f"EKSMA Rev.20220510 {orientation['source_url']}；色散数据集 {orientation['dispersion_dataset']}。"
        polarization=" + ".join(spec["polarizations"][:2])+" → "+spec["polarizations"][2]+"；"+orientation["tensor_formula"]+"；"+orientation["tensor_basis"]
    physical={key:getattr(args,key) for key in ("length_mm","effective_area_mm2","temperature_c","relative_tolerance",
        "first_w","second_w","sum_seed_w","first_phase_rad","second_phase_rad","sum_phase_rad",
        "first_loss_per_mm","second_loss_per_mm","sum_loss_per_mm","samples")}
    model=SFGInput(**physical,process="sfg",material=orientation["crystal"] if args.material else f"{orientation['crystal']} / EKSMA2022 source-conditioned orientation",
        qpm_wavevector_per_mm=orientation.get("qpm_wavevector_per_mm",0.),
        walkoff_xy_mrad=orientation["walkoff_xy_mrad"],
        parameter_basis=basis,polarization_basis=polarization,valid_temperature_c=None,
        temperature_evidence=orientation["temperature_evidence"],
        valid_wavelength_nm=[orientation["sum_nm"],max(args.first_nm,args.second_nm)],
        **{key:orientation[key] for key in ("first_nm","second_nm","n_first","n_second","n_sum","d_eff_pm_per_v")})
    result=single_pass(model)
    excluded={"first_w","second_w","sum_seed_w","first_phase_rad","second_phase_rad","sum_phase_rad","samples"}
    resolved={key:value for key,value in model.model_dump().items() if key not in excluded}
    for row,key in zip(orientation["waves"],["first_output_w","second_output_w","sum_output_w"]):
        row["output_w"]=result[key]
    return {**result,**orientation,"resolved_model":resolved,"configuration":args.material or args.configuration,
        "summary":f"{orientation['crystal']} {'自动相位匹配' if orientation['angle_mode']=='phase_matched' else '指定角度'}：θ={orientation['theta_deg']:.6g}°、φ={orientation['phi_deg']:.6g}°，"
                  f"和频输出 {result['converted_power_w']:.6g} W；折射率与d_eff由来源数据和方向计算。",
        "assumptions":[*result["assumptions"],orientation["validity"]["basis"],
            "resolved_model是同一已计算方向的明确三波参数，可作为晶体级联stage；改变角度须重新求解，不能只改显示角度。"]}


RESOLVED_MODEL_PORT=Port(quantity="nonlinear.three-wave-parameters",label="已解析晶体方向与三波参数",unit="1",scale=1,shape="state")


DIRECTIONAL_CRYSTAL_STUDY=Study("crystal_directional_conversion","晶轴方向与单程转换","1",
    "选择有来源的室温晶体工况和角度（留空自动相位匹配），自动计算三个有效折射率及张量投影，并调用耗尽三波引擎求实际功率。",
    DirectionalCrystal,directional_conversion,
    metrics={"theta_deg":"θ / °","phi_deg":"φ / °","d_eff_pm_per_v":"d_eff / pm·V⁻¹",
             "phase_mismatch_per_mm":"Δk / mm⁻¹","converted_power_w":"和频输出 / W","net_conversion_efficiency":"净转换效率"},
    chart=("传播距离 / mm","功率 / W",[("第一输入","profile.z_mm","profile.first_w","lines"),
        ("第二输入","profile.z_mm","profile.second_w","lines"),("和频输出","profile.z_mm","profile.sum_w","lines")]),
    table=("waves",{"wave":"模式","wavelength_nm":"真空波长 / nm","polarization":"本征偏振",
                   "effective_index":"有效折射率","nx":"n_x","ny":"n_y","nz":"n_z","output_w":"末端功率 / W"}),
    input_ports={"first_w":at_wavelength(OUTGOING_POWER,"first_nm"),"second_w":at_wavelength(OUTGOING_POWER,"second_nm"),
                 "length_mm":Port(quantity="geometry.length",label="实际晶体厚度",unit="mm",scale=.001)},
    output_ports={"converted_power_w":at_wavelength(OUTGOING_POWER,"converted_wavelength_nm"),
        "first_output_w":at_wavelength(OUTGOING_POWER,"first_nm"),"second_output_w":at_wavelength(OUTGOING_POWER,"second_nm"),
        "resolved_model":RESOLVED_MODEL_PORT},
    keywords=("KTP","LBO","晶轴","切角","倍频","和频","相位匹配","effective index","d_eff","Sellmeier"))


class ResolvedCrystalPulse(StrictInput):
    waveform:PowerWaveform=Field(title="上游真实功率波形")
    resolved_model:SFGParameters=Field(title="关联晶体方向计算得到的材料参数",
        description="直接连接晶体方向研究的resolved_model输出；保留其色散、张量、长度、面积、温度、损耗和来源。")
    ports:list[str]=Field(min_length=3,max_length=3,title="第一输入、第二输入、和频输出通道",
        description="按此顺序填上游通道uid。两输入必须已存在；第三个可创建零种子输出。需要声明实际偏振/晶轴配准。")
    quasi_cw_basis: str = Field(default="", title="准连续包络及晶轴配准依据",
        description="确认脉冲变化远慢于群延迟与材料响应；写明各输入通道对应的晶体本征偏振。不适用于飞秒或未建模走离。")
    full_period_ns:Positive|None=Field(default=None,title="完整重复周期 / ns（可选）",
        description="仅在波形覆盖完整重复周期时填写，才发布该晶体周期平均沉积热；不能从截取的单脉冲重建平均功率。")

    def as_cascade(self):
        return NonlinearCascade(waveform=self.waveform,stages=[{"model":self.resolved_model,"ports":self.ports}],
            quasi_cw_basis=self.quasi_cw_basis,full_period_ns=self.full_period_ns)

    @model_validator(mode="after")
    def compatible_stage(self):
        self.as_cascade()
        return self


def resolved_crystal_pulse(args):
    result=nonlinear_cascade(args.as_cascade())
    # Full material/polarization provenance stays beside the pulse result; the
    # study manager separately freezes both actual upstream record connections.
    return {**result,"resolved_model":args.resolved_model.model_dump(),
        "material_basis":args.resolved_model.parameter_basis,
        "polarization_basis":args.resolved_model.polarization_basis,
        "summary":f"{args.resolved_model.material}：按关联材料参数逐时刻传播上游波形，输出能量 {result['output_energy_j']:.6g} J；"
                  "保留各通道相位、完整能量与本级沉积热。",
        "assumptions":[*result["assumptions"],args.resolved_model.parameter_basis,args.resolved_model.polarization_basis]}


_CASCADE_PRESENTATION=next(study for study in NONLINEAR_POWER_STUDIES if study.name=="nonlinear_waveform_cascade")
RESOLVED_CRYSTAL_PULSE_STUDY=Study("resolved_crystal_pulse","关联晶体参数的脉冲单程转换","1",
    "同时连接材料方向记录和上游真实波形，无需复制折射率或张量系数；调用原单级三波传播，保留波形、能量、热及来源。",
    ResolvedCrystalPulse,resolved_crystal_pulse,
    metrics=_CASCADE_PRESENTATION.metrics,chart=_CASCADE_PRESENTATION.chart,table=_CASCADE_PRESENTATION.table,
    input_ports={"waveform":WAVEFORM_PORT,"resolved_model":RESOLVED_MODEL_PORT},
    output_ports={"waveform":WAVEFORM_PORT,"resolved_model":RESOLVED_MODEL_PORT},
    row_outputs=_CASCADE_PRESENTATION.row_outputs,
    keywords=("KTP","LBO","脉冲","材料关联","晶轴","倍频","和频","resolved_model","waveform"))
