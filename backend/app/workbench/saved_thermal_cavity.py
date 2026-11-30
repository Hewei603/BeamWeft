"""Resolve the two-mirror rod model directly from a frozen optical project revision."""
from dataclasses import replace

from pydantic import Field, create_model

from ..study_api import StrictInput
from .observation import OpticalLayout
from .project_outputs import LAYOUT
from .thermo_laser_study import COUPLED_LASER, CoupledLaserScan, run_coupled_scan

GEOMETRY_FIELDS = {"cavity_length_mm", "input_radius_mm", "output_radius_mm", "crystal_start_mm",
                   "gain_length_mm", "crystal_index", "signal_nm"}
# Use the same units, constraints and defaults as the standalone study. Geometry
# appears only in the revision input, so stale manually entered dimensions cannot override edits.
RodLaserConditions = create_model("RodLaserConditions", __base__=StrictInput, **{
    k:(field.annotation,field) for k,field in CoupledLaserScan.model_fields.items() if k not in GEOMETRY_FIELDS
})


class SavedCavityStudy(StrictInput):
    layout: OpticalLayout = Field(title="已保存的顺序谐振腔模型")
    gain_uid: str = Field(min_length=1, title="增益晶体的工程元件标识")
    conditions: RodLaserConditions = Field(default_factory=RodLaserConditions, title="泵浦、开关、热边界及损耗")


def resolve_cavity(params):
    system = params.layout.system
    elements = system.elements
    if system.mode != "standing_wave" or len(elements) < 3 or elements[0].kind != "mirror" or elements[-1].kind != "mirror":
        raise ValueError("该光热模型需要驻波直腔，两端为反射镜，中间含一个均匀增益圆棒段。")
    first, last = elements[0], elements[-1]
    if last.radius_mm is None:
        raise ValueError("当前闭环求解器要求末端输出镜具有有限曲率，可将物理输出端安排在末端。")
    location = 0.
    rod = None
    ident = [1.,0.,0.,1.]
    for e in elements:
        is_rod = e.uid == params.gain_uid
        if e.aoi_deg or (e.clear_aperture is not None and not is_rod):
            raise ValueError(f"元件「{e.name}」含斜入射或有限孔径，该轴对称无截断模型不能直接采用。")
    for e in elements[1:-1]:
        if e.uid == params.gain_uid:
            if e.kind != "space" or e.n is None or e.n <= 1. or e.length_mm <= 0:
                raise ValueError("指定的增益元件必须是具有实体长度、工作波长折射率的均匀介质段。")
            ap = e.clear_aperture
            if ap and (ap.shape != "ellipse" or ap.center_t_mm or ap.center_s_mm or
                       min(ap.width_mm, ap.height_mm or ap.width_mm) < 2*params.conditions.rod_radius_mm):
                raise ValueError("晶体有效通光孔径须覆盖所填圆棒横截面，偏心或截断需要二维模型。")
            rod = {"crystal_start_mm":location,"gain_length_mm":e.length_mm,"crystal_index":e.n}
        elif e.kind == "matrix" and e.length_mm == 0 and e.matrix_t == ident and (e.matrix_s is None or e.matrix_s == ident):
            continue
        elif e.kind != "space" or e.n != 1 or e.medium_role:
            raise ValueError(f"元件「{e.name}」超出该闭环模型的双镜、空气间隔、单根增益棒与理想零厚度参考面范围。")
        location += e.length_mm
    if rod is None:
        raise ValueError("该工程修订的腔内没有指定的增益介质标识。")
    return CoupledLaserScan(**params.conditions.model_dump(), **rod, signal_nm=system.wavelength_nm,
                            cavity_length_mm=location,input_radius_mm=first.radius_mm,output_radius_mm=last.radius_mm)


def scan_saved_cavity(params):
    conditions = resolve_cavity(params)
    result = run_coupled_scan(conditions)
    result["resolved_geometry"] = {k:getattr(conditions,k) for k in sorted(GEOMETRY_FIELDS)}
    result["assumptions"].append("两镜、主腔间距、工作波长和增益介质来自输入工程修订；入射泵浦、损耗、开关时序、棒外径和冷却由工况明确给定。")
    return result


SAVED_THERMAL_CAVITY = replace(COUPLED_LASER, name="scan_saved_thermal_cavity", title="已保存谐振腔的光热闭环扫描",
    scope="引用工程修订中实际的正入射双镜、均匀圆棒和空气间距，以指定泵浦、损耗和热边界进行连续或主动调 Q 计算。",
    inputs=SavedCavityStudy, compute=scan_saved_cavity, input_ports={"layout":LAYOUT},
    report={"kind":"laser_system", "layout":"inputs.layout", "conditions":"inputs.conditions", "rows":"output.rows"})
