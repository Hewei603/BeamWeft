"""Frequency channels produced by a section at or upstream of its exit station."""
import math
import re
from types import SimpleNamespace
from urllib.parse import unquote

from ..physics.materials import MaterialError, resolve_material
from ..physics.nonlinear_power import wavelengths


def material_family(name):
    from ..physics.crystal_orientation import nonlinear_family
    token = str(name).split("/")[0].strip().casefold()
    try:
        token = resolve_material(token)
    except MaterialError:
        pass
    return nonlinear_family(re.sub(r"(?:_[a-z]+\d+)?_(?:[oezyx]|n[pmg])$", "", token))


def conversion_wavelengths(model, main_nm):
    process = model.get("process")
    if process in ("shg", "sfg", "dfg", "raman"):
        return wavelengths(SimpleNamespace(**model))
    if process in ("opa", "opo"):
        pump = model.get("pump_nm", main_nm)
        signal = model["signal_nm"]
        return [pump, signal, pump * signal / (signal - pump)]
    return []


def generated_at(graph, layout, plane_uid):
    bounds = {}
    z = 0.
    for element in layout.project.system.elements:
        bounds[element.uid] = (z, z + element.length_mm)
        z += element.length_mm
    plane = next((p for p in layout.project.observation_planes if p.uid == plane_uid),None)
    if plane is None or (plane.position_reference!="fixed_z" and plane.target_uid not in bounds):
        return set()
    station = plane.z_mm if plane.position_reference == "fixed_z" else bounds[plane.target_uid][0] + plane.depth_mm
    colors = set()
    for node in graph.nodes:
        if getattr(node, "kind", None) != "study":
            continue
        binding = node.field_binding
        element_uid = binding.element_uid if binding and binding.layout_uid == layout.uid else None
        if node.section == layout.uid and node.crystal_field:
            element_uid = node.crystal_field.element_uid
        for edge in graph.edges:
            if edge.from_node == layout.uid and edge.to_node == node.uid and edge.to_input == "length_mm":
                match = re.fullmatch(r"v1/primary/element/([^/]+)/length", edge.from_port)
                if match:
                    element_uid = unquote(match[1])
        if node.section != layout.uid and element_uid is None:
            continue
        crystal_end = bounds[element_uid][1] if element_uid in bounds else z
        if station < crystal_end - 1e-9:
            continue
        args = node.inputs
        models = [s.get("model", {}) for s in args.get("stages", ()) if isinstance(s, dict)]
        if not models:
            process = {"single_pass_shg": "shg", "single_pass_sfg": "sfg", "single_pass_raman": "raman",
                       "single_pass_dfg_opa": "dfg", "nanosecond_opo_model": "opo",
                       "crystal_directional_conversion": "sfg"}.get(node.method)
            models = [args.get("resolved_model") or {**args, "process": process}]
        for model in models:
            try:
                colors.update(conversion_wavelengths(model, layout.project.system.wavelength_nm))
            except (AttributeError, KeyError, TypeError, ArithmeticError, ValueError):
                # An incomplete editable calculation does not yet declare an output frequency.
                continue
    return {v for v in colors if math.isfinite(v) and v > 0}
