"""Case module API routes."""
from __future__ import annotations

import asyncio
import csv
import hashlib
import math
import os
import shutil
import statistics
import subprocess
import sys
import uuid
from io import StringIO
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..auth.acl import assert_case_edit, assert_case_view
from ..auth.security import Principal, get_current_principal
from ..config import get_settings
from ..database import get_db
from ..knowledge.ingestion import create_generated_content_source
from ..models import CaseComponentItem, CaseModule, CaseModuleFile, ExperimentCase, GeneratedContent
from ..inventory.evaluator import evaluate_candidates
from ..literature import run_literature_search
from ..observability.audit import record_audit
from ..physics.toolkit import run_cavity_design, run_coating_tmm, run_phase_match
from ..physics.measurement_data import numeric_rows, power_in_watts, power_scale, read_named_csv_columns
from .original_io import checked_original, download_file, restore_file
from ..schemas import (
    CaseComponentItemCreate,
    CaseComponentItemResponse,
    CaseComponentItemUpdate,
    CaseModuleCreate,
    CaseModuleFileResponse,
    CaseModuleResponse,
    CaseModuleUpdate,
    ModuleRunRequest,
)

router = APIRouter()
settings = get_settings()

MODULE_LABELS = {
    "stability": "Stability measurement",
    "beam_profile": "Beam profile analysis",
    "spectrum": "Spectrum analysis",
    "components": "Case component list",
    "cavity_design": "Cavity design (ABCD)",
    "phase_match": "Phase matching",
    "coating_tmm": "Coating TMM analysis",
    "component_match": "Component matching (inventory)",
    "power_curve": "Power transfer curve (threshold & slope)",
    "literature_search": "Literature search",
}
MODULE_EXTENSIONS = {".zip", ".csv", ".txt", ".tsv", ".json", ".jpg", ".jpeg", ".png", ".bmp", ".pdf", ".npy"}


def _get_case_or_404(db: Session, case_id: int) -> ExperimentCase:
    case = db.query(ExperimentCase).filter(ExperimentCase.id == case_id).first()
    if not case:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Case {case_id} does not exist")
    return case


def _assert_module_view(db: Session, module: CaseModule, principal: Principal) -> None:
    case = _get_case_or_404(db, module.case_id)
    assert_case_view(db, case, principal)


def _assert_module_edit(db: Session, module: CaseModule, principal: Principal) -> None:
    case = _get_case_or_404(db, module.case_id)
    assert_case_edit(db, case, principal)


def _get_module_or_404(db: Session, module_id: int) -> CaseModule:
    module = db.query(CaseModule).filter(CaseModule.id == module_id).first()
    if not module:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Case module {module_id} does not exist")
    return module


def _module_upload_path(module_id: int, filename: str) -> tuple[str, str]:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in MODULE_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"不支持的文件类型,可用:{', '.join(sorted(MODULE_EXTENSIONS))}",
        )
    safe_name = f"{uuid.uuid4()}{ext}"
    root = os.path.abspath(os.path.join(settings.upload_dir, "case_modules", str(module_id)))
    filepath = os.path.abspath(os.path.join(root, safe_name))
    if not filepath.startswith(root):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid module upload path")
    return safe_name, filepath


def _merge_config(module: CaseModule, override: dict[str, Any] | None = None) -> dict[str, Any]:
    config = dict(module.config_json or {})
    if override:
        config.update(override)
    return config


def _first_file(module: CaseModule, extensions: set[str] | None = None, role: str = "input") -> CaseModuleFile | None:
    for item in module.files:
        if item.file_role != role:
            continue
        ext = os.path.splitext(item.filename)[1].lower()
        if extensions is None or ext in extensions:
            return item
    return None


def _save_output_file(db: Session, module: CaseModule, filepath: str, filename: str, file_type: str, metadata: dict[str, Any] | None = None) -> None:
    if not os.path.exists(filepath):
        return
    with open(filepath, "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    db.add(
        CaseModuleFile(
            module_id=module.id,
            filename=filename,
            filepath=os.path.abspath(filepath),
            file_type=file_type,
            file_role="output",
            content_hash=digest,
            metadata_json=metadata or {},
        )
    )


def _save_module_generated_content(db: Session, module: CaseModule, result: dict[str, Any]) -> GeneratedContent:
    content = {
        "title": module.title,
        "module_id": module.id,
        "module_type": module.module_type,
        "result": result,
    }
    generated = GeneratedContent(
        case_id=module.case_id,
        content_type=f"module_{module.module_type}",
        content=content,
        prompt_version="case_module_v1",
    )
    db.add(generated)
    db.flush()
    create_generated_content_source(db, generated)
    return generated


def _analyze_spectrum(module: CaseModule) -> dict[str, Any]:
    data_file = _first_file(module, {".csv", ".txt", ".tsv"})
    if not data_file:
        return {"status": "needs_input", "message": "请先上传光谱数据文件(CSV/TXT),再运行分析。"}

    delimiter = "\t" if os.path.splitext(data_file.filename)[1].lower() == ".tsv" else ","
    with checked_original(data_file) as (path, _):
        sample = path.read_text(encoding="utf-8", errors="ignore")
    rows = list(csv.reader(StringIO(sample), delimiter=delimiter))
    if len(rows) < 2:
        return {"status": "failed", "message": "光谱文件的数据行数不足,请检查文件内容。"}

    header = [cell.strip().lower() for cell in rows[0]]
    x_index = next((i for i, name in enumerate(header) if any(key in name for key in ["wave", "lambda", "nm"])), 0)
    y_index = next((i for i, name in enumerate(header) if any(key in name for key in ["intensity", "power", "counts", "signal"])), 1 if len(header) > 1 else 0)
    points: list[tuple[float, float]] = []
    for row in rows[1:]:
        try:
            points.append((float(row[x_index]), float(row[y_index])))
        except (ValueError, IndexError):
            continue
    if not points:
        return {"status": "failed", "message": "没有找到数值型的(波长, 强度)数据行,请检查文件格式。"}

    peak_wavelength, peak_intensity = max(points, key=lambda item: item[1])
    total = sum(max(y, 0.0) for _, y in points)
    center = sum(x * max(y, 0.0) for x, y in points) / total if total else peak_wavelength
    half = peak_intensity / 2.0
    above_half = [x for x, y in points if y >= half]
    fwhm = max(above_half) - min(above_half) if len(above_half) >= 2 else None
    return {
        "status": "completed",
        "input_file_id": data_file.id,
        "points": len(points),
        "x_column": rows[0][x_index] if rows[0] else f"column_{x_index + 1}",
        "y_column": rows[0][y_index] if rows[0] else f"column_{y_index + 1}",
        "peak_wavelength": round(peak_wavelength, 6),
        "peak_intensity": round(peak_intensity, 6),
        "center_wavelength": round(center, 6),
        "fwhm": round(fwhm, 6) if fwhm is not None else None,
        "wavelength_min": round(min(x for x, _ in points), 6),
        "wavelength_max": round(max(x for x, _ in points), 6),
        "summary": "Spectrum CSV was parsed and basic peak/FWHM metrics were calculated.",
    }


def _analyze_beam_profile(module: CaseModule) -> dict[str, Any]:
    image_file = _first_file(module, {".jpg", ".jpeg", ".png", ".bmp"})
    if not image_file:
        return {"status": "needs_input", "message": "请先上传 BeamGage 导出的 JPG/BMP/PNG 光斑图,再运行分析。"}
    result: dict[str, Any] = {
        "status": "completed",
        "input_file_id": image_file.id,
        "filename": image_file.filename,
        "summary": "BeamGage graphic was attached. Quantitative analysis is estimated unless raw numeric beam data is provided.",
        "analysis_level": "graphic_estimate",
    }
    try:
        from PIL import Image

        with checked_original(image_file) as (path, _), Image.open(path) as img:
            width, height = img.size
        result.update(
            {
                "image_width_px": width,
                "image_height_px": height,
                "estimated_center_px": {"x": round(width / 2, 2), "y": round(height / 2, 2)},
                "estimated_horizontal_width_px": None,
                "estimated_vertical_width_px": None,
                "ellipticity": None,
            }
        )
    except HTTPException:
        raise
    except Exception as exc:
        result["image_metadata_warning"] = str(exc)
    return result


PHYSICS_MODULE_TYPES = {"cavity_design", "phase_match", "coating_tmm"}


def _load_curve_csv(filepath: str, unit: str = "fraction") -> dict[str, Any] | None:
    """Load a vendor reflectance curve CSV (columns: wavelength_nm, R [, T])."""
    try:
        if unit not in {"percent", "fraction"}:
            raise ValueError("请选择镀膜CSV的R/T单位：percent（百分数）或 fraction（0–1）。")
        rows = numeric_rows(filepath, max_columns=3, coating_unit=unit)
        if not rows:
            raise ValueError("镀膜 CSV 没有波长和反射率数据。")
        factor = 0.01 if unit == "percent" else 1.0
        curve = {"wl_nm": [row[0] for row in rows], "R": [row[1] * factor for row in rows],
                 "source": os.path.basename(filepath), "input_unit": unit, "normalized_unit": "fraction",
                 "rows_used": len(rows), "rows_rejected": 0}
        if len(rows[0]) == 3:
            curve["T"] = [row[2] * factor for row in rows]
        return curve
    except OSError as exc:
        raise ValueError("无法读取镀膜 CSV，请检查文件并重新上传。") from exc


def _split_data_line(line: str) -> list[str]:
    """Split one data line on comma, tab, semicolon, or whitespace."""
    for sep in (",", "\t", ";"):
        if sep in line:
            return [part.strip() for part in line.split(sep)]
    return line.split()


def _load_xy_csv(filepath: str, *, pump_unit=None, output_unit=None, ingestion=None) -> tuple[list[float], list[float]] | None:
    """Load powers in watts, preserving the legacy headerless pump/output pair format."""
    try:
        pump, output, meta = read_named_csv_columns(
            filepath, x_unit=pump_unit, y_unit=output_unit, allow_headerless_power=True,
        )
        if ingestion is not None:
            ingestion.update(meta)
        return (pump, output) if len(pump) >= 3 else None
    except (OSError, UnicodeDecodeError):
        return None


def _run_power_curve(module: CaseModule, db: Session, config: dict[str, Any]) -> dict[str, Any]:
    """Fit a measured output-vs-pump power curve; compare across the case's series.

    Data comes from either an uploaded two-column CSV/TXT input file or inline
    ``config.data = {"pump": [...], "output": [...]}``.  Tag each series with
    ``config.output_coupler_T_pct`` to unlock Findlay-Clay / Caird loss analysis
    across sibling power_curve modules of the same case.
    """
    from ..physics.laser_metrics import caird, findlay_clay, fit_power_curve

    def _coupler_pct(value: Any) -> float | None:
        """Coerce a user-supplied output-coupler transmission to 0-100, else None."""
        if value is None or isinstance(value, bool):
            return None
        try:
            pct = float(value)
        except (TypeError, ValueError):
            return None
        return pct if 0.0 <= pct <= 100.0 else None

    inline = config.get("data") or {}
    pump = inline.get("pump")
    output = inline.get("output")
    source: str | None = "inline"
    csv_meta = {}
    if not (pump and output):
        data_file = _first_file(module, {".csv", ".txt", ".tsv"})
        if data_file is None:
            return {"status": "needs_input",
                    "message": "上传两列数据文件(泵浦功率, 输出功率)或在 config.data 中内联 pump/output 数组。"}
        try:
            with checked_original(data_file) as (path, _):
                loaded = _load_xy_csv(path, pump_unit=config.get("pump_unit") or None,
                                      output_unit=config.get("output_unit") or None, ingestion=csv_meta)
        except ValueError as exc:
            return {"status": "failed", "message": str(exc)}
        if loaded is None:
            return {"status": "failed", "message": "数据文件无法解析出至少 3 行两列数值。"}
        pump, output = loaded
        source = data_file.filename
        csv_meta["file"] = source
        input_units = {"pump": csv_meta["x_unit"], "output": csv_meta["y_unit"]}
    else:
        input_units = {"pump": config.get("pump_unit") or "W", "output": config.get("output_unit") or "W"}
        try:
            pump = power_in_watts(pump, input_units["pump"])
            output = power_in_watts(output, input_units["output"])
        except (ValueError, TypeError) as exc:
            return {"status": "failed", "message": f"功率数据无法换算：{exc}"}
    fit = fit_power_curve(pump, output)
    if fit.get("status") != "completed":
        return fit

    units = {"pump": "W", "output": "W"}
    # keep a (downsampled) copy of the measured points so the UI can plot them
    step = max(1, len(pump) // 120)
    points = {"pump": pump[::step], "output": output[::step]}
    result: dict[str, Any] = {
        "status": "completed",
        "tool": "power_curve",
        "data": points,
        "series_label": config.get("label") or module.title,
        "output_coupler_T_pct": _coupler_pct(config.get("output_coupler_T_pct")),
        "units": units,
        "input_units": input_units,
        **({"csv_ingestion": csv_meta, "warnings": [*csv_meta["warnings"], *fit["warnings"]]} if csv_meta else {}),
        "data_contract": "power-w-v1",
        "data_source": source,
        "n_points": fit["points_total"],
        "fit": fit,
        "summary": (
            f"阈值 {fit['threshold_pump']:.6g} {units['pump']}, "
            f"斜率效率 {fit['slope_efficiency_pct']:.6g}% (R²={fit['r_squared']:.6g})"
        ),
    }

    # Cross-series comparison within this case (the measurement-feedback loop).
    siblings = (
        db.query(CaseModule)
        .filter(CaseModule.case_id == module.case_id, CaseModule.module_type == "power_curve")
        .all()
    )
    series = []
    for sib in siblings:
        res = sib.result_json or {}
        sib_fit = res.get("fit") or {}
        entry = {
            "module_id": sib.id,
            "label": res.get("series_label") or sib.title,
            "output_coupler_T_pct": _coupler_pct(res.get("output_coupler_T_pct")),
            "threshold_pump": (fit if sib.id == module.id else sib_fit).get("threshold_pump"),
            "slope_efficiency": (fit if sib.id == module.id else sib_fit).get("slope_efficiency"),
            "slope_efficiency_pct": (fit if sib.id == module.id else sib_fit).get("slope_efficiency_pct"),
        }
        if sib.id == module.id:
            entry["output_coupler_T_pct"] = _coupler_pct(config.get("output_coupler_T_pct"))
        elif entry["threshold_pump"] is not None:
            # Historical results stay immutable; convert their declared units only for this comparison.
            try:
                old_units = res.get("units") or {"pump": "W", "output": "W"}
                pump_factor = power_scale(old_units.get("pump", "W"))
                output_factor = power_scale(old_units.get("output", "W"))
                entry["threshold_pump"] *= pump_factor
                if entry["slope_efficiency"] is not None:
                    entry["slope_efficiency"] *= output_factor / pump_factor
                    entry["slope_efficiency_pct"] = entry["slope_efficiency"] * 100
            except (ValueError, TypeError):
                result.setdefault("comparison_warnings", []).append(f"模块 #{sib.id} 的历史单位不能换算，已排除；请核对并重新运行。")
                continue
        if entry["threshold_pump"] is not None:
            series.append(entry)
    if len(series) > 1:
        result["comparison"] = sorted(series, key=lambda s: (s["output_coupler_T_pct"] is None,
                                                             s["output_coupler_T_pct"] or 0.0))
        fc = findlay_clay(series)
        cd = caird(series)
        if fc:
            result["findlay_clay"] = fc
        if cd:
            result["caird"] = cd
        if fc and fc.get("applicable"):
            result["summary"] += f"; Findlay-Clay 腔内往返损耗 ≈ {fc['round_trip_loss_pct']}%"

    return result


def _run_physics_module(module: CaseModule, case: ExperimentCase, config: dict[str, Any]) -> dict[str, Any]:
    """Run one of the deterministic physics tools (in-process, no subprocess).

    The effective config is the case's experiment parameters overlaid by the
    module's own config, so a case that carries cavity/crystal parameters can be
    computed without re-entering them per module run.
    """
    merged = {**(case.parameters or {}), **(config or {})}
    if module.module_type == "cavity_design":
        if config.get("L_scan_mm") and config.get("L_mm") is None:
            merged.pop("L_mm", None)
        return run_cavity_design(merged)
    if module.module_type == "phase_match":
        return run_phase_match(merged)
    # coating_tmm: an uploaded CSV input file becomes the vendor curve.
    if not merged.get("vendor_curve"):
        curve_file = _first_file(module, {".csv"})
        if curve_file:
            if merged.get("curve_unit") not in {"percent", "fraction"}:
                return {"status": "needs_input", "message": "请先选择镀膜CSV的R/T单位：percent（99.5表示99.5%）或 fraction（0.995表示99.5%）。"}
            try:
                with checked_original(curve_file) as (path, _):
                    curve = _load_curve_csv(path, merged["curve_unit"])
            except (ValueError, UnicodeDecodeError) as exc:
                return {"status": "failed", "message": str(exc)}
            if curve:
                curve["source"] = curve_file.filename
                merged["vendor_curve"] = curve
    return run_coating_tmm(merged)


def _run_stability(module: CaseModule, db: Session, config: dict[str, Any]) -> dict[str, Any]:
    zip_file = _first_file(module, {".zip"})
    if not zip_file:
        return {"status": "needs_input", "message": "请先上传功率计照片的 ZIP 压缩包,再运行稳定性分析。"}

    roi = config.get("roi")
    if isinstance(roi, str):
        roi_text = roi
    elif isinstance(roi, list) and len(roi) == 4:
        roi_text = ",".join(str(int(v)) for v in roi)
    else:
        return {
            "status": "needs_roi",
            "message": "请提供 ROI(格式 x,y,w,h,即读数区域在照片中的位置)。本次运行需要手动指定 ROI。",
            "input_file_id": zip_file.id,
        }

    app_path = Path(__file__).resolve().parents[3] / "PowerMeterReader_App" / "PowerMeterReader.py"
    if not app_path.exists():
        return {"status": "failed", "message": "未找到 PowerMeterReader_App/PowerMeterReader.py(稳定性分析依赖该脚本)。"}

    output_root = Path(settings.upload_dir).resolve() / "case_modules" / str(module.id) / f"stability_{uuid.uuid4().hex[:8]}"
    output_root.mkdir(parents=True, exist_ok=True)
    arguments = [
        "--out",
        str(output_root),
        "--roi",
        roi_text,
        "--min",
        str(config.get("valid_min", 90)),
        "--max",
        str(config.get("valid_max", 130)),
        "--ylabel",
        str(config.get("ylabel", "Power")),
    ]
    try:
        with checked_original(zip_file) as (path, _):
            command = [sys.executable, str(app_path), "--cli", str(path), *arguments]
            completed = subprocess.run(command, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        return {
            "status": "failed",
            "message": "PowerMeterReader 运行超时(300 秒),请检查压缩包内容与 ROI 设置。",
        }
    if completed.returncode != 0:
        return {
            "status": "failed",
            "message": "PowerMeterReader 运行失败,详见 stderr 输出。",
            "stdout": completed.stdout[-2000:],
            "stderr": completed.stderr[-2000:],
        }

    result_dirs = [item for item in output_root.iterdir() if item.is_dir()]
    result_dir = max(result_dirs, key=lambda item: item.stat().st_mtime) if result_dirs else output_root
    outputs = {
        "pdf": result_dir / "power_meter_report.pdf",
        "csv": result_dir / "power_meter_readings.csv",
        "plot": result_dir / "power_plot.png",
        "npy": result_dir / "power_meter_readings.npy",
    }
    for key, path in outputs.items():
        media_type = {
            "pdf": "application/pdf",
            "csv": "text/csv",
            "plot": "image/png",
            "npy": "application/octet-stream",
        }[key]
        _save_output_file(db, module, str(path), path.name, media_type, {"output_type": key})

    readings: list[float] = []
    if outputs["csv"].exists():
        with open(outputs["csv"], "r", encoding="utf-8", errors="ignore") as handle:
            reader = csv.DictReader(handle)
            for row in reader:
                for key in ["Power", "Value", "value", "power"]:
                    try:
                        if row.get(key):
                            readings.append(float(row[key]))
                            break
                    except ValueError:
                        pass
    stats = {
        "count": len(readings),
        "mean": round(statistics.mean(readings), 6) if readings else None,
        "min": round(min(readings), 6) if readings else None,
        "max": round(max(readings), 6) if readings else None,
        "stdev": round(statistics.stdev(readings), 6) if len(readings) > 1 else None,
        "rms": round(math.sqrt(sum(value * value for value in readings) / len(readings)), 6) if readings else None,
    }
    return {
        "status": "completed",
        "input_file_id": zip_file.id,
        "roi": roi_text,
        "valid_min": config.get("valid_min", 90),
        "valid_max": config.get("valid_max", 130),
        "output_dir": str(result_dir),
        "stats": stats,
        "summary": "Power meter OCR stability analysis completed.",
    }


def _component_seed_items(case: ExperimentCase, module_id: int) -> list[dict[str, Any]]:
    parameters = case.parameters or {}
    base = [
        ("instrument", "Laser safety eyewear", "OD and wavelength must match the experiment", "Required PPE"),
        ("instrument", "Power meter", "Appropriate sensor head and range", "Measure output and stability"),
        ("instrument", "Beam viewer or BeamGage camera", "Compatible wavelength and attenuation", "Record beam profile"),
        ("optic", "Beam dumps", "Rated for expected wavelength and power", "Terminate all beams safely"),
        ("mount", "Mirror mounts", "Stable kinematic mounts", "Cavity alignment"),
    ]
    if case.cavity_type in {"linear", "ring", "bow-tie", "custom"}:
        base.extend(
            [
                ("optic", "Input mirror", str(parameters.get("input_mirror", "coating/ROC TBD")), "Cavity input optic"),
                ("optic", "Output coupler", str(parameters.get("output_coupler", "transmission TBD")), "Cavity output optic"),
                ("crystal", "Gain medium", str(parameters.get("gain_medium", "material/length TBD")), "Laser gain element"),
            ]
        )
    return [
        {
            "case_id": case.id,
            "module_id": module_id,
            "category": category,
            "name": name,
            "specification": specification,
            "quantity": 1,
            "unit": "pcs",
            "purpose": purpose,
            "required": True,
            "owned": False,
            "procurement_status": "needed",
            "source": "agent_generated",
        }
        for category, name, specification, purpose in base
    ]


@router.post("/{case_id}/modules", response_model=CaseModuleResponse, status_code=status.HTTP_201_CREATED)
async def create_case_module(
    case_id: int,
    payload: CaseModuleCreate,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Create an optional workflow module for a case."""
    case = _get_case_or_404(db, case_id)
    assert_case_edit(db, case, principal)
    module = CaseModule(
        case_id=case_id,
        module_type=payload.module_type,
        title=payload.title or MODULE_LABELS[payload.module_type],
        status="draft",
        config_json=payload.config_json,
        result_json={},
    )
    db.add(module)
    db.flush()
    record_audit(db, action="case_module.create", resource_type="case_module", resource_id=str(module.id))
    db.commit()
    db.refresh(module)
    return module


@router.get("/{case_id}/modules", response_model=list[CaseModuleResponse])
async def list_case_modules(
    case_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """List all optional workflow modules for a case."""
    case = _get_case_or_404(db, case_id)
    assert_case_view(db, case, principal)
    return db.query(CaseModule).filter(CaseModule.case_id == case_id).order_by(CaseModule.created_at.desc()).all()


@router.get("/modules/{module_id}", response_model=CaseModuleResponse)
async def get_case_module(
    module_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Get one case module."""
    module = _get_module_or_404(db, module_id)
    _assert_module_view(db, module, principal)
    return module


@router.patch("/modules/{module_id}", response_model=CaseModuleResponse)
async def update_case_module(
    module_id: int,
    payload: CaseModuleUpdate,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Update module metadata, config, or result JSON."""
    module = _get_module_or_404(db, module_id)
    _assert_module_edit(db, module, principal)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(module, field, value)
    record_audit(db, action="case_module.update", resource_type="case_module", resource_id=str(module.id))
    db.commit()
    db.refresh(module)
    return module


@router.delete("/modules/{module_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_case_module(
    module_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Delete a module and its owned files."""
    module = _get_module_or_404(db, module_id)
    _assert_module_edit(db, module, principal)
    module_dir = os.path.abspath(os.path.join(settings.upload_dir, "case_modules", str(module.id)))
    if os.path.isdir(module_dir):
        shutil.rmtree(module_dir)
    record_audit(db, action="case_module.delete", resource_type="case_module", resource_id=str(module.id))
    db.delete(module)
    db.commit()
    return None


@router.post("/modules/{module_id}/files", response_model=CaseModuleFileResponse, status_code=status.HTTP_201_CREATED)
async def upload_module_file(
    module_id: int,
    file_role: str = "input",
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Upload an input or reference file to a case module."""
    module = _get_module_or_404(db, module_id)
    _assert_module_edit(db, module, principal)
    _, filepath = _module_upload_path(module.id, file.filename or "")
    content = await file.read()
    if len(content) > settings.max_upload_size:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="文件超过大小上限(50MB)")
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, "wb") as handle:
        handle.write(content)
    item = CaseModuleFile(
        module_id=module.id,
        filename=os.path.basename(file.filename or "module-file"),
        filepath=filepath,
        file_type=file.content_type,
        file_role=file_role,
        content_hash=hashlib.sha256(content).hexdigest(),
        metadata_json={},
    )
    module.status = "ready" if file_role == "input" and module.status == "draft" else module.status
    db.add(item)
    db.flush()
    record_audit(db, action="case_module.file.upload", resource_type="case_module_file", resource_id=str(item.id))
    db.commit()
    db.refresh(item)
    return item


@router.get("/module-files/{file_id}")
def download_module_file(
    file_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Download a module input or output file."""
    item = db.query(CaseModuleFile).filter(CaseModuleFile.id == file_id).first()
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Module file {file_id} does not exist")
    _assert_module_view(db, item.module, principal)
    return download_file(db, item, "case_module_file", item.created_at)


@router.put("/module-files/{file_id}/original", response_model=CaseModuleFileResponse)
def restore_module_file(file_id: int, file: UploadFile = File(...), db: Session = Depends(get_db),
                        principal: Principal = Depends(get_current_principal)):
    item = db.get(CaseModuleFile, file_id)
    if item is None:
        raise HTTPException(404, "原件记录不存在。")
    _assert_module_edit(db, item.module, principal)
    return restore_file(db, item, file, settings.max_upload_size, "case_module_file", principal)


@router.post("/modules/{module_id}/run", response_model=CaseModuleResponse)
async def run_case_module(
    module_id: int,
    payload: ModuleRunRequest = ModuleRunRequest(),
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Run the module-specific analysis or generation workflow."""
    module = _get_module_or_404(db, module_id)
    _assert_module_edit(db, module, principal)
    if (module.result_json or {}).get("archive_origin") == "reviewed_search_snapshot":
        raise HTTPException(409, "这是已收藏的检索快照。请新建文献检索，不覆盖已审阅的文献记录。")
    # A non-empty payload REPLACES the stored config: the frontend form is
    # pre-filled from the stored config and sends the complete effective set,
    # so merging would make a cleared field impossible to ever clear (the old
    # value would silently win on every re-run). An empty payload re-runs with
    # the stored config unchanged.
    if payload.config_json:
        config = dict(payload.config_json)
    else:
        config = _merge_config(module)
    if module.module_type == "stability":
        result = _run_stability(module, db, config)
    elif module.module_type == "spectrum":
        result = _analyze_spectrum(module)
    elif module.module_type == "beam_profile":
        result = _analyze_beam_profile(module)
    elif module.module_type in PHYSICS_MODULE_TYPES:
        case = _get_case_or_404(db, module.case_id)
        result = _run_physics_module(module, case, config)
    elif module.module_type == "component_match":
        case = _get_case_or_404(db, module.case_id)
        stored_req = (case.parameters or {}).get("component_requirement")
        merged = {**(stored_req if isinstance(stored_req, dict) else {}), **(config or {})}
        result = evaluate_candidates(db, merged)
    elif module.module_type == "power_curve":
        result = _run_power_curve(module, db, config)
    elif module.module_type == "literature_search":
        case = _get_case_or_404(db, module.case_id)
        # Plain dict only across the thread boundary — never the ORM object or
        # the Session. to_thread because this is the app's only third-party
        # network call and must not block the event loop for its ~8s timeout.
        case_params = {"title": case.title, "goal": case.goal,
                       "parameters": case.parameters or {}}
        result = await asyncio.to_thread(run_literature_search, config, case_params)
    elif module.module_type == "components":
        case = _get_case_or_404(db, module.case_id)
        existing = db.query(CaseComponentItem).filter(CaseComponentItem.module_id == module.id).count()
        if existing == 0:
            for item in _component_seed_items(case, module.id):
                db.add(CaseComponentItem(**item))
        result = {"status": "completed", "summary": "Case component list generated from case context.", "generated_items": existing or 8}
    else:
        result = {"status": "failed", "message": f"不支持的模块类型 {module.module_type}"}

    module.config_json = config
    module.result_json = result
    module.status = "completed" if result.get("status") == "completed" else result.get("status", "failed")
    if payload.save_generated_content:
        generated = _save_module_generated_content(db, module, result)
        # A NEW dict, not an in-place mutation: the helper's flush already
        # serialized the old object, and reassigning the SAME object is not a
        # change SQLAlchemy can see — the id would silently never persist.
        result = {**result, "generated_content_id": generated.id}
        module.result_json = result
    record_audit(db, action="case_module.run", resource_type="case_module", resource_id=str(module.id))
    db.commit()
    db.refresh(module)
    return module


@router.get("/{case_id}/components", response_model=list[CaseComponentItemResponse])
async def list_component_items(
    case_id: int,
    module_id: int | None = None,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """List component/procurement items for one case."""
    case = _get_case_or_404(db, case_id)
    assert_case_view(db, case, principal)
    query = db.query(CaseComponentItem).filter(CaseComponentItem.case_id == case_id)
    if module_id is not None:
        query = query.filter(CaseComponentItem.module_id == module_id)
    return query.order_by(CaseComponentItem.category, CaseComponentItem.name).all()


@router.post("/{case_id}/components", response_model=CaseComponentItemResponse, status_code=status.HTTP_201_CREATED)
async def create_component_item(
    case_id: int,
    payload: CaseComponentItemCreate,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Add one component/procurement item to a case."""
    case = _get_case_or_404(db, case_id)
    assert_case_edit(db, case, principal)
    item = CaseComponentItem(case_id=case_id, **payload.model_dump())
    db.add(item)
    db.flush()
    record_audit(db, action="case_component.create", resource_type="case_component_item", resource_id=str(item.id))
    db.commit()
    db.refresh(item)
    return item


@router.patch("/components/{item_id}", response_model=CaseComponentItemResponse)
async def update_component_item(
    item_id: int,
    payload: CaseComponentItemUpdate,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Update one component/procurement item."""
    item = db.query(CaseComponentItem).filter(CaseComponentItem.id == item_id).first()
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Component item {item_id} does not exist")
    case = _get_case_or_404(db, item.case_id)
    assert_case_edit(db, case, principal)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(item, field, value)
    if payload.owned is True:
        item.procurement_status = "owned"
    record_audit(db, action="case_component.update", resource_type="case_component_item", resource_id=str(item.id))
    db.commit()
    db.refresh(item)
    return item


@router.delete("/components/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_component_item(
    item_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Delete one component/procurement item."""
    item = db.query(CaseComponentItem).filter(CaseComponentItem.id == item_id).first()
    if not item:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Component item {item_id} does not exist")
    case = _get_case_or_404(db, item.case_id)
    assert_case_edit(db, case, principal)
    record_audit(db, action="case_component.delete", resource_type="case_component_item", resource_id=str(item.id))
    db.delete(item)
    db.commit()
    return None


@router.get("/{case_id}/components/procurement.csv")
async def export_procurement_csv(
    case_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Export not-owned component items as a procurement CSV."""
    case = _get_case_or_404(db, case_id)
    assert_case_view(db, case, principal)
    items = (
        db.query(CaseComponentItem)
        .filter(CaseComponentItem.case_id == case_id, CaseComponentItem.owned == False)  # noqa: E712
        .order_by(CaseComponentItem.category, CaseComponentItem.name)
        .all()
    )
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["category", "name", "specification", "quantity", "unit", "purpose", "vendor", "part_number", "status", "notes"])
    for item in items:
        writer.writerow([
            item.category,
            item.name,
            item.specification,
            item.quantity,
            item.unit,
            item.purpose,
            item.vendor,
            item.part_number,
            item.procurement_status,
            item.notes,
        ])
    # UTF-8 BOM: without it Excel decodes the Chinese cells as GBK mojibake.
    return Response(
        content="\ufeff" + buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="case-{case_id}-procurement.csv"'},
    )


@router.get("/{case_id}/components/bom.csv")
async def export_bom_csv(
    case_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_current_principal),
):
    """Export ALL component items — owned included — as the full BOM (泵表).

    The procurement export above deliberately filters to not-owned items; a
    teardown BOM is the opposite case, where every part is already in the
    machine. Chinese headers because the deliverable is an Excel sheet handed
    to the advisor, not a machine-readable interchange file.
    """
    case = _get_case_or_404(db, case_id)
    assert_case_view(db, case, principal)
    items = (
        db.query(CaseComponentItem)
        .filter(CaseComponentItem.case_id == case_id)
        .order_by(CaseComponentItem.category, CaseComponentItem.name)
        .all()
    )
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["类别", "名称", "规格/参数", "数量", "单位", "用途",
                     "是否已有", "采购状态", "品牌/供应商", "型号", "备注"])
    for item in items:
        writer.writerow([
            item.category,
            item.name,
            item.specification,
            item.quantity,
            item.unit,
            item.purpose,
            "是" if item.owned else "否",
            item.procurement_status,
            item.vendor,
            item.part_number,
            item.notes,
        ])
    return Response(
        content="\ufeff" + buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="case-{case_id}-bom.csv"'},
    )
