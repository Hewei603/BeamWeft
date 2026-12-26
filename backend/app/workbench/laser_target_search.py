"""Bounded oscillator design search. Every accepted candidate is evaluated in its requested regime."""
from typing import Literal

from pydantic import Field, field_validator, model_validator
from ..physics.gain_medium import PRESET_TO_THERMAL_FIELDS, build_resolved_material
from ..study_api import Port, StrictInput, Study
from .thermo_laser_study import CoupledLaserScan, run_coupled_scan
from .project_outputs import OUTGOING_POWER, at_wavelength


class CavityCandidate(StrictInput):
    cavity_length_mm: float = Field(gt=0,title="腔长 / mm")
    output_radius_mm: float | None = Field(default=None,title="输出镜曲率 / mm（凹为正，留空为平面）")
    output_transmission: float = Field(gt=0,lt=1,title="输出镜透过率")
    pump_radius_mm: float = Field(gt=0,title="泵浦半径 / mm")


def initial_design():
    return CoupledLaserScan(cavity_length_mm=150,output_radius_mm=350,pump_radius_mm=.57,
        crystal_start_mm=2,rod_radius_mm=2,pump_nm=885,fluorescence_escape_fraction=.95,pump_yield=.99,
        basis="起始设计假设：室温 885 nm 端泵 Nd:YAG，侧冷圆棒；泵吸收 0.90、激发产额 0.99、荧光逸出 0.95，需在所用掺杂、偏振及泵浦谱宽下实测。")


class LaserTargets(StrictInput):
    design: CoupledLaserScan = Field(default=initial_design(),title="初始腔型、材料和热边界")
    target_output_w: float = Field(default=10,gt=0,title="CW 目标输出 / W")
    target_energy_mj: float = Field(default=1,gt=0,title="调 Q 目标能量 / mJ")
    max_fwhm_ns: float = Field(default=20,gt=0,title="调 Q 脉宽上限 / ns")
    max_m2: float = Field(default=1.3,ge=1,title="主横模 M² 上限")
    power_tolerance: float = Field(default=.001,gt=0,le=.2,title="功率或能量的相对容差")
    target_kind: Literal["nominal","minimum"] = Field(default="nominal",title="功率或能量目标的含义",
        json_schema_extra={"x-enum-labels":{"nominal":"标称值（双边容差）","minimum":"最低要求（达到或超过目标）"}})
    pump_min_w: float = Field(default=10,ge=0,title="泵浦下限 / W")
    pump_max_w: float = Field(default=50,gt=0,le=1e5,title="泵浦上限 / W")
    max_evaluations_per_candidate: int = Field(default=7,ge=3,le=12,title="每套几何最多调泵次数")
    candidates: list[CavityCandidate] = Field(default_factory=list,max_length=6,title="指定候选（留空时从起始设计生成）")

    @field_validator("design", mode="wrap")
    @classmethod
    def apply_design_overrides(cls, value, handler):
        if isinstance(value, dict):
            # Keep the published starting geometry. Its example material and source
            # must not displace a requested card or a measured value.
            excluded = set(PRESET_TO_THERMAL_FIELDS.values()) | {"basis"} if value.get("medium_preset") else set()
            design = handler({**initial_design().model_dump(exclude_unset=True, exclude=excluded), **value})
            design.model_fields_set.intersection_update(value)
            return design
        return handler(value)

    @model_validator(mode="after")
    def range_order(self):
        if self.pump_min_w >= self.pump_max_w:
            raise ValueError("泵浦下限必须小于上限。")
        return self


def design_candidates(p):
    if p.candidates:
        return p.candidates
    design = p.design
    # Search around the user's editable design in all four variables. Length and
    # curvature vary together to retain roughly comparable cold stability.
    return [CavityCandidate(cavity_length_mm=design.cavity_length_mm*length,
                output_radius_mm=design.output_radius_mm*roc if design.output_radius_mm is not None else None,
                output_transmission=1-(1-design.output_transmission)**loss,
                pump_radius_mm=design.pump_radius_mm*spot)
            for length,roc,loss,spot in [(1,1,1,1),(.85,1.15,.9,.92),(1.12,.92,1.12,1.05)]]


def search_laser_targets(p):
    preset, material, applied = build_resolved_material(p.design, p.design._preset_meta)
    signal_warning = material.get("signal_warning")
    # The starting geometry belongs to the search, not to the standalone scan.
    # Keep it frozen while retaining the distinction between card and overrides.
    design = p.design.model_dump(exclude=set((applied or {}).get("fields_applied", ())) - p.design.model_fields_set)
    keys = ("status","publishable","output_w","pulse_energy_mj","pulse_fwhm_ns","output_m2","thermal_focal_mm",
            "stability_half_trace","residual","iterations","message","rate_warnings")
    rows, records = [], []
    verified_waveforms = {}
    q_switched = p.design.operation in ("active_q", "passive_q")
    target = p.target_energy_mj if q_switched else p.target_output_w
    quantity = "pulse_energy_mj" if q_switched else "output_w"
    for index, candidate in enumerate(design_candidates(p), 1):
        geometry = candidate.model_dump()
        history = []
        tried = {}
        queue = [p.pump_min_w,p.pump_max_w]
        for step in range(p.max_evaluations_per_candidate):
            if queue:
                pump = queue.pop(0)
            else:
                points = sorted(tried)
                pairs = [(a,b) for a,b in zip(points,points[1:]) if tried[a] is not None and tried[b] is not None
                         and (tried[a]-target)*(tried[b]-target) <= 0]
                if pairs:
                    lo,hi = min(pairs,key=lambda ab: ab[1]-ab[0])
                    gap = hi-lo
                    if gap < 1e-8 or tried[hi]==tried[lo]:
                        break
                    fraction = (target-tried[lo])/(tried[hi]-tried[lo])
                    pump = lo + max(.08,min(.92,fraction))*gap
                else:
                    # A failure at one bound or a nonmonotone branch does not rule
                    # out intermediate operating points. Bisect the widest interval.
                    lo,hi = max(zip(points,points[1:]),key=lambda ab:ab[1]-ab[0])
                    pump = (lo+hi)/2
            try:
                setup = CoupledLaserScan.model_validate({**design,**geometry,"pump_powers_w":[pump]})
                solved = run_coupled_scan(setup)["rows"][0]
            except ValueError as exc:
                history.append({"pump_w":pump,"status":"invalid_geometry","message":str(exc)})
                break
            data = {k:solved.get(k) for k in keys}
            value = solved.get(quantity) if solved.get("publishable") else None
            error = abs(value/target-1) if value is not None else None
            width_ok = not q_switched or (solved.get("pulse_fwhm_ns") is not None and solved["pulse_fwhm_ns"] <= p.max_fwhm_ns)
            quality_ok = solved.get("output_m2") is not None and solved["output_m2"] <= p.max_m2
            close = error is not None and error <= p.power_tolerance
            within = value is not None and (value >= target if p.target_kind == "minimum" else close)
            passed = bool(within and width_ok and quality_ok and not signal_warning)
            if passed and q_switched and solved.get("power_waveform") is not None:
                verified_waveforms[(index,pump)] = solved["power_waveform"]
            history.append({**data,"pump_w":pump,"target_relative_error":error,"meets_targets":passed})
            tried[pump] = value
            # The specified nominal-power root was found. A failed independent
            # width/M² limit sends the search to another geometry.
            if (p.target_kind == "nominal" and close) or (p.target_kind == "minimum" and passed and (close or pump == p.pump_min_w)):
                break
        candidates = [r for r in history if r.get("target_relative_error") is not None]
        def rank(row):
            if row["meets_targets"] and p.target_kind == "minimum":
                return (False, row["pump_w"])
            return (not row["meets_targets"], row["target_relative_error"])
        best = min(candidates,key=rank) if candidates else history[-1]
        rows.append({**best,**geometry,"candidate":index,"evaluations":len(history)})
        records.append({"candidate":index,"geometry":geometry,"iterations":history})
    accepted = [r for r in rows if r.get("meets_targets")]
    winner = min(accepted,key=lambda r:r["pump_w"]) if accepted else None
    return {"status":"completed" if winner else "partial","rows":rows,"candidate_history":records,
            "wavelength_nm":p.design.signal_nm, "medium_preset":preset, "resolved_material":material,
            **({"warnings":[signal_warning + " 未自动推荐候选。"]} if signal_warning else {}),
            **({"medium_preset_applied":applied} if applied else {}),
            "power_waveform":verified_waveforms.get((winner["candidate"],winner["pump_w"])) if winner else None,
            "cw_output_w":winner["output_w"] if winner and not q_switched else None,
            "winner":winner,"matching_candidates":len(accepted),"evaluations":sum(r["evaluations"] for r in rows),
            "verified_input":{**p.design.model_dump(),**{k:winner[k] for k in CavityCandidate.model_fields},
                             "pump_powers_w":[winner["pump_w"]]} if winner else None,
            "summary":f"{len(rows)} 套几何中 {len(accepted)} 套满足能量或功率、脉宽及主横模质量的设定条件。"
                      + ("推荐达标候选中入射泵浦最低的一组。" if winner else "本轮有界搜索没有找到全部达标的候选。"),
            "assumptions":[p.design.basis or material["basis"], "候选按有限参数范围比较；输出 M² 属于圆对称腔的主横模，调 Q 采用峰值时刻增益。",
                           "每次调泵均重新求解腔模、热源及速率方程；返回各次残差及终止依据。"]}


TARGET_SEARCH = Study("search_coupled_laser_targets","激光整机指标与腔参数优化","1",
    "自动改变腔长、曲率、输出透过率和泵浦半径，对各几何在指定泵浦范围内求工作点，以真实光热与速率方程核验目标。",
    LaserTargets,search_laser_targets,metrics={"matching_candidates":"全部达标候选数","evaluations":"实际运行工况数"},
    output_ports={"power_waveform":Port(quantity="laser.power-waveform",label="推荐方案完整周期波形",unit="W",scale=1,shape="state"),
                  "cw_output_w":at_wavelength(OUTGOING_POWER)},
    table=("rows",{"candidate":"候选","cavity_length_mm":"腔长 / mm","output_radius_mm":"镜曲率 / mm",
                 "output_transmission":"输出透过率","pump_radius_mm":"泵浦半径 / mm","pump_w":"泵浦 / W",
                 "output_w":"平均功率 / W","pulse_energy_mj":"脉冲 / mJ","pulse_fwhm_ns":"FWHM / ns",
                 "output_m2":"主横模 M²","target_relative_error":"目标相对误差","meets_targets":"全部达标","evaluations":"计算次数"}),
    keywords=("optimize","自动优化","方案比较","目标设计","全链路","泵浦","近基模","Nd:YAG","调Q","连续输出"))
