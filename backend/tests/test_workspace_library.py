import csv
from datetime import datetime
from io import StringIO

from fastapi import HTTPException
import pytest

from app.auth.security import Principal
from app.inventory.parser import parse_coating, parse_geometry
from app.models import (
    CaseComponentItem, CoatingSpec, ComponentModelRevision, ExperimentCase, InventoryItem, InventoryLoan,
)
from app.workbench.workspace_library import inventory_export


OWNER = Principal(actor="owner", role="user", user_id=4)


@pytest.fixture
def case(db):
    case = ExperimentCase(owner_id=4, visibility="private", title="Bench", cavity_type="other", goal="Relay")
    db.add(case)
    db.flush()
    return case


def test_snapshot_case_permission_and_no_procurement_rows(db, case):
    db.add(CaseComponentItem(case_id=case.id, name="Not in stock"))
    db.flush()
    with pytest.raises(HTTPException) as exc:
        inventory_export(db, case, Principal(actor="other", role="user", user_id=2))
    assert exc.value.status_code == 403
    csv_text, count = inventory_export(db, case, OWNER)
    assert count == 0
    assert len(csv_text.splitlines()) == 1
    assert "inventory_id" in csv_text and "Not in stock" not in csv_text


def test_stock_geometry_coatings_loans_and_private_fields(db, case):
    lens = InventoryItem(
        name='负透镜, 1"', category="lens", diameter_mm=25.4, focal_length_mm=-99.6, thickness_mm=4,
        quantity=3, location="private room", keeper="private keeper", condition_manual="damaged",
        condition_note="private note", source_file=r"C:\private\物料.xlsx", parse_notes=["private quote"],
        raw_spec="private raw", coatings=[
            CoatingSpec(surface="both", function="AR", wl_min_nm=920, wl_max_nm=988, value_type="R",
                        comparator="<", value_pct=0.1, raw_fragment="private original"),
            CoatingSpec(surface="S1", function="HT", wl_min_nm=1064, wl_max_nm=1064),
        ],
        loans=[
            InventoryLoan(borrower_name="private user", quantity=1),
            InventoryLoan(borrower_name="private return", quantity=2, returned_at=datetime(2026, 1, 1)),
        ],
    )
    crystal = InventoryItem(name="Yb:YAG", category="gain_crystal", source_file="手工录入", quantity=0,
                            doping_pct=0.8, cut_angle_theta_deg=0, parse_confidence="partial")
    db.add_all([lens, crystal])
    db.flush()
    text, count = inventory_export(db, case, OWNER)
    assert count == 2 and "private" not in text
    row, other = csv.DictReader(StringIO(text))
    assert row["kind"] == "inventory" and int(row["inventory_id"]) == lens.id
    assert row["物料名称"] == lens.name and row["source_file"] == "物料.xlsx"
    assert row["effective_condition"] == "damaged"
    assert [float(row[key]) for key in ("数量", "on_loan_qty", "available_qty")] == [3, 1, 2]
    assert float(row["focal_length_mm"]) == -99.6
    geometry = parse_geometry(row["规格"], row["焦距或曲率半径"])
    assert (geometry.diameter_mm, geometry.focal_length_mm, geometry.thickness_mm) == (25.4, -99.6, 4)
    assert len(parse_coating(row["S1镀膜"], "S1").bands) == 2
    (band,) = parse_coating(row["S2镀膜"], "S2").bands
    assert (band.wl_min_nm, band.wl_max_nm, band.value_pct) == (920, 988, 0.1)
    assert other["parse_confidence"] == "partial" and float(other["数量"]) == 0
    assert parse_geometry(other["规格"]).doping_pct == 0.8
    assert float(other["cut_angle_theta_deg"]) == 0 and other["cut_angle_phi_deg"] == ""


def test_paged_models_are_personal_and_do_not_claim_stock(db, case):
    for revision in range(1, 103):
        db.add(ComponentModelRevision(
            owner_key="user:4" if revision < 102 else "user:9", family="relay", version=revision,
            receipt=str(revision), snapshot={"name": "@Relay" if revision < 102 else "hidden",
                "note": "private source", "wavelength_nm": 955, "laws": [],
                "elements": [{"kind": "space", "name": "air", "length_mm": 8}]},
        ))
    db.flush()
    text, count = inventory_export(db, case, OWNER)
    assert count == 101 and "private" not in text and "hidden" not in text
    rows = list(csv.DictReader(StringIO(text)))
    assert [int(row["version"]) for row in rows] == list(range(101, 0, -1))
    assert len({row["model_revision_id"] for row in rows}) == 101
    assert all(row["kind"] == "component_model" and row["物料名称"] == "'@Relay" for row in rows)
    assert rows[0]["wavelength_nm"] == "955" and rows[0]["length_mm"] == "8"
    assert not rows[0]["数量"] and not rows[0]["inventory_id"]


def test_text_cells_are_not_spreadsheet_formulas(db, case):
    db.add(InventoryItem(category="other", name=' \t=1+2,"\n\r@X', vendor="\ufeff＋1",
                         source_file="-1.xlsx", material="\u200b@x"))
    db.flush()
    text, count = inventory_export(db, case, OWNER)
    (row,) = csv.DictReader(StringIO(text))
    assert count == 1 and len(text.splitlines()) == 2
    assert all(row[key].startswith("'") for key in ("物料名称", "厂商", "source_file", "material"))
