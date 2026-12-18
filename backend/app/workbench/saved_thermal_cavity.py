"""Resolve the two-mirror rod model directly from a frozen optical project revision."""
from dataclasses import replace

import numpy as np
from ..physics import beam
from .optics import _matrix

from pydantic import Field, create_model, model_validator

from ..physics.gain_medium import PRESET_TO_THERMAL_FIELDS, apply_medium_preset_to_input
from ..study_api import StrictInput
from .observation import OpticalLayout
from .project_outputs import LAYOUT
from .thermo_laser_study import COUPLED_LASER, CoupledLaserScan, run_coupled_scan

GEOMETRY_FIELDS = {"cavity_length_mm", "input_radius_mm", "output_radius_mm", "crystal_start_mm",
                   "gain_length_mm", "crystal_index", "signal_nm"}
# Use the same units, constraints and defaults as the standalone study. Geometry
# appears only in the revision input, so stale manually entered dimensions cannot override edits.
def _apply_rod_preset(cls, data):
    if isinstance(data, dict) and data.get("medium_preset"):
        updated, _meta = apply_medium_preset_to_input(
            data, PRESET_TO_THERMAL_FIELDS, set(cls.model_fields) - GEOMETRY_FIELDS
        )
        return updated
    return data


RodLaserConditions = create_model(
    "RodLaserConditions",
    __base__=StrictInput,
    __validators__={"_apply_rod_preset": model_validator(mode="before")(classmethod(_apply_rod_preset))},
    **{k: (field.annotation, field) for k, field in CoupledLaserScan.model_fields.items() if k not in GEOMETRY_FIELDS},
)


class SavedCavityStudy(StrictInput):
    layout: OpticalLayout = Field(title="已保存的顺序谐振腔模型")
    gain_uid: str = Field(min_length=1, title="增益晶体的工程元件标识")
    conditions: RodLaserConditions = Field(default_factory=RodLaserConditions, title="泵浦、开关、热边界及损耗")


def resolve_cavity(params):
    system = params.layout.system
    elements = system.elements
    ring = system.mode == "ring"
    if system.mode not in ("standing_wave","ring") or len(elements) < 3 or (
            not ring and (elements[0].kind != "mirror" or elements[-1].kind != "mirror")):
        raise ValueError("热腔需要环形往返光路，或两端含反射镜的驻波光路。")
    first, last = elements[0], elements[-1]
    gain_index = next((i for i,item in enumerate(elements) if item.uid == params.gain_uid),None)
    if gain_index is None:
        raise ValueError("光路中没有指定的增益介质。")
    rod = elements[gain_index]
    if rod.kind != "space" or not rod.n or rod.length_mm <= 0:
        raise ValueError("增益介质需要实体长度与工作折射率。")
    config = CoupledLaserScan(**params.conditions.model_dump(),signal_nm=system.wavelength_nm,
        cavity_length_mm=sum(e.length_mm for e in elements),crystal_start_mm=sum(e.length_mm for e in elements[:gain_index]),
        gain_length_mm=rod.length_mm,crystal_index=rod.n,input_radius_mm=first.radius_mm,output_radius_mm=last.radius_mm)
    config._explicit_fields = set(params.conditions.model_fields_set) | GEOMETRY_FIELDS
    config._layout_elements = (elements, gain_index)
    config._arms = {}
    config._apertures = {}
    config._cavity_passes = 1 if ring else 2
    config._optical_length = sum(e.length_mm*(config.group_index if e.uid==rod.uid else e.n or 1.) for e in elements)
    for plane in ("tangential", "sagittal"):
        # Each arm starts at the centre of the gain. The left arm is traversed backwards.
        half = _matrix(rod.model_copy(update={"length_mm":rod.length_mm/2}), plane)
        if ring:
            transfer = half.copy()
            apertures = []
            for element in [*elements[gain_index+1:],*elements[:gain_index]]:
                if element is last:
                    to_output = transfer.copy()
                if element.clear_aperture:
                    apertures.append((transfer.copy(),element.clear_aperture))
                transfer = _matrix(element,plane,system.wavelength_nm) @ transfer
            config._arms[plane] = (np.eye(2),half @ transfer,to_output if last is not rod else half @ transfer)
            config._apertures[plane] = ([],apertures)
            continue
        def reverse(matrix):
            a,b,c,d = matrix.ravel()
            return np.array([[d,b],[c,a]])
        paths = ([*reversed(elements[1:gain_index])], elements[gain_index+1:-1])
        arms, stops = [], []
        for side,(interior,mirror) in enumerate(zip(paths,(first,last))):
            transfer = half.copy()
            apertures = []
            for element in [*interior,mirror]:
                matrix = _matrix(element,plane,system.wavelength_nm)
                if side == 0 and element is not mirror:
                    matrix = reverse(matrix)
                if element.clear_aperture:
                    ap = element.clear_aperture
                    apertures.append((transfer.copy(), ap))
                if element is not mirror:
                    transfer = matrix @ transfer
            arms.append(reverse(transfer) @ matrix @ transfer)
            stops.append(apertures)
        config._arms[plane] = (*arms,transfer)
        config._apertures[plane] = stops
    return config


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
