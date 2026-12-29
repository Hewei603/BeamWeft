"""Compact review evidence read from the frozen studies of a chain run."""
import json
import math

import numpy as np

from ..models import GeneratedContent


def _number(value):
    return type(value) in (float, int) and math.isfinite(value)


def _select(record, keys=None):
    if not isinstance(record, dict):
        return {}
    selected = {}
    for key in (record if keys is None else keys.split()):
        value = record.get(key)
        if isinstance(value, str):
            selected[key] = value[:160]
        elif isinstance(value, bool) or _number(value):
            selected[key] = value
        if len(selected) == 48:
            break
    return selected


def _integrate(wave):
    """Use physical time, including interpolated endpoints on nonuniform grids."""
    try:
        t = np.asarray(wave.get("time_ns"), dtype=float)
        if t.ndim != 1 or t.size < 2 or not np.isfinite(t).all() or not (np.diff(t) > 0).all():
            return {"status": "invalid_time_grid"}
        start = t[-1] - .05 * (t[-1] - t[0])
        first = np.searchsorted(t, start, side="right")
        tail_t = np.r_[start, t[first:]]
        channels = wave.get("channels") or [wave]
        rows = []
        for channel in channels:
            p = np.asarray(channel.get("power_w"), dtype=float)
            if p.shape != t.shape or not np.isfinite(p).all() or np.any(p < 0):
                return {"status": "invalid_power_samples"}
            energy = float(np.trapezoid(p, t) * 1e-9)
            tail = np.trapezoid(np.r_[np.interp(start, t, p), p[first:]], tail_t) * 1e-9
            if not math.isfinite(energy) or not math.isfinite(tail):
                return {"status": "invalid_integral"}
            rows.append({**_select(channel, "uid channel_uid wavelength_nm"),
                         "window_energy_j": energy, "peak_sample_w": float(p.max()),
                         "peak_sample_ns": float(t[p.argmax()]), "end_sample_w": float(p[-1]),
                         "last_5pct_time_energy_fraction": float(tail / energy) if energy else None})
    except (TypeError, ValueError, AttributeError, OverflowError):
        return {"status": "invalid_waveform"}
    return {"window_ns": [float(t[0]), float(t[-1])], "samples": len(t),
            "sum_window_energy_j": math.fsum(c["window_energy_j"] for c in rows),
            "channels": rows[:10], **({"channels_omitted": len(rows)-10} if len(rows) > 10 else {})}


def _window(record):
    for key in ("power_waveform", "waveform"):
        if isinstance(record.get(key), dict):
            return _integrate(record[key])
    if "time_ns" in record and "power_w" in record:
        return _integrate(record)
    return None


def _facts(report):
    facts = _select(report, """
        status message publishable converged attempted converged_points iterations residual
        operating_state channel_uid wavelength_nm transfer retained_fraction pump_w output_w
        absorbed_w heat_w mode_radius_mm output_m2 m2_phase_screen thermal_focal_mm stability_half_trace peak_power_w
        pump_nm pump_power_w absorption_fraction pump_radius_mm signal_nm repetition_rate_hz
        average_power_w cycle_average_w window_mean_power_w pulse_fwhm_ns fwhm_ns periods rate_status
        energy_j pulse_energy_mj pulse_energy_j cycle_output_energy_j input_energy_j
        output_energy_j input_channel_energy_j removed_from_path_energy_j absorbed_energy_j
        total_heat_j phonon_heat_j energy_residual_j energy_residual_w net_generated_energy_j
        net_conversion_efficiency stage process input_j added_seed_j
    """)
    if isinstance(report.get("ports"), list):
        facts["ports"] = [p[:80] for p in report["ports"][:16] if isinstance(p, str)]
    for key in ("warnings", "rate_warnings"):
        warnings = report.get(key)
        if isinstance(warnings, list) and warnings:
            facts[key] = [str(w)[:160] for w in warnings[:3]]
            if len(warnings) > 3:
                facts[key + "_omitted"] = len(warnings)-3
    for key in ("half_trace_by_axis", "crystal_energy_balance", "energy_balance", "convergence",
                "rate_numerical_convergence", "numerical_convergence", "temporal_quadrature"):
        source = report.get(key)
        fields = "residual_j residual_w relative_residual omitted_tail_j waveform_relative_error" if key == "energy_balance" else None
        if values := _select(source, fields):
            facts[key] = values
            if relative := _select(source.get("relative_changes")):
                values["relative_changes"] = relative
    axes = facts.get("half_trace_by_axis", {})
    if all(_number(axes.get(axis)) for axis in ("tangential", "sagittal")):
        facts["both_axes_stable"] = all(abs(axes[a]) < 1 for a in ("tangential", "sagittal"))
    for log in ("iteration_log", "rate_convergence_log", "rate_log", "convergence_log"):
        items = report.get(log)
        if isinstance(items, list) and items:
            fields = "rate_periods rate_method final_rate_precision" if log == "iteration_log" else None
            facts[log + "_last"] = _select(items[-1], fields)
    if wave := _window(report):
        facts["output_window"] = wave
        reference = report.get("output_energy_j", report.get("energy_j"))
        if _number(reference) and "sum_window_energy_j" in wave:
            wave["integral_minus_report_j"] = wave["sum_window_energy_j"] - reference
        elif "sum_window_energy_j" in wave:
            for key, scale in (("cycle_output_energy_j", 1.), ("pulse_energy_j", 1.), ("pulse_energy_mj", .001)):
                if _number(report.get(key)):
                    wave["integral_minus_" + key.removesuffix("_mj").removesuffix("_j") + "_j"] = (
                        wave["sum_window_energy_j"] - report[key] * scale)
                    break
    elif any(k.endswith(("_energy_j", "_energy_mj")) or k == "energy_j" for k in facts):
        facts["output_window"] = {"status": "waveform_unavailable"}
    return facts


def _evidence(report, inputs, used_rows):
    facts = _facts(report)
    if wave := _window(inputs):
        facts["input_window"] = wave
    fields = "full_period_ns window_ns operation relative_tolerance periodic_tolerance"
    declared = {**_select(inputs, fields), **_select(inputs.get("conditions"), fields)}
    if declared.get("operation") == "active_q":
        declared.update(_select(inputs.get("conditions") or inputs, "repetition_rate_hz"))
    if declared:
        facts["declared_input"] = declared
    for key in ("rows", "stages"):
        records = report.get(key)
        if isinstance(records, list) and records:
            indices = list(range(len(records)))
            if key == "rows":
                indices.sort(key=lambda i: i not in used_rows)
            facts[key] = [{"index": i, **_facts(records[i])} for i in indices[:4] if isinstance(records[i], dict)]
            if len(indices) > 4:
                facts[key + "_omitted"] = len(indices)-4
    if isinstance(report.get("channels"), list) and not facts.get("output_window", {}).get("channels"):
        facts["reported_channels"] = [_select(c, "uid wavelength_nm energy_j peak_power_w")
                                      for c in report["channels"][:10]]
    return facts


def _size(record):
    return len(json.dumps(record, ensure_ascii=False))


def _compact(study, protect_output):
    """Keep values needed to audit each channel and convergence before dropping a study."""
    initial = _size(study)
    for row in [study, *study.get("rows", []), *study.get("stages", [])]:
        for key in ("iteration_log_last", "rate_convergence_log_last", "rate_numerical_convergence"):
            record = row.get(key, {})
            for field in ("method", "nfev_final_period", "start_inversion_over_threshold", "end_inversion_over_threshold"):
                record.pop(field, None)
        for key in ("input_window", "output_window"):
            if key == "output_window" and protect_output:
                continue
            window = row.get(key, {})
            if "channels" in window:
                fields = "uid channel_uid wavelength_nm window_energy_j"
                if key == "output_window":
                    fields += " peak_sample_w end_sample_w last_5pct_time_energy_fraction"
                window["channels"] = [_select(channel, fields) for channel in window["channels"]]
        if "temporal_quadrature" in row:
            row["temporal_quadrature"].pop("scope", None)
    if _size(study) < initial:
        study["abridged"] = True


def _deduplicate_window(study, link, upstream):
    """Reference a connected report only if its recorded window summary agrees."""
    incoming = study.get("input_window", {})
    if not incoming.get("channels") or incoming.get("channels_omitted"):
        return
    port = str(link.get("port", ""))
    parts = port.split(".")
    if len(parts) == 3 and parts[0] == "rows" and parts[1].isdigit():
        upstream = next((r for r in upstream.get("rows", []) if r["index"] == int(parts[1])), {})
    elif len(parts) != 1:
        return
    outgoing = upstream.get("output_window", {})
    if parts[-1] in ("waveform", "power_waveform") and all(outgoing.get(k) == v for k, v in incoming.items()):
        del study["input_window"]
        study["input_window_source"] = {"study_run_id": link["run_id"], "port": port}
        study["abridged"] = True


_LIMIT = 9900


def _reserve(study, priority, published):
    """Reserve observed values before assigning space to bulky diagnostics."""
    core = _select(study, """uid study_run_id method status converged publishable channel_uid wavelength_nm
                            energy_j output_energy_j peak_power_w energy_residual_j""")
    for key in sorted(published):
        if _number(study.get(key)):
            core[key] = study[key]
    if "input_window_source" in study:
        core["input_window_source"] = study["input_window_source"]
    for table in ("rows", "stages"):
        observed = []
        for row in study.get(table, []):
            prefix = f"{table}.{row['index']}."
            values = {k: v for k, v in row.items() if prefix + k in published and _number(v)}
            if values:
                observed.append({**_select(row, "index status publishable converged"), **values})
        if observed:
            core[table] = observed
    if priority <= 1:
        for key in ("output_window", "declared_input", "temporal_quadrature"):
            if key in study:
                core[key] = study[key]
    if core != study:
        core["abridged"] = True
    return core if _size(core) < _size(study) else study


def _distribute(result, ranks, published):
    """Keep terminal and published evidence first, then share remaining space by detail size."""
    studies = result["studies"]
    available = _LIMIT
    retained = {}
    for i in sorted(range(len(studies)), key=lambda idx: ranks[idx]):
        study = studies[i]
        core = _reserve(study, ranks[i], published.get(study["uid"], ()))
        if _size(core) > available:
            core = {**_select(study, "uid study_run_id method status"), "details_omitted": True}
        cost = _size(core) + 2
        if cost <= available:
            retained[i] = core
            available -= cost
        else:
            result["omitted"] += 1
    missing = []
    for item in result["missing"]:
        cost = _size(item) + 2
        if cost <= available:
            missing.append(item)
            available -= cost
        else:
            result["omitted"] += 1
    result["missing"] = missing

    extras = {i: _size(studies[i]) - _size(core) for i, core in retained.items()
              if not core.get("details_omitted") and core is not studies[i]}
    total = sum(extras.values())
    for i, extra in extras.items():
        core, study = retained[i], studies[i]
        budget = _size(core) + available * extra // total
        total -= extra
        if _size(study) <= budget:
            retained[i] = study
            available -= extra
            continue
        # Skip oversized details instead of sacrificing every subsequent observation.
        original = _size(core)
        for key in dict.fromkeys(("warnings", "temporal_quadrature", "output_window", "rows", "stages", *study)):
            if key not in study or core.get(key) == study[key]:
                continue
            if _size({**core, key: study[key]}) <= budget:
                core[key] = study[key]
        available -= _size(core) - original
    result["studies"] = [retained[i] for i in sorted(retained)]
    return result


def design_proofs(db, case_id, run: dict) -> dict:
    """Read only the case-scoped scientific study records used by read_study_run."""
    result = {"studies": [], "missing": [], "omitted": 0}
    nodes = run.get("nodes", [])
    used = {}
    consumed = set()
    receivers = {r["uid"] for r in (run.get("spatial") or {}).get("receivers", [])}
    published = {}
    links = {}
    for node in nodes:
        uid = node.get("uid")
        published[uid] = {path for path, out in (node.get("outputs") or {}).items()
                          if (out.get("port") or {}).get("shape") == "scalar" and _number(out.get("value"))}
        connections = node.get("connections") or {}
        links[uid] = connections.get("waveform") or connections.get("power_waveform") or {}
        for link in connections.values():
            consumed.add(link.get("run_id"))
            port = str(link.get("port", "")).split(".")
            if len(port) >= 3 and port[0] == "rows" and port[1].isdigit():
                used.setdefault(link.get("run_id"), set()).add(int(port[1]))
    content = GeneratedContent.content
    for node in nodes:
        rid = node.get("study_run_id")
        if type(rid) is not int:
            continue
        entry = {"uid": node.get("uid"), "study_run_id": rid}
        record = db.query(content["definition"]["name"].as_string(), content["inputs"], content["output"]
                          ).filter_by(case_id=case_id, id=rid, content_type="scientific_study").one_or_none()
        bucket = "missing"
        if record and isinstance(record[2], dict):
            method, inputs, report = record
            bucket = "studies"
            entry["method"] = method
            entry.update(_evidence(report, inputs or {}, used.get(rid, set())))
        result[bucket].append(entry)

    if _size(result) <= _LIMIT:
        return result
    studies = result["studies"]
    by_id = {study["study_run_id"]: study for study in studies}
    ranks = []
    for study in studies:
        uid = study["uid"]
        link = links[uid]
        _deduplicate_window(study, link, by_id.get(link.get("run_id"), {}))
        if uid in receivers or ("output_window" in study and (published[uid] or study.get("channel_uid"))):
            ranks.append(0)
        elif study["study_run_id"] not in consumed:
            ranks.append(1)
        else:
            ranks.append(2 if published[uid] else 3)
    excess = _size(result) - _LIMIT
    if excess <= 0:
        return result
    for i in sorted(range(len(studies)), key=lambda i: (ranks[i], _size(studies[i])), reverse=True):
        study = studies[i]
        size = _size(study)
        _compact(study, protect_output=ranks[i] <= 1)
        excess -= size - _size(study)
        if excess <= 0:
            return result
    for study in sorted(studies, key=_size, reverse=True):
        while len(study.get("rows", [])) > 1:
            row = study["rows"][-1]
            if any(path.startswith(f"rows.{row['index']}.") for path in published[study["uid"]]):
                break
            size = _size(study)
            study["rows"].pop()
            study["rows_omitted"] = study.get("rows_omitted", 0) + 1
            excess -= size - _size(study)
            if excess <= 0:
                return result
    return _distribute(result, ranks, published)
