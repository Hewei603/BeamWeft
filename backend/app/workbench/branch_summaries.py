"""Small, read-only optical input summaries for groups of editable alternatives."""
from collections import Counter, defaultdict
from itertools import islice
import json

from sqlalchemy import func, literal, select

from ..models import GeneratedContent
from .model_comparison import _changes
from .observation import OpticalLayout
from .optics import ELEMENT_CATALOG
from .scoped_parameters import parameter_label


_MODES = {"single_pass": "单程光路", "standing_wave": "驻波腔", "ring": "环形腔"}
_NODES = {"coupler": "耦合器", "reflector": "反射器", "matrix": "散射矩阵", "registered": "注册模型"}
_GROUPS = {"elements": "光学元件", "links": "端口连接", "drives": "输入端", "components": "端口元件",
           "incident_paths": "入射支路", "observation_planes": "观察面", "single_pass_power": "单程功率设置",
           "system": "主光路", "source": "输入光束", "network": "端口网络"}
_INPUTS = tuple(OpticalLayout.model_fields)
_MAX_OPTIONS = 24
_MAX_CHANGES = 3


def _number(value):
    # Retain small differences between adjacent designs, including sub-wavelength edits.
    return str(value).removesuffix(".0") if type(value) is float else str(value)


def _kinds(names):
    counts = Counter(names)
    items = [f"{kind}×{count}" for kind, count in islice(counts.items(), 3)]
    if len(counts) > 3:
        items.append("…")
    return "、".join(items)


def _structure(project):
    system = project["system"]
    network = project.get("network") or {}
    elements = system.get("elements", [])
    sections = []
    if elements or not network:
        parts = _kinds(ELEMENT_CATALOG["models"].get(e.get("kind"), {}).get("label", e.get("kind") or "元件")
                       for e in elements)
        mode = _MODES.get(system.get("mode"), "主光路")
        sections.append(f"{mode} · 主路 {len(elements)} 项" + (f"（{parts}）" if parts else ""))
        if system.get("wavelength_nm") is not None:
            sections.append(f'{_number(system["wavelength_nm"])} nm')
    if paths := project.get("incident_paths"):
        sections.append(f"{len(paths)} 条入射支路")
    if planes := project.get("observation_planes"):
        sections.append(f"{len(planes)} 个观察面")
    if network:
        components = network.get("components", [])
        kinds = _kinds(_NODES.get(c.get("model", {}).get("kind"), "元件") for c in components)
        sections.append(f'端口网络 · {len(components)} 个元件、{len(network.get("links", []))} 条连接'
                        + (f"（{kinds}）" if kinds else ""))
        wavelength = network.get("wavelength_nm") or system.get("wavelength_nm")
        if wavelength is not None:
            sections.append(f'{_number(wavelength)} nm')
    return " · ".join(sections)


def _network_objects(network):
    """Links have natural terminal identities. Keep unidentified/repeated entries atomic."""
    result = dict(network)
    names = {c.get("uid"): c.get("name") or c.get("uid") for c in network.get("components", [])}
    if names and None not in names and len(names) == len(network["components"]):
        result["components"] = sorted(network["components"], key=lambda item: item["uid"])
    for key, ends in (("links", ("a", "b")), ("drives", ("at",))):
        rows = network.get(key, [])
        identified = []
        for row in rows:
            terminals = [row.get(end) or {} for end in ends]
            if any(not t.get("component") or not t.get("port") for t in terminals):
                break
            pairs = [(t["component"], t["port"]) for t in terminals]
            # Ordered endpoints preserve the direction of transverse translations.
            uid = json.dumps(pairs, ensure_ascii=False)
            name = " → ".join(f"{names.get(k) or k}:{p}" for k, p in pairs)
            identified.append({**row, "uid": uid, "name": name})
        if len(identified) == len(rows) and len({r["uid"] for r in identified}) == len(rows):
            result[key] = sorted(identified, key=lambda item: item["uid"])
    return result


def _physical_inputs(project):
    result = {k: v for k, v in project.items() if v is not None}
    if network := result.get("network"):
        result["network"] = _network_objects(network)
    return result


def _describe(change):
    path = change["path"]
    last = path[-1]
    objects = [str(x["name"])[:48] for x in path if isinstance(x, dict)]
    owner = " · ".join(objects)
    if isinstance(last, dict):
        return ("加入 " if change["kind"] == "added" else "移除 ") + owner
    if last == "diagram_xy" or last in ("name", "basis"):
        return None
    normalized = tuple(x if isinstance(x, str) else 0 for x in path)
    label = parameter_label(normalized) or _GROUPS.get(last) or {"kind": "模型类型", "mode": "光路类型"}.get(last)
    if not label:
        label = str(last).replace("_", " ")[:45]
    before, after = change.get("before"), change.get("after")
    if change["kind"] == "reordered":
        note = f"{label}顺序变更"
    elif isinstance(before, (dict, list)) or isinstance(after, (dict, list)):
        note = f"{label}设置变更"
    else:
        label, _, unit = label.partition(" / ")
        def value(v):
            if v is None:
                return "未指定"
            if type(v) in (int, float):
                return _number(v)
            return _MODES.get(str(v), _NODES.get(str(v), str(v)[:32]))
        note = f"{label} {value(before)} → {value(after)}" + (f" {unit}" if unit else "")
    return f"{owner} · {note}" if owner else note


def _lineages(db, case_id, selected):
    row = GeneratedContent
    valid = [row.case_id == case_id, row.content_type.in_(("optical_snapshot", "optical_project"))]
    parent = func.coalesce(row.content["source_revision_id"].as_integer(), row.content["parent_revision_id"].as_integer(),
                           row.content["base_revision_id"].as_integer())
    history = select(row.id.label("leaf"), row.id.label("version"), parent.label("parent"), literal(0).label("depth")
                     ).where(*valid, row.id.in_(selected)).cte("optical_lineage", recursive=True)
    history = history.union_all(select(history.c.leaf, row.id, parent, history.c.depth + 1)
                                .join_from(history, row, row.id == history.c.parent)
                                .where(*valid, row.id < history.c.version, history.c.depth < 24))
    chains = defaultdict(list)
    for leaf, version in db.execute(select(history.c.leaf, history.c.version).order_by(history.c.depth)):
        chains[leaf].append(version)
    return chains


def summarize_candidates(db, case_id, groups):
    """Annotate lists separately so a lone historical receipt keeps its original shape."""
    groups = [group for group in groups if len(group) > 1]
    selected = sorted({ref["revision_id"] for group in groups for ref in group}, reverse=True)[:_MAX_OPTIONS]
    if not selected:
        return
    chains = _lineages(db, case_id, selected)
    pairs = []
    needed = set(selected)
    for group in groups:
        shared = Counter(ancestor for ref in group for ancestor in chains.get(ref["revision_id"], ()))
        for index, ref in enumerate(group):
            revision = ref["revision_id"]
            if revision in chains:
                base = next((ancestor for ancestor in chains[revision] if shared[ancestor] > 1), None)
                pairs.append((group, index, ref, base))
                if base:
                    needed.add(base)
    row = GeneratedContent
    query = select(row.id, *(row.content[("project", field)] for field in _INPUTS)).where(
        row.case_id == case_id, row.id.in_(needed), row.content_type.in_(("optical_snapshot", "optical_project")))
    projects = {}
    for revision, *values in db.execute(query):
        data = dict(zip(_INPUTS, values))
        if isinstance(data.get("system"), dict):
            projects[revision] = _physical_inputs(data)
    summaries = {}
    for group, index, ref, base in pairs:
        revision = ref["revision_id"]
        if revision not in projects:
            continue
        if base not in projects:
            base = None
        key = (revision, base)
        if key not in summaries:
            project = projects[revision]
            changes = []
            if base is not None and base != revision:
                notes = (_describe(delta) for delta in _changes(projects[base], project))
                changes = list(islice((note for note in notes if note), _MAX_CHANGES + 1))
            summaries[key] = {"structure": _structure(project), "reference_revision_id": base,
                              "changes": changes[:_MAX_CHANGES], "more_changes": len(changes) > _MAX_CHANGES}
        group[index] = {**ref, "comparison": summaries[key]}
