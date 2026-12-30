"""Small, version-scoped tags for the existing workbench event streams."""
from time import time

from .editable_results import MODEL_WRITE_TOOLS


def _id(value):
    return value if type(value) is int and 0 < value < 2**53 else None


def canvas_activity(name, arguments, result=None):
    # Never circulate tool payloads, edits or workspace content on a live feed.
    # A target under edit is only a source until a successful save returns an ID.
    target = {}
    receipt = result or {}
    if name in {"save_system_chain", "update_system_chain_layout"}:
        source = arguments.get("parent_id" if name == "save_system_chain" else "chain_id")
        target = dict(kind="chain", action="edit", parent=_id(receipt.get("parent_id", source)),
                      version=_id(receipt.get("id")))
    elif name in MODEL_WRITE_TOOLS or name == "save_optical_variant":
        source = arguments.get("source_revision_id", arguments.get("base_revision_id"))
        target = dict(kind="project", action="edit", parent=_id(receipt.get("parent_revision_id", source)),
                      version=_id(receipt.get("revision_id")))
    elif name in {"run_system_chain", "resume_design"}:
        target = dict(kind="chain", action="solve" if name == "run_system_chain" else "reuse",
                      version=_id(receipt.get("chain_id", arguments.get("chain_id"))), run=_id(receipt.get("id")))
    elif name in {"scan_optical_system", "scan_optical_system_2d", "recheck_optical_project"}:
        target = dict(kind="project", action="solve",
                      version=_id(receipt.get("revision_id", arguments.get("revision_id"))))
    return {"at_ms": round(time() * 1000), **target}
