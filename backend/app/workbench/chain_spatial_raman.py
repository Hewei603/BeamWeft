"""Ground one seeded Raman stage in the hot cavity and a registered Stokes arm."""
import math

import numpy as np
from .chain_channels import material_family

from ..physics.nonlinear_field import propagate_field
from ..physics.nonlinear_power import wavelengths
from .forward_path import forward_path
from .nonlinear_power import RamanParameters
from .observation import host_positions
from .sampled_field import SampledField, SampledPlane, cavity_mode_profile, cavity_output_field, gaussian_source_field, registered_field


RAMAN_METHOD = "nonlinear_waveform_cascade"


def _phase_field(light, phase):
    if not phase:
        return light
    return SampledField.from_array(
        light.array() * np.exp(1j * phase), wavelength_nm=light.wavelength_nm,
        spacing_mm=light.spacing_mm, medium_n=light.medium_n, plane=light.plane,
        model_notes=light.model_notes,
    )


def _phases(channel, length):
    return channel.get("phase_rad") or [0.] * length


def _raman_element(state, binding, model):
    from .chain_spatial import _need, _same

    layout = state.nodes.get(binding["layout_uid"])
    _need(layout is not None and layout.kind == "layout" and layout.project.system.mode == "single_pass",
          "受激拉曼横向场需要已绑定的单程实体光路。")
    match = host_positions(layout.project.system).get(binding["element_uid"])
    _need(match is not None, "已绑定的拉曼晶体已移除，请核对实际元件。")
    _, element, entrance_z = match
    _need(element.kind == "space" and element.n is not None and element.n > 1
          and _same(element.n, binding["pump_index"]) and _same(element.length_mm, model.length_mm),
          "拉曼晶体的实体长度或泵浦折射率与模型登记不符。")
    _need(element.aoi_deg == 0 and element.clear_aperture is None,
          "拉曼晶体横向模型只支持正入射及无晶体硬孔径的边界。")
    material = element.index_reference
    if material and material.model:
        _need(material_family(material.model) == material_family(model.material), "拉曼实体晶体的材料登记与计算材料不符。")
    return layout, SampledPlane(layout_uid=layout.uid, element_uid=element.uid, z_mm=entrance_z, face="entrance")


def _hot_pump(state, uid, layout, entrance, waveform, names, frequencies):
    from .chain_spatial import PULSE_PORT, THERMAL_METHODS, _channels, _need, _same, _station

    role = state.edge(uid, "waveform")
    drive_node = state.nodes[role.from_node]
    _need(role.from_port == "waveform" and drive_node.method == "prepare_crystal_drive",
          "拉曼横向场需要由热腔波形和明确登记的独立 Stokes 种子准备输入。")
    drive = state.record(drive_node.uid)
    seeds = drive["inputs"].get("seeds") or []
    _need(not drive["inputs"].get("projection") and len(seeds) == 1 and seeds[0]["uid"] == names[1],
          "须为该受激拉曼阶段登记唯一、独立的连续 Stokes 种子通道。")
    _need(drive["output"].get("waveform") == waveform, "拉曼波形与上游准备结果不一致。")
    seed = seeds[0]
    _need(seed["power_w"] > 0 and _same(seed["wavelength_nm"], frequencies[1]),
          "Stokes 种子需要正值功率，并匹配由泵浦频率和拉曼位移计算的真空波长。")

    source = state.edge(drive_node.uid, "waveform")
    port = PULSE_PORT.fullmatch(source.from_port)
    thermal = state.nodes[source.from_node]
    _need(port and thermal.method in THERMAL_METHODS,
          "拉曼泵浦缺少可核验的热腔横向出射场。只有标量放大的功率波形无法确定横向增益后的场。")
    raw = state.record(thermal.uid)
    row = raw["output"]["rows"][int(port[1])]
    _need(row.get("publishable") and row.get("converged"), "拉曼泵浦的热腔工作点尚未收敛。")
    hot = row["power_waveform"]
    time = hot["time_ns"]
    original = _channels(hot).get(names[0])
    channels = _channels(waveform)
    pump = channels.get(names[0])
    stokes = channels.get(names[1])
    _need(time == waveform["time_ns"] and original and pump and stokes
          and _same(original["wavelength_nm"], frequencies[0]) and _same(pump["wavelength_nm"], frequencies[0])
          and pump["power_w"] == original["power_w"] and _phases(pump, len(time)) == _phases(original, len(time))
          and _same(stokes["wavelength_nm"], frequencies[1])
          and all(_same(power, seed["power_w"]) for power in stokes["power_w"])
          and all(_same(phase, seed["phase_rad"]) for phase in _phases(stokes, len(time))),
          "拉曼泵浦和种子的原始通道身份、波长、功率或时间基准不一致。")

    index = max(range(len(time)), key=pump["power_w"].__getitem__)
    layout_edge = state.edge(thermal.uid, "layout")
    cavity = state.nodes[layout_edge.from_node]
    _need(layout_edge.from_port == "v1/layout" and cavity.kind == "layout", "热腔输出缺少绑定的实体光路。")
    thermal_power = row["thermal_power_dioptres"]
    gain = raw["inputs"]["gain_uid"]
    emitted = cavity_output_field(cavity.project, gain, thermal_power, pump["power_w"][index],
                                  cells=state.cells, spacing_mm=state.spacing, layout_uid=cavity.uid)
    _need(_same(emitted.wavelength_nm, frequencies[0]), "热腔实体光路的工作波长与拉曼泵浦模型不符。")
    link = state.link(cavity.uid, layout.uid, emitted.wavelength_nm)
    origin = _station(cavity, link.from_)
    _need(link.from_.path_uid == "primary" and _same(origin.z_mm, emitted.plane.z_mm),
          "拉曼泵浦跨段光路须从热腔输出耦合镜的外侧参考面引出。")
    state.segments.append({
        "node_uid": cavity.uid, "path_uid": "primary", "channel_uid": names[0],
        "wavelength_nm": emitted.wavelength_nm, "time_ns": time[index],
        "basis": "hot-cavity-mode", "samples": cavity_mode_profile(cavity.project, gain, thermal_power),
    })
    incident = registered_field(_phase_field(emitted, _phases(pump, len(time))[index]),
                                _station(layout, link.to), basis=link.basis)
    return state.walk(incident, entrance, names[0], time[index]), seed, time, index


def _stokes_seed(state, layout, entrance, binding, seed, time_ns):
    from .chain_spatial import _need, _same

    arm = next((path for path in layout.project.incident_paths if path.uid == binding["stokes_path_uid"]), None)
    _need(arm is not None and arm.target_uid == entrance.element_uid,
          "缺少进入该拉曼晶体的已登记 Stokes 种子入射支路。")
    wavelength = seed["wavelength_nm"]
    _need(arm.wavelength_nm is not None and _same(arm.wavelength_nm, wavelength),
          "实体 Stokes 种子波长与泵浦频率及拉曼位移所确定的波长不符。")
    route = forward_path(layout.project, arm.uid, source_wavelength=wavelength)
    indices = [index for element, index, _ in route.elements if element.uid == entrance.element_uid]
    _need(len(indices) == 1 and indices[0] is not None and _same(indices[0], binding["stokes_index"]),
          "共享拉曼晶体在 Stokes 波长处的支路折射率与登记不符。")

    budget = arm.power_budget
    source_band = budget.input_w if budget else None
    if budget is not None:
        _need(budget.wavelength_nm is not None and _same(budget.wavelength_nm, wavelength)
              and not any(stage.scope == "arm" for stage in budget.stages),
              "Stokes 入射功率须对应本波长，且入射支路不能含未应用的标量元件损耗。")
    if source_band:
        low, high = source_band.bounds()
        _need(low > 0 and low == high, "Stokes 源需要正值、确定的输入功率。")
        power_w = low
    else:
        _need(not arm.elements, "有入射光学元件的 Stokes 支路需登记源端确定功率。")
        power_w = seed["power_w"]

    origin = SampledPlane(layout_uid=layout.uid, path_uid=arm.uid, z_mm=route.start_mm, face="entrance")
    beam = gaussian_source_field(arm, wavelength, power_w, cells=state.cells, spacing_mm=state.spacing, plane=origin,
                                 model_notes=("登记的独立连续 Stokes 高斯源及其实际入射光路。",))
    measured = state.walk(beam, entrance.model_copy(update={"path_uid": arm.uid}), seed["uid"], time_ns)
    _need(math.isclose(measured.measurement()["power_w"], seed["power_w"], rel_tol=1e-4),
          "实际 Stokes 支路传播的晶体入口功率与已登记种子功率不符。")
    return _phase_field(measured, seed["phase_rad"])


def run_raman_snapshot(state, uid):
    """Resolve the scoped steady pump/Stokes solution for an upstream pulse slice."""
    from .chain_spatial import Slice, _need

    study = state.nodes[uid]
    binding = getattr(study, "field_binding", None)
    _need(binding is not None, "拉曼横向场缺少实际晶体、独立种子支路和两波折射率的登记。")
    binding = binding.model_dump() if hasattr(binding, "model_dump") else binding
    args = state.record(uid)["inputs"]
    stages = args["stages"]
    _need(len(stages) == 1 and stages[0]["model"]["process"] == "raman",
          "当前横向拉曼适配支持一个有实际晶体登记的受激拉曼阶段。")
    stage = stages[0]
    model = RamanParameters.model_validate(stage["model"])
    names = stage["ports"]
    _need(len(names) == 2 and names[0] != names[1], "拉曼泵浦与 Stokes 须有两个不同的物理输入通道。")
    layout, entrance = _raman_element(state, binding, model)
    pump, seed, time, index = _hot_pump(state, uid, layout, entrance, args["waveform"], names, wavelengths(model))
    stokes = _stokes_seed(state, layout, entrance, binding, seed, time[index])
    solution = propagate_field(model.model_dump(), [pump.array(), stokes.array()], state.spacing,
                               walkoff_xy_mrad=model.walkoff_xy_mrad,
                               refractive_indices=[binding["pump_index"], binding["stokes_index"]], profile_samples=9)
    exit_plane = entrance.model_copy(update={"z_mm": entrance.z_mm + model.length_mm, "face": "exit"})
    notes = ("受激准连续拉曼横向传播，衍射和泵浦耗尽，平面无反射界面。",
             binding["index_basis"], model.parameter_basis)
    fields = {}
    for channel, (name, values, wavelength, n) in enumerate(zip(
            names, solution["fields"], solution["wavelengths_nm"], solution["refractive_indices"], strict=True)):
        fields[name] = SampledField.from_array(values, wavelength_nm=wavelength, spacing_mm=state.spacing,
                                              medium_n=n, plane=exit_plane, model_notes=notes)
        state.segments.append({
            "node_uid": layout.uid, "path_uid": "primary", "channel_uid": name,
            "wavelength_nm": wavelength, "time_ns": time[index],
            "samples": [{"z_mm": entrance.z_mm + row["z_mm"], **row["channels"][channel]}
                        for row in solution["profile"]],
        })
    state.fields[uid] = Slice(time, index, fields)
    seed_w = solution["input_powers_w"][-1]
    output_w = solution["powers_w"][-1]
    state.conversions.append({
        "uid": uid, "node_uid": layout.uid, "element_uid": entrance.element_uid, "time_ns": time[index],
        "process": "raman", "generated_channel": names[-1], "wavelength_nm": solution["wavelengths_nm"][-1],
        "net_generated_w": output_w + solution["absorbed_by_channel_w"][-1] - seed_w,
        "input_pump_w": solution["input_powers_w"][0], "input_seed_w": seed_w,
        "absorbed_w": solution["absorbed_w"], "phonon_heat_w": solution["phonon_heat_w"],
        "energy_residual_w": solution["energy_residual_w"], "convergence": solution["convergence"],
        "field": fields[names[-1]].measurement(), "material_basis": model.parameter_basis,
        "index_basis": binding["index_basis"],
    })
