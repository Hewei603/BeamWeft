"""Filterable library snapshot for a workspace. No inventory or model writes."""

import csv
from io import StringIO
from pathlib import PureWindowsPath
import unicodedata

from sqlalchemy import func
from sqlalchemy.orm import selectinload

from ..auth.acl import assert_case_view
from ..models import InventoryItem, InventoryLoan
from .component_models import LibraryQuery, library


# Keep the inventory workbook's first ten columns in order. Location and
# custodian stay blank. Additional columns preserve units and stable identities.
_WORKBOOK = "序号 物料名称 S1镀膜 S2镀膜 规格 焦距或曲率半径 数量 存放地 保管人 厂商".split()
_ITEM = (
    "category material diameter_mm thickness_mm roc_mm roc_is_flat focal_length_mm "
    "cut_axis cut_angle_theta_deg cut_angle_phi_deg doping_pct effective_condition parse_confidence"
).split()
_MODEL = "model_revision_id family version representation wavelength_nm network_wavelength_nm length_mm".split()


def _cell(value):
    # Text from a workbook, model or filename can contain spreadsheet formulas.
    # Typed numbers (including signed optical powers/radii) stay numeric.
    if not isinstance(value, str):
        return value
    value = " ".join(value.replace("\x00", "").replace("\t", " ").splitlines())
    probe = unicodedata.normalize("NFKC", value).lstrip(" \ufeff\u200b")
    return "'" + value if probe.startswith(("=", "+", "-", "@")) else value


def _coating(band):
    spectrum = f"{band.wl_min_nm:g}"
    if band.wl_max_nm != band.wl_min_nm:
        spectrum += f"-{band.wl_max_nm:g}"
    result = f"{band.function}@{spectrum}nm"
    if band.value_pct is not None:
        result += f" {band.value_type or ''}{band.comparator or ''}{band.value_pct:g}%"
    return result


def _stock(item, loaned):
    coatings = {"S1": [], "S2": []}
    for band in sorted(item.coatings, key=lambda row: row.id):
        for face in coatings:
            if band.surface in (face, "both"):
                coatings[face].append(_coating(band))
    size = [item.dimensions, item.cut_axis]
    for value, label, unit in (
        (item.diameter_mm, "D=", "mm"), (item.thickness_mm, "厚度", "mm"),
        (item.cut_angle_theta_deg, "θ=", "°"), (item.cut_angle_phi_deg, "φ=", "°"),
        (item.doping_pct, "", "%掺杂"),
    ):
        if value is not None:
            size.append(f"{label}{value:g}{unit}")
    optics = ["平镜"] if item.roc_is_flat else []
    if item.roc_mm is not None:
        optics.append(f"R={item.roc_mm:g}mm")
    if item.focal_length_mm is not None:
        optics.append(f"F={item.focal_length_mm:g}mm")
    return {
        "kind": "inventory", "inventory_id": item.id,
        "物料名称": item.name, "规格": " ".join(filter(None, size)),
        "焦距或曲率半径": " ".join(optics), "数量": item.quantity, "厂商": item.vendor,
        "S1镀膜": "; ".join(coatings["S1"]), "S2镀膜": "; ".join(coatings["S2"]),
        "source_file": PureWindowsPath(item.source_file or "").name,
        "on_loan_qty": loaned, "available_qty": max(0., float(item.quantity or 0) - loaned),
        **{key: getattr(item, key) for key in _ITEM},
    }


def _rows(db, principal):
    # Physical stock is shared across projects. Use only aggregate loan quantities.
    loans = dict(db.query(InventoryLoan.item_id, func.sum(InventoryLoan.quantity))
                 .filter(InventoryLoan.returned_at.is_(None)).group_by(InventoryLoan.item_id).all())
    items = db.query(InventoryItem).options(selectinload(InventoryItem.coatings)).order_by(InventoryItem.id)
    for item in items.yield_per(200):
        yield _stock(item, loans.get(item.id, 0))

    # The owner-scoped library is a version index. A model never implies stock.
    before = None
    while True:
        page = library(db, principal, LibraryQuery(before_id=before, limit=100))
        for entry in page["models"]:
            yield {"kind": "component_model", "物料名称": entry["name"],
                   "规格": " · ".join(entry["element_names"]), **{key: entry.get(key) for key in _MODEL}}
        before = page["next_before_id"]
        if before is None:
            return


def inventory_export(db, case, principal) -> tuple[str, int]:
    """Return CSV text (no BOM) and the number of entries, excluding the header."""
    assert_case_view(db, case, principal)
    output = StringIO(newline="")
    columns = _WORKBOOK + ["kind", "inventory_id", "source_file", "on_loan_qty", "available_qty"] + _ITEM + _MODEL
    writer = csv.DictWriter(output, fieldnames=columns, quoting=csv.QUOTE_ALL)
    writer.writeheader()
    count = 0
    for count, row in enumerate(_rows(db, principal), 1):
        writer.writerow({"序号": count, **{key: _cell(value) for key, value in row.items()}})
    return output.getvalue(), count
