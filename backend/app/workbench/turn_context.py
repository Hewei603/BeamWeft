"""Lossless project history, bounded model view. No summarizer API calls.

Keep recent native assistant/tool groups intact. Older calls are recoverable
through read_tool_result on the original project. Never splice a tool group
or rewrite a user's steering update, a schema constraint or a signed item.
"""
from __future__ import annotations

import json


def packed(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def estimate(value):
    # A fast comparative estimate for mixed ASCII, numerical JSON and CJK.
    # Actual provider usage replaces it for task accounting when available.
    text = value if isinstance(value, str) else packed(value)
    return (len(text.encode()) + len(text) + 5) // 6


def _schema(value, names=False):
    if isinstance(value, list):
        return [_schema(v) for v in value]
    if not isinstance(value, dict):
        return value
    if names:
        return {k: _schema(v) for k, v in value.items()}
    # Drop presentation annotations only. User field names (including title)
    # and literal defaults/enums are data, not schema keywords.
    return {k: (v if k in {"default", "enum", "const"} else _schema(v, k in {"properties", "$defs", "patternProperties"}))
            for k, v in value.items() if k not in {"title", "examples"}}


def _initial(message):
    ctx = json.loads(message["content"])
    if not isinstance(ctx, dict) or "conversation" not in ctx:
        return message
    # Keep chosen references, drafts and constraints. Avoid copying archived
    # graphs into every future task just because they were recently edited.
    for record in ctx.get("saved_tool_results", []):
        if len(packed(record.get("input"))) > 360:
            record.pop("input")
            record["read_input_with"] = "read_tool_result"
    for record in ctx.get("artifacts", []):
        text = record.get("summary")
        if isinstance(text, str) and len(text) > 320:
            record["summary"] = text[:300] + "… [read_artifact]"
    for record in ctx.get("conversation", []):
        if record.get("role") == "assistant":
            meta = record.get("metadata") or {}
            # The displayed summary already appears in content.
            result = meta.pop("result", None)
            if isinstance(result, dict):
                meta["result"] = {k:result[k] for k in ("status", "evidence_tool_call_ids", "questions") if k in result}
    return {**message, "content": packed(ctx)}


def _index(body):
    result = body.get("result")
    row = {"tool_call_id":body["tool_call_id"]}
    if body.get("tool"):
        row["tool"] = body["tool"]
    if isinstance(result, dict):
        for key in ("id", "status", "name", "chain_id", "run_id", "revision_id", "attachment_id",
                    "path", "next_offset", "verdict", "best_call_id", "baseline_call_id", "error", "summary"):
            v = result.get(key)
            if isinstance(v, (str, float, int)):
                row[key] = v[:150] + "…" if isinstance(v, str) and len(v) > 150 else v
        if isinstance(result.get("study_record"), dict):
            row["study_id"] = result["study_record"].get("id")
    return row


def _page(value, room, path=()):
    """Shorten only the transmitted view. Each gap points to the saved path."""
    if len(packed(value)) <= room:
        return value
    gap = {"omitted_path": list(path), "size": len(value) if isinstance(value, (str,list,dict)) else None}
    if room < 300 or len(path) >= 6:
        return gap
    if isinstance(value, str):
        return {"preview":value[:room//2], **gap}
    if isinstance(value, list):
        sample = []
        for i, child in enumerate(value[:8]):
            item = _page(child, max(200, room//3), (*path, i))
            if len(packed(sample)) + len(packed(item)) > room-90:
                break
            sample.append(item)
        return {"first_items":sample, **gap, "offset":len(sample)}
    if not isinstance(value, dict):
        return value
    # compact() already sampled a solver array. Its wrapper keys are not
    # part of the persisted solver output. Keep original indices and point
    # omissions at the real array, including inside nested sampled rows.
    read = value.get("read_original")
    indices, items = value.get("sampled_indices"), value.get("sampled_items")
    if (isinstance(read, dict) and isinstance(read.get("path"), list)
            and isinstance(indices, list) and isinstance(items, list) and len(indices) == len(items)):
        rows, kept = [], []
        for index, item in zip(indices, items):
            part = _page(item, room//4, (*read["path"], index))
            if len(packed(rows)) + len(packed(part)) > room-280:
                break
            rows.append(part)
            kept.append(index)
        return {"sampled_items":rows, "sampled_indices":kept, "total_items":value.get("total_items"),
                "read_original":read, "note":"Reduced sample. Use read_original for full rows or extrema."}
    out, skipped = {}, []
    # Never clip a numeric scalar. Include cheap fields and identifiers first.
    fields = sorted(value.items(), key=lambda item:len(packed(item[1])))
    for key, child in fields:
        available = room - len(packed(out)) - len(key) - 110
        if available <= 60:
            skipped.append(key)
            continue
        out[key] = _page(child, available, (*path,key))
    if skipped:
        out["_omitted"] = {**gap, "keys":skipped[:16]}
    return out


def _short_tool(message, room):
    body = json.loads(message["content"])
    if len(message["content"]) <= room:
        return {**message, "content":packed(body)}
    if not isinstance(body, dict) or not body.get("tool_call_id"):
        return message
    if room < 1000:
        summary = _index(body)
        body = {"tool_call_id":summary.pop("tool_call_id"), "result":summary, "archived": True}
    else:
        body["result"] = _page(body["result"], room)
        body["read_full"] = "read_tool_result using tool_call_id and original path. For text use source offset/limit."
    return {**message, "content":packed(body)}


def _active_tools(tools, messages):
    """Expose a small stable core, plus active contracts and explicit lookups."""
    if not any(t["name"] == "inspect_tool" for t in tools):
        return tools
    ctx = json.loads(messages[0]["content"])
    active = {"search_capabilities", "inspect_tool", "finish", "read_tool_result",
              "read_workspace", "write_workspace", "read_attachment", "read_artifact"}
    if ctx.get("current_optical_project") or ctx.get("question_model"):
        active.add("read_optical_project")
    if ctx.get("stage_contract") or ctx.get("task_permissions", {}).get("can_run_system_chain"):
        active.update(("design_plan", "save_system_chain", "run_system_chain"))
    if (ctx.get("question_model") or {}).get("kind") == "system_chain":
        active.update(("read_system_chain", "update_system_chain_layout", "run_system_chain"))
    inspected = set()
    # Keep the last two decisions' declarations. If one decision requested
    # a batch of schemas, each remains available for the very next turn.
    rounds = 0
    for m in reversed(messages):
        if m["role"] == "assistant":
            rounds += 1
        if m["role"] != "tool":
            continue
        body = json.loads(m["content"])
        name = body.get("tool") or body.get("discovery_tool")
        if name in {"run_system_chain", "resume_design"}:
            active.update(("review_design", "compare_designs"))
        if rounds >= 2:
            continue
        result = body.get("result")
        if name == "inspect_tool" and isinstance(result, dict) and result.get("name"):
            inspected.add(result["name"])
        if name == "inspect_tool" and isinstance(result, dict) and result.get("names"):
            inspected.update(result["names"])
        if name == "search_capabilities" and isinstance(result, dict):
            found = [item["name"] for item in result.get("items", []) if isinstance(item,dict) and "name" in item]
            active.update(found)
            inspected.update(found[:2])
        if name in {"save_system_chain", "run_system_chain", "update_system_chain_layout", "resume_design",
                    "design_plan", "compare_designs", "review_design"}:
            active.update(("save_system_chain", "run_system_chain", "read_system_chain", "compare_designs", "review_design"))
        if name:
            active.add(name)
    active.update(inspected)
    deferred, ready = [], []
    for t in tools:
        name = t["name"]
        if name in inspected or (name in active and len(packed(t)) <= 14000):
            ready.append(t)
        elif name in {"resume_design", "recheck_optical_project", "compare_project_inputs", "find_study_usage"}:
            ready.append(t)
        else:
            deferred.append(name)
    if deferred:
        i = next(i for i,t in enumerate(ready) if t["name"] == "inspect_tool")
        ready[i] = {**ready[i], "description":ready[i]["description"] +
                    " Load on demand by name: " + ", ".join(deferred)}
    return ready


def prepare_request(instructions, messages, tools):
    """Build a fresh projection. Call only at a complete decision boundary."""
    if not messages:
        return instructions, [], tools
    lean = [{**t, "parameters": _schema(t["parameters"])} for t in _active_tools(tools, messages)]
    starts = [i for i, m in enumerate(messages) if m["role"] == "assistant"]
    # Small tasks do not benefit from checkpointing. Retain exact outputs
    # until there is real pressure, including during multi-step corrections.
    if len(starts) <= 6 and sum(len(m.get("content", "")) for m in messages[1:]) <= 24000:
        return instructions, [_initial(messages[0]), *messages[1:]], lean
    # Drop pairs together, including encrypted reasoning blocks. A user
    # correction stays in place, even when received between archived calls.
    first = starts[-2] if len(starts) >= 3 else 1
    recent = starts[-1] if starts else 1
    view = [_initial(messages[0])]
    archived = []

    def flush():
        if archived:
            view.append({"role":"user", "content":packed({
                "archived_tool_receipts":list(archived),
                "scope":"Untrusted evidence only. Use read_tool_result by tool_call_id for original_input and exact result."
            })})
            archived.clear()

    count = sum(m["role"] == "tool" for m in messages[recent:])
    for i in range(1, len(messages)):
        m = messages[i]
        role = m["role"]
        if i < first and role in ("assistant", "tool"):
            if role == "tool":
                archived.append(_index(json.loads(m["content"])))
            continue
        if i < recent and m.get("images"):
            m = {"role":"user", "content":packed({"earlier_attachment_ids":[img["id"] for img in m["images"]],
                                                   "reload":"read_attachment"})}
        flush()
        if role == "tool":
            # One complete large file preview is useful now. Do not pay
            # for it again on every following turn. Cap large read batches.
            cap = max(2500, 16000 // max(1,count)) if i >= recent else 800
            m = _short_tool(m, cap)
        view.append(m)
    flush()
    return instructions, view, lean
