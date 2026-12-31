"""Pure Pydantic schema for OpticalProject (zero SQLAlchemy / web / inventory DB dependencies)."""
from __future__ import annotations

from typing import Any
from uuid import uuid4

from pydantic import Field, model_validator

from .assemblies import Assembly, Part, validate_assemblies, validate_parts
from .authoring import EditableLayout


def restore_sample_index_basis(optics, context):
    """Old stock receipts recorded an out-of-band entered value beside its unavailable catalog curve."""
    if not isinstance(optics, dict) or not isinstance(context, dict) or not isinstance(context.get("components"), dict):
        return optics
    elements = optics.get("elements")
    if not isinstance(elements, list):
        return optics
    positions = {e["uid"]: i for i, e in enumerate(elements) if isinstance(e, dict) and isinstance(e.get("uid"), str)}
    recovered = None
    for item in context["components"].values():
        projection = item.get("medium_projection") if isinstance(item, dict) else None
        if not isinstance(projection, dict) or projection.get("wavelength_nm") is None:
            continue
        sections, uids = projection.get("sections"), projection.get("element_uids")
        if not isinstance(sections, list) or not isinstance(uids, list) or len(sections) != len(uids):
            continue
        for uid, section in zip(uids, sections):
            if not isinstance(uid, str) or uid not in positions or not isinstance(section, dict):
                continue
            element = elements[positions[uid]]
            ref = element.get("index_reference")
            if (isinstance(ref, dict) and "model_index" in section and section["model_index"] is None and section.get("project_index") is not None
                    and section.get("project_index") == element.get("n") and section.get("index_source")
                    and section.get("index_model") and section["index_model"] == ref.get("model")
                    and ref.get("wavelength_nm") == projection["wavelength_nm"]):
                if recovered is None:
                    recovered = list(elements)
                recovered[positions[uid]] = {**element, "index_reference": {**ref, "model": None}}
    return {**optics, "elements": recovered} if recovered is not None else optics


class OpticalProject(EditableLayout):
    title: str = Field(min_length=1, max_length=200)
    parts: list[Part] = Field(default_factory=list)
    assemblies: list[Assembly] = Field(
        default_factory=list,
        description="Declare consecutive primitives of each physical component on its path. Supply [] for independent pieces, including adjacent copies of the same stock item.",
    )
    assumptions: list[str] = Field(default_factory=list)
    notes: str = ""
    component_context: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="before")
    @classmethod
    def previous_sample_evidence(cls, data):
        if not isinstance(data, dict) or not isinstance(data.get("component_context"), dict):
            return data
        context = data["component_context"]
        system = restore_sample_index_basis(data.get("system"), context)
        paths = data.get("incident_paths", [])
        by_path = context.get("path_contexts", {})
        if not isinstance(paths, list) or not isinstance(by_path, dict):
            return {**data, "system": system} if system is not data.get("system") else data
        recovered = [
            restore_sample_index_basis(p, by_path.get(p["uid"]))
            if isinstance(p, dict) and isinstance(p.get("uid"), str)
            else p
            for p in paths
        ]
        if system is not data.get("system") or any(a is not b for a, b in zip(paths, recovered)):
            return {**data, "system": system, "incident_paths": recovered}
        return data

    @model_validator(mode="after")
    def indices(self):
        uids = set()
        for element in self.system.elements:
            if not element.uid:
                element.uid = str(uuid4())
            if element.uid in uids:
                raise ValueError("Element identities must be unique")
            uids.add(element.uid)
        for path in self.incident_paths:
            for element in path.elements:
                if not element.uid:
                    element.uid = str(uuid4())
        validate_parts(self.system.elements, self.parts)
        validate_assemblies(self)
        return self
