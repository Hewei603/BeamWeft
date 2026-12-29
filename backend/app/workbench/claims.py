"""Check explicit scalar claims against individual observations from cited tool results."""
import math
import re
from typing import NamedTuple

_PREFIX = {"": 1., "k": 1e3, "M": 1e6, "G": 1e9, "m": 1e-3, "u": 1e-6, "µ": 1e-6, "μ": 1e-6,
           "n": 1e-9, "p": 1e-12, "f": 1e-15}
_SCALE = {p + unit: s for p, s in _PREFIX.items() for unit in ("W", "J")}
_SCALE.update({"瓦": 1., "焦耳": 1., "mm": 1., "um": .001, "µm": .001, "μm": .001, "nm": 1e-6})
_QUANTITY = re.compile(r"([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*"
                       r"([µμumnpfkMG]?[WJ]|瓦|焦耳|mm|[µμu]m|nm)(?![a-zA-Z/²³])")
_PORT = re.compile(r"(?:\bport\b|端口)\s*#?\s*([\w-]+(?:\.[\w-]+)*)", re.ASCII | re.I)
_CHANNEL = re.compile(r"(?:\bchannel\b|通道)\s*#?\s*([\w-]+(?:\.[\w-]+)*)", re.ASCII | re.I)
_LOCATION = re.compile(r"(?:\b(?:detector|sensor|receiver)\b|探测器|接收器)\s*#?\s*([\wΩ-]+)", re.ASCII | re.I)
_AFTER = re.compile(r"\s*(?:at|on|from|through|to|在|来自|经|由)\s*", re.I)
_WAIST = re.compile(r"\bwaist\b[^,，]{0,32}\b(?:radius|diameter)\b|束腰[^,，]{0,18}(?:半径|直径)", re.I)
_SPOT = re.compile(r"(?:光斑|光束|D4σ|\b(?:spot|beam)\b)\s*(?:半径|直径|radius|diameter)", re.I)
_DIAMETER = re.compile(r"直径|diameter", re.I)
_SIZE = re.compile(r"半径|直径|\b(?:radius|diameter)\b", re.I)
# Consume only a complete trailing noun phrase. "1 mm, waist radius is 2 mm"
# must still check the second value, even when the first one is supported.
_TRAILING_WAIST = re.compile(
    r"\s*(?:(?:入射|输入|出射|输出)?(?:高斯)?束腰半径|"
    r"(?:(?:input|incident|output)\s+)?(?:Gaussian\s+)?waist\s+radius)(?=\s*(?:[,，、]|\.$|$))", re.I)
_POWER = re.compile(r"\bpower\b|功率|\bP_out\b", re.I)
_ENERGY = re.compile(r"\benergy\b|能量|光能", re.I)
_PEAK = re.compile(r"\bpeak\b|峰值|峰功率", re.I)
_MEAN = re.compile(r"\b(?:avg|average|mean)\b|平均|均值", re.I)
_INPUT = re.compile(r"\bpump\b|\binput\b|泵浦|输入", re.I)
_OUTPUT = re.compile(r"\boutput\b|输出|\bP_out\b", re.I)
_MEASURED = re.compile(r"\bmeasured\b|实测|测得", re.I)
_HEAT = re.compile(r"\bheat(?:ing)?\b|热负荷|沉积热|发热功率|热功率", re.I)
_ABSORBED = re.compile(r"\babsorbed\b|吸收(?:功率|泵浦)?", re.I)
_SNAPSHOT = re.compile(r"\bsnapshot\b|空间场|横向场|快照|复场积分", re.I)
_FIELDS = {"output_w": "W", "output_power_w": "W", "cw_output_w": "W", "average_power_w": "average",
           "peak_output_w": "peak", "harmonic_output_w": "W", "outgoing_w": "W", "detected_w": "W",
           "peak_power_w": "peak", "window_mean_power_w": "window", "energy_j": "J",
           "pulse_energy_j": "J", "output_energy_j": "J"}


class Context(NamedTuple):
    port: str = ""
    channel: str = ""
    location: str = ""
    wavelength_nm: float | None = None


def _study_quantities(receipt):
    """Scope every additional scalar to a successful study in the cited chain."""
    links = {(n.get("uid"), n.get("study_run_id")) for n in receipt["nodes"]
             if n.get("status") == "completed" and n.get("study_run_id")}
    for study in (receipt.get("design_proofs") or {}).get("studies", []):
        if (study.get("uid"), study.get("study_run_id")) not in links or study.get("status") != "completed":
            continue
        for row in [study, *study.get("rows", [])]:
            if row is not study and (row.get("publishable") is not True or row.get("converged") is not True):
                continue
            for name, kind, scale in (("absorbed_w", "absorbed", 1), ("heat_w", "heat", 1),
                                      ("pulse_energy_mj", "J", 1e-3), ("pulse_energy_j", "J", 1)):
                if type(row.get(name)) in (float, int):
                    wave = row.get("wavelength_nm", study.get("wavelength_nm")) if kind == "J" else None
                    yield kind, Context(name, "", study["uid"], wave), row[name] * scale
            for channel in row.get("output_window", {}).get("channels", []):
                if type(channel.get("window_energy_j")) in (float, int):
                    yield "J", Context("window_energy_j", channel.get("uid") or study.get("channel_uid") or "",
                                       study["uid"], channel.get("wavelength_nm", study.get("wavelength_nm"))), channel["window_energy_j"]


def _reported_quantities(output, parent="", context=Context()):
    """Keep the channel, plane, wavelength and kind on the very same scalar."""
    if isinstance(output, list):
        for value in output:
            if isinstance(value, dict):
                yield from _reported_quantities(value, parent, context)
    if not isinstance(output, dict):
        return
    if not parent and "chain_id" in output and output.get("nodes"):
        from .design_metrics import chain_metrics
        metrics = output["metrics"] if output.get("reused_from") else chain_metrics(output)
        for metric in metrics.values():
            path = metric["path"]
            if metric["unit"] == "mm" and metric["quantity"] == "optics.second-moment-radius":
                kind = "spot_radius"
            elif metric["unit"] == "J":
                kind = "J"
            elif metric["unit"] == "W" and "snapshot" in metric["quantity"].lower():
                kind = "snapshot"
            elif metric["unit"] == "W":
                kind = ("peak" if "peak" in path else "window" if "window" in path else
                        "average" if "average" in path else "W")
            else:
                continue
            yield kind, Context(path, metric.get("channel_uid") or "", metric["node_uid"],
                                metric.get("wavelength_nm")), metric["value"]
        yield from _study_quantities(output)
        return
    plane = output.get("location")
    wavelength = output.get("wavelength_nm", context.wavelength_nm)
    context = Context(str(output.get("port", context.port)), str(output.get("channel_uid", context.channel)),
                      str(plane.get("label", "")) if isinstance(plane, dict) else context.location,
                      wavelength if type(wavelength) in (int, float) else None)
    for key, value in output.items():
        if key in {"inputs", "study_record", "system", "workbench_view", "original_input", "config", "samples", "design_proofs"}:
            continue
        if type(value) in (int, float):
            if key in _FIELDS:
                yield _FIELDS[key], context if any(context[1:]) else context.port, value
            if key == "radius_mm" and parent == "output" and type(output.get("q_imag_mm")) in (int, float) and output["q_imag_mm"] > 0:
                yield "spot_radius", context, value
            if key == "waist_radius_mm" or (key == "radius_mm" and (
                    parent in {"waists", "downstream_waist_in_air"} or output.get("q_real_mm") == 0)):
                yield "mm", context, value
        elif isinstance(value, (dict, list)):
            yield from _reported_quantities(value, key, context)


def _matches_quantity(text, unit, value):
    # Allow rounding to the reported last decimal place, never sign loss or exponent underflow.
    number = float(text) * _SCALE[unit]
    mantissa, _, exponent = text.lower().partition("e")
    if not math.isfinite(number) or not math.isfinite(value):
        return False
    if not number:
        return value == 0 and not re.search("[1-9]", mantissa)
    if (number < 0) != (value < 0):
        return False
    places = int(exponent or 0) - len(mantissa.partition(".")[2]) if len(exponent) < 6 else -324
    half_step = .5 * _SCALE[unit] * 10.0**min(places, 308)
    return math.isclose(value, number, rel_tol=1e-14, abs_tol=half_step)


def _qualifier(pattern, label, tail):
    after = _AFTER.match(tail)
    match = pattern.match(tail, after.end()) if after else None
    if not match:
        before = list(pattern.finditer(label))
        match = before[-1] if before else None
    return match.group(1) if match else None


def _supported(match, label, tail, values, wavelength, calculated):
    text, unit = match.groups()
    if unit.endswith(("W", "J", "瓦", "焦耳")):
        if not (_OUTPUT.search(label) or _ABSORBED.search(label) or _HEAT.search(label)) and (
                _INPUT.search(label) or _INPUT.match(tail.lstrip())):
            return True  # input specification, not a calculated output
        energy = unit.endswith(("J", "焦耳"))
        if not calculated and not (_POWER.search(label) or _ENERGY.search(label)):
            return True
        if _MEASURED.search(label) or (_POWER.search(label) if energy else _ENERGY.search(label)):
            return False
        if energy:
            kinds = {"J"}
        elif _PEAK.search(label):
            kinds = {"peak"}
        elif _MEAN.search(label):
            kinds = {"window"} if re.search(r"\bwindow\b|窗口", label, re.I) else {"average"}
        elif _HEAT.search(label):
            kinds = {"heat"}
        elif _ABSORBED.search(label):
            kinds = {"absorbed"}
        elif _SNAPSHOT.search(label):
            kinds = {"snapshot"}
        else:
            kinds = {"W", "peak", "average"}
    elif _WAIST.search(label):
        kinds = {"mm"}
    elif _SPOT.search(label) and (calculated or any(kind == "spot_radius" for kind, _, _ in values)):
        kinds = {"spot_radius"}
    else:
        return True
    after = _AFTER.match(tail)
    wave = _QUANTITY.match(tail, after.end()) if after else None
    if wave and wave[2] in {"nm", "µm", "μm", "um"}:
        wavelength = wave.groups()
    port = _qualifier(_PORT, label, tail)
    channel = _qualifier(_CHANNEL, label, tail)
    plane = _qualifier(_LOCATION, label, tail)
    for kind, scope, value in values:
        if kind not in kinds:
            continue
        ctx = scope if isinstance(scope, Context) else Context(port=scope)
        if (port and ctx.port != port) or (channel and ctx.channel != channel):
            continue
        if plane and ctx.location not in {plane, "Sensor " + plane, "Detector " + plane, "Receiver " + plane}:
            continue
        if wavelength and (ctx.channel or ctx.wavelength_nm is not None):
            if ctx.wavelength_nm is None or not _matches_quantity(*wavelength, ctx.wavelength_nm * 1e-6):
                continue
        if kind in {"spot_radius", "mm"} and _DIAMETER.search(label):
            value *= 2
        if _matches_quantity(text, unit, value):
            return True
    return False


def supported_summary(text, supported):
    """Keep independent statements. Never detach a table cell from its column heading."""
    blocks = []
    for block in re.split(r"\n\s*\n", text):
        if supported(block):
            blocks.append(block)
        elif "|" not in block and "```" not in block:
            sentences = re.split(r"(?<=。)|(?<=\.)[ \t]+|\n", block)
            blocks.extend(s.strip() for s in sentences if s.strip() and supported(s))
    kept = "\n\n".join(blocks).strip()
    return kept if kept and supported(kept) else ""


def _unsupported_quantity(statement, values, *, calculated=False):
    """Bounded dimensional check. An unrecognized sentence is not proof of scientific validity."""
    for clause in re.split(r"[\n。；;]|(?<=\.)\s+", statement.replace("−", "-")):
        previous = 0
        wavelength = None
        size = None
        for match in _QUANTITY.finditer(clause):
            label = clause[previous:match.start()]
            suffix = None
            if match[2] in {"mm", "nm", "µm", "μm", "um"}:
                suffix = _TRAILING_WAIST.match(clause, match.end())
                if suffix:
                    label += suffix[0]
                # Keep related radius, diameter and explicit unit conversions
                # attached to the same observation within one sentence.
                if size and not (_WAIST.search(label) or _SPOT.search(label)):
                    if re.fullmatch(r"[\s*~=≈()（）]+", label) and re.search("[=≈]", label):
                        label = size
                    elif (measures := _SIZE.findall(label)) and not _INPUT.search(label):
                        prefix = "waist " if _WAIST.search(size) else "spot "
                        label = prefix + ("diameter" if _DIAMETER.search(measures[-1]) else "radius")
                size = label if _WAIST.search(label) or _SPOT.search(label) else None
            if match[2] in {"nm", "µm", "μm", "um"} and not (_WAIST.search(label) or _SPOT.search(label)):
                wavelength = match.groups()
                continue
            previous = suffix.end() if suffix else match.end()
            if not _supported(match, label, clause[previous:], values, wavelength, calculated):
                return True
    return False
