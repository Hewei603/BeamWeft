"""Agent bindings and identity-preserving edits for a saved system graph."""
from copy import deepcopy
from math import isclose
from typing import Literal
from pydantic import Field, FiniteFloat
from ..study_api import StrictInput
from ..workbench.chain_graph import ChainSubmission, read_chain, read_run, save_chain
from ..workbench.chain_spatial import CRYSTAL_METHOD, RECEIVER_METHOD, THERMAL_METHODS
from ..workbench.chain_spatial_raman import RAMAN_METHOD


SPATIAL_SEARCH_ALIASES = {
    CRYSTAL_METHOD: "SHG SFG pulsed nonlinear crystal spatial field transverse beam propagation diffraction radius spot frequency conversion 倍频 和频 横向光场 全链路衍射 接收面光斑",
    "crystal_directional_conversion": "SHG SFG nonlinear phase matching axis orientation polarization dispersion 相位匹配 色散 极化 晶轴",
    "prepare_crystal_drive": "polarization projection field launch split crystal input channel pulse drive 偏振投影 晶体驱动 通道",
    RECEIVER_METHOD: "detector readout receiver output spot pulse energy receiving observation 接收面光斑 脉冲能量 观察面",
}


def compact_stage_contract():
    """Use the installed builder's vocabulary; the caller chooses the actual system."""
    from ..physics.gain_medium import available_medium_presets
    from ..physics.materials import load_materials
    from ..workbench.chain_builder import OSC, AMP, CONVERT, COMPRESS, DETECT, StagePump
    from ..workbench.saved_thermal_cavity import GEOMETRY_FIELDS
    from ..workbench.chain_adapters import BOUND_PUMP_FIELDS
    return {
        "save_system_chain": "Supply graph={title,wavelength_nm (signal),stages:[...]}. Optional parent_id alongside graph. Re-submit all stages in a revision, retaining stage uids. The compiler creates editable layouts, solver ports, physical links, field bindings and entrance/exit planes. This is an alternative to explicit nodes/edges.",
        "stage": "Required type (keys below). Optional uid (short unique ASCII letter first), label, operation, inputs (solver options), elements (replace default train) or project (complete layout instead). Leave downstream wavelength_nm unset to inherit the actual incident channel.",
        "elements": "Ordered optics, each {uid,name,kind}. space: length_mm, optional n, medium_role=gain|nonlinear for active media. lens: focal_mm. mirror: optional radius_mm (omit for flat), aoi_deg. Give real gaps as spaces. Leave elements unset for generated geometry.",
        OSC: {
            "operation": "cw | active_q | passive_q | injected (inputs.power_w) | ultrafast (inputs.energy_j,fwhm_fs). Injected and unspecified ultrafast layouts default to single_pass. Cavities default to standing_wave, ring requires suitable elements. stage.channel_uid names the cw, injected or ultrafast output (default fundamental). Q-switched output is fixed to fundamental.",
            "thermal": "Default true for cavity. Default geometry includes gain. Optional gain_uid. inputs are thermal conditions directly, e.g. medium_preset, output_transmission, roundtrip_passive_loss, repetition_rate_hz, q_hold_open_ns, basis. Without pump use inputs.pump_powers_w (array), pump_nm, pump_radius_mm, absorption_fraction and stage.pump_row (zero based).",
            "thermal_input_sources": {
                "from_layout_never_put_in_inputs": sorted(GEOMETRY_FIELDS),
                "from_stage_pump_omit_when_bound": sorted(BOUND_PUMP_FIELDS),
                "comparison": "A radius propagated to the gain midpoint can differ from a fixed input or front-face radius. Compare reference planes and width definitions before comparing outputs.",
            },
            "medium_preset": available_medium_presets(),
            "pump": {
                "required": [k for k,v in StagePump.model_fields.items() if v.is_required()],
                "usage": "Optional stage.pump object for a real incident path into the hot cavity. power_w and circular waist radius_mm at source, target_n at pump wavelength in the gain, alpha_per_mm bulk intensity absorption. Optional elements ordered from source to gain, retained (power fractions in order, default lossless), entry/exit surface transmission, basis, m2 (default 1, otherwise supply equivalent_radius_basis). Propagates to gain midpoint for heat radius and binds actual absorption and power. Omit the four pump conditions from inputs.",
            },
        },
        AMP: "operation cw or pulsed (default infer). passes 1..12, relay_focal_mm, gain_uid. inputs use cw_traveling_amplifier or frantz_nodvik_amplifier.",
        CONVERT: {
            "passive_channels": "For any waves traversing a crystal outside its interaction ports, specify crystal.spectator_index_model consistent with the material and polarization. Reuse only actual published channels. A projection replaces the incident channel with its two named components. Use inputs for the solver, not for optical geometry.",
            "index_models": sorted(k for k in load_materials() if not k.startswith("_")),
            "operation": "shg | sfg | dfg | opa | opo | raman | thg | 4hg. Specify explicitly. Optional stage.channel_uid names the generated output. OPO idler output is fixed to idler. Automatic crystal layout if elements omitted.",
            "crystal": "stage.crystal fields: material, length_mm, effective_area_mm2 (power model), temperature_c, pm_type I|II, optional plane, angle_deg, phi_deg, poling_period_um, spectator_index_model. Phase matching computed if angle omitted. Raman requires raman_shift_cm1, gain_m_per_w, dephasing_time_ps and index_model or n_pump,n_stokes.",
            "channels": "For mixing set first_channel (defaults to the preceding main output) and second_channel to distinct upstream channel names. wavelength_nm and second_nm must match their respective channels. channel_uid names the generated output. These are stage fields, not inputs. Preserve residual channels. seeds:[{uid,wavelength_nm,power_w}] only for distinct injected sources. Optional projection:{source,angle_deg,x_channel,y_channel}, drive_basis. inputs use nonlinear_waveform_cascade or nanosecond_opo_model.",
        },
        COMPRESS: "inputs use ultrafast_dispersion_compressor; distinguish its inputs.elements from layout elements.",
        DETECT: "Reads the inherited channel at exit, or select channel_uid; optional inputs.spectral_transmission. monitor_only:true preserves all waveform channels onward. Default republishes selected channel only. Optional fiber or surface_load (requires republishing). Verify energy in receiver readout and radii in spatial.receivers separately, including grid convergence.",
    }


def spatial_chain_contract(studies):
    """Advertise the installed contracts used by the actual field dispatcher."""
    methods = {
        "layout_hot_cavity": sorted(THERMAL_METHODS),
        "layout_pump_budget": ["pump_budget_operating_points"],
        "polarized_drive": ["prepare_crystal_drive"],
        "crystal_material": ["crystal_directional_conversion"],
        "spatial_three_wave_stage": [CRYSTAL_METHOD],
        "spatial_seeded_raman_stage": [RAMAN_METHOD],
        "receiver": [RECEIVER_METHOD],
    }
    return {
        "methods": {role: [name for name in names if name in studies] for role, names in methods.items()},
        "contracts": {
            "source": "Bind the frozen cavity v1/layout to the hot-cavity study layout input. To derive pump conditions from that layout, register the incident pump beam and its power_budget and gain absorption. Connect v1/<pump_path_uid>/host/<gain_uid>/pump_budget and station-v3/<gain_plane_uid>/<pump_path_uid>/beam to pump_budget_operating_points (budget and beam). Connect adapter output pump to scan_bound_thermal_cavity.pump. A publishable, converged rows.<index>.power_waveform is required for the actual output field.",
            "three_wave": "Connect that waveform to prepare_crystal_drive.waveform with a justified linear polarization projection. Use one resolved_crystal_pulse per actual crystal. Connect its waveform and resolved_model inputs and describe the channel, plane and axes when a registration is available. Bind the corresponding crystal_directional_conversion.length_mm from v1/primary/element/<element_uid>/length and take its resolved_model output. Chain the resulting waveform outputs without duplicating the field or timebase.",
            "seeded_raman": "A supported single seeded Raman stage uses nonlinear_waveform_cascade with a study node field_binding to the physical crystal and coherent Stokes path. Use the method's documented material regime, and explicitly register both inputs.",
            "references": "Connect the two physical observation planes at the interface. A downstream primary wavelength can select a collinear frequency produced by a crystal on the upstream primary path.",
            "receiver": "Connect the converted waveform and v1/layout from the actual receiver section to waveform_receiver_readout, using the computed channel UID, vacuum wavelength, and plane_uid. Check the typed energy result and run_system_chain.spatial.receivers independently; published radii are D4σ/2 each axis at the reported time.",
            "limits": "Standalone or scalar-only studies may compute pulse energy but do not establish a propagated receiver spot. Check each method's installed schema and material limits. Missing or unconverged receiver fields remain partial.",
        },
    }


class RunSystemChain(StrictInput):
    chain_id: int = Field(gt=0,description="Saved system_chain record in this case. Run once, inspect every node, and save a revised graph before correcting a blocked execution.")
    recompute: bool = Field(default=False, description="Bypass stage and field reuse for a full independent verification.")


class ReadSystemChain(StrictInput):
    chain_id: int | None = Field(default=None, gt=0, description="Default: this question's attached whole system.")
    node_uid: str | None = Field(default=None,min_length=1,max_length=64,description="Inspect one exact layout or study in the saved graph.")


class LayoutParameter(StrictInput):
    path_uid: str = Field(default="primary", min_length=1, max_length=100)
    element_uid: str = Field(min_length=1, max_length=100)
    parameter: Literal["length_mm", "focal_mm", "radius_mm", "aoi_deg", "front_radius_mm",
                       "back_radius_mm", "gradient_per_mm"]
    value: FiniteFloat


class UpdateSystemChainLayout(StrictInput):
    chain_id: int = Field(gt=0, description="Exact saved source system. Creates its child revision.")
    node_uid: str = Field(min_length=1, max_length=64, description="Identity of one editable layout section in that system.")
    edits: list[LayoutParameter] = Field(min_length=1, max_length=32, description="Apply together before validation. To move an optic at fixed total length, give both compensating air distances.")
    keep_planes: list[str] = Field(default_factory=list, max_length=32, description="Observation-plane UIDs to retain at their original axial locations within this section. Bound depths are recomputed inside the same element.")
    follow_exit_planes: list[str] = Field(default_factory=list, max_length=32, description=(
        "Explicitly move specified existing exit references to the new section end after a length edit. "
        "Only for reference planes that should move with the exit. Never use for a fixed detector."))


def system_basis(record, *, run_id=None):
    return {"kind":"system_chain", "chain_id":record.get("chain_id") or record["id"],
            "revision_id":None, "title":record.get("title") or record.get("graph", {}).get("title"),
            **({"chain_run_id":run_id, "chain_status":record.get("status")} if run_id else {})}


def inspect_chain(db, case_id, chain_id, node_uid=None):
    """Return compact graph structure and the precise archived layout/solver inputs."""
    record = read_chain(db, case_id, chain_id)
    graph = record["graph"]
    last = record["last_run"]
    run = read_run(db, case_id, chain_id, last["id"]) if last else {}
    receipts = {node["uid"]:node for node in run.get("nodes", ())}
    if spatial := run.get("spatial"):
        last = {**last, "spatial":{key:spatial[key] for key in ("mode","status","receivers","issues") if key in spatial},
                "field_record_id":spatial.get("field_record_id")}
        if convergence := spatial.get("grid_convergence"):
            last["spatial"]["grid_convergence"] = {"passed":convergence["passed"]}
    if node_uid is not None:
        node = next((node for node in graph["nodes"] if node["uid"] == node_uid), None)
        if node is None:
            raise ValueError(f"全链路中找不到节点 {node_uid}。")
        return {"id":chain_id, "title":graph["title"], "node":node, "last_run":last,
                "node_result":{key:receipts[node_uid][key] for key in ("revision_id","study_run_id","status")
                               if key in receipts.get(node_uid,{})}}
    return {"id":chain_id, "parent_id":record["parent_id"], "title":graph["title"], "last_run":last,
            "nodes":[{key:node[key] for key in ("uid","kind","label","section","method") if key in node}
              | {key:receipts[node["uid"]][key] for key in ("revision_id","study_run_id","status")
                 if key in receipts.get(node["uid"], {})}
              | ({"observation_planes":node["project"]["observation_planes"]} if node["kind"]=="layout" else {})
              for node in graph["nodes"]],
            "physical_links":graph.get("physical_links", []), "edges":graph["edges"]}


def _element_bounds(project):
    result, end = {}, 0.
    for element in project["system"]["elements"]:
        start = end
        end += element.get("length_mm", 0.)
        result[element["uid"]] = (start, end)
    return result, end


def _plane_position(plane, bounds, end):
    if plane["position_reference"] == "fixed_z":
        return plane["z_mm"] if 0 <= plane["z_mm"] <= end + 1e-9 else None
    if plane["target_uid"] not in bounds:
        return None
    start, stop = bounds[plane["target_uid"]]
    return start + plane["depth_mm"] if 0 <= plane["depth_mm"] <= stop - start + 1e-9 else None


def update_chain_layout(db, case_id, request, registry, *, require_current=False):
    source = read_chain(db, case_id, request.chain_id)
    graph = deepcopy(source["graph"])
    node = next((node for node in graph["nodes"] if node["uid"] == request.node_uid and node["kind"] == "layout"), None)
    if node is None:
        raise ValueError("全链路中找不到指定的实体光路节点。")
    project = node["project"]
    paths = {"primary": (project["system"], project.get("parts", []))}
    for path in project.get("incident_paths", []):
        paths[path["uid"]] = (path, path.get("parts", []))
    old_bounds, old_end = _element_bounds(project)
    kinds = {"length_mm":{"space","thick_lens","grin"}, "focal_mm":{"lens"},
             "radius_mm":{"mirror"}, "aoi_deg":{"mirror"}, "front_radius_mm":{"thick_lens"},
             "back_radius_mm":{"thick_lens"}, "gradient_per_mm":{"grin"}}
    seen = set()
    for edit in request.edits:
        identity = (edit.path_uid, edit.element_uid, edit.parameter)
        if identity in seen:
            raise ValueError("同一器件参数不能重复修改。")
        seen.add(identity)
        if edit.path_uid not in paths:
            raise ValueError(f"找不到光路 {edit.path_uid}。")
        path, parts = paths[edit.path_uid]
        match = next(((index, item) for index, item in enumerate(path["elements"]) if item["uid"] == edit.element_uid), None)
        if match is None:
            raise ValueError(f"找不到器件 {edit.element_uid}。")
        index, element = match
        locked = any(part["element_index"] == index and edit.parameter in part.get("locked_parameters", ()) for part in parts)
        if locked:
            raise ValueError(f"器件 {edit.element_uid} 的 {edit.parameter} 已锁定。")
        kind = element["kind"]
        if kind not in kinds[edit.parameter]:
            raise ValueError(f"{kind} 型器件没有可应用的 {edit.parameter} 参数。")
        element[edit.parameter] = edit.value

    bounds, end = _element_bounds(project)
    keep = set(request.keep_planes)
    follow = set(request.follow_exit_planes)
    planes = project["observation_planes"]
    if keep & follow:
        raise ValueError("同一观察面不能同时固定位置和跟随出口。")
    if (keep | follow) - {plane["uid"] for plane in planes}:
        raise ValueError("找不到指定的观察面。")
    for plane in planes:
        previous = _plane_position(plane, old_bounds, old_end)
        if plane["uid"] in follow:
            if old_end <= 0 or previous is None or not isclose(previous, old_end, rel_tol=0., abs_tol=1e-9):
                raise ValueError(f"观察面 {plane['uid']} 原来不在区段出口。")
            if plane["position_reference"] == "fixed_z":
                plane["z_mm"] = end
            else:
                start, stop = bounds[plane["target_uid"]]
                if not isclose(end, stop, rel_tol=0., abs_tol=1e-9):
                    raise ValueError(f"观察面 {plane['uid']} 绑定的元件未延伸到出口。")
                plane["depth_mm"] = stop - start
        elif plane["uid"] in keep:
            if previous is None:
                raise ValueError(f"观察面 {plane['uid']} 的原位置无效。")
            if plane["position_reference"] == "element_depth":
                start = bounds[plane["target_uid"]][0]
                plane["depth_mm"] = max(0., previous - start)
            if (current := _plane_position(plane, bounds, end)) is None or not isclose(current, previous, rel_tol=0., abs_tol=1e-9):
                raise ValueError(f"这组改动无法在同一定位段保留观察面 {plane['uid']}。")
        elif previous is not None and _plane_position(plane,bounds,end) is None:
            raise ValueError(f"这组改动会使观察面 {plane['uid']} 失效。若该面随区段出口移动，请指定 follow_exit_planes。"
                             "若位置固定，请补偿相邻间距并使用 keep_planes。")
    if graph == source["graph"]:
        raise ValueError("指定参数与现有整机完全一致。")
    return save_chain(db,case_id,ChainSubmission(graph=graph,parent_id=request.chain_id),registry=registry,
                      require_current=require_current)
