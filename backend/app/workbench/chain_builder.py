"""Compile physical stages to the same editable, typed DAG consumed by the workbench."""
from copy import deepcopy
import math
from typing import Literal

from pydantic import AliasChoices, Field
from ..physics.crystal_orientation import crystal_temperature_evidence
from ..physics.gain_medium import resolve_medium_preset
from ..physics.materials import n_real
from ..study_api import StrictInput
from .chain_graph import SystemChain
from .nonlinear_power import CascadeStage

OSC = "cw_or_q_oscillator"
AMP = "mopa_amplifier_stage"
CONVERT = "frequency_conversion_stage"
COMPRESS = "ultrafast_dispersion_stage"
DETECT = "delivery_and_receiver_stage"
LABELS = {OSC:"振荡源", AMP:"功率放大", CONVERT:"频率转换", COMPRESS:"色散压缩", DETECT:"准直探测"}


class StageSpec(StrictInput):
    type: Literal["cw_or_q_oscillator","mopa_amplifier_stage","frequency_conversion_stage",
                  "ultrafast_dispersion_stage","delivery_and_receiver_stage"] = Field(validation_alias=AliasChoices("type","kind","template"))
    uid: str | None = None
    label: str | None = None
    project: dict | None = None
    wavelength_nm: float | None = Field(default=None, gt=0)
    operation: str | None = None
    inputs: dict = Field(default_factory=dict)
    elements: list[dict] | None = None
    mode: Literal["standing_wave","ring","single_pass"] = "standing_wave"
    thermal: bool = True
    passes: int = Field(default=1, ge=1, le=12)
    relay_focal_mm: float = Field(default=40,gt=0)
    crystal: dict = Field(default_factory=dict)
    seeds: list[dict] = Field(default_factory=list)
    projection: dict | None = None
    drive_basis: str = ""
    channel_uid: str | None = Field(default=None, title="本级输出光通道名（振荡器默认输出通道为 'fundamental'）")
    second_channel: str | None = Field(default=None, title="和频/差频第二束光通道名（上游基频填 'fundamental'；有 seeds 时默认自动取首个 seed 的 uid）")
    second_nm: float | None = Field(default=None, gt=0)
    input_radius_mm: float = Field(default=.3, gt=0)
    gain_uid: str | None = None
    pump_row: int = Field(default=0, ge=0)
    fiber: dict | None = None
    surface_load: dict | None = None


class LaserChainSpec(StrictInput):
    title: str = "全链路工程"
    stages: list[StageSpec] = Field(min_length=1)
    wavelength_nm: float = Field(default=1064, gt=0)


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
            if out_channel == incident:
                out_channel = f"{incident}_2w"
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
        planes.append({"uid":key,"name":"出射面" if at_end else "入射面","position_reference":"fixed_z",
                       "z_mm":total if at_end else 0.,"boundary_side":"upstream" if at_end else "downstream"})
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
    if (model.get("process") or "").lower() == "shg" and len(ports) >= 2 and model.get("fundamental_nm"):
        return ports[0], float(model["fundamental_nm"])
    return None


def _append(graph, s, default_wavelength):
    sections = [n for n in graph["nodes"] if n["kind"]=="layout"]
    previous = sections[-1] if sections else None
    upstream = _editable_output(graph,previous) if previous else None
    uid = s.uid
    if not uid:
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
                  (upstream or {}).get("wavelength_nm") or (previous or {}).get("project",{}).get("system",{}).get("wavelength_nm") or
                  default_wavelength or (s.inputs.get("signal_nm") if s.type == OSC else None) or
                  medium.get("signal_nm") or LaserChainSpec.model_fields["wavelength_nm"].default)
    elements = s.elements
    conversion = None
    if s.type == CONVERT:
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
                return
        if (s.operation or "shg") == "shg" and s.crystal.get("pm_type") == "II":
            source = (upstream or {}).get("channel_uid","fundamental")
            projection = s.projection or {"source":source,"angle_deg":45,"x_channel":uid+"-x","y_channel":uid+"-y"}
            s = s.model_copy(update={"operation":"sfg","projection":projection,
                                      "second_channel":projection.get("y_channel","y"),"second_nm":wavelength})
        length = s.crystal.get("length_mm",2.)
        area = s.crystal.get("effective_area_mm2",math.pi*s.input_radius_mm**2)
        incident = (upstream or {}).get("channel_uid","fundamental")
        if s.projection:
            incident = s.projection.get("x_channel","x")
        conversion,out_nm,indices,walkoff,orientation = _crystal_parameters(s,incident,wavelength,length,area)
        elements = elements or [_space("crystal","非线性晶体",length,n=indices[0],medium_role="nonlinear")]
    if elements is None:
        if s.type == AMP:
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
        mode = s.mode if s.type == OSC else "single_pass"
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
    if s.type == OSC:
        regime = s.operation or "cw"
        gain = next((el for el in project["system"]["elements"] if el.get("medium_role")=="gain"),None)
        if regime == "ultrafast":
            target = study("source","transform_limited_input",{"energy_j":1e-9,"fwhm_fs":100,**args})
            wire(uid,"v1/primary/wavelength",target,"wavelength_nm")
            port = "waveform"
        elif regime == "injected" or project["system"]["mode"] == "single_pass":
            power = (project.get("single_pass_power") or {}).get("input_w") or {}
            power_w = args.pop("power_w",power.get("low") if isinstance(power,dict) else power)
            if power_w is None:
                return
            target = study("source","continuous_power_waveform",{"power_w":power_w,**args})
            wire(uid,"v1/primary/wavelength",target,"wavelength_nm")
            port = "waveform"
        elif s.thermal and gain and regime in ("cw","active_q","passive_q"):
            if regime == "passive_q":
                from .passive_q import AbsorberConditions
                args["absorber"] = {**args.get("absorber",{}),**{k:args.pop(k) for k in AbsorberConditions.model_fields if k in args}}
                if "output_coupler_transmission" in args:
                    args["output_transmission"] = args.pop("output_coupler_transmission")
            target = study("thermal","scan_saved_thermal_cavity",{"gain_uid":s.gain_uid or gain["uid"],
                                                                  "conditions":{"operation":regime,**args}})
            wire(uid,"v1/layout",target,"layout")
            port = f"rows.{s.pump_row}.power_waveform"
            if regime == "cw":
                source = study("source","continuous_power_waveform",{})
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
                source = study("source","continuous_power_waveform",{})
                wire(target,"output_power_w",source,"power_w")
                wire(uid,"v1/primary/wavelength",source,"wavelength_nm")
                target,port = source,"waveform"
        output.update(node=target,port=port,channel_uid=args.get("channel_uid","fundamental"),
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
            target = study("crystal","nonlinear_waveform_cascade",{"stages":[conversion],"quasi_cw_basis":"准连续包络",**args})
        feed(target)
        crystal = next(el for el in project["system"]["elements"] if el.get("medium_role")=="nonlinear" or el["uid"]=="crystal")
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
                                                             "registration":"出射观察面","publish_waveform":True,**args})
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
        output.update(node=target,port="waveform",channel_uid=s.channel_uid or output["channel_uid"])
    if "node" in output:
        sec["stage_output"] = output


def compile_laser_chain(spec):
    if isinstance(spec,SystemChain):
        return spec
    if "nodes" in spec:
        return SystemChain.model_validate(spec)
    spec = LaserChainSpec.model_validate(spec)
    graph = {"title":spec.title,"nodes":[],"edges":[],"physical_links":[]}
    for stage in spec.stages:
        _append(graph,stage,spec.wavelength_nm if "wavelength_nm" in spec.model_fields_set else None)
    return SystemChain.model_validate(graph)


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
