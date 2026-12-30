"""Small, reproducible views of a saved system run for the design loop.

The receipt remains authoritative. Only published scalar ports and verified
receiver measurements are comparable, never guessed values from prose,
waveform samples, solver inputs or nominal layout settings.
"""
import math

from ..workbench.project_outputs import VACUUM_NM


_MAX_METRICS = 48
_PUBLISHED = {"completed", "partial", "ok", "converged"}


def _number(value):
    return type(value) in (float, int) and math.isfinite(value)


def _metric(uid, name, value, unit, quantity, path, wavelength, channel, **details):
    key = f"{uid}/{name}"
    item = dict(node_uid=uid, path=path, value=value, unit=unit, quantity=quantity, **details)
    if _number(wavelength) and wavelength > 0:
        key += f"@{wavelength:.12g}nm"
        item["wavelength_nm"] = wavelength
    if channel:
        key += f"#{channel}"
        item["channel_uid"] = channel
    return key, item


def _receivers(spatial):
    if (spatial.get("status") != "completed"
            or (spatial.get("grid_convergence") or {}).get("passed") is not True):
        return {}
    return {row["uid"]: row for row in spatial.get("receivers", [])}


def _metrics(output):
    spatial = output.get("spatial") or {}
    receivers = _receivers(spatial)
    # Keep snapshot readings separate from temporal power and integrated energy.
    # A geometric unit source can supply a width but no absolute optical power.
    for uid, row in receivers.items():
        field = row.get("field") or {}
        radii = field.get("radii_mm") or {}
        context = dict(wavelength=row["wavelength_nm"], channel=row["channel_uid"],
                       time_ns=row.get("time_ns"), source="spatial.receivers")
        for axis in ("tangential", "sagittal"):
            if _number(radii.get(axis)):
                yield 0, _metric(uid, f"radius_{axis[0]}_mm", radii[axis], "mm",
                                 "optics.second-moment-radius", f"field.radii_mm.{axis}", **context)
        if _number(field.get("power_w")) and not spatial.get("unit_power_sources"):
            yield 2, _metric(uid, "snapshot_power_w", field["power_w"], "W",
                             "optics.snapshot-power", "field.power_w", **context)

    for node in output.get("nodes", []):
        if node.get("status") not in _PUBLISHED:
            continue
        uid = node["uid"]
        receiver = receivers.get(uid)
        for path, entry in node.get("outputs", {}).items():
            port, value = entry.get("port") or {}, entry.get("value")
            if (port.get("shape") != "scalar" or not _number(value)
                    or not port.get("unit") or not port.get("quantity")):
                continue
            conditions = port.get("condition_values") or {}
            wavelength = conditions.get(VACUUM_NM)
            # Match the actual readout, not its section or a neighbouring color.
            channel = None
            if receiver and _number(wavelength) and math.isclose(wavelength, receiver["wavelength_nm"],
                                                                rel_tol=1e-9, abs_tol=1e-8):
                channel = receiver["channel_uid"]
            details = {key: port[key] for key in ("power_basis", "scale") if key in port}
            if port.get("comparison_conditions"):
                details["conditions"] = {key: conditions.get(key) for key in port["comparison_conditions"]}
            priority = 0 if channel else 1 if port["unit"] in {"J", "W"} else 3
            yield priority, _metric(uid, path, value, port["unit"], port["quantity"], path,
                                    wavelength, channel, **details)


def _index(output):
    # The same deterministic subset is both shown to the agent and eligible
    # for selection. Large scans cannot crowd detector results out of the view.
    ranked = sorted(_metrics(output), key=lambda item: item[0])
    return dict(pair for _, pair in ranked[:_MAX_METRICS]), max(0, len(ranked) - _MAX_METRICS)


def chain_metrics(output):
    return _index(output)[0]


def _short_record(record, fields):
    small = {}
    for key in fields:
        value = record.get(key)
        if isinstance(value, list):
            small[key] = value[:5]
            if len(value) > 5:
                small[key + "_omitted"] = len(value) - 5
        elif isinstance(value, str):
            small[key] = value[:600]
        elif value is not None:
            small[key] = value
    return small


def chain_snapshot(output):
    view = {key: output[key] for key in ("id", "chain_id", "title", "status", "incomplete_endpoints",
                                          "warnings", "error", "recovery") if key in output}
    view["nodes"] = [_short_record(node, ("uid", "status", "study_run_id", "revision_id", "model_status",
                                          "message", "issues", "blocked_by", "warnings", "summary"))
                     for node in output.get("nodes", [])]
    view["metrics"], omitted = _index(output)
    if omitted:
        view["metrics_omitted"] = omitted
    if spatial := output.get("spatial"):
        summary = _short_record(spatial, ("status", "mode", "field_record_id", "issues", "assumptions",
                                          "unit_power_sources", "cells", "spacing_mm", "window_mm", "grid_attempts"))
        convergence = spatial.get("grid_convergence") or {}
        summary["grid_passed"] = convergence.get("passed")
        summary["max_relative_change"] = convergence.get("max_relative_change")
        summary["receivers"] = [_short_record(row, ("uid", "node_uid", "channel_uid", "wavelength_nm", "time_ns",
                                                     "power_comparison"))
                                for row in _receivers(spatial).values()][:16]
        view["spatial"] = summary
    return view


def run_summary(view):
    nodes = view.get("nodes") or []
    done = sum(n.get("status") == "completed" for n in nodes)
    note = f"整机 #{view['chain_id']} · 节点 {done}/{len(nodes)} 完成"
    spatial = view.get("spatial", {})
    blocked = next((n for n in nodes if n.get("status") != "completed"), None)
    if blocked:
        note += f" · {blocked['uid']} {blocked.get('message') or blocked.get('status')}"
    if spatial.get("issues"):
        issue = spatial["issues"][0]
        reason = issue.get("message") if isinstance(issue, dict) else str(issue)
        note += " · 横向光斑未验证，" + (reason or "请检查空间传播记录")
    elif spatial.get("status") == "completed" and spatial.get("grid_passed") and spatial.get("receivers"):
        detector_ids = {n["uid"] for n in nodes if n.get("study_run_id")}
        has_readout = any(row.get("uid") in detector_ids for row in spatial["receivers"])
        note += " · 接收面已通过双网格复核" if has_readout else " · 输出截面已通过双网格复核，未绑定接收器"
        gaps = [abs(c["relative_difference"]) for item in spatial["receivers"]
                if (c := item.get("power_comparison")) and c["relative_difference"] is not None]
        if gaps:
            note += f" · 同刻场与波形功率最大偏差 {max(gaps):.2%}"
    elif view.get("status") != "completed" and not blocked:
        note += " · 仍有输出未通过验证"
    return note[:500]
