"""Compute a registered transverse snapshot at the upstream laser pulse peak."""
from dataclasses import dataclass
import math
import re

import numpy as np
from .chain_channels import generated_at, material_family

from ..physics.apertures import aperture_mask
from ..physics.nonlinear_field import NonlinearFieldSamplingError, propagate_field
from ..study_api import MissingStudyInput
from .chain_spatial_raman import RAMAN_METHOD, run_raman_snapshot
from .observation import host_positions
from .sampled_field import (FieldSamplingInputError, SampledField, SampledPlane, cavity_mode_profile,
                            cavity_output_field, propagate_sampled_field, registered_field)


LENGTH_PORT = re.compile(r"v1/primary/element/([^/]+)/length\Z")
PULSE_PORT = re.compile(r"rows\.(\d+)\.power_waveform\Z")
THERMAL_METHODS = {"scan_bound_thermal_cavity", "scan_saved_thermal_cavity"}
CRYSTAL_METHOD = "resolved_crystal_pulse"
RECEIVER_METHOD = "waveform_receiver_readout"


def _receiver_crosscheck(receiver, records):
    """Compare two models at the same detector, channel and exact recorded time only."""
    data = records.get(receiver["uid"], {}).get("output", {})
    if (data.get("status") != "completed" or data.get("channel_uid") != receiver["channel_uid"]
            or data.get("wavelength_nm") != receiver["wavelength_nm"]):
        return
    times, powers = data.get("time_ns"), data.get("power_w")
    if not isinstance(times, list) or not isinstance(powers, list) or len(times) != len(powers):
        return
    try:
        index = times.index(receiver["time_ns"])
    except ValueError:
        return
    reference, field = powers[index], receiver["field"].get("power_w")
    if not all(type(v) in (float, int) and math.isfinite(v) and v >= 0 for v in (reference, field)):
        return
    ratio = (field - reference) / reference if reference else None
    receiver["power_comparison"] = {
        "sample_index": index, "waveform_w": reference, "field_w": field,
        "relative_difference": ratio if ratio is not None and math.isfinite(ratio) else None,
    }


def supports_spatial_snapshot(node):
    method = getattr(node, "method", None)
    if getattr(node,"stage_type",None) or (getattr(node,"section",None) and method in {
            "single_pass_shg","single_pass_sfg","single_pass_dfg_opa","single_pass_raman",
            "frantz_nodvik_amplifier","ultrafast_dispersion_compressor"}):
        return True
    if method == CRYSTAL_METHOD:
        return True
    if method != RAMAN_METHOD:
        return False
    stages = node.inputs.get("stages")
    return getattr(node, "field_binding", None) is not None or (
        isinstance(stages, list) and any(
            isinstance(stage, dict) and isinstance(stage.get("model"), dict) and stage["model"].get("process") == "raman"
            for stage in stages))


def _need(condition, message):
    if not condition:
        raise MissingStudyInput(message)


def _same(a, b):
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-8)


def _station(node, endpoint):
    layout = node.project
    plane = next((item for item in layout.observation_planes if item.uid == endpoint.plane_uid), None)
    _need(plane is not None, "找不到物理连接的观察面。")
    if plane.position_reference == "fixed_z":
        z = plane.z_mm
    else:
        row = host_positions(layout.system).get(plane.target_uid)
        _need(row is not None and plane.depth_mm <= row[1].length_mm, "物理连接的观察面超出元件范围。")
        z = row[2] + plane.depth_mm
    return SampledPlane(layout_uid=node.uid, path_uid=endpoint.path_uid, z_mm=z, plane_uid=plane.uid)


def _lambda(node, path_uid):
    return (node.project.system.wavelength_nm if path_uid == "primary" else
            next((path.wavelength_nm for path in node.project.incident_paths if path.uid == path_uid), None))


def _channels(waveform):
    return {channel["uid"]: channel for channel in waveform["channels"]}


@dataclass
class Slice:
    time_grid_ns: list
    index: int
    fields: dict

    @property
    def time_ns(self):
        return self.time_grid_ns[self.index]


class RegisteredSnapshot:
    def __init__(self, graph, records, cells, spacing):
        self.graph = graph
        self.nodes = {node.uid: node for node in graph.nodes}
        self.records = records
        self.inputs = {(edge.to_node, edge.to_input): edge for edge in graph.edges}
        self.links = graph.physical_links
        self.cells, self.spacing = cells, spacing
        self.fields = {}
        self.segments = []
        self.conversions = []
        self.receivers = []
        self.saved_fields = {}
        self.unit_power_sources = set()
        self.interfaces = []
        self.issues = []
        self.sampling_diagnostics = {}

    def record_issue(self, uid, exc, fallback=""):
        issue = {"uid": uid, "message": str(exc) or fallback}
        if isinstance(exc, (FieldSamplingInputError, NonlinearFieldSamplingError)):
            issue["code"] = exc.code
        self.issues.append(issue)

    def edge(self, uid, name):
        edge = self.inputs.get((uid, name))
        _need(edge is not None, f"阶段 {uid} 缺少已登记的 {name} 来源。")
        return edge

    def record(self, uid):
        record = self.records.get(uid)
        _need(record and record["output"].get("status") in ("completed", "partial"), f"阶段 {uid} 尚无可用计算结果。")
        return record

    def link(self, source_uid, target_uid, wavelength_nm, target_path="primary"):
        choices = [link for link in self.links
                   if link.from_.node == source_uid and link.to.node == target_uid
                   and (target_path is None or link.to.path_uid == target_path)
                   and _lambda(self.nodes[source_uid], link.from_.path_uid) is not None
                   and (_same(_lambda(self.nodes[source_uid], link.from_.path_uid), wavelength_nm) or
                        link.from_.path_uid == "primary" and any(_same(value, wavelength_nm) for value in
                        generated_at(self.graph, self.nodes[source_uid], link.from_.plane_uid)))
                   and _lambda(self.nodes[target_uid], link.to.path_uid) is not None
                   and _same(_lambda(self.nodes[target_uid], link.to.path_uid), wavelength_nm)]
        _need(len(choices) == 1, "跨段光场需要唯一、同波长的已登记参考面连接。")
        return choices[0]

    def transfer(self, light, target, channel_uid, time_ns, path_uid=None):
        link = self.link(light.plane.layout_uid, target.uid, light.wavelength_nm, path_uid)
        source = self.nodes[link.from_.node]
        plane = _station(source, link.from_)
        if plane.path_uid != light.plane.path_uid:
            reference = next((item for item in source.project.incident_paths if item.uid == plane.path_uid), None)
            _need(reference is not None and not reference.elements, "需要真实空间分光/折转，当前配准只支持同轴的通道参考面。")
            plane = plane.model_copy(update={"path_uid": light.plane.path_uid})
        field_at_join = self.walk(light, plane, channel_uid, time_ns)
        if link.from_.path_uid != plane.path_uid:
            self.segments.append({"node_uid": source.uid, "path_uid": link.from_.path_uid, "channel_uid": channel_uid,
                                  "wavelength_nm": light.wavelength_nm, "time_ns": time_ns,
                                  "samples": [{"z_mm": plane.z_mm, **field_at_join.measurement()}]})
        return registered_field(field_at_join, _station(target, link.to), basis=link.basis)

    def walk(self, light, end, channel_uid, time_ns):
        start = light.plane
        node = self.nodes[start.layout_uid]
        _need(start.layout_uid == end.layout_uid and start.path_uid == end.path_uid, "段内传播不能跨越未登记的路径。")
        field, samples, warnings = propagate_sampled_field(
            light, node.project, layout_uid=node.uid, path_uid=start.path_uid,
            start_plane_uid=start.plane_uid, start_element_uid=None if start.plane_uid else start.element_uid,
            start_face=start.face or "entrance",
            end_plane_uid=end.plane_uid, end_element_uid=None if end.plane_uid else end.element_uid,
            end_face=end.face or "exit", samples_per_segment=4, require_resolved=True,
            sampling_diagnostics=self.sampling_diagnostics,
        )
        self.segments.append({"node_uid": node.uid, "path_uid": start.path_uid, "channel_uid": channel_uid,
                              "wavelength_nm": light.wavelength_nm, "time_ns": time_ns, "samples": samples,
                              "warnings": warnings})
        return field

    def launch(self, drive_uid, target_uid):
        drive = self.record(drive_uid)
        _need(self.nodes[drive_uid].method == "prepare_crystal_drive", "晶体输入缺少可核验的空间场或偏振投影。")
        source = self.edge(drive_uid, "waveform")
        port = PULSE_PORT.fullmatch(source.from_port)
        thermal = self.nodes[source.from_node]
        _need(port and thermal.method in THERMAL_METHODS, "当前波形没有可核验的原热腔输出场。")
        if drive_uid not in self.fields:
            raw = self.record(thermal.uid)
            row = raw["output"]["rows"][int(port[1])]
            _need(row.get("publishable") and row.get("converged"), "选定热光工作点尚未收敛。")
            waveform = row["power_waveform"]
            projection = drive["inputs"].get("projection")
            _need(projection and not drive["inputs"].get("seeds"), "空间发射需要已求得的腔脉冲与有依据的偏振投影。独立种子需要实际输入场。")
            channel = _channels(waveform)[projection["source"]]
            index = max(range(len(waveform["time_ns"])), key=channel["power_w"].__getitem__)
            layout_edge = self.edge(thermal.uid, "layout")
            _need(layout_edge.from_port == "v1/layout", "热腔输出缺少冻结的实体光路。")
            cavity = self.nodes[layout_edge.from_node]
            _need(cavity.kind == "layout", "热腔输入没有绑定实体光路。")
            incident = cavity_output_field(cavity.project, raw["inputs"]["gain_uid"], row["thermal_power_dioptres"],
                                           channel["power_w"][index], cells=self.cells, spacing_mm=self.spacing, layout_uid=cavity.uid)
            self.segments.append({"node_uid": cavity.uid, "path_uid": "primary", "channel_uid": projection["source"],
                                  "wavelength_nm": incident.wavelength_nm, "time_ns": waveform["time_ns"][index],
                                  "basis": "hot-cavity-mode", "samples": cavity_mode_profile(
                                      cavity.project, raw["inputs"]["gain_uid"], row["thermal_power_dioptres"])})
            phase = channel.get("phase_rad") or []
            axes = (projection["x_channel"], projection["y_channel"])
            angle = math.radians(projection["angle_deg"])
            amplitudes = incident.array() * np.exp(1j * (phase[index] if phase else 0.))
            fields = {}
            for name, coefficient in zip(axes, (math.cos(angle), math.sin(angle)), strict=True):
                fields[name] = SampledField.from_array(amplitudes * coefficient, wavelength_nm=incident.wavelength_nm,
                                                       spacing_mm=self.spacing, medium_n=incident.medium_n, plane=incident.plane,
                                                       model_notes=incident.model_notes)
            self.fields[drive_uid] = Slice(waveform["time_ns"], index, fields)
        frame = self.fields[drive_uid]
        incident = next(iter(frame.fields.values()))
        link = self.link(incident.plane.layout_uid, target_uid, incident.wavelength_nm)
        _need(link.from_.path_uid == "primary" and _same(_station(self.nodes[link.from_.node], link.from_).z_mm, incident.plane.z_mm),
              "跨段连接没有从热腔输出耦合镜的外侧参考面引出。")
        return Slice(frame.time_grid_ns, frame.index, {uid: registered_field(light, _station(self.nodes[target_uid], link.to),
                                                                          basis=link.basis)
                                                        for uid, light in frame.fields.items()})

    def crystal(self, uid):
        record = self.record(uid)
        resolved = self.edge(uid, "resolved_model")
        binding = self.edge(resolved.from_node, "length_mm")
        port = LENGTH_PORT.fullmatch(binding.from_port)
        _need(port is not None, "晶体求解没有绑定主光路上的实际长度元件。")
        node = self.nodes[binding.from_node]
        _need(node.kind == "layout", "晶体厚度没有绑定实体光路。")
        element = host_positions(node.project.system).get(port[1])
        args = record["inputs"]
        model = args["resolved_model"]
        _need(element is not None and element[1].kind == "space" and element[1].n > 1
              and _same(element[1].length_mm, model["length_mm"]), "非线性材料、实体晶体位置或长度不一致。")
        declared_material = element[1].index_reference
        crystal = self.record(resolved.from_node)["output"].get("crystal")
        if declared_material and declared_material.model and crystal:
            _need(material_family(declared_material.model) == material_family(crystal), "实体介质的登记材料与非线性计算的晶体不符。")
        _need(element[1].aoi_deg == 0, "此横向非线性模型需要正入射晶体。")
        role = self.edge(uid, "waveform")
        _need(role.from_port == "waveform", "晶体输入须使用上游原始波形的通道身份。")
        frame = self.fields.get(role.from_node) if self.nodes[role.from_node].method == CRYSTAL_METHOD else self.launch(role.from_node, node.uid)
        _need(frame is not None and frame.time_grid_ns == args["waveform"]["time_ns"], "上游空间场及此处波形的时间基准不一致。")
        entrance = SampledPlane(layout_uid=node.uid, z_mm=element[2], element_uid=port[1], face="entrance")
        exit_plane = entrance.model_copy(update={"z_mm": element[2] + model["length_mm"], "face": "exit"})
        names = args["ports"]
        fields = []
        clipped_w = {}
        aperture = element[1].clear_aperture
        if aperture:
            axis = (np.arange(self.cells) - (self.cells - 1) / 2) * self.spacing
            mask = aperture_mask(aperture, axis[None, :], axis[:, None])
        channels = _channels(args["waveform"])
        for index, name in enumerate(names):
            light = frame.fields.get(name)
            if light is None and index == len(names) - 1:
                _need(name not in channels or channels[name]["power_w"][frame.index] == 0, "非零种子只有标量波形，缺少其空间场。")
                fields.append(None)
                continue
            _need(light is not None and name in channels and _same(channels[name]["wavelength_nm"], light.wavelength_nm),
                  "波形通道缺少匹配波长、偏振或时间的输入场。")
            if light.plane.layout_uid != node.uid:
                light = self.transfer(light, node, name, frame.time_ns)
            input_plane = entrance.model_copy(update={"path_uid": light.plane.path_uid})
            values = self.walk(light, input_plane, name, frame.time_ns).array()
            if aperture:
                clipped_w[name] = float(np.sum(np.abs(values[~mask]) ** 2) * self.spacing ** 2)
                values *= mask
            fields.append(values)
        solution = propagate_field(model, fields, self.spacing, walkoff_xy_mrad=model.get("walkoff_xy_mrad"), profile_samples=9)
        updated = dict(frame.fields)
        for channel_index, (name, values, wavelength, index) in enumerate(zip(
                names, solution["fields"], solution["wavelengths_nm"], solution["refractive_indices"], strict=True)):
            updated[name] = SampledField.from_array(values, wavelength_nm=wavelength, spacing_mm=self.spacing, medium_n=index,
                                                  plane=exit_plane, model_notes=("准连续横向三波传播，理想平面无反射晶体界面。",))
            self.segments.append({"node_uid": node.uid, "path_uid": "primary", "channel_uid": name,
                                  "wavelength_nm": wavelength, "time_ns": frame.time_ns,
                                  "samples": [{"z_mm": element[2] + row["z_mm"], **row["channels"][channel_index]}
                                              for row in solution["profile"]]})
        self.fields[uid] = Slice(frame.time_grid_ns, frame.index, updated)
        self.conversions.append({
            "uid": uid, "node_uid": node.uid, "element_uid": port[1], "time_ns": frame.time_ns,
            "generated_channel": names[-1], "wavelength_nm": solution["wavelengths_nm"][-1],
            "net_generated_w": solution["powers_w"][-1] - solution["input_powers_w"][-1],
            "energy_residual_w": solution["energy_residual_w"], "convergence": solution["convergence"],
            "field": updated[names[-1]].measurement(), "material_basis": model["parameter_basis"],
            **({"entrance_stop_removed_w": clipped_w} if clipped_w else {}),
        })

    def receive(self, uid):
        record = self.record(uid)
        role = self.edge(uid, "waveform")
        frame = self.fields.get(role.from_node)
        _need(frame is not None, "接收面尚未收到上游计算生成的横向场。")
        output = record["output"]
        name, wavelength = output["channel_uid"], output["wavelength_nm"]
        light = frame.fields.get(name)
        _need(light is not None and _same(wavelength, light.wavelength_nm), "接收面缺少指定波长通道的横向场。")
        placement = self.edge(uid, "layout")
        _need(placement.from_port == "v1/layout", "接收面缺少冻结的实体光路。")
        node = self.nodes[placement.from_node]
        _need(node.kind == "layout", "接收输入没有绑定实体光路。")
        location = output["location"]
        path = location["path_uid"]
        incident = self.transfer(light, node, name, frame.time_ns, path)
        detector = SampledPlane(layout_uid=node.uid, path_uid=path, z_mm=location["z_mm"], plane_uid=location["plane_uid"])
        result = self.walk(incident, detector, name, frame.time_ns)
        fraction = output["retained_fraction"]
        _need(0 <= fraction <= 1, "接收路径的标量保留率无效。")
        if fraction != 1:
            result = SampledField.from_array(result.array() * math.sqrt(fraction), wavelength_nm=result.wavelength_nm,
                                             spacing_mm=result.spacing_mm, medium_n=result.medium_n, plane=result.plane,
                                             model_notes=(*result.model_notes, "接收面额外应用已核对的名义无源功率保留率。"))
        self.receivers.append({"uid": uid, "node_uid": node.uid, "channel_uid": name, "wavelength_nm": wavelength,
                               "time_ns": frame.time_ns, "field": result.measurement()})
        self.saved_fields[uid] = result.model_dump(mode="json")


def _snapshot(graph, order, records, cells, spacing, running, checkpoints=None):
    state = RegisteredSnapshot(graph, records, cells, spacing)
    legacy = any(getattr(node,"field_binding",None) or getattr(node,"method",None) in (CRYSTAL_METHOD,RAMAN_METHOD)
                 and not node.section for node in graph.nodes)
    if any(getattr(n,"stage_type",None) for n in graph.nodes) or not legacy and (
        graph.physical_links or any(getattr(n,"section",None) and supports_spatial_snapshot(n) for n in graph.nodes)):
        from .stage_spatial import stage_snapshot
        return stage_snapshot(state,order,running,checkpoints)
    conversion_uids = {node.uid for node in graph.nodes if supports_spatial_snapshot(node)}
    for uid in order:
        method = getattr(state.nodes[uid], "method", None)
        incoming = state.inputs.get((uid, "waveform"))
        receiver = method == RECEIVER_METHOD and incoming and incoming.from_node in conversion_uids
        if uid not in conversion_uids and not receiver:
            continue
        if not running():
            state.issues.append({"uid": uid, "message": "任务已停止，未计算此阶段的横向场。"})
            break
        try:
            if method == CRYSTAL_METHOD:
                state.crystal(uid)
            elif method == RAMAN_METHOD:
                run_raman_snapshot(state, uid)
            else:
                state.receive(uid)
        except (ValueError, MissingStudyInput, KeyError, IndexError) as exc:
            state.record_issue(uid, exc)
    return state


def _sampling_retry(state):
    """Only retry known sampling failures. Invalid optics and solver errors are final."""
    if len(state.issues) != 1:
        return None
    reason = state.issues[0].get("code")
    window = state.cells * state.spacing
    if reason == FieldSamplingInputError.WINDOW:
        return window * 2, state.cells
    if reason == FieldSamplingInputError.SOURCE:
        return window / 2, state.cells
    if reason in (NonlinearFieldSamplingError.code, FieldSamplingInputError.PROPAGATION):
        # A nonlinear step reports aperture and bandwidth errors together.
        # Retain three radii on either side of each previously resolved beam;
        # for narrow beams, gain resolution without increasing FFT cost first.
        span = max((2 * (abs((row.get("centers_mm") or {}).get(axis, 0.)) + 3 * radius)
                    for segment in state.segments for row in segment["samples"]
                    for axis, radius in (row.get("radii_mm") or {}).items() if radius), default=window)
        next_cells = next((n for n in (256, 384) if n > state.cells), None)
        if next_cells:
            return min(window * 1.25, max(window * .65, span * 1.1)), next_cells
    return None


def _intermediate_window(state, attempts):
    """Bracket a coverage failure and an undersampled quadratic phase, without increasing the grid cap."""
    if (len(state.issues) != 1 or state.issues[0].get("code") != FieldSamplingInputError.WINDOW
            or not state.sampling_diagnostics.get("phase_alias_fraction")):
        return None
    upper = attempts[-1]["window_mm"]
    lower = max((a["window_mm"] for a in attempts if a["window_mm"] < upper and len(a["issues"]) == 1
                 and a["issues"][0].get("code") == FieldSamplingInputError.WINDOW
                 and not a.get("phase_alias_fraction")), default=None)
    # At fixed cell count, the geometric mean balances the relative change in field of view and pitch.
    return math.sqrt(lower * upper) if lower else None


def run_spatial_snapshot(graph, order, records, running=lambda: True, *, checkpoints=None):
    """Return proof-bearing measurements, plus separate packed receiver grids."""
    if not graph.physical_links and not any(supports_spatial_snapshot(node) for node in graph.nodes):
        return None, {}
    mode = "upstream-pulse-peak"
    window = 3.2
    staged = any(getattr(n,"stage_type",None) for n in graph.nodes)
    counts = (128, 192, 256, 384, 512) if staged else (192, 256, 384, 512)
    budget = len(counts) + 2  # Original sweep plus at most two extra evaluations.
    attempts = []
    balanced = False

    def evaluate(cells):
        options = {"checkpoints": checkpoints} if checkpoints is not None else {}
        result = _snapshot(graph, order, records, cells, window / cells, running, **options)
        if balanced and not result.issues and result.sampling_diagnostics.get("phase_alias_fraction"):
            result.record_issue("sampling", FieldSamplingInputError(
                FieldSamplingInputError.PROPAGATION, "调整视场后仍有受照区域的二次相位超出网格采样范围。"))
        attempts.append({"cells": cells, "window_mm": window, "issues": list(result.issues),
                         **result.sampling_diagnostics})
        return result

    state = evaluate(counts[1])
    # Two initial recovery passes maximum. A new window always needs its own grid pair.
    while state.issues and len(attempts) < 3 and running():
        retry = _sampling_retry(state)
        if retry is None or any((a["window_mm"], a["cells"]) == retry for a in attempts):
            break
        window, cells = retry
        state = evaluate(cells)
    convergence = None
    if state.receivers and not state.issues and running():
        index = counts.index(state.cells)
        # A coarser pitch at this window cannot resolve the already aliased
        # phase. Spend that attempt on verifying a finer pair if needed.
        skip_coarse = (index < len(counts) - 1 and state.sampling_diagnostics.get("phase_alias_fraction")
                       and any(a["window_mm"] < window and any(issue.get("code") == FieldSamplingInputError.WINDOW
                               for issue in a["issues"]) for a in attempts))
        if not skip_coarse:
            convergence = _compare_grids(state, evaluate(counts[index-1]))
        for count in counts[index+1:]:
            # Agreement of two phase-aliased grids is not evidence of a
            # resolved solution. Use the remaining finer grid when available.
            still_aliased = skip_coarse and state.sampling_diagnostics.get("phase_alias_fraction")
            if (convergence and convergence["passed"] and not still_aliased) or len(attempts) >= budget or not running():
                break
            if state.issues:
                # Do not compare across windows or skip an invalid grid in a convergence pair.
                middle = _intermediate_window(state, attempts)
                if middle is not None and len(attempts) + 2 <= budget:
                    window = middle
                    balanced = True
                    state = evaluate(state.cells)
                    if state.issues or not state.receivers or not running():
                        convergence = None
                        break
                elif (len(state.issues) != 1 or state.issues[0].get("code") not in
                      (FieldSamplingInputError.SOURCE, FieldSamplingInputError.PROPAGATION)
                      or count == counts[-1] or len(attempts) + 2 > budget):
                    break
            refined = evaluate(count)
            convergence = _compare_grids(refined,state)
            state = refined
        if (not balanced and convergence and not convergence["passed"]
                and convergence["max_relative_change"] is not None and state.cells == counts[-1]
                and not state.issues and not state.sampling_diagnostics.get("phase_alias_fraction")
                and attempts[-2].get("phase_alias_fraction") and len(attempts) + 2 <= budget and running()):
            # Only the finer grid resolved the lens phase. Trim the field of
            # view at its known clean pitch, then refine that same new window.
            # This tests truncation separately from discretization. Both tests
            # must pass, with a proportionally tighter limit for the smaller step.
            anchor = state
            balanced = True
            mid = (convergence["coarse_cells"] + anchor.cells) // 2
            window = anchor.spacing * mid
            coarse = evaluate(mid)
            coverage = _compare_grids(anchor, coarse)
            if coverage["passed"] and running():
                state = evaluate(anchor.cells)
                limit = convergence["relative_tolerance"] * (anchor.cells-mid) / (anchor.cells-convergence["coarse_cells"])
                convergence = _compare_grids(state, coarse, tolerance=limit)
                convergence["window_check"] = {**coverage, "reference_window_mm": anchor.spacing * anchor.cells}
            else:
                state, convergence = coarse, None
        if skip_coarse and state.sampling_diagnostics.get("phase_alias_fraction") and convergence:
            convergence["passed"] = False
        stopped = (balanced or skip_coarse) and not running()
        if stopped:
            convergence = None
        if not convergence or not convergence["passed"]:
            message = "任务已停止，接收面尚未完成双网格复核。" if stopped else "横向网格复算未通过，暂不能发布接收面光斑。"
            state.issues.append({"uid": "sampling", "message": message})
            state.segments, state.conversions, state.receivers, state.saved_fields = [], [], [], {}
    if not convergence or not convergence["passed"]:
        if state.receivers and not state.issues:
            state.issues.append({"uid": "sampling", "message": "任务已停止，接收面尚未完成双网格复核。"})
        state.receivers, state.saved_fields = [], {}
    assumptions = []
    if any(segment.get("basis") in ("hot-cavity-mode", "cold-cavity-mode") for segment in state.segments):
        assumptions.append("谐振腔的空间场采用两轴往返矩阵基模，未重建热腔预测的非理想横模。")
    if state.conversions:
        assumptions.append("晶体求解准连续横向包络和近轴衍射，按登记的逐波走离量传播。")
    if not state.unit_power_sources:
        for receiver in state.receivers:
            _receiver_crosscheck(receiver, records)
        if any("power_comparison" in receiver for receiver in state.receivers):
            assumptions.append("同一接收时刻的波形功率与横向场积分来自不同模型。网格核验仅检验离散误差，不能证明二者一致。")
    if state.unit_power_sources:
        assumptions.append("以下几何源按单位入射功率计算束宽和相对强度："+"、".join(sorted(state.unit_power_sources))+"。")
    if any(row.get("process") == "raman" for row in state.conversions):
        assumptions.append("受激拉曼计算使用登记的独立连续 Stokes 场，并计入抽运耗尽、吸收和声子热。")
    # Coincident interfaces share one longitudinal coordinate, including when
    # a user joins to an interior observation station in the receiving section.
    layouts = {node.uid:node for node in graph.nodes if node.kind == "layout"}
    downstream = {link.to.node for link in graph.physical_links}
    origins = {uid:0. for uid in layouts if uid not in downstream}
    for _ in layouts:
        pending = [link for link in graph.physical_links if link.from_.node in origins and link.to.node not in origins]
        if not pending:
            break
        for link in pending:
            left = _station(layouts[link.from_.node],link.from_)
            right = _station(layouts[link.to.node],link.to)
            origins[right.layout_uid] = origins[left.layout_uid] + left.z_mm - right.z_mm
    for segment in state.segments:
        origin = origins.get(segment["node_uid"],0.)
        for sample in segment["samples"]:
            sample["system_z_mm"] = origin + sample["z_mm"]
    return {"status": "completed" if not state.issues and state.receivers else "partial" if state.conversions else "blocked",
            "mode": mode, "segments": state.segments, "conversions": state.conversions,"section_origins_mm":origins,
            "receivers": state.receivers, "issues": state.issues, "spacing_mm": state.spacing, "cells": state.cells,
            "window_mm": window, "grid_attempts": attempts,
            "unit_power_sources": sorted(state.unit_power_sources),
            "interfaces":state.interfaces,
            "grid_convergence": convergence, "assumptions": assumptions}, state.saved_fields


def _compare_grids(fine, coarse, *, tolerance=.02):
    def named_results(state):
        return {(row["uid"], row["wavelength_nm"]):row["field"] for row in (*state.conversions, *state.receivers)}

    latest, other = named_results(fine), named_results(coarse)
    deltas = []
    complete = bool(fine.receivers) and not fine.issues and not coarse.issues and latest.keys() == other.keys()
    if complete:
        for key, field in latest.items():
            previous = other[key]
            readings = [("power_w", field["power_w"], previous["power_w"])]
            for axis, radius in (field["radii_mm"] or {}).items():
                readings.append((axis, radius, (previous["radii_mm"] or {}).get(axis)))
            for _, value, before in readings:
                if before is None or value is None:
                    complete = False
                    continue
                deltas.append(abs(value - before) / max(abs(value), abs(before), 1e-12))
    worst = max(deltas, default=None)
    return {"passed": complete and worst is not None and worst <= tolerance, "max_relative_change": worst,
            "relative_tolerance": tolerance, "fine_cells": fine.cells, "coarse_cells": coarse.cells}
