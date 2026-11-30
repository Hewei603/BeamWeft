"""Agent bindings and identity-preserving edits for a saved system graph."""
from copy import deepcopy
from math import isclose
from typing import Literal
from pydantic import Field, FiniteFloat
from ..study_api import StrictInput
from .chain_graph import ChainSubmission, read_chain, read_run, save_chain
from .chain_spatial import CRYSTAL_METHOD, RECEIVER_METHOD, THERMAL_METHODS
from .chain_spatial_raman import RAMAN_METHOD


SPATIAL_SEARCH_ALIASES = {
    CRYSTAL_METHOD: "SHG SFG pulsed nonlinear crystal spatial field transverse beam propagation diffraction radius spot frequency conversion 倍频 和频 横向光场 全链路衍射 接收面光斑",
    "crystal_directional_conversion": "SHG SFG nonlinear phase matching axis orientation polarization dispersion 相位匹配 色散 极化 晶轴",
    "prepare_crystal_drive": "polarization projection field launch split crystal input channel pulse drive 偏振投影 晶体驱动 通道",
    RECEIVER_METHOD: "detector readout receiver output spot pulse energy receiving observation 接收面光斑 脉冲能量 观察面",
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
            "three_wave": "Connect that waveform to prepare_crystal_drive.waveform with a justified linear polarization projection. Use one resolved_crystal_pulse per actual crystal. Connect its waveform and resolved_model inputs and give every state edge a nonempty registration describing its channel, plane and axes. Bind the corresponding crystal_directional_conversion.length_mm from v1/primary/element/<element_uid>/length and take its resolved_model output. Chain the resulting waveform outputs without duplicating the field or timebase.",
            "seeded_raman": "A supported single seeded Raman stage uses nonlinear_waveform_cascade with a study node field_binding to the physical crystal and coherent Stokes path. Use the method's documented material regime, and explicitly register both inputs.",
            "references": "Each physical link joins two actual observation planes on the same wavelength. Register the hot output mirror plane to the next input at the same wavelength. For crystals in separate layouts, register every arriving wavelength needed by the next process at the actual interface. For a collinear converted channel, an empty incident_paths arm can register the interface without creating an independent launch field.",
            "receiver": "Connect the converted waveform and v1/layout from the actual receiver section to waveform_receiver_readout, using the computed channel UID, vacuum wavelength, and plane_uid. Check the typed energy result and run_system_chain.spatial.receivers independently; published radii are D4σ/2 each axis at the reported time.",
            "limits": "Standalone or scalar-only studies may compute pulse energy but do not establish a propagated receiver spot. Check each method's installed schema and material limits. Missing or unconverged receiver fields remain partial.",
        },
    }


class RunSystemChain(StrictInput):
    chain_id: int = Field(gt=0,description="Saved system_chain record in this case. Run once, inspect every node, and save a revised graph before correcting a blocked execution.")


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


def update_chain_layout(db, case_id, request, registry):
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
    planes = project["observation_planes"]
    if keep - {plane["uid"] for plane in planes}:
        raise ValueError("找不到需保持位置的观察面。")
    for plane in planes:
        previous = _plane_position(plane, old_bounds, old_end)
        if plane["uid"] in keep:
            if previous is None:
                raise ValueError(f"观察面 {plane['uid']} 的原位置无效。")
            if plane["position_reference"] == "element_depth":
                start = bounds[plane["target_uid"]][0]
                plane["depth_mm"] = max(0., previous - start)
            if (current := _plane_position(plane, bounds, end)) is None or not isclose(current, previous, rel_tol=0., abs_tol=1e-9):
                raise ValueError(f"这组改动无法在同一定位段保留观察面 {plane['uid']}。")
        elif previous is not None and _plane_position(plane,bounds,end) is None:
            raise ValueError(f"这组改动会使观察面 {plane['uid']} 失效。若位置固定，请用 keep_planes。")
    if graph == source["graph"]:
        raise ValueError("指定参数与现有整机完全一致。")
    return save_chain(db,case_id,ChainSubmission(graph=graph,parent_id=request.chain_id),registry=registry)
