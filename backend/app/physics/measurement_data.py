"""Strict measurement ingestion: validate complete rows before calculating."""
import math
import re
import csv
from pathlib import Path

POWER_SCALE = {"W": 1.0, "mW": 1e-3, "uW": 1e-6, "µW": 1e-6, "μW": 1e-6, "kW": 1e3}
LENGTH_UNITS = {"m": 1, "cm": .01, "µm": 1e-6, "um": 1e-6, "μm": 1e-6, "nm": 1e-9}
LENGTH_TO_MM = {"m": 1e3, "cm": 10.0, "mm": 1.0, "um": 1e-3, "µm": 1e-3, "μm": 1e-3, "nm": 1e-6}
_HEADER = re.compile(r"^(?:pump|p[_ ]?pump|input|wavelength|wl|lambda|λ|x|z|泵浦功率|波长)(?:$|[\s_(\[])", re.I)
_INDEX_HEADER = re.compile(r"^(?:index|idx|id|row|no\.?|#|unnamed:\s*0|序号|编号)$", re.I)
_HEADER_TOKENS = re.compile(r"[_\s(\[/]([^_\s()\[\]]+)")
_UNIT_BRACKETS = str.maketrans("（）【】", "()[]")
_UNIT_LIKE = re.compile(
    r"(?:[qryzafpnµμumcdhkMGTPEZYRQ]?(?:W|m|J|V|A|Hz|s)|dB[mW]?|%|px|pixels?|inches?|ft|"
    r"(?:[a-zµμ]?(?:W|m|Hz|s)|sr|rad)(?:[/·^²³]|[⁻−-][0-9¹²³]).*)", re.I
)
DIAMETER_HEADER = re.compile(r"diam(?:eter)?|直径|d4(?:σ|sigma)", re.I)
_RADIUS = re.compile(r"radius|半径|(?:^|[_\s])rad(?:$|[_\s(\[])", re.I)


def _is_pure_number(text: str) -> bool:
    try:
        float(text.strip())
        return True
    except ValueError:
        return False


def _resolve_unit(header: str, kind: str, requested: str | None) -> tuple[str, str]:
    allowed = POWER_SCALE if kind == "power" else LENGTH_TO_MM
    detected = set()
    tokens = _HEADER_TOKENS.findall(header.translate(_UNIT_BRACKETS))
    for i, token in enumerate(tokens):
        unit = token.replace("µ", "u").replace("μ", "u")
        # Preserve beam-axis qualifiers, e.g. w_s_mm and beam_w_t_um.
        if kind == "length" and unit.lower() in {"s", "w"} and i < len(tokens) - 1:
            continue
        # Lower-case _w is also used for watts in BeamWeft's own exported JSON fields.
        if unit == "w" and kind == "power":
            unit = "W"
        if unit in allowed:
            detected.add(unit)
        elif _UNIT_LIKE.fullmatch(unit):
            raise ValueError(f"列 '{header}' 的单位 '{token}' 不适用。请把数据和表头换算为 {'、'.join(allowed)}。")
    if len(detected) > 1:
        raise ValueError(f"列 '{header}' 包含多个不同单位，请核对原件并保留一个单位。")
    inferred = next(iter(detected), None)
    if requested is not None:
        if inferred and allowed.get(requested) != allowed[inferred]:
            raise ValueError(f"列 '{header}' 标注的单位 {inferred} 与指定单位 {requested} 冲突，请核对并修正。")
        return requested, "explicit"
    if inferred:
        return inferred, "header"
    return ("W" if kind == "power" else "mm"), "default"


def _width_basis(header: str, requested: str | None, warnings: list[str]) -> tuple[str, str]:
    diameter, radius = bool(DIAMETER_HEADER.search(header)), bool(_RADIUS.search(header))
    if requested is not None:
        if requested not in ("radius", "diameter"):
            raise ValueError("width_kind 只能填写 radius（半径）或 diameter（直径）。")
        if (requested == "radius" and diameter) or (requested == "diameter" and radius):
            warnings.append(f"列 '{header}' 的半径/直径标注与指定口径不一致，按显式指定的 {requested} 处理，请核对。")
        return requested, "explicit"
    if diameter and radius:
        raise ValueError(f"列 '{header}' 同时标注半径和直径，请明确指定 width_kind。")
    if diameter or radius:
        return ("diameter" if diameter else "radius"), "header"
    warnings.append(f"列 '{header}' 未标注半径或直径，默认按半径读取。若为直径，请指定 width_kind=diameter。")
    return "radius", "default"


def _match_column_name(requested: str, headers: list[str]) -> tuple[int, str]:
    if headers.count(requested) > 1:
        raise ValueError(f"CSV 列名 '{requested}' 重复，无法确定数据来源，请为各列设置唯一名称。")
    if requested in headers:
        return headers.index(requested), requested
    norm = requested.strip().casefold()
    matches = [(i, h) for i, h in enumerate(headers) if h.strip().casefold() == norm]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        raise ValueError(f"列名 '{requested}' 在表头 {headers} 中有多个大小写冲突匹配，请填写精确列名。")
    raise ValueError(f"在 CSV 表头 {headers} 中找不到列名 '{requested}'。")


def _infer_semantic_columns(headers: list[str], role: str) -> tuple[tuple[int, str], tuple[int, str], list[str]]:
    ignored = [h for h in headers if _INDEX_HEADER.match(h.strip())]
    candidates = [(i, h) for i, h in enumerate(headers) if not _INDEX_HEADER.match(h.strip())]
    if len(candidates) != 2:
        raise ValueError(
            f"CSV 除索引列 {ignored} 外有 {len(candidates)} 列 {[h for _, h in candidates]}（全部表头：{headers}），"
            "请显式指定列名（pump_column/output_column 或 z_column/radius_column），避免静默猜错列。"
        )
    if role == "power":
        x_pat = re.compile(r"(?:pump|p_?in|input|incid|泵浦|输入)", re.I)
        y_pat = re.compile(r"(?:out|laser|signal|p_?out|meas|输出|激光)", re.I)
    elif role == "caustic":
        x_pat = re.compile(r"(?:^z(?:$|[_\s(\[（【/])|pos|axial|dist|位置|轴向)", re.I)
        y_pat = re.compile(r"(?:rad|diam|d4(?:σ|sigma)|width|spot|beam|^w(?:$|[_\s(\[（【/0-9])|半径|直径|光斑)", re.I)
    else:
        return candidates[0], candidates[1], ignored

    (i0, h0), (i1, h1) = candidates
    m0x, m0y = bool(x_pat.search(h0)), bool(y_pat.search(h0))
    m1x, m1y = bool(x_pat.search(h1)), bool(y_pat.search(h1))
    if (m0x and not m0y) and (m1y and not m1x):
        return (i0, h0), (i1, h1), ignored
    if (m1x and not m1y) and (m0y and not m0x):
        return (i1, h1), (i0, h0), ignored
    raise ValueError(
        f"无法从表头 {[h0, h1]} 无歧义识别 {role} 的自变量与因变量列（全部表头：{headers}）；"
        "请显式指定列名。"
    )


def read_named_csv_columns(
    source,
    *,
    x_column: str | None = None,
    y_column: str | None = None,
    x_unit: str | None = None,
    y_unit: str | None = None,
    x_kind: str = "power",
    y_kind: str = "power",
    role: str = "power",
    width_kind: str | None = None,
    allow_headerless_power: bool = False,
) -> tuple[list[float], list[float], dict]:
    """Return canonical units (W or mm), converting caustic diameters to radii exactly once."""
    if hasattr(source, "read"):
        raw = source.read()
        text = raw.decode("utf-8-sig") if isinstance(raw, (bytes, bytearray)) else str(raw)
        name = getattr(source, "name", "<stream>")
    else:
        path = Path(source)
        text = path.read_text(encoding="utf-8-sig")
        name = path.name

    lines = [(idx, line) for idx, line in enumerate(text.splitlines(), 1)
             if line.strip() and (not line.lstrip().startswith("#") or re.match(r"^\s*#\s*[,;\t]", line))]
    if len(lines) < 2:
        raise ValueError("CSV 文件至少需要一行表头和一行数据。")

    header_lineno, header_line = lines[0]
    delimiter = next((d for d in (",", "\t", ";") if d in header_line), None)

    def split_row(line: str, lineno: int) -> list[str]:
        try:
            return next(csv.reader([line], delimiter=delimiter, strict=True)) if delimiter else line.split()
        except csv.Error as exc:
            raise ValueError(f"第 {lineno} 行 CSV 引号或分隔符有误，请核对原件。") from exc

    headers = [cell.strip() for cell in split_row(header_line, header_lineno)]
    if len(headers) < 2:
        raise ValueError(f"第 {header_lineno} 行表头不足两列。")
    headerless = all(_is_pure_number(h) for h in headers)
    if headerless:
        if not allow_headerless_power or len(headers) != 2 or role != "power":
            raise ValueError("CSV 缺少列名表头（首行全为数字）；为防读错索引列，请提供带表头的 CSV。")
        headers = ["pump", "output"]
    elif (allow_headerless_power and len(headers) == 2 and
          all(re.match(rf"^{axis}(?:$|[_\s(\[（【/])", h, re.I) for axis, h in zip("xy", headers))):
        x_column, y_column = headers

    ignored_index: list[str] = []
    if x_column and y_column:
        ix, x_name = _match_column_name(x_column, headers)
        iy, y_name = _match_column_name(y_column, headers)
        ignored_index = [h for i, h in enumerate(headers) if i not in (ix, iy) and _INDEX_HEADER.match(h.strip())]
    elif x_column or y_column:
        raise ValueError(f"请同时指定两列的列名，或同时留空以按表头唯一识别（当前表头：{headers}）。")
    else:
        (ix, x_name), (iy, y_name), ignored_index = _infer_semantic_columns(headers, role)

    if ix == iy:
        raise ValueError(f"自变量与因变量不能指向同一列 '{x_name}'。")

    resolved_x_unit, x_source = _resolve_unit(x_name, x_kind, x_unit)
    resolved_y_unit, y_source = _resolve_unit(y_name, y_kind, y_unit)
    x_scale = power_scale(resolved_x_unit) if x_kind == "power" else length_to_mm_scale(resolved_x_unit)
    y_scale = power_scale(resolved_y_unit) if y_kind == "power" else length_to_mm_scale(resolved_y_unit)
    warnings = [
        f"列 '{column}' 没有可识别的单位，默认按 {unit} 读取，请核对。"
        for column, unit, origin in ((x_name, resolved_x_unit, x_source), (y_name, resolved_y_unit, y_source))
        if origin == "default"
    ]
    width_meta = {}
    if role == "caustic" and y_kind == "length":
        basis, width_source = _width_basis(y_name, width_kind, warnings)
        if basis == "diameter":
            y_scale /= 2
        width_meta = {
            "width_kind": "diameter (divided by 2 to radius)" if basis == "diameter" else "radius",
            "width_kind_source": width_source,
        }

    xs: list[float] = []
    ys: list[float] = []
    for lineno, line in (lines if headerless else lines[1:]):
        parts = split_row(line, lineno)
        if len(parts) != len(headers):
            raise ValueError(f"第 {lineno} 行列数不一致（应有 {len(headers)} 列，实际 {len(parts)} 列），请核对分隔符。")
        try:
            xv = float(parts[ix].strip()) * x_scale
            yv = float(parts[iy].strip()) * y_scale
        except ValueError as exc:
            raise ValueError(f"第 {lineno} 行在列 '{x_name}' 或 '{y_name}' 包含非数值，请修正原文件。") from exc
        if not (math.isfinite(xv) and math.isfinite(yv)):
            raise ValueError(f"第 {lineno} 行包含 NaN 或 Infinity。")
        xs.append(xv)
        ys.append(yv)

    meta = {
        "file": str(name),
        "headers": [] if headerless else headers,
        "ignored_index_columns": ignored_index,
        "x_column": x_name,
        "y_column": y_name,
        "x_unit": resolved_x_unit,
        "y_unit": resolved_y_unit,
        "x_unit_source": x_source,
        "y_unit_source": y_source,
        **width_meta,
        "warnings": warnings,
        "x_scale_to_canonical": x_scale,
        "y_scale_to_canonical": y_scale,
        "row_count": len(xs),
    }
    return xs, ys, meta


def length_to_mm_scale(unit: str) -> float:
    if unit not in LENGTH_TO_MM:
        raise ValueError(f"不支持的长度单位 {unit!r}；请选择 m、cm、mm、um、µm 或 nm。")
    return LENGTH_TO_MM[unit]


def _coating_header(parts, unit):
    # A vendor curve is positional. Refuse an incompatible prescription
    # before a plausible transmission can be published as reflectance.
    labels = [re.sub(r"[\s_()\[\]]", "", part.casefold()) for part in parts]
    if len(labels) not in (2, 3) or not re.fullmatch(r"(wavelength|wl|lambda|λ|波长|x)(nm)?", labels[0]):
        raise ValueError("镀膜数据需要以 nm 表示的波长列，随后是 R 和可选的 T 列。")
    suffix = r"(%|pct|percent)?" if unit == "percent" else r"(1|fraction)?"
    for label, pattern in zip(labels[1:], (r"(r|reflectance|reflectivity|反射率)", r"(t|transmittance|transmission|透射率)")):
        if not re.fullmatch(pattern + suffix, label):
            raise ValueError("请核对镀膜 CSV 标题、R/T 顺序和选定的百分数或小数单位。")


def numeric_rows(filepath: str, *, max_columns: int = 2, coating_unit: str | None = None) -> list[list[float]]:
    rows = []
    width = None
    first = True
    for number, line in enumerate(Path(filepath).read_text(encoding="utf-8-sig").splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        delimiter = next((value for value in (",", "\t", ";") if value in line), None)
        try:
            parts = next(csv.reader([line], delimiter=delimiter, strict=True)) if delimiter else line.split()
        except csv.Error as exc:
            raise ValueError(f"第 {number} 行 CSV 格式有误。") from exc
        if first and _HEADER.match(parts[0].strip()):
            if coating_unit:
                _coating_header(parts, coating_unit)
                width = len(parts)
            first = False
            continue
        first = False
        if coating_unit and len(parts) > max_columns:
            raise ValueError(f"第 {number} 行超出波长、R、T 三列，请明确选择测量列。")
        if len(parts) < 2:
            raise ValueError(f"第 {number} 行不足两列；未跳过任何测量行，请修正原文件。")
        try:
            values = [float(cell.strip()) for cell in parts[:max_columns]]
        except ValueError as exc:
            raise ValueError(f"第 {number} 行包含非数值单元格；未跳过任何测量行，请修正原文件。") from exc
        if not all(math.isfinite(value) for value in values):
            raise ValueError(f"第 {number} 行包含 NaN 或 Infinity，不能作为测量值。")
        if width is not None and len(values) != width:
            raise ValueError(f"第 {number} 行列数不一致；R/T 数据必须逐行完整。")
        width = len(values)
        rows.append(values)
    return rows


def power_scale(unit: str) -> float:
    if unit not in POWER_SCALE:
        raise ValueError(f"不支持的功率单位 {unit!r}；请选择 W、mW、μW 或 kW。")
    return POWER_SCALE[unit]


def power_in_watts(values, unit: str) -> list[float]:
    factor = power_scale(unit)
    result = [float(value) * factor for value in values]
    if not all(math.isfinite(value) for value in result):
        raise ValueError("功率数据包含 NaN 或 Infinity。")
    return result
