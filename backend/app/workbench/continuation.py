"""Bounded task continuation from committed execution evidence, never model confidence."""
from __future__ import annotations

import hashlib
import json
from collections import Counter
from copy import deepcopy


DISCOVERY = {"search_capabilities", "inspect_tool", "read_project_outputs"}
NON_PROGRESS = {"finish", "begin_optical_study", "edit_project_details", "resume_design", *DISCOVERY}


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def request_key(name, arguments):
    return _digest([name, {key:value for key,value in arguments.items() if key != "purpose"}])


class Continuation:
    """A finite sequence of execution windows with a reserved final handoff turn."""
    def __init__(self, rounds, calls, max_extensions=2, max_stagnant_rounds=6):
        self.rounds, self.calls = rounds, calls
        self.round_end, self.call_end = rounds, calls
        self.max_extensions, self.max_stagnant_rounds = max_extensions, max_stagnant_rounds
        self.extensions = 0
        self.productive = []
        self.phase_start = 0
        self.seen_progress, self.seen_information = set(), set()
        self.repetitions = Counter()
        self.stagnant_rounds = 0
        self.round_information = False
        self.pending_chains = {}
        self.attempted_chains = {}
        self.reminded_chains = set()
        self.checkpoints = []
        self.stop_reason = None
        self.last_scientific_state = None

    def observe(self, name, arguments, output, status, call_id, *, record_ids=(), computational=False):
        key = request_key(name, arguments)
        successful = status in {"completed", "partial"}
        # A comparison implicitly reads the current candidate set. Count only
        # eligible, distinct revisions, never the ID of the comparison itself.
        if name == "compare_designs" and successful:
            candidates = {row["chain_id"] for row in output.get("rows", ())
                          if row.get("eligible") and type(row.get("chain_id")) is int}
            key = _digest([key, sorted(candidates)])
        self.repetitions[key] += 1
        # A request signature counts once. Adding a new purpose or receiving a new
        # record ID from the same immutable request cannot mint continuation credit.
        non_progress = name in NON_PROGRESS or name.startswith(("read_", "list_", "inspect_"))
        payload = any(k not in {"status","message","summary","warnings","scope","assumptions","workbench_view"} for k in output)
        if successful and not non_progress and (record_ids or (computational and payload)):
            if key not in self.seen_progress:
                self.productive.append({"tool_call_id":call_id,"tool":name,"record_ids":list(record_ids),"status":status})
                self.seen_progress.add(key)
            self.last_scientific_state = status
        elif not non_progress and status in {"needs_input", "failed"}:
            self.last_scientific_state = status
        information = {k:v for k,v in output.items() if k not in {"workbench_view","elapsed_ms","latency_ms"}}
        if name == "inspect_tool":
            information = {"name":output.get("name")}  # One declaration, independent of schema verbosity.
        elif name == "search_capabilities":
            information = {"names":sorted(item.get("name","") for item in output.get("items",[]) if isinstance(item,dict))}
        info_key = _digest([name, information])
        if successful and info_key not in self.seen_information:
            self.round_information = True
            self.seen_information.add(info_key)
        if name in {"save_system_chain","update_system_chain_layout"} and successful and output.get("id") in record_ids:
            chain_id = output["id"]
            last_run = output.get("last_run") or {}
            # Saving is idempotent. Reading back the same graph must not turn an
            # already executed graph into a new pending job (nor mint a rerun).
            if chain_id not in self.attempted_chains and not last_run:
                self.pending_chains[chain_id] = call_id
        if name == "run_system_chain":
            chain_id = arguments.get("chain_id")
            if chain_id is not None:
                self.pending_chains.pop(chain_id, None)
                self.attempted_chains[chain_id] = call_id
        if name == "resume_design" and successful and output.get("chain_id"):
            self.attempted_chains[output["chain_id"]] = call_id
        if self.repetitions[key] >= 3:
            self.stop_reason = "repeated_request"

    def end_round(self):
        self.stagnant_rounds = 0 if self.round_information else self.stagnant_rounds + 1
        self.round_information = False
        if self.stagnant_rounds >= self.max_stagnant_rounds:
            self.stop_reason = self.stop_reason or "no_new_evidence"

    def checkpoint(self, round_index, call_count, trigger="window_boundary"):
        """Return None within a window, otherwise an auditable continue/handoff decision."""
        if trigger == "window_boundary" and not self.stop_reason and round_index < self.round_end-1 and call_count < self.call_end:
            return None
        progress = self.productive[self.phase_start:]
        ready = sorted(self.pending_chains)
        if trigger == "unfinished_ready_chain" and not self.stop_reason and set(ready)-self.reminded_chains and round_index < self.round_end-1 and call_count < self.call_end:
            self.reminded_chains.update(ready)
            event={"decision":"continue","reason":"ready_saved_chain","trigger":trigger,
                   "completed_rounds":round_index,"tool_calls":call_count,"new_evidence":progress,
                   "ready_chain_ids":ready,"extension":self.extensions,
                   "round_limit":self.round_end,"tool_call_limit":self.call_end}
            self.checkpoints.append(event)
            return event
        ready_progress = any(row["tool_call_id"] in self.pending_chains.values() for row in progress)
        already_reminded = trigger == "unfinished_ready_chain" and bool(ready) and not set(ready)-self.reminded_chains
        eligible = not already_reminded and (ready_progress or (len(progress) >= 2 and self.last_scientific_state in {"completed", "partial"}))
        permitted = not self.stop_reason and eligible and self.extensions < self.max_extensions
        reason = ("ready_saved_chain" if ready_progress else "new_persisted_results") if permitted else (
            self.stop_reason or ("pending_chain_not_executed" if already_reminded else "continuation_cap" if self.extensions >= self.max_extensions else "insufficient_new_results"))
        event = {"decision":"continue" if permitted else "handoff","reason":reason,"trigger":trigger,
                 "completed_rounds":round_index,"tool_calls":call_count,"new_evidence":progress,
                 "ready_chain_ids":ready,"extension":self.extensions + int(permitted)}
        if permitted:
            if trigger == "unfinished_ready_chain":
                self.reminded_chains.update(ready)
            self.extensions += 1
            self.round_end += self.rounds
            self.call_end += self.calls
            self.phase_start = len(self.productive)
        event.update(round_limit=self.round_end,tool_call_limit=self.call_end)
        self.checkpoints.append(event)
        return event

    def receipt(self):
        # Detach mutable lists from the live controller. SQLAlchemy must compare
        # a new JSON value with the previously committed snapshot on every save.
        return deepcopy({"version":1,"policy":"bounded_evidence_continuation","rounds_per_window":self.rounds,
                "calls_per_window":self.calls,"maximum_extensions":self.max_extensions,
                "checkpoints":self.checkpoints,"productive_calls":self.productive,
                "pending_chain_ids":sorted(self.pending_chains),"stop_reason":self.stop_reason})


def context_result(name, output, call_id, compact):
    """Keep declarations in callable schemas rather than duplicating their full JSON in messages."""
    if name == "run_system_chain" and output.get("id") and output.get("nodes"):
        from .design_metrics import chain_snapshot
        return {**chain_snapshot(output), "full_record": {"tool_call_id": call_id},
                **({"design_proofs": output["design_proofs"]} if output.get("design_proofs") else {})}
    if name == "save_system_chain" and output.get("graph") and len(json.dumps(output["graph"])) > 16000:
        return {"status": "completed", "id": output["id"], "parent_id": output.get("parent_id"),
                "nodes": [node["uid"] for node in output["graph"]["nodes"]],
                "full_record": {"tool_call_id": call_id}, "next": "run_system_chain using id as chain_id"}
    if name == "read_tool_result" and isinstance(output.get("output"), dict):
        payload = output["output"]
        if output.get("name") == "inspect_tool" and payload.get("parameters") and payload.get("name"):
            # A whole-record read must not duplicate every schema on every later turn.
            # Reading a specific field (including parameters itself) remains lossless.
            output = {**output, "output": {k:v for k,v in payload.items() if k != "parameters"},
                      "schema_path": ["parameters"], "note": "For exact schema use path=['parameters'] on the original call."}
    value = compact(output, tool_call_id=call_id)
    if name == "inspect_tool" and isinstance(value, dict) and output.get("name") and "parameters" in output:
        value.pop("parameters", None)
        value["parameter_contract"] = "The complete parameter schema is in this tool's callable definition on the next turn. Full original help remains in read_tool_result."
    return value


def bound_design_history(messages):
    """Keep the latest result intact. Retain tool pairing and re-read handles for old large results."""
    remaining = 56000
    for message in reversed(messages):
        if message.get("role") != "tool":
            continue
        content = message.get("content", "")
        size = len(content)
        if size <= 3000 or remaining == 56000 or remaining >= size:
            remaining -= size
            continue
        body = json.loads(content)
        result = body.get("result")
        if not isinstance(result, dict) or not body.get("tool_call_id"):
            continue
        summary = {k:result[k] for k in ("status", "id", "name", "chain_id", "parent_id", "source_tool_call_id",
                     "summary", "message", "error", "verdict", "best_call_id", "baseline_call_id") if k in result}
        if result.get("metrics") and result.get("chain_id"):
            summary["metrics"] = {k:v["value"] for k,v in result["metrics"].items()
                                  if isinstance(v,dict) and "value" in v}
            summary["spatial"] = {k:result["spatial"][k] for k in ("status", "grid_passed", "issues")
                                  if k in (result.get("spatial") or {})}
        summary.update(archived=True, read_full={"tool_call_id":body["tool_call_id"]})
        message["content"] = json.dumps({**body, "result":summary}, ensure_ascii=False)


def compact_old_discovery(messages, keep=2):
    """Preserve native call pairing and durable IDs; shorten only older discovery replies."""
    entries = []
    for message in messages:
        if message.get("role") != "tool":
            continue
        try:
            body = json.loads(message["content"])
        except (ValueError, TypeError, KeyError):
            continue
        if body.get("discovery_tool") in DISCOVERY and isinstance(body.get("result"),dict) and body["result"].get("status","completed") in {"completed","partial"}:
            entries.append((message,body))
    for message,body in entries[:-keep]:
        result = body["result"]
        names = result.get("names") or ([result["name"]] if result.get("name") else [item["name"] for item in result.get("items",[]) if isinstance(item,dict) and "name" in item])
        message["content"] = json.dumps({"tool_call_id":body["tool_call_id"],"discovery_tool":body["discovery_tool"],
            "result":{"status":result.get("status","completed"),"names":names,"archived_declaration":True,
                      "read_full":{"tool_call_id":body["tool_call_id"]},
                      "note":"Original scope and declarations remain in the saved record; inspect a method before using unfamiliar fields."}},ensure_ascii=False)
