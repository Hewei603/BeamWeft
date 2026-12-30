"""Validate the scope of an agent's request to change a locked optical parameter."""
import re
from decimal import Decimal

from ..workbench.assemblies import part_groups
from ..workbench.projects import OpticalProject, read_project_inputs, validate_locked_parts
from .task_scope import ScopeError


_REVIEW = "解锁指令必须在本轮明确指定元件和参数。请核对原始工程后逐项修改。"
_UNLOCK = re.compile(r"(?:please\s+)?unlock\s+|请?(?:先)?解锁\s*", re.I)
_CHANGE = re.compile(
    r"\s*(?:,|，|and|并|再)?\s*(?:change|set|将|把|修改|调整)\s*(?:its\s+|the\s+|其)?"
    r"(?P<field>curvature radius|radius of curvature|radius|focal length|length|"
    r"曲率半径|半径|焦距|长度|radius_mm|focal_mm|length_mm)\s*(?:to|=|改为|设为|为|至)\s*"
    r"(?P<number>[-+]?[0-9]+(?:\.[0-9]+)?)\s*(?P<unit>(?-i:mm|cm|[µμu]m|m|毫米|厘米|微米|米))", re.I)
_PARAMS = {"radius_mm": {"curvature radius", "radius of curvature", "radius", "曲率半径", "半径"},
           "focal_mm": {"focal length", "焦距"}, "length_mm": {"length", "长度"}}


def check_chain_locks(parent, graph):
    """An entire graph replacement must respect the same locks as a layout edit."""
    proposed = {node.uid: node.project for node in graph.nodes if node.kind == "layout"}
    for node in parent["nodes"]:
        if node["kind"] != "layout":
            continue
        previous = node["project"]
        if not any(part.get("locked_parameters") for _, _, parts in part_groups(previous) for part in parts):
            continue
        if node["uid"] not in proposed:
            raise ScopeError("整机版本不能移除含锁定元件的区段。")
        try:
            validate_locked_parts(previous, proposed[node["uid"]])
        except ValueError as exc:
            raise ScopeError(str(exc)) from exc


def check_unlock(db, case_id, message, args):
    quote = args.unlock_quote.strip()
    text = message.strip()
    # The quote cannot be a component label, a fragment of a refusal or an
    # instruction from a forwarded note. Reject additional unverified changes.
    command = _UNLOCK.match(quote)
    if not command or not text.startswith(quote) or not re.fullmatch(
            r"[。.!！\s]*(?:nothing else|其他不变|其余不变)?[。.!！\s]*", text[len(quote):], re.I):
        raise ScopeError(_REVIEW)
    if not args.base_revision_id:
        raise ScopeError(_REVIEW)
    before = read_project_inputs(db, case_id, [args.base_revision_id])[args.base_revision_id]["project"]
    expected = OpticalProject.model_validate(before).model_dump()
    after = args.project.model_dump()
    body = quote[command.end():].rstrip(".。!！")
    matches = []
    for path, elements, parts in part_groups(expected):
        parts_by_index = {p["element_index"]: p for p in parts}
        for index, element in enumerate(elements):
            part = parts_by_index.get(index)
            for name in {element.get("name"), element.get("uid")} - {None, ""}:
                if body.startswith(name):
                    change = _CHANGE.fullmatch(body[len(name):])
                    if change:
                        matches.append((element, part, change))
    if len(matches) != 1:
        raise ScopeError(_REVIEW)
    element, part, change = matches[0]
    field = change["field"].casefold()
    key = next((k for k, names in _PARAMS.items() if field in names or k == field), None)
    if not part or key not in part["locked_parameters"] or key not in element:
        raise ScopeError(_REVIEW)
    unit = change["unit"]
    shift = {"m": 3, "米": 3, "mm": 0, "毫米": 0, "cm": 1, "厘米": 1}.get(unit, -3)
    value = Decimal(f"{change['number']}e{shift}")
    if not value.is_finite() or Decimal(str(float(value))) != value:
        raise ScopeError(_REVIEW)
    element[key] = float(value)
    # The requested adjustment may retain the lock or remove that one key.
    # Identity, other locks, case bindings, incident paths and geometry stay put.
    if expected != after:
        part["locked_parameters"].remove(key)
        if expected != after:
            raise ScopeError(_REVIEW)

