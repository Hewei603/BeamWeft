"""Compile physical stages to the same editable, typed DAG consumed by the workbench."""
from copy import deepcopy
import math
from typing import Annotated, Literal

from pydantic import AliasChoices, Field, model_validator
from ..physics.crystal_orientation import crystal_temperature_evidence
from ..physics.gain_medium import resolve_medium_preset
from ..physics.materials import MaterialError, index_info, n_real
from ..study_api import StrictInput
from .chain_schema import Identifier, SystemChain
from .crystal_drive import LinearPolarization
from .nonlinear_power import CascadeStage

OSC = "cw_or_q_oscillator"
AMP = "mopa_amplifier_stage"
CONVERT = "frequency_conversion_stage"
COMPRESS = "ultrafast_dispersion_stage"
DETECT = "delivery_and_receiver_stage"
LABELS = {OSC:"振荡源", AMP:"功率放大", CONVERT:"频率转换", COMPRESS:"色散压缩", DETECT:"准直探测"}
_CRYSTAL_LABELS = {
    "ktp": "KTP",
    "lbo": "LBO",
    "bbo": "BBO",
    "bibo": "BiBO",
    "kdp": "KDP",
    "dkdp": "DKDP",
    "kgw": "KGW",
    "mgo_ln": "MgO:PPLN",
    "ppln": "MgO:PPLN",
    "ln": "LiNbO3",
    "clbo": "CLBO",
}
_ENDCAP_ROLES = frozenset({"undoped_endcap", "endcap", "bonded_endcap"})


def _format_crystal_name(material: str | None, length_mm: float) -> str:
    raw = (material or "bbo").strip()
    label = _CRYSTAL_LABELS.get(raw.lower(), raw.upper() if len(raw) <= 6 else raw)
    return f"{label} ({length_mm:g} mm)"


def _locate_nonlinear_crystal(elements: list[dict], *, stage_uid: str) -> dict:
    """Locate the nonlinear crystal element safely, raising ValueError (HTTP 422) instead of StopIteration."""
    explicit = [
        el for el in elements
        if (el.get("medium_role") or "").lower().startswith("nonlinear") or el.get("uid") == "crystal"
    ]
    if len(explicit) == 1:
        crystal = explicit[0]
    elif len(explicit) > 1:
        raise ValueError(
            f"频率转换级「{stage_uid}」包含多个 nonlinear/crystal 元件，请仅保留一个并标记 medium_role='nonlinear'。"
        )
    else:
        dielectrics = [
            el for el in elements
            if el.get("kind") == "space" and float(el.get("length_mm") or 0.0) > 0.0 and float(el.get("n") or 1.0) > 1.01
        ]
        if len(dielectrics) == 1:
            crystal = dielectrics[0]
        elif not dielectrics:
            raise ValueError(
                f"频率转换级「{stage_uid}」的自定义 elements 中未找到非线性晶体元件；"
                "请包含一个 length_mm > 0、n > 1 的 space 介质段并设置 medium_role='nonlinear'（或省略 elements 自动生成）。"
            )
        else:
            raise ValueError(
                f"频率转换级「{stage_uid}」的自定义 elements 中存在多个介质段，无法唯一确定非线性晶体；"
                "请为目标非线性晶体显式设置 medium_role='nonlinear'。"
            )
    if crystal.get("kind") != "space" or float(crystal.get("length_mm") or 0.0) <= 0.0:
        raise ValueError(
            f"频率转换级「{stage_uid}」的非线性晶体「{crystal.get('uid') or crystal.get('name')}」须为 length_mm > 0 的 space 介质段。"
        )
    return crystal


class StagePump(StrictInput):
    """An incident waist in air. Keep the power budget and the radius on the same editable branch."""
    wavelength_nm: float = Field(gt=0)
    power_w: float = Field(ge=0, le=1e5, description="At the source, before train losses.")
    radius_mm: float = Field(gt=0, description="Circular 1/e² waist radius at source (or auto-computed from core_diameter_um).")
    target_n: float = Field(ge=1, le=5, description="Gain index at pump wavelength.")
    alpha_per_mm: float = Field(ge=0, description="Bulk intensity absorption coefficient.")
    elements: list[dict] = Field(default_factory=list, max_length=80)
    retained: list[Annotated[float, Field(ge=0, le=1)]] | None = Field(default=None,
        description="One power transmission per pump element in order. Omitted means lossless.")
    entry: float = Field(default=1, ge=0, le=1)
    exit: float = Field(default=1, ge=0, le=1)
    m2: float = Field(default=1, ge=1, le=10000)
    core_diameter_um: float | None = Field(default=None, gt=0,
        description="Optional fiber core diameter (µm). With fiber_na, deterministically computes source radius_mm and equivalent M².")
    fiber_na: float | None = Field(default=None, gt=0, lt=1,
        description="Optional fiber numerical aperture NA. With core_diameter_um, computes equivalent M² = pi * w0 * NA / lambda.")
    entry_uid: str | None = Field(default=None, min_length=1, max_length=100,
        description="Host element UID where the pump enters the cavity. Defaults to coaxial end-pumping from the cavity front mirror (transmitting through front air and undoped endcaps into gain_uid).")
    shared_interactions: dict[str, Literal["reflect", "transmit_thin"]] | None = Field(default=None,
        description="Optional per-mirror interaction override along the shared host route before gain_uid (defaults to transmit_thin).")
    shared_indices: dict[str, float] | None = Field(default=None,
        description="Optional refractive index overrides at pump wavelength for host segments between entry_uid and gain_uid (undoped endcaps default to target_n, air defaults to 1.0).")
    shared_retained: dict[str, Annotated[float, Field(ge=0, le=1)]] | None = Field(default=None,
        description="Optional power transmission per shared host element before gain_uid (defaults to 1.0).")
    equivalent_radius_basis: str = Field(default="", max_length=1000)
    basis: str = Field(default="", max_length=1500)

    @model_validator(mode="before")
    @classmethod
    def resolve_fiber_source(cls, data):
        if not isinstance(data, dict):
            return data
        data = dict(data)
        core_um = data.get("core_diameter_um")
        na = data.get("fiber_na")
        wl = data.get("wavelength_nm")
        if core_um is not None:
            r_mm = float(core_um) / 2000.0
            data.setdefault("radius_mm", r_mm)
            if na is not None and wl is not None and float(wl) > 0:
                m2_val = max(1.0, math.pi * r_mm * float(na) / (float(wl) * 1e-6))
                data.setdefault("m2", m2_val)
                if m2_val > 1.0 and not str(data.get("equivalent_radius_basis") or "").strip():
                    data["equivalent_radius_basis"] = (
                        f"光纤端面等效高斯热源：纤芯直径 {float(core_um):g} µm、NA {float(na):g}，"
                        f"按 M² = π·w0·NA/λ = {m2_val:.2f} 传播。"
                    )
        return data


class StageSpec(StrictInput):
    type: Literal["cw_or_q_oscillator","mopa_amplifier_stage","frequency_conversion_stage",
                  "ultrafast_dispersion_stage","delivery_and_receiver_stage"] = Field(validation_alias=AliasChoices("type","kind","template"))
    uid: Identifier | None = None
    label: str | None = None
    project: dict | None = None
    wavelength_nm: float | None = Field(default=None, gt=0,
        description="本级入射波长 / nm（对频率转换级为输入基频/首光波长，如 KTP 倍频填 1064 而非 532）。留空时自动继承上一级输出波长。")
    operation: str | None = Field(default=None,
        description="振荡级: cw|active_q|passive_q|injected|ultrafast；放大级: cw|pulsed；频率转换级: shg|sfg|thg|4hg|dfg|opa|opo|raman。")
    inputs: dict = Field(default_factory=dict)
    elements: list[dict] | None = None
    mode: Literal["standing_wave","ring","single_pass"] = Field(default="standing_wave",
        description="默认驻波腔。外部注入源和未指定光路的 ultrafast 脉冲源使用单程传播。")
    thermal: bool = True
    passes: int = Field(default=1, ge=1, le=12)
    relay_focal_mm: float = Field(default=40, gt=0,
        description="放大级 4f 中继透镜焦距 / mm；在频率转换级显式提供且省略 elements 时自动生成前置聚焦透镜与聚焦间距。")
    crystal: dict = Field(default_factory=dict,
        description="频率转换级晶体配置，支持字段: material (bbo|lbo|ktp|bibo|kdp|dkdp|mgo_ln|kgw), length_mm, pm_type ('I'|'II'), plane ('xy'|'yz'|'xz'|'qpm'), temperature_c, angle_deg, phi_deg, effective_area_mm2, poling_period_um, spectator_index_model。")
    seeds: list[dict] = Field(default_factory=list)
    projection: dict | None = None
    drive_basis: str = ""
    channel_uid: str | None = Field(default=None, min_length=1, max_length=100, pattern=r"\S",
        title="光通道标识",
        description="cw、injected 和 ultrafast 源的输出名默认 fundamental。调 Q 固定 fundamental，"
                    "频率转换指定生成通道（OPO 固定 idler），放大和压缩继承输入名。接收级选择已有通道。"
                    "兼容 inputs.channel_uid，两处填写时必须相同。")
    first_channel: str | None = Field(default=None, min_length=1, max_length=100, pattern=r"\S",
        description="混频第一束光的上游通道名，默认继承主输出。可选择上一级的余波，wavelength_nm 必须与它一致。")
    second_channel: str | None = Field(default=None, title="和频/差频第二束光通道名（使用实际上游通道名；有 seeds 时默认取首个 seed 的 uid）")
    second_nm: float | None = Field(default=None, gt=0)
    input_radius_mm: float = Field(default=.3, gt=0)
    gain_uid: str | None = None
    pump: StagePump | None = None
    pump_row: int = Field(default=0, ge=0)
    monitor_only: bool = Field(default=False, description="Non-intercepting receiver. Retain all upstream waveform channels for subsequent stages.")
    fiber: dict | None = None
    surface_load: dict | None = None

    @model_validator(mode="before")
    @classmethod
    def normalize_stage_options(cls, data):
        if not isinstance(data, dict):
            return data
        data = dict(data)
        # Resolve the source default before append_chain_stage serializes a
        # validated stage, which would otherwise insert a standing-wave mode.
        stage_type = next((data[key] for key in ("type", "kind", "template") if key in data), None)
        if (stage_type == OSC and data.get("operation") == "ultrafast"
                and data.get("elements") is None and data.get("project") is None):
            data.setdefault("mode", "single_pass")
        # The compact contract owns channel routing. Do not send this option
        # into thermal conditions or other solvers that lack a channel field.
        if isinstance(data.get("inputs"), dict) and "channel_uid" in data["inputs"]:
            inputs = dict(data["inputs"])
            nested = inputs.pop("channel_uid")
            if nested is not None:
                if data.get("channel_uid") is not None and data["channel_uid"] != nested:
                    raise ValueError("channel_uid 与 inputs.channel_uid 不一致，请使用同一通道名。")
                data["channel_uid"] = nested
            data["inputs"] = inputs
        return data


class LaserChainSpec(StrictInput):
    title: str = "全链路工程"
    stages: list[StageSpec] = Field(min_length=1)
    wavelength_nm: float = Field(default=1064, gt=0)

    def compile(self) -> tuple[SystemChain, list[str]]:
        """Return one identity per prescription stage, even for multi-layout stages."""
        graph = {"title": self.title, "nodes": [], "edges": [], "physical_links": []}
        wavelength = self.wavelength_nm if "wavelength_nm" in self.model_fields_set else None
        uids = [_append(graph, stage, wavelength) for stage in self.stages]
        return SystemChain.model_validate(graph), uids


def _space(uid, name, length, **values):
    return {"uid":uid,"name":name,"kind":"space","length_mm":length,**values}


def _cavity_elements(crystal_index=1.82):
    return [{"uid":"hr","kind":"mirror","name":"后腔镜"},
            _space("front","前空气",4),_space("gain","增益晶体",8,n=crystal_index,medium_role="gain"),
            _space("back","后空气",68),{"uid":"oc","kind":"mirror","name":"输出镜","radius_mm":250}]


def _crystal_parameters(s, incident, wavelength, length, area):
    """The three-wave order is low/low/high for tensor projection, pump/signal/idler for DFG ports."""
    process = (s.operation or "shg").lower()
    if process in ("opa","opo"):
        process = "dfg"
    supplied = dict(s.crystal)
    supplied.pop("spectator_index_model",None)
    material = supplied.pop("material", "bbo")
    temperature = supplied.pop("temperature_c",20.)
    supplied.pop("length_mm",None)
    model = {"process":process,"material":material,"length_mm":length,"effective_area_mm2":area,
             "temperature_c":temperature,"parameter_basis":"材料色散与方向投影","polarization_basis":"共线晶轴本征偏振"}
    orientation = None
    if process == "raman":
        model.update(pump_nm=wavelength)
        shift = supplied.get("raman_shift_cm1")
        if not shift or shift >= 1e7/wavelength:
            raise ValueError("受激拉曼级需要有效的拉曼位移与对应增益。")
        out_nm = 1e7 / (1e7/wavelength-shift)
        index_key = supplied.pop("index_model",None)
        if index_key:
            indices = [n_real(index_key, wave, temperature) for wave in (wavelength, out_nm)]
        else:
            indices = [supplied.pop("n_pump"),supplied.pop("n_stokes")]
        names = [incident,s.channel_uid or "stokes"]
        walkoff = None
    else:
        from ..physics.crystal_orientation import phase_matched_coefficients
        second = s.second_nm or wavelength
        if process == "dfg":
            if not s.second_nm or second <= wavelength:
                raise ValueError("差频级需要指定较长波长的信号种子。")
            low1, low2 = second, wavelength * second / (second-wavelength)
        else:
            low1, low2 = wavelength, second if process == "sfg" else wavelength
        pm_type = supplied.pop("pm_type","I")
        plane = supplied.pop("plane",None)
        tuning = {key:supplied.pop(key) for key in ("angle_deg","phi_deg","assignment","tensor","dataset","poling_period_um") if key in supplied}
        orientation = phase_matched_coefficients(material,low1,low2,temperature,pm_type,plane,**tuning)
        model["parameter_basis"] = orientation["tensor_source"]+"；折射率与张量投影在本次波长、温度下求值。"
        model["polarization_basis"] = (f"{orientation['plane']}，θ={orientation['theta_deg']:.8g}°，φ={orientation['phi_deg']:.8g}°，"
                                       +"/".join(orientation["assignment"]))
        ns = [orientation[key] for key in ("n_first","n_second","n_sum")]
        model["d_eff_pm_per_v"] = orientation["d_eff_pm_per_v"]
        if plane == "qpm":
            model["qpm_wavevector_per_mm"] = orientation["qpm_wavevector_per_mm"]
        default_second = (s.seeds[0].get("uid") if s.seeds and isinstance(s.seeds[0], dict) and s.seeds[0].get("uid") else "seed")
        if process == "shg":
            model.update(fundamental_nm=wavelength,n_fundamental=ns[0],n_harmonic=ns[2])
            out_channel = s.channel_uid or ("fourth" if incident == "harmonic" else "harmonic")
            names, out_nm, indices = [incident, out_channel], wavelength/2, [ns[0], ns[2]]
        elif process == "sfg":
            model.update(first_nm=low1,second_nm=low2,n_first=ns[0],n_second=ns[1],n_sum=ns[2])
            names, out_nm, indices = [incident,s.second_channel or default_second,s.channel_uid or "sum"],1/(1/low1+1/low2),ns
        else:
            model.update(pump_nm=wavelength,signal_nm=second,n_pump=ns[2],n_signal=ns[0],n_idler=ns[1])
            names, out_nm, indices = [incident,s.second_channel or default_second,s.channel_uid or "idler"],low2,[ns[2],ns[0],ns[1]]
        walkoff = orientation.get("walkoff_xy_mrad")
        if walkoff is not None:
            sequence = {"shg":(0,2),"dfg":(2,0,1),"sfg":(0,1,2)}[process]
            walkoff = [walkoff[i] for i in sequence]
        elif orientation.get("walkoff_mrad"):
            walkoff = [[0.,0.] for _ in names]
            walkoff[0 if process == "dfg" else -1][0] = orientation["walkoff_mrad"]
    model.update(valid_temperature_c=None,valid_wavelength_nm=[min(wavelength,out_nm,s.second_nm or wavelength),
                 max(wavelength,out_nm,s.second_nm or wavelength)])
    model.update(supplied)
    model["temperature_evidence"] = crystal_temperature_evidence(temperature)
    if process != "raman":
        index_keys = {"shg":("n_fundamental","n_harmonic"),"sfg":("n_first","n_second","n_sum"),"dfg":("n_pump","n_signal","n_idler")}
        indices = [model[key] for key in index_keys[process]]
        if "walkoff_xy_mrad" in supplied:
            walkoff = supplied["walkoff_xy_mrad"]
        model["walkoff_xy_mrad"] = walkoff
    return CascadeStage.model_validate({"model":model,"ports":names}).model_dump(), out_nm, indices, walkoff, orientation


def _reference_plane(project, uid, at_end):
    total = math.fsum(element.get("length_mm",0) for element in project["system"]["elements"])
    planes = project.setdefault("observation_planes",[])
    key = uid + ("-exit" if at_end else "-entry")
    if not any(p["uid"] == key for p in planes):
        # Keep cavity samples inside the mirrors. Single-pass stages span the
        # entire train, even when an optic is later placed at either end.
        side = "upstream" if at_end else "downstream"
        if project["system"].get("mode") == "single_pass":
            side = None if total else ("downstream" if at_end else "upstream")
        planes.append({"uid":key,"name":"出射面" if at_end else "入射面","position_reference":"fixed_z",
                       "z_mm":total if at_end else 0.,"boundary_side":side})
    return key


def _editable_output(graph,section):
    """Recover standard output channels when appending to a hand-wired section."""
    if section.get("stage_output"):
        return section["stage_output"]
    wavelength = section["project"]["system"]["wavelength_nm"]
    upstream = {edge["to_node"] for edge in graph["edges"] if edge["from_node"]==section["uid"]}
    for node in reversed(graph["nodes"]):
        if node["kind"]!="study" or node.get("section")!=section["uid"] and node["uid"] not in upstream:
            continue
        method,args = node["method"],node.get("inputs",{})
        channel = args.get("channel_uid","fundamental")
        continuous = method in ("continuous_power_waveform","cw_traveling_amplifier")
        if method=="nonlinear_waveform_cascade" and args.get("stages"):
            from .chain_channels import conversion_wavelengths
            stage = args["stages"][-1]
            colors = conversion_wavelengths(stage["model"],wavelength)
            channel,wavelength = stage["ports"][-1],colors[-1]
        elif method=="nanosecond_opo_model":
            signal = args.get("signal_nm",1550)
            wavelength = wavelength*signal/(signal-wavelength)
            channel = "idler"
        elif method=="waveform_receiver_readout" and not args.get("publish_waveform"):
            continue
        elif method not in {"transform_limited_input","continuous_power_waveform","active_q_switch","passive_q_switch",
                            "ultrafast_dispersion_compressor","frantz_nodvik_amplifier","cw_traveling_amplifier",
                            "waveform_receiver_readout"}:
            continue
        port = ("power_waveform" if method in {"active_q_switch","passive_q_switch","nanosecond_opo_model",
                                              "ultrafast_dispersion_compressor"} else "waveform")
        return {"node":node["uid"],"port":port,"channel_uid":channel,"wavelength_nm":wavelength,"continuous":continuous}


def _upstream_shg_fundamental(graph, upstream):
    if not upstream:
        return None
    node = next((n for n in graph["nodes"] if n["uid"] == upstream["node"] and n.get("kind") == "study"), None)
    if not node or node.get("method") != "nonlinear_waveform_cascade":
        return None
    stages = (node.get("inputs") or {}).get("stages") or []
    if not stages:
        return None
    model = stages[-1].get("model") or {}
    ports = stages[-1].get("ports") or []
    proc = (model.get("process") or "").lower()
    if proc == "shg" and len(ports) >= 2 and model.get("fundamental_nm"):
        return ports[0], float(model["fundamental_nm"])
    if (
        proc == "sfg"
        and len(ports) >= 3
        and model.get("first_nm")
        and model.get("second_nm")
        and math.isclose(float(model["first_nm"]), float(model["second_nm"]), rel_tol=1e-6)
    ):
        return ports[0], float(model["first_nm"])
    return None


def _channel_wavelength(graph, channel, upstream):
    """Resolve a published channel without treating its display name as a frequency."""
    if not upstream or not channel:
        return None
    if channel == upstream["channel_uid"]:
        return upstream["wavelength_nm"]
    node = next((n for n in graph["nodes"] if n["uid"] == upstream["node"]), None)
    if not node:
        return None
    from .chain_channels import conversion_wavelengths
    params = node.get("inputs", {})
    if node.get("method") == "nonlinear_waveform_cascade" and isinstance(params.get("stages"), list):
        for raw in reversed(params["stages"]):
            try:
                stage = CascadeStage.model_validate(raw)
            except ValueError:
                # Partially edited saved graphs may lack a full crystal model.
                continue
            if channel in stage.ports:
                colors = conversion_wavelengths(stage.model.model_dump(), upstream["wavelength_nm"])
                return colors[stage.ports.index(channel)]
    if node.get("method") == "nanosecond_opo_model" and channel in ("pump", "signal"):
        return params.get(channel + "_nm")
    return None


def _mixing_inputs(graph, stage, upstream):
    """Resolve both incident waves before computing indices or phase matching."""
    first = stage.first_channel
    if first is not None and (stage.type != CONVERT or stage.operation not in {"sfg", "dfg", "opa"}):
        raise ValueError("first_channel 仅用于显式选择混频级的第一束输入光。")
    if stage.type != CONVERT or stage.operation not in {"sfg", "dfg", "opa"}:
        return stage
    if "ports" in stage.inputs:
        raise ValueError("请在级上设置 first_channel、second_channel 和生成通道 channel_uid，不能用 inputs.ports 覆盖。")
    first = first or (upstream or {}).get("channel_uid", "fundamental")
    if not stage.projection and first == stage.second_channel:
        raise ValueError(f"两路输入均为通道 {first!r}。first_channel 默认继承主输出，请显式选择不同的上游通道。")
    if stage.first_channel is not None and stage.projection and stage.projection.get("source") != first:
        raise ValueError("first_channel 必须与本级 projection.source 一致。")
    update = {}
    if stage.first_channel is not None:
        wave = _channel_wavelength(graph, first, upstream)
        if wave is None:
            raise ValueError(f"无法核验上游第一通道 {first!r} 的波长，请检查上一级的实际输出。")
        for declared in (stage.wavelength_nm, (stage.project or {}).get("system", {}).get("wavelength_nm")):
            if declared is not None and not math.isclose(wave, declared, rel_tol=1e-9):
                raise ValueError(f"第一通道 {first!r} 的波长为 {wave:g} nm，与本级输入波长不一致。")
        update["wavelength_nm"] = wave
    second = _channel_wavelength(graph, stage.second_channel, upstream)
    if second is not None:
        if stage.second_nm is not None and not math.isclose(second, stage.second_nm, rel_tol=1e-9):
            raise ValueError(f"第二通道 {stage.second_channel!r} 的实际波长与 second_nm 不一致。")
        update["second_nm"] = second
    return stage.model_copy(update=update) if update else stage


def _pump_segment_index(el: dict, gain: dict, pump: StagePump) -> float:
    uid = el.get("uid")
    if pump.shared_indices and uid in pump.shared_indices:
        return float(pump.shared_indices[uid])
    host_n = float(el.get("n") or 1.0)
    if host_n <= 1.001:
        return 1.0
    role = (el.get("medium_role") or "").strip().lower()
    gain_n = float(gain.get("n") or 1.0)
    if role in _ENDCAP_ROLES or abs(host_n - gain_n) <= 0.08:
        return float(pump.target_n)
    ref = el.get("index_reference")
    if isinstance(ref, dict) and ref.get("model"):
        try:
            info = index_info(ref["model"], float(pump.wavelength_nm))
            if math.isfinite(info.n) and info.n >= 1.0:
                return float(info.n)
        except (MaterialError, TypeError, ValueError):
            pass
    return host_n


def _register_pump(project, gain, pump):
    path_uid, plane_uid = "pump", "pump-sample"
    if any(path["uid"] == path_uid for path in project.get("incident_paths", [])) or any(
            plane["uid"] == plane_uid for plane in project.get("observation_planes", [])):
        raise ValueError("工程已有 pump 支路或 pump-sample 观察面。请保留原工程并显式连接其预算，避免重复添加。")
    train = deepcopy(pump.elements)
    if pump.retained is not None and len(pump.retained) != len(train):
        raise ValueError("pump.retained 须按泵浦光路顺序为每个元件提供一个功率保留率。")
    if pump.m2 != 1 and not pump.equivalent_radius_basis.strip():
        raise ValueError("非理想光束须在 pump.equivalent_radius_basis 中说明圆对称高斯等效热源的依据。")

    host_elements = project["system"]["elements"]
    gain_idx = next((i for i, el in enumerate(host_elements) if el["uid"] == gain["uid"]), None)
    if gain_idx is None:
        raise ValueError(f"主腔中找不到增益晶体元件 {gain['uid']!r}。")

    if pump.entry_uid is not None:
        entry_idx = next((i for i, el in enumerate(host_elements) if el["uid"] == pump.entry_uid), None)
        if entry_idx is None:
            raise ValueError(f"pump.entry_uid={pump.entry_uid!r} 不存在于主腔元件中。")
        if entry_idx > gain_idx:
            raise ValueError(f"pump.entry_uid={pump.entry_uid!r} 位于增益晶体 {gain['uid']!r} 之后，无法沿正向传播到达增益段。")
    else:
        # Coaxial end-pumping enters at the cavity front face (e.g., M1 -> front air -> undoped endcap -> gain)
        # instead of teleporting straight to gain_uid and silently skipping front optics / endcap optical path.
        can_enter_front = (
            gain_idx > 0
            and project["system"].get("mode") != "ring"
            and all(
                not (el.get("kind") == "mirror" and abs(float(el.get("aoi_deg") or 0.0)) > 15.0)
                for el in host_elements[:gain_idx]
            )
        )
        entry_idx = 0 if can_enter_front else gain_idx

    stages = []
    for i, element in enumerate(train):
        if not element.get("uid"):
            element["uid"] = f"pump-e{i+1}"
        retained = pump.retained[i] if pump.retained is not None else 1.
        stages.append({"scope":"arm", "element_uid":element["uid"],
                       "law":{"mode":"net", "retained":{"low":retained}}})

    entry_el = host_elements[entry_idx]
    shared_interactions: dict[str, str] = {}
    downstream: list[dict] = []
    target_n: float | None = pump.target_n if entry_idx == gain_idx else None

    if entry_idx < gain_idx:
        for idx in range(entry_idx, gain_idx):
            el = host_elements[idx]
            uid = el["uid"]
            ret = float((pump.shared_retained or {}).get(uid, 1.0))
            if el.get("kind") == "mirror":
                action = (pump.shared_interactions or {}).get(uid, "transmit_thin")
                shared_interactions[uid] = action
                stages.append({
                    "scope": "host", "element_uid": uid, "interaction": action,
                    "law": {"mode": "net", "retained": {"low": ret}},
                })
            else:
                seg_n = _pump_segment_index(el, gain, pump) if el.get("kind") in ("space", "thick_lens", "grin") else None
                if idx == entry_idx:
                    target_n = seg_n
                elif seg_n is not None:
                    downstream.append({"target_uid": uid, "n": seg_n})
                stages.append({
                    "scope": "host", "element_uid": uid,
                    "law": {"mode": "net", "retained": {"low": ret}},
                })
        downstream.append({"target_uid": gain["uid"], "n": pump.target_n})

    stages.append({"scope":"host", "element_uid":gain["uid"],
                   "law":{"mode":"bulk", "entry":{"low":pump.entry}, "exit":{"low":pump.exit},
                          "alpha_per_mm":{"low":pump.alpha_per_mm}}})

    incident_doc = {
        "uid": path_uid, "name": "泵浦光路", "target_uid": entry_el["uid"],
        "wavelength_nm": pump.wavelength_nm, "elements": train,
        "source_note": pump.basis + ("；未指定泵浦光路保留率，按无损传输。" if pump.retained is None and train else ""),
        "tangential": {"radius_mm": pump.radius_mm, "wavefront": "waist", "m2": pump.m2},
        "power_budget": {"wavelength_nm": pump.wavelength_nm, "input_w": {"low": pump.power_w}, "stages": stages},
    }
    if target_n is not None:
        incident_doc["target_n"] = target_n
    if entry_idx < gain_idx:
        incident_doc["through_uid"] = gain["uid"]
        incident_doc["shared_interactions"] = shared_interactions
        incident_doc["downstream"] = downstream
    project.setdefault("incident_paths", []).append(incident_doc)
    project.setdefault("observation_planes", []).append({
        "uid":plane_uid, "name":"泵浦热源取样面", "target_uid":gain["uid"], "depth_mm":gain["length_mm"]/2})
    params = {"beam_registration":"增益段中心截面泵浦半径近似纵向均匀热源半径。"}
    if pump.m2 != 1:
        params.update(beam_radius_model="calibrated_gaussian_equivalent",
                      equivalent_radius_basis=pump.equivalent_radius_basis)
    return params, f"v1/{path_uid}/host/{gain['uid']}/pump_budget", f"station-v3/{plane_uid}/{path_uid}/beam"


def _append(graph, s, default_wavelength):
    sections = [n for n in graph["nodes"] if n["kind"]=="layout"]
    previous = sections[-1] if sections else None
    upstream = _editable_output(graph,previous) if previous else None
    if s.projection is not None:
        s = s.model_copy(update={"projection": LinearPolarization.model_validate(s.projection).model_dump()})
    s = _mixing_inputs(graph, s, upstream)
    uid = s.uid
    if uid is None:
        # Edited graphs can have gaps or surviving child nodes such as
        # stage04-thermal. Reserve each entire stage namespace on append.
        reserved = {n["uid"].partition("-")[0] for n in graph["nodes"]}
        index = len(sections) + 1
        while f"stage{index:02d}" in reserved:
            index += 1
        uid = f"stage{index:02d}"
    name = s.label or LABELS[s.type]
    # A generated oscillator must start with the same card as its rate/thermal
    # study. An authored layout, elements or chain wavelength remain authoritative.
    medium = {}
    if s.type == OSC and s.inputs.get("medium_preset"):
        _, medium = resolve_medium_preset(s.inputs["medium_preset"])
    wavelength = (s.wavelength_nm or (s.project or {}).get("system",{}).get("wavelength_nm") or
                  (_channel_wavelength(graph, s.channel_uid, upstream) if s.type == DETECT else None) or
                  (upstream or {}).get("wavelength_nm") or (previous or {}).get("project",{}).get("system",{}).get("wavelength_nm") or
                  default_wavelength or (s.inputs.get("signal_nm") if s.type == OSC else None) or
                  medium.get("signal_nm") or LaserChainSpec.model_fields["wavelength_nm"].default)
    elements = s.elements
    free_source = s.type == OSC and (s.operation == "injected" or s.mode == "single_pass")
    conversion = None
    if s.type in (AMP, COMPRESS):
        inherited = (upstream or {}).get("channel_uid", "fundamental")
        if s.channel_uid is not None and s.channel_uid != inherited:
            raise ValueError(f"{LABELS[s.type]}保留输入通道 {inherited!r}，不能用 channel_uid 重命名。")
    if s.type == CONVERT:
        if s.operation == "opo" and s.channel_uid not in (None, "idler"):
            raise ValueError("OPO 输出的闲频通道固定为 idler，不能用 channel_uid 重命名。")
        if s.operation is None:
            shg_fund = _upstream_shg_fundamental(graph, upstream)
            if shg_fund and math.isclose(shg_fund[1], 2.0 * wavelength, rel_tol=1e-3):
                # A second UI "frequency_conversion_stage" right after SHG defaults to
                # THG (SFG 2ω + ω → 3ω) using the residual fundamental channel.
                s = s.model_copy(update={
                    "operation": "sfg",
                    "second_nm": shg_fund[1],
                    "second_channel": shg_fund[0],
                    "channel_uid": s.channel_uid or "third",
                })
        if s.operation in {"thg","4hg"}:
            primary = (upstream or {}).get("channel_uid","fundamental")
            shg_fund = _upstream_shg_fundamental(graph, upstream) if s.operation == "thg" else None
            if shg_fund and math.isclose(shg_fund[1], 2.0 * wavelength, rel_tol=1e-3):
                # Upstream already produced 2ω via SHG and still carries residual ω:
                # mix 2ω + ω → 3ω directly instead of doubling 2ω into deep-UV 4ω + 6ω.
                s = s.model_copy(update={
                    "operation": "sfg",
                    "second_nm": shg_fund[1],
                    "second_channel": shg_fund[0],
                    "channel_uid": s.channel_uid or "third",
                })
            else:
                _append(graph,s.model_copy(update={"uid":uid+"-shg","operation":"shg","channel_uid":uid+"-2w"}),wavelength)
                next_stage = ({"operation":"sfg","second_nm":wavelength,"second_channel":primary,"channel_uid":s.channel_uid or "third"}
                              if s.operation == "thg" else {"operation":"shg","channel_uid":s.channel_uid or "fourth"})
                _append(graph,s.model_copy(update={**next_stage,"uid":uid+"-output","wavelength_nm":wavelength/2}),wavelength/2)
                return uid
        if (s.operation or "shg") == "shg" and s.crystal.get("pm_type") == "II":
            source = (upstream or {}).get("channel_uid","fundamental")
            projection = s.projection or {"source":source,"angle_deg":45,"x_channel":uid+"-x","y_channel":uid+"-y"}
            s = s.model_copy(update={"operation":"sfg","projection":projection,
                                      "second_channel":projection["y_channel"],"second_nm":wavelength})
        custom_crystal = None
        if elements is not None:
            custom_crystal = _locate_nonlinear_crystal(elements, stage_uid=uid)
        elif s.project is not None:
            custom_crystal = _locate_nonlinear_crystal(s.project.get("system", {}).get("elements", []), stage_uid=uid)
        length = s.crystal.get("length_mm", float(custom_crystal["length_mm"]) if custom_crystal is not None else 2.)
        area = s.crystal.get("effective_area_mm2",math.pi*s.input_radius_mm**2)
        incident = s.first_channel or (upstream or {}).get("channel_uid","fundamental")
        if s.projection:
            incident = s.projection["x_channel"]
        conversion,out_nm,indices,walkoff,orientation = _crystal_parameters(s,incident,wavelength,length,area)
        if elements is None:
            crystal_name = _format_crystal_name(s.crystal.get("material"), length)
            crystal_el = _space("crystal", crystal_name, length, n=indices[0], medium_role="nonlinear")
            if "relay_focal_mm" in s.model_fields_set:
                f = float(s.relay_focal_mm)
                focus_gap = max(12.0, round(f - length / (2.0 * max(float(indices[0]), 1.0)), 4))
                elements = [
                    _space("front_gap", "入射空气", 20.0),
                    {"uid": "relay_lens", "kind": "lens", "name": f"聚焦镜 (f={f:g} mm)", "focal_mm": f},
                    _space("focus_gap", "聚焦间距", focus_gap),
                    crystal_el,
                    _space("exit_gap", "出射空气", 25.0),
                ]
            else:
                elements = [
                    _space("front_gap", "前空气", 15.0),
                    crystal_el,
                    _space("exit_gap", "后空气", 20.0),
                ]
    if elements is None:
        if free_source:
            elements = [_space("free", "自由传播", 10)]
        elif s.type == AMP:
            f = s.relay_focal_mm
            elements = [_space("gain","增益段",s.inputs.get("gain_length_mm",10),n=n_real("yag",wavelength),medium_role="gain"),
                        _space("object","中继物距",f),{"uid":"relay1","kind":"lens","name":"中继透镜一","focal_mm":f},
                        _space("relay","镜组间距",2*f),{"uid":"relay2","kind":"lens","name":"中继透镜二","focal_mm":f},
                        _space("image","中继像距",f)]
        else:
            elements = _cavity_elements(medium.get("crystal_index",1.82)) if s.type == OSC else [_space("relay","中继光程",10)]
    if s.project is not None:
        project = deepcopy(s.project)
    else:
        mode = s.mode if s.type == OSC and not free_source else "single_pass"
        system = {"mode":mode,"elements":deepcopy(elements),"wavelength_nm":wavelength}
        if mode == "single_pass":
            system["input_radius_mm"] = s.input_radius_mm
        project = {"title":name,"system":system}
    for i, element in enumerate(project["system"]["elements"]):
        if not element.get("uid"):
            element["uid"] = f"{uid}-e{i+1}"
    sec = {"uid":uid,"kind":"layout","project":project,"stage_type":s.type,"label":name,
           "position":{"x":len(sections)*740,"y":32}}
    graph["nodes"].append(sec)
    if project["system"]["elements"]:
        entry = _reference_plane(project,uid,False)
        end = _reference_plane(project,uid,True)
    if previous and previous["project"]["system"]["elements"] and project["system"]["elements"]:
        origin = _reference_plane(previous["project"],previous["uid"],True)
        graph["physical_links"].append({"from":{"node":previous["uid"],"plane_uid":origin},
                                       "to":{"node":uid,"plane_uid":entry},"basis":"共轴参考面"})
    local = []
    def study(suffix,method,inputs):
        key = f"{uid}-{suffix}"
        local.append(key)
        graph["nodes"].append({"uid":key,"kind":"study","method":method,"inputs":inputs,"section":uid,
                               "position":{"x":sec["position"]["x"],"y":380+190*(len(local)-1)},"label":name+" · "+suffix})
        return key
    def wire(start,port,target,field):
        graph["edges"].append({"from_node":start,"from_port":port,"to_node":target,"to_input":field,"registration":"共轴级联参考面"})
    def feed(target):
        if upstream:
            wire(upstream["node"],upstream["port"],target,"waveform")
    output = dict(upstream or {"channel_uid":"fundamental","wavelength_nm":wavelength,"continuous":False})
    args = dict(s.inputs)
    if s.monitor_only and (s.type != DETECT or not upstream or s.surface_load is not None
                           or args.get("publish_waveform")):
        raise ValueError("monitor_only 仅用于已有上游波形的接收级，不能同时发布接收波形或计算表面负载。")
    if s.pump and (s.type != OSC or not s.thermal or s.operation not in (None,"cw","active_q","passive_q")
                   or project["system"]["mode"] == "single_pass" or s.pump_row != 0):
        raise ValueError("pump 仅用于有增益介质的热腔振荡器，单工况须选择 pump_row=0。")
    if s.type == OSC:
        regime = s.operation or "cw"
        channel = {"channel_uid": s.channel_uid} if s.channel_uid is not None else {}
        if (regime in ("active_q", "passive_q") and project["system"]["mode"] != "single_pass"
                and s.channel_uid not in (None, "fundamental")):
            raise ValueError("调 Q 波形的 channel_uid 固定为 fundamental，不能重命名。")
        gain = next((el for el in project["system"]["elements"] if el.get("medium_role")=="gain"),None)
        if s.pump:
            from .chain_adapters import BOUND_PUMP_FIELDS
            if s.gain_uid:
                gain = next((el for el in project["system"]["elements"] if el["uid"] == s.gain_uid),None)
            if not gain or gain.get("kind") != "space" or gain.get("length_mm",0) <= 0:
                raise ValueError("pump 需要有效的实体增益段，请声明 medium_role=gain 或填写 gain_uid。")
            if duplicate := BOUND_PUMP_FIELDS.intersection(args):
                raise ValueError(f"泵浦光路已提供工况，不能再填写 inputs 中的 {sorted(duplicate)}。")
        if regime == "ultrafast":
            target = study("source","transform_limited_input",{"energy_j":1e-9,"fwhm_fs":100,**args,**channel})
            wire(uid,"v1/primary/wavelength",target,"wavelength_nm")
            port = "waveform"
        elif regime == "injected" or project["system"]["mode"] == "single_pass":
            power = (project.get("single_pass_power") or {}).get("input_w") or {}
            power_w = args.pop("power_w",power.get("low") if isinstance(power,dict) else power)
            if power_w is None:
                if channel:
                    raise ValueError("注入源须提供 inputs.power_w 或工程输入功率才能发布 channel_uid。")
                return uid
            target = study("source","continuous_power_waveform",{"power_w":power_w,**args,**channel})
            wire(uid,"v1/primary/wavelength",target,"wavelength_nm")
            port = "waveform"
        elif s.thermal and gain and regime in ("cw","active_q","passive_q"):
            if regime == "passive_q":
                from .passive_q import AbsorberConditions
                args["absorber"] = {**args.get("absorber",{}),**{k:args.pop(k) for k in AbsorberConditions.model_fields if k in args}}
                if "output_coupler_transmission" in args:
                    args["output_transmission"] = args.pop("output_coupler_transmission")
            thermal_method = "scan_saved_thermal_cavity"
            if s.pump:
                params, budget_port, beam_port = _register_pump(project,gain,s.pump)
                adapter = study("pump","pump_budget_operating_points",params)
                wire(uid,budget_port,adapter,"budget")
                wire(uid,beam_port,adapter,"beam")
                thermal_method = "scan_bound_thermal_cavity"
            target = study("thermal",thermal_method,{"gain_uid":s.gain_uid or gain["uid"],
                                                     "conditions":{"operation":regime,**args}})
            if s.pump:
                wire(adapter,"pump",target,"pump")
            wire(uid,"v1/layout",target,"layout")
            port = f"rows.{s.pump_row}.power_waveform"
            if regime == "cw":
                source = study("source","continuous_power_waveform",channel)
                wire(target,f"rows.{s.pump_row}.cw_output_w",source,"power_w")
                wire(uid,"v1/primary/wavelength",source,"wavelength_nm")
                target,port = source,"waveform"
        else:
            method = {"cw":"cw_saturated_output","active_q":"active_q_switch","passive_q":"passive_q_switch"}[regime]
            args.setdefault("cavity_passes",1 if project["system"]["mode"]=="ring" else 2)
            if gain:
                args.setdefault("gain_length_mm",gain["length_mm"])
            optical_length = sum(el.get("length_mm",0)*(el.get("n") or 1) for el in project["system"]["elements"])
            if optical_length:
                args.setdefault("cavity_optical_length_mm",optical_length)
            target = study("oscillator",method,args)
            if "signal_nm" not in args:
                wire(uid,"v1/primary/wavelength",target,"signal_nm")
            port = "power_waveform"
            if regime == "cw":
                source = study("source","continuous_power_waveform",channel)
                wire(target,"output_power_w",source,"power_w")
                wire(uid,"v1/primary/wavelength",source,"wavelength_nm")
                target,port = source,"waveform"
        output.update(node=target,port=port,channel_uid=s.channel_uid or "fundamental",
                      wavelength_nm=wavelength,continuous=regime in ("cw","injected"))
    elif s.type == AMP:
        cw = s.operation == "cw" or s.operation is None and output.get("continuous")
        gain_segments = [el for el in project["system"]["elements"] if el.get("medium_role")=="gain"
                         and (not s.gain_uid or el["uid"]==s.gain_uid)]
        last = None
        for i in range(s.passes):
            params = dict(args)
            if not cw:
                params.setdefault("gain_wavelength_nm",wavelength)
                if gain_segments:
                    params.pop("gain_length_mm",None)
                if last:
                    params.pop("small_signal_power_gain",None)
            target = study(f"amp{i+1}","cw_traveling_amplifier" if cw else "frantz_nodvik_amplifier",params)
            if gain_segments and not cw:
                gain = gain_segments[min(i,len(gain_segments)-1)]
                wire(uid,f"v1/primary/element/{gain['uid']}/length",target,"gain_length_mm")
            if last:
                wire(last,"waveform",target,"waveform")
                if not cw:
                    wire(last,"remaining_small_signal_gain",target,"small_signal_power_gain")
            else:
                feed(target)
            last = target
        output.update(node=target,port="waveform")
    elif s.type == CONVERT:
        if s.seeds or s.projection:
            drive = study("drive","prepare_crystal_drive",{"seeds":s.seeds,"projection":s.projection,
                          "basis":s.drive_basis or "在晶体入口按登记角度投影线偏振；所列种子各由独立共轴光源注入。"})
            feed(drive)
            upstream = {"node":drive,"port":"waveform"}
        if s.operation=="opo":
            model = conversion["model"]
            # The OPO adapter only accepts scalar coefficients. It cannot
            # carry a trial-only qualification into a publishable pulse.
            if model["temperature_evidence"]["warnings"]:
                raise ValueError("OPO 需要可用的晶体参数。" + model["temperature_evidence"]["warnings"][0])
            params = {k:model[k] for k in ("pump_nm","signal_nm","d_eff_pm_per_v","n_pump","n_signal","n_idler")}
            params["d_eff_pm_per_v"] = abs(params["d_eff_pm_per_v"])
            params["phase_mismatch_per_mm"] = (math.tau*1e6*(indices[0]/wavelength-indices[1]/model["signal_nm"]-indices[2]/out_nm)
                                               - model.get("qpm_wavevector_per_mm",0.))
            params.update(area_mm2=model["effective_area_mm2"],**args)
            params.pop("length_mm",None)
            target = study("opo","nanosecond_opo_model",params)
        else:
            if "stages" in args and s.channel_uid is not None:
                stages = args["stages"]
                if (not isinstance(stages, list) or not stages or not isinstance(stages[-1], dict)
                        or stages[-1].get("ports") != conversion["ports"]):
                    raise ValueError("inputs.stages 不能覆盖 channel_uid 和本级实际转换端口。")
            target = study("crystal","nonlinear_waveform_cascade",{"stages":[conversion],"quasi_cw_basis":"准连续包络",**args})
        feed(target)
        crystal = _locate_nonlinear_crystal(project["system"]["elements"], stage_uid=uid)
        wire(uid,f"v1/primary/element/{crystal['uid']}/length",target,"length_mm")
        graph["nodes"][-1]["crystal_field"] = {"element_uid":crystal["uid"],"refractive_indices":indices,
            "walkoff_xy_mrad":walkoff,"seed_radius_mm":s.input_radius_mm,"spectator_index_model":s.crystal.get("spectator_index_model"),
            "orientation":orientation}
        output.update(node=target,port="power_waveform" if s.operation=="opo" else "waveform",wavelength_nm=out_nm,
                      channel_uid="idler" if s.operation=="opo" else conversion["ports"][-1])
    elif s.type == COMPRESS:
        args.setdefault("wavelength_nm",wavelength)
        args.setdefault("elements",[{"kind":"grating_pair","line_density_per_mm":1200.,"separation_mm":10.,"aoi_deg":34.,"passes":2}])
        target = study("dispersion","ultrafast_dispersion_compressor",args)
        feed(target)
        output.update(node=target,port="power_waveform",continuous=False)
    else:
        target = study("receiver","waveform_receiver_readout",{"plane_uid":end,"channel_uid":s.channel_uid or output["channel_uid"],
                                                             "registration":"出射观察面","publish_waveform":not s.monitor_only,**args})
        wire(uid,"v1/layout",target,"layout")
        wire(uid,"v1/primary/wavelength",target,"wavelength_nm")
        feed(target)
        if s.fiber is not None:
            probe = study("fiber","gaussian_fiber_injection",s.fiber)
            wire(uid,"v1/primary/wavelength",probe,"wavelength_nm")
            wire(target,"peak_power_w",probe,"incident_w")
        if s.surface_load is not None:
            probe = study("fluence","compare_pulse_surface_load",s.surface_load)
            wire(target,"waveform",probe,"waveform")
        if not s.monitor_only:
            output.update(node=target,port="waveform",channel_uid=s.channel_uid or output["channel_uid"],
                          wavelength_nm=project["system"]["wavelength_nm"])
    if "node" in output:
        sec["stage_output"] = output
    return uid


def compile_laser_chain(spec):
    if isinstance(spec,SystemChain):
        return spec
    if "nodes" in spec:
        return SystemChain.model_validate(spec)
    graph, _ = LaserChainSpec.model_validate(spec).compile()
    return graph


def append_chain_stage(chain, stage_spec):
    stage = StageSpec.model_validate(stage_spec)
    if chain is None:
        return compile_laser_chain({"stages":[stage.model_dump(exclude_none=True)]})
    graph = compile_laser_chain(chain).model_dump(mode="json",by_alias=True)
    _append(graph,stage,None)
    return SystemChain.model_validate(graph)


def chain_examples():
    from ..physics.ultrafast import grating_dispersion
    folded = _cavity_elements()
    folded[3:4] = [_space("a","第一臂",24),{"uid":"fold","name":"折叠镜","kind":"mirror","aoi_deg":12},
                   _space("b","第二臂",44)]
    def example(title, wave, *stages):
        return {"title":title,"wavelength_nm":wave,"stages":[*stages,{"type":DETECT}]}
    pulse = {"type":OSC,"operation":"ultrafast","inputs":{"energy_j":1e-9,"fwhm_fs":120}}
    stretcher_gdd = 100000.
    gdd_per_mm,tod_per_mm = grating_dispersion(800,1200,1,34)
    separation = -stretcher_gdd/gdd_per_mm
    microchip = [{"uid":"hr","kind":"mirror","name":"输入面"},
                 _space("gain","微片增益",1.2,n=n_real("yag",1064),medium_role="gain"),
                 _space("absorber","饱和吸收",.3,n=n_real("yag",1064)),
                 {"uid":"oc","kind":"mirror","name":"输出面","radius_mm":200}]
    return {
        "folded_cw":example("连续折叠热腔",1064,{"type":OSC,"elements":folded}),
        "passive_q_mopa":example("被动调 Q 微片放大",1064,{"type":OSC,"operation":"passive_q","elements":microchip,
                                 "inputs":{"initial_transmission":.97,"maximum_transmission":.999,"output_coupler_transmission":.02,
                                           "pump_powers_w":[.7],"pump_radius_mm":.07,"absorber_area_mm2":.013}},
                                 {"type":AMP}),
        "active_q_raman":example("主动调 Q 与 KGW 拉曼",1064,{"type":OSC,"operation":"active_q"},
             {"type":CONVERT,"label":"KGW 拉曼转换","operation":"raman","crystal":{"material":"KGW","index_model":"kgw_nm",
              "length_mm":20.,"effective_area_mm2":.06,
              "raman_shift_cm1":901,"gain_m_per_w":3.3e-11,"dephasing_time_ps":2.,
              "polarization_basis":"沿 Nm 偏振，901 cm⁻¹ 拉曼支路",
              "parameter_basis":"纳秒 KGW，1064 nm、E∥Nm 目录工作值 3.3 cm/GW，Optics & Laser Technology (2021), S0030399221001110；入口 Stokes 为独立注入。"},
              "seeds":[{"uid":"stokes","wavelength_nm":1e7/(1e7/1064-901),"power_w":.01}]}),
        "uv_cascade":example("双波长和频与深紫外",1064,{"type":OSC,"thermal":False},
              {"type":CONVERT,"label":"和频级 (355 nm)","operation":"sfg","second_nm":532,
               "crystal":{"length_mm":5.,"effective_area_mm2":.05},
               "seeds":[{"uid":"seed","wavelength_nm":532,"power_w":.2}]},
              {"type":CONVERT,"label":"深紫外混频级","operation":"sfg","second_nm":1064,"second_channel":"fundamental","channel_uid":"uv",
               "crystal":{"length_mm":3.,"effective_area_mm2":.05,"spectator_index_model":"bbo_o"}}),
        "ppln_dfg":example("MgO:PPLN 变温差频",1064,{"type":OSC,"thermal":False},
              {"type":CONVERT,"label":"MgO:PPLN 差频级","operation":"dfg","second_nm":1550,
               "crystal":{"material":"mgo_ln","plane":"qpm","temperature_c":65,"length_mm":15.,"effective_area_mm2":.015},
               "seeds":[{"uid":"seed","wavelength_nm":1550,"power_w":.2}]}),
        "grating_cpa":example("飞秒光栅 CPA",800,pulse,
              {"type":COMPRESS,"label":"展宽器","inputs":{"window_fs":20000,"samples":2048,"elements":[{"kind":"chirped_mirror",
               "passes":100,"gdd_fs2":stretcher_gdd/100,"tod_fs3":-separation*tod_per_mm/100}]}},
              {"type":AMP,"label":"钛宝石放大","elements":[_space("ti","钛宝石增益",3,n=n_real("sapphire_e",800),medium_role="gain"),
                                      _space("relay","中继光程",10)],
               "inputs":{"emission_cm2":3.5e-19,"lifetime_us":3.2,"lower_state_relaxation_ns":.0001,
               "basis":"Ti:sapphire 峰值截面与寿命，Moulton, CLEO 1989, MC5。下态弛豫 0.1 ps 为示例工况假设。"}},
              {"type":COMPRESS,"label":"光栅压缩器","inputs":{"window_fs":20000,"samples":2048,"elements":[{"kind":"grating_pair",
               "line_density_per_mm":1200,"separation_mm":separation,"aoi_deg":34}]}}),
    }
