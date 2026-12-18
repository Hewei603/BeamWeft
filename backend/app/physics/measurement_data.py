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
_UNIT_TOKEN_PATTERNS = (
    (re.compile(r"(?:^|[_\s(\[/])(kW)(?:$|[)\]\s])"), "kW"),
    (re.compile(r"(?:^|[_\s(\[/])(mW)(?:$|[)\]\s])"), "mW"),
    (re.compile(r"(?:^|[_\s(\[/])([uµμ]W)(?:$|[)\]\s])"), "uW"),
    (re.compile(r"(?:^|[_\s(\[/])(W)(?:$|[)\]\s])"), "W"),
    (re.compile(r"(?:^|[_\s(\[/])(mm)(?:$|[)\]\s])", re.I), "mm"),
    (re.compile(r"(?:^|[_\s(\[/])(cm)(?:$|[)\]\s])", re.I), "cm"),
    (re.compile(r"(?:^|[_\s(\[/])([uµμ]m)(?:$|[)\]\s])", re.I), "um"),
    (re.compile(r"(?:^|[_\s(\[/])(nm)(?:$|[)\]\s])", re.I), "nm"),
    (re.compile(r"(?:^|[_\s(\[/])(m)(?:$|[)\]\s])"), "m"),
)


def _is_pure_number(text: str) -> bool:
    try:
        float(text.strip())
        return True
    except ValueError:
        return False


def _detect_unit_from_header(header: str, kind: str) -> str | None:
    allowed = POWER_SCALE if kind == "power" else LENGTH_TO_MM
    for pattern, canonical in _UNIT_TOKEN_PATTERNS:
        if canonical in allowed and pattern.search(header):
            return canonical
    return None


def _match_column_name(requested: str, headers: list[str]) -> tuple[int, str]:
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
        x_pat = re.compile(r"(?:^z(?:$|[_\s(\[])|pos|axial|dist|位置|轴向)", re.I)
        y_pat = re.compile(r"(?:rad|diam|width|spot|beam|^w(?:$|[_\s(\[0-9])|半径|直径|光斑)", re.I)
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
) -> tuple[list[float], list[float], dict]:
    """Read two named numeric columns from a CSV/TSV file or binary stream without guessing index columns."""
    if hasattr(source, "read"):
        raw = source.read()
        text = raw.decode("utf-8-sig") if isinstance(raw, (bytes, bytearray)) else str(raw)
        name = getattr(source, "name", "<stream>")
    else:
        path = Path(source)
        text = path.read_text(encoding="utf-8-sig")
        name = path.name

    lines = [(idx, line) for idx, line in enumerate(text.splitlines(), 1)
             if line.strip() and not line.lstrip().startswith("#")]
    if len(lines) < 2:
        raise ValueError("CSV 文件至少需要一行表头和一行数据。")

    header_lineno, header_line = lines[0]
    delimiter = next((d for d in (",", "\t", ";") if d in header_line), None)
    headers = [cell.strip() for cell in (next(csv.reader([header_line], delimiter=delimiter)) if delimiter else header_line.split())]
    if len(headers) < 2:
        raise ValueError(f"第 {header_lineno} 行表头不足两列。")
    if all(_is_pure_number(h) for h in headers):
        raise ValueError("CSV 缺少列名表头（首行全为数字）；为防读错索引列，请提供带表头的 CSV。")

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

    resolved_x_unit = x_unit or _detect_unit_from_header(x_name, x_kind) or ("W" if x_kind == "power" else "mm")
    resolved_y_unit = y_unit or _detect_unit_from_header(y_name, y_kind) or ("W" if y_kind == "power" else "mm")
    x_scale = power_scale(resolved_x_unit) if x_kind == "power" else length_to_mm_scale(resolved_x_unit)
    y_scale = power_scale(resolved_y_unit) if y_kind == "power" else length_to_mm_scale(resolved_y_unit)

    xs: list[float] = []
    ys: list[float] = []
    for lineno, line in lines[1:]:
        parts = next(csv.reader([line], delimiter=delimiter)) if delimiter else line.split()
        if max(ix, iy) >= len(parts):
            raise ValueError(f"第 {lineno}行列数不足（需要列索引 {max(ix, iy)}，实际 {len(parts)} 列）。")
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
        "headers": headers,
        "ignored_index_columns": ignored_index,
        "x_column": x_name,
        "y_column": y_name,
        "x_unit": resolved_x_unit,
        "y_unit": resolved_y_unit,
        "x_scale_to_canonical": x_scale,
        "y_scale_to_canonical": y_scale,
        "row_count": len(xs),
    }
    return xs, ys, meta


def length_to_mm_scale(unit: str) -> float:
    if unit not in LENGTH_TO_MM:
        raise ValueError(f"不支持的长度单位 {unit!r}；请选择 m、cm、mm、um、µm 或 nm。")
    return LENGTH_TO_MM[unit]


def numeric_rows(filepath: str, *, max_columns: int = 2) -> list[list[float]]:
    rows = []
    width = None
    first = True
    for number, line in enumerate(Path(filepath).read_text(encoding="utf-8-sig").splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        delimiter = next((value for value in (",", "\t", ";") if value in line), None)
        parts = next(csv.reader([line], delimiter=delimiter)) if delimiter else line.split()
        if first and _HEADER.match(parts[0].strip()):
            first = False
            continue
        first = False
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
