"""Spatial transport for editable chains of co-registered optical stages."""
from collections import defaultdict
import math
from types import SimpleNamespace
import numpy as np
from scipy.integrate import cumulative_trapezoid
from scipy.special import wrightomega

from ..physics.nonlinear_field import propagate_field
from ..physics.nonlinear_power import wavelengths
from ..physics.materials import n_real
from ..physics.scalar_field import fresnel_transfer
from ..physics.apertures import aperture_mask
from ..study_api import MissingStudyInput
from .beam_source import BeamSource, SourceAxis
from .observation import host_positions
from .sampled_field import SampledField, SampledPlane, cavity_mode_profile, cavity_output_field, gaussian_source_field, registered_field


def _scaled(light, array, *, plane=None, wavelength=None, index=None):
    return SampledField.from_array(array, wavelength_nm=wavelength or light.wavelength_nm,
        spacing_mm=light.spacing_mm,medium_n=index or light.medium_n,plane=plane or light.plane,model_notes=light.model_notes)


def _rescale(light, power):
    current = light.measurement()["power_w"]
    if current <= 0 and power > 0:
        raise MissingStudyInput("上游场为零，无法归一为非零输出功率。")
    return _scaled(light,light.array()*math.sqrt(power/current if current else 0.))


def _wave(record, path):
    value = record
    for part in path.split("."):
        parent = value
        value = value[int(part)] if isinstance(value,list) else value[part]
        if value is None:
            if isinstance(parent, dict) and parent.get("operating_state") == "below_threshold":
                raise MissingStudyInput("当前条件低于起振阈值，没有可传播的输出波形。")
            raise MissingStudyInput("上游未产生可传播的波形，请检查该工作点的求解结果。")
    return value


def _channel(wave, uid):
    return next(c for c in wave["channels"] if c["uid"] == uid)


def _source_descriptor(state, layout, studies):
    descriptor = layout.stage_output
    if descriptor is None and studies:
        from .chain_builder import _editable_output
        offer = _editable_output(state.graph.model_dump(mode="json",by_alias=True),layout.model_dump(mode="json"))
        if offer:
            descriptor = SimpleNamespace(**offer)
    return descriptor


def _source(state, layout, studies, descriptor):
    model = layout.project.system
    if descriptor:
        output = _wave(state.record(descriptor.node)["output"],descriptor.port)
        source = _channel(output,descriptor.channel_uid)
        peak = int(np.argmax(source["power_w"]))
        power,time,name = source["power_w"][peak], output["time_ns"][peak],source["uid"]
    else:
        budget = layout.project.single_pass_power
        power,time,name = (budget.input_w.low if budget and budget.input_w else 1.),0.,"fundamental"
        if budget is None or budget.input_w is None:
            state.unit_power_sources.add(layout.uid)
    thermal = next((n for n in studies if n.method in {"scan_saved_thermal_cavity","scan_bound_thermal_cavity"}),None)
    rod,dioptres = None,0.
    if thermal:
        record = state.record(thermal.uid)
        row_port = next((edge.from_port for edge in state.graph.edges if edge.from_node == thermal.uid
                         and edge.from_port.startswith("rows.")),descriptor.port if descriptor else "rows.0")
        row = record["output"]["rows"][int(row_port.split(".")[1])]
        rod,dioptres = record["inputs"]["gain_uid"],row["thermal_power_dioptres"]
    if model.mode == "single_pass":
        entrance = SampledPlane(layout_uid=layout.uid,z_mm=0.)
        light = gaussian_source_field(model.primary_source(),model.wavelength_nm,power,cells=state.cells,
                                     spacing_mm=state.spacing,plane=entrance)
    else:
        light = cavity_output_field(layout.project,rod,dioptres,power,cells=state.cells,spacing_mm=state.spacing,layout_uid=layout.uid)
        state.segments.append({"node_uid":layout.uid,"channel_uid":name,"path_uid":"primary","time_ns":time,
                               "wavelength_nm":light.wavelength_nm,"basis":"hot-cavity-mode" if thermal else "cold-cavity-mode",
                               "samples":cavity_mode_profile(layout.project,rod,dioptres)})
    return {name:light},time


def _move(state,section,fields,plane,time):
    result = {}
    for name,light in fields.items():
        model = section.project.system
        at_exit = (light.plane.face == "exit" and model.elements
                   and light.plane.element_uid == model.elements[-1].uid)
        if light.plane == plane or (at_exit and math.isclose(light.plane.z_mm,plane.z_mm,abs_tol=1e-8)):
            result[name] = light.model_copy(update={"plane":plane})
        elif at_exit and model.mode == "standing_wave" and plane.path_uid == "primary":
            raise MissingStudyInput(
                f"输出镜在 {light.plane.z_mm:.9g} mm，连接参考面在 {plane.z_mm:.9g} mm。"
                "请将出射参考面对齐输出镜，或将输出镜移回参考面。腔外传播请放在下游单程光路中。")
        else:
            result[name] = state.walk(light,plane,name,time)
    return result


def _prepare(state,node,section,fields,time):
    args = state.record(node.uid)["inputs"]
    projection = args.get("projection")
    if projection:
        source = fields.pop(projection["source"])
        angle = math.radians(projection["angle_deg"])
        fields[projection["x_channel"]] = _scaled(source,source.array()*math.cos(angle))
        fields[projection["y_channel"]] = _scaled(source,source.array()*math.sin(angle))
    conversion = next((n for n in state.graph.nodes if getattr(n,"section",None) == section.uid and n.crystal_field),None)
    radius = conversion.crystal_field.seed_radius_mm if conversion else section.project.system.input_radius_mm
    for seed in args.get("seeds", []):
        entry = next(iter(fields.values())).plane
        source = BeamSource(tangential=SourceAxis(radius_mm=radius,wavefront="waist",m2=1))
        light = gaussian_source_field(source,seed["wavelength_nm"],seed["power_w"],cells=state.cells,spacing_mm=state.spacing,plane=entry)
        fields[seed["uid"]] = _scaled(light,light.array()*np.exp(1j*seed.get("phase_rad",0)))
    return fields


def _conversion(state,section,node,fields,time):
    raw = state.record(node.uid)
    binding = node.crystal_field
    if binding:
        element_uid = binding.element_uid
        indices,walk = binding.refractive_indices,binding.walkoff_xy_mrad
    else:
        candidates = [e for e in section.project.system.elements if e.kind=="space" and e.n and e.n>1]
        if len(candidates) != 1:
            raise MissingStudyInput("晶体横向场需指定对应的晶体元件。")
        element_uid,indices,walk = candidates[0].uid,None,None
    _,element,z = host_positions(section.project.system)[element_uid]
    args = raw["inputs"]
    if node.method=="nonlinear_waveform_cascade":
        steps = args["stages"]
    else:
        p = args.get("resolved_model",args)
        kind = p.get("process") or {"single_pass_shg":"shg","single_pass_sfg":"sfg","single_pass_raman":"raman",
                                    "single_pass_dfg_opa":"dfg"}.get(node.method)
        p = {**p,"process":kind}
        colors = wavelengths(SimpleNamespace(**p))
        names = args.get("ports") or [next((k for k,v in fields.items() if math.isclose(v.wavelength_nm,w,rel_tol=1e-9)),
                                            f"{node.uid}-wave{i+1}") for i,w in enumerate(colors)]
        steps = [{"model":p,"ports":names}]
    if not math.isclose(sum(s["model"]["length_mm"] for s in steps),element.length_mm,rel_tol=1e-9):
        raise MissingStudyInput("晶体几何厚度与级联计算长度不一致。")
    entrance = SampledPlane(layout_uid=section.uid,z_mm=z,element_uid=element_uid,face="entrance")
    fields = _move(state,section,fields,entrance,time)
    end = entrance.model_copy(update={"z_mm":z+element.length_mm,"face":"exit"})
    if element.clear_aperture:
        axis = (np.arange(state.cells)-(state.cells-1)/2)*state.spacing
        mask = aperture_mask(element.clear_aperture,axis[None,:],axis[:,None])
        fields = {name:_scaled(f,f.array()*mask) for name,f in fields.items()}
    for step in steps:
        model,names = step["model"],step["ports"]
        missing = set(names[:-1]) - fields.keys()
        if missing:
            raise MissingStudyInput("缺少同面共轴输入场："+"、".join(sorted(missing)))
        arrays = [fields[n].array() if n in fields else None for n in names]
        solution = propagate_field(model,arrays,state.spacing,refractive_indices=indices,
                                   walkoff_xy_mrad=walk or model.get("walkoff_xy_mrad"),profile_samples=9)
        # Independent, unused polarizations diffract through the same physical slab.
        for name in list(fields.keys() - set(names)):
            light = fields[name]
            spectator = binding.spectator_index_model if binding else None
            if not spectator and element.index_reference:
                spectator = element.index_reference.model
            if not spectator:
                # Without a declared birefringent axis dispersion model for this unused
                # spectator wave, drop it rather than leaving it stranded at crystal entrance.
                del fields[name]
                continue
            n = n_real(spectator,light.wavelength_nm,model["temperature_c"])
            freq = np.fft.fftfreq(state.cells,state.spacing)
            sq = freq[None,:]**2 + freq[:,None]**2
            transfer = fresnel_transfer(sq,light.wavelength_nm*1e-6,model["length_mm"]/n)
            out = _scaled(light,np.fft.ifft2(np.fft.fft2(light.array())*transfer),plane=end,index=n)
            state.segments.append({"node_uid":section.uid,"path_uid":"primary","channel_uid":name,"time_ns":time,
                                   "wavelength_nm":out.wavelength_nm,"samples":[{"z_mm":z,**light.measurement()},
                                   {"z_mm":z+model["length_mm"],**out.measurement()}]})
            fields[name] = out
        first = fields[names[0]]
        for i,(name,array,w,n) in enumerate(zip(names,solution["fields"],solution["wavelengths_nm"],solution["refractive_indices"],strict=True)):
            fields[name] = _scaled(first,array,wavelength=w,index=n,plane=end)
            state.segments.append({"node_uid":section.uid,"path_uid":"primary","channel_uid":name,"time_ns":time,"wavelength_nm":w,
                "samples":[{"z_mm":z+pt["z_mm"],**pt["channels"][i]} for pt in solution["profile"]]})
        state.conversions.append({"uid":node.uid,"node_uid":section.uid,"element_uid":element_uid,"generated_channel":names[-1],
                                  "wavelength_nm":solution["wavelengths_nm"][-1],"time_ns":time,"process":model["process"],
                                  "net_generated_w":solution["powers_w"][-1]-solution["input_powers_w"][-1],
                                  "field":fields[names[-1]].measurement(),"convergence":solution["convergence"],
                                  "energy_residual_w":solution["energy_residual_w"],"walkoff_xy_mrad":solution["walkoff_xy_mrad"]})
        z += model["length_mm"]
    return fields


def _spatial_gain(state,section,node,fields,time):
    record = state.record(node.uid)
    args = record["inputs"]
    edge = state.inputs.get((node.uid,"gain_length_mm"))
    gains = [e for e in section.project.system.elements if e.medium_role=="gain"]
    gain_uid = edge.from_port.split("/")[-2] if edge else gains[0].uid if gains else None
    if gain_uid:
        _,element,z = host_positions(section.project.system)[gain_uid]
        entrance = SampledPlane(layout_uid=section.uid,element_uid=element.uid,face="entrance",z_mm=z)
        fields = _move(state,section,fields,entrance,time)
    wave = args["waveform"]
    channel = wave["channels"][0]
    name = channel["uid"]
    light = fields[name]
    array = light.array()
    density = np.abs(array)**2
    shape = density / max(float(density.sum()) * state.spacing**2,1e-300)
    log_gain = math.log(args["small_signal_power_gain"])
    if node.method == "cw_traveling_amplifier":
        area = math.pi*(section.project.system.input_radius_mm or .3)**2
        ratio = density*area/args["saturation_power_w"]
        with np.errstate(divide="ignore"):
            gain = np.divide(wrightomega(np.log(ratio)+ratio+log_gain),ratio,
                             out=np.full_like(ratio,math.exp(log_gain)),where=ratio>0)
    else:
        times = np.asarray(wave["time_ns"])
        fluences = cumulative_trapezoid(channel["power_w"],times*1e-9,initial=0.)
        energy = float(np.interp(time,times,fluences))
        fsat = record["output"]["saturation_energy_j"]/args["area_mm2"]
        ratio = energy*shape*args["input_transmission"]/fsat
        # dF_out/dF_in = [1 - (1 - 1/G0) exp(-F_in/F_sat)]^-1
        gain = args["input_transmission"]*args["output_transmission"]/(1.+np.expm1(-log_gain)*np.exp(-ratio))
    fields[name] = _scaled(light,array*np.sqrt(gain))
    return fields


def _opo(state, section, node, fields, time):
    """TEM00 SRO port model with a declared signal waist; local idler follows E_p E_s*."""
    binding = node.crystal_field
    wave = state.record(node.uid)["output"]["power_waveform"]
    _,element,z = host_positions(section.project.system)[binding.element_uid]
    entrance = SampledPlane(layout_uid=section.uid,z_mm=z,element_uid=element.uid,face="entrance")
    fields = _move(state,section,fields,entrance,time)
    pump = next(f for f in fields.values() if math.isclose(f.wavelength_nm,node.inputs["pump_nm"],rel_tol=1e-9))
    signal = _channel(wave,"signal")
    source = BeamSource(tangential=SourceAxis(radius_mm=binding.seed_radius_mm,wavefront="waist",m2=1))
    eigenmode = gaussian_source_field(source,signal["wavelength_nm"],1.,cells=state.cells,spacing_mm=state.spacing,plane=entrance)
    raw = {"pump":pump.array(),"signal":eigenmode.array(),"idler":pump.array()*eigenmode.array().conj()}
    end = entrance.model_copy(update={"z_mm":z+element.length_mm,"face":"exit"})
    solved = {}
    for c,n in zip(wave["channels"],binding.refractive_indices,strict=True):
        name = c["uid"]
        p = float(np.interp(time,wave["time_ns"],c["power_w"]))
        freq = np.fft.fftfreq(state.cells,state.spacing)
        transfer = fresnel_transfer(freq[None,:]**2+freq[:,None]**2,c["wavelength_nm"]*1e-6,element.length_mm/n)
        amplitudes = np.fft.ifft2(np.fft.fft2(raw[name])*transfer)
        light = _rescale(_scaled(pump,amplitudes,wavelength=c["wavelength_nm"],index=n,plane=end),p)
        solved[name] = light
        state.segments.append({"node_uid":section.uid,"channel_uid":name,"wavelength_nm":light.wavelength_nm,
                               "time_ns":time,"path_uid":"primary","basis":"SRO TEM00 mode projection",
                               "samples":[{"z_mm":z,**_scaled(light,raw[name]).measurement()},
                                          {"z_mm":end.z_mm,**light.measurement()}]})
    state.conversions.append({"uid":node.uid,"node_uid":section.uid,"element_uid":element.uid,"process":"opo",
        "wavelength_nm":solved["idler"].wavelength_nm,"generated_channel":"idler","time_ns":time,"field":solved["idler"].measurement()})
    return solved


def _receiver(state,section,uid,fields,channel,time):
    result = fields[channel]
    state.receivers.append({"uid":uid,"node_uid":section.uid,"channel_uid":channel,"wavelength_nm":result.wavelength_nm,
                            "time_ns":time,"field":result.measurement()})
    state.saved_fields[uid] = result.model_dump(mode="json")


def stage_snapshot(state,order,running,checkpoints=None):
    from .chain_spatial import _station
    layouts = [node for node in state.graph.nodes if node.kind=="layout"]
    inputs,outputs = defaultdict(list),defaultdict(list)
    for link in state.links:
        inputs[link.to.node].append(link)
        outputs[link.from_.node].append(link)
    saved = set()
    parents = {}
    stations = {}
    pending = list(layouts)
    while pending:
        section = next((n for n in pending if all(link.from_.node in saved for link in inputs[n.uid])),None)
        if section is None:
            state.issues.append({"uid":pending[0].uid,"message":"空间传播需要已求解的上游场。"})
            break
        pending.remove(section)
        if not running():
            state.issues.append({"uid":section.uid,"message":"任务已停止。"})
            break
        studies = [state.nodes[uid] for uid in order if getattr(state.nodes[uid],"section",None)==section.uid]
        # Keep diagnostics local so an independent branch cannot inherit a
        # warning from another branch when reusing its complex field.
        previous = state.sampling_diagnostics
        state.sampling_diagnostics = {}
        try:
            descriptor = None if inputs[section.uid] else _source_descriptor(state, section, studies)
            if checkpoints:
                fingerprint = checkpoints.key(state, section, studies, inputs[section.uid],
                                              outputs[section.uid], descriptor, parents)
                if checkpoints.restore(fingerprint, state, section.uid, stations):
                    saved.add(section.uid)
                    continue
                start = checkpoints.start(state)
            if inputs[section.uid]:
                fields = {}
                for link in inputs[section.uid]:
                    upstream,time = stations[(link.from_.node,link.from_.path_uid,link.from_.plane_uid)]
                    at = _station(section,link.to)
                    for name,light in upstream.items():
                        fields[name] = registered_field(light,at,basis=link.basis)
                        state.interfaces.append({"from_node":link.from_.node,"to_node":section.uid,
                            "from_plane":link.from_.plane_uid,"to_plane":link.to.plane_uid,
                            "from_z_mm":light.plane.z_mm,"to_z_mm":at.z_mm,"channel_uid":name,
                            "wavelength_nm":light.wavelength_nm,"incident_w":light.measurement()["power_w"],
                            "delivered_w":fields[name].measurement()["power_w"]})
            else:
                fields,time = _source(state,section,studies,descriptor)
            receivers = []
            for study in studies:
                method = study.method
                if method=="prepare_crystal_drive":
                    fields = _prepare(state,study,section,fields,time)
                elif method in {"nonlinear_waveform_cascade","resolved_crystal_pulse","single_pass_shg","single_pass_sfg","single_pass_dfg_opa","single_pass_raman"}:
                    fields = _conversion(state,section,study,fields,time)
                elif method in {"frantz_nodvik_amplifier","cw_traveling_amplifier"}:
                    fields = _spatial_gain(state,section,study,fields,time)
                elif method == "nanosecond_opo_model":
                    fields = _opo(state,section,study,fields,time)
                elif method=="ultrafast_dispersion_compressor":
                    wave = state.record(study.uid)["output"]["power_waveform"]
                    for channel in wave["channels"]:
                        name = channel["uid"]
                        if name in fields:
                            peak = int(np.argmax(channel["power_w"]))
                            time = wave["time_ns"][peak]
                            fields[name] = _rescale(fields[name],channel["power_w"][peak])
                elif method=="waveform_receiver_readout":
                    receivers.append(study)
            elements = section.project.system.elements
            end = SampledPlane(layout_uid=section.uid,z_mm=math.fsum(e.length_mm for e in elements),
                               element_uid=elements[-1].uid,face="exit")
            for study in receivers:
                readout = state.record(study.uid)["output"]
                location = readout["location"]
                plane = SampledPlane(layout_uid=section.uid,path_uid=location["path_uid"],z_mm=location["z_mm"],plane_uid=location["plane_uid"])
                selected = readout["channel_uid"]
                received = _move(state,section,{selected:fields[selected]},plane,time)
                if readout["retained_fraction"] != 1:
                    received[selected] = _scaled(received[selected],received[selected].array()*math.sqrt(readout["retained_fraction"]))
                _receiver(state,section,study.uid,received,selected,time)
                if section.stage_output and section.stage_output.node == study.uid:
                    fields = received
            for link in outputs[section.uid]:
                endpoint = link.from_
                key = (section.uid,endpoint.path_uid,endpoint.plane_uid)
                if key in stations:
                    continue
                station = _station(section,endpoint)
                stations[key] = _move(state,section,fields,station,time),time
            if not outputs[section.uid]:
                fields = _move(state,section,fields,end,time)
            saved.add(section.uid)
            if not receivers and not outputs[section.uid]:
                for name in fields:
                    _receiver(state,section,section.uid+"-"+name,fields,name,time)
            if checkpoints:
                checkpoints.save(fingerprint, state, section.uid, stations, start)
        except (KeyError, IndexError, ValueError, MissingStudyInput, StopIteration) as exc:
            state.record_issue(section.uid, exc, "缺少上游光场或波形通道。")
            break
        finally:
            for name, value in state.sampling_diagnostics.items():
                previous[name] = max(value, previous.get(name, 0.))
            state.sampling_diagnostics = previous
    return state
