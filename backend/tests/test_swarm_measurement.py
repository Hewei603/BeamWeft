"""Scientific red-team regressions for calibrated measurements, using synthetic data only."""
import math
from io import BytesIO

import pytest

from app.physics.laser_metrics import fit_power_curve
from app.physics.measurement_data import read_named_csv_columns
from app.workbench import tools


def _read(raw, **kwargs):
    return read_named_csv_columns(BytesIO(raw.encode("utf-8-sig")), **kwargs)


@pytest.mark.parametrize("raw,kwargs,issue", [
    ("pump_W,output_mW,output_mW\n1,20,200", {"x_column": "pump_W", "y_column": "output_mW"}, "重复"),
    ("pump_W,output_W\n1,0,2", {}, "第 2 行"),
    ("pump_W,output_W,notes\n1,2", {"x_column": "pump_W", "y_column": "output_W"}, "第 2 行"),
    ("pump_W,output_nW\n1,2", {}, "nW"),
    ("pump_W,output_dBm\n1,2", {}, "dBm"),
    ("pump_W,output_mm\n1,2", {}, "mm"),
    ("pump_W,output_MW\n1,2", {}, "MW"),
    ("pump_W,output (W/cm²)\n1,2", {}, "W/cm²"),
    ("pump_W,output (W cm⁻²)\n1,2", {}, "cm⁻²"),
    ("pump_W,output mW mm⁻²\n1,2", {}, "mm⁻²"),
    ("pump_W,output (W m−2)\n1,2", {}, "m−2"),
    ("pump_W,output (W m-2)\n1,2", {}, "m-2"),
    ("pump_W,output_mW [W]\n1,2", {}, "单位"),
    ("pump_W,output_mW\n1,2", {"y_unit": "W"}, "单位"),
    ('pump_W,output_mW\n1,"2', {}, "第 2 行"),
])
def test_reject_ambiguous_rows_or_units_before_fitting(raw, kwargs, issue):
    with pytest.raises(ValueError, match=issue):
        _read(raw, **kwargs)


@pytest.mark.parametrize("symbol", ["µ", "μ", "u"])
def test_reordered_columns_and_micro_aliases(symbol):
    x, y, meta = _read(f"index;output [{symbol}W];pump_mW\n1;5;10", y_unit="µW")
    assert x == pytest.approx([0.01])
    assert y == pytest.approx([5e-6])
    assert meta["ignored_index_columns"] == ["index"]


@pytest.mark.parametrize("name", ["diameter_um", "直径 (μm)", "光斑直径（μm）", "beam_diam_µm", "D4σ_um", "d4sigma_um"])
def test_diameter_conversion_is_shared_with_the_overlay_reader(name):
    x, y, meta = _read(f"z_cm,{name}\n-2,400", x_kind="length", y_kind="length", role="caustic")
    assert x == [-20]
    assert y == pytest.approx([.2])
    assert meta["width_kind"].startswith("diameter")
    assert meta["width_kind_source"] == "header"
    assert meta["y_scale_to_canonical"] == pytest.approx(.0005)


@pytest.mark.parametrize("name", ["w_t_um", "w_s_um", "beam_w_t_um", "beam_w_s_um"])
def test_beam_axis_qualifiers_are_not_misread_as_units(name):
    x, y, meta = _read(f"z（mm）,{name}\n-20,200", x_kind="length", y_kind="length", role="caustic")
    assert x == [-20]
    assert y == pytest.approx([.2])
    assert meta["width_kind"] == "radius"


def test_unspecified_units_need_a_visible_assumption_and_hash_index_is_not_a_comment():
    x, y, meta = _read("# lab note\n#,pump,output\n1,30,5")
    assert (x, y) == ([30], [5])
    assert meta["ignored_index_columns"] == ["#"]
    assert len(meta["warnings"]) == 2
    assert meta["x_unit_source"] == meta["y_unit_source"] == "default"


def _run_study(client, root, name, args):
    study, provider = tools.STUDIES[name]
    return client.post(root + "/studies/run/" + name,
                       json={"version": study.version, "provider": provider, "inputs": args})


def test_archived_diameter_recovers_analytic_m2_and_explicit_override_is_distinct(client):
    root = "/api/cases/" + str(client.post("/api/cases", json={"title": "合成直径读数"}).json()["id"])
    raw = "z_mm,diameter_um\n" + "\n".join(
        f"{z},{2000 * math.hypot(.2, .01 * z)}" for z in range(-100, 101, 10)
    )
    attachment = client.post(root + "/attachments", files={"file": ("d.csv", raw.encode())}).json()["id"]
    args = {"data_file": {"attachment_id": attachment}, "wavelength_nm": 1064, "medium_n": 1}
    results = []
    for fields in ({}, {"width_kind": "diameter"}, {"width_kind": "radius"}):
        response = _run_study(client, root, "fit_beam_caustic", {**args, **fields})
        assert response.is_success, response.text
        results.append(response.json())
    auto, diameter, override = results
    expected = math.pi * .2 * .01 / .001064
    for result in (auto, diameter):
        assert result["waist_radius_mm"] == pytest.approx(.2)
        assert result["m2"] == pytest.approx(expected)
        assert result["data"]["radius_mm"][10] == pytest.approx(.2)
    assert override["waist_radius_mm"] == pytest.approx(.4)
    assert override["m2"] == pytest.approx(4 * expected)
    assert any("直径" in warning for warning in override["warnings"])
    assert auto["study_record"]["id"] != override["study_record"]["id"]
    assert auto["study_record"]["originals"] == override["study_record"]["originals"]
    repeated = _run_study(client, root, "fit_beam_caustic", args).json()
    assert repeated["study_record"]["id"] == auto["study_record"]["id"]


def test_inline_fields_are_canonical_and_cannot_silently_discard_csv_conversions(client):
    root = "/api/cases/" + str(client.post("/api/cases", json={"title": "合成数组"}).json()["id"])
    power = {"pump_w": [1, 2, 3], "output_w": [0, 10, 20], "pump_basis": "incident", "output_unit": "mW"}
    assert _run_study(client, root, "fit_power_curve", power).status_code == 422
    widths = {"z_mm": [-1, 0, 1], "radius_mm": [.3, .2, .3], "width_kind": "diameter"}
    assert _run_study(client, root, "fit_beam_caustic", widths).status_code == 422


@pytest.mark.parametrize("pump_factor,output_factor", [(1e-6, 1e-6), (1., 1e-6)])
def test_fit_retains_sub_milliwatt_measurements(pump_factor, output_factor):
    pump = [n * pump_factor for n in range(7)]
    output = [max(0, n - 2) * .25 * output_factor for n in range(7)]
    fit = fit_power_curve(pump, output)
    slope = .25 * output_factor / pump_factor
    assert fit["threshold_pump"] == pytest.approx(2 * pump_factor)
    assert fit["slope_efficiency"] == pytest.approx(slope)
    assert fit["slope_efficiency_pct"] == pytest.approx(100 * slope)
    assert fit["fit_line"]["a"] == pytest.approx(slope)
    assert fit["max_output"] == pytest.approx(output_factor)


@pytest.mark.parametrize("header,config", [
    ("pump_μW,output_uW\n", {}), ("", {"pump_unit": "μW", "output_unit": "uW"}),
    ("x,y\n", {"pump_unit": "μW", "output_unit": "uW"}),
    ("x/μW,y/µW\n", {}),
])
def test_legacy_power_module_keeps_units_and_nonzero_samples(client, header, config):
    root = "/api/cases/" + str(client.post("/api/cases", json={"title": "合成微瓦测量"}).json()["id"])
    module = client.post(root + "/modules", json={"module_type": "power_curve", "config_json": config}).json()
    path = f"/api/cases/modules/{module['id']}"
    raw = header + "0,0\n1,0\n2,0\n3,.25\n4,.5\n5,.75\n6,1\n"
    upload = client.post(path + "/files", files={"file": ("power.csv", raw.encode(), "text/csv")})
    assert upload.is_success, upload.text
    result = client.post(path + "/run", json={"config_json": {}}).json()["result_json"]
    assert result["status"] == "completed", result
    assert result["data"]["output"][-1] == pytest.approx(1e-6)
    assert result["fit"]["threshold_pump"] == pytest.approx(2e-6)
    assert result["fit"]["slope_efficiency"] == pytest.approx(.25)
