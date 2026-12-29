"""Absolute temperature, thermal model scope, and provenance of the nonlinear index."""
import math

import pytest

from app.models import GeneratedContent
from app.physics.materials import index_info, index_of
from app.physics.ultrafast import compress, prism_dispersion
from app.workbench.ultrafast import Compressor, DispersionElement


@pytest.mark.parametrize("temp", [-300., -273.15, math.nan, -math.inf, math.inf])
def test_index_temperature_limit(temp):
    with pytest.raises(ValueError, match="温度"):
        index_of("fused_silica", 800., temp)
    with pytest.raises(ValueError, match="温度"):
        prism_dispersion("fused_silica", 800., temp, 1., 1.)
    info = index_info("fused_silica", 800., temp)
    assert math.isnan(info.n) and math.isnan(info.k) and not info.in_range
    with pytest.raises(ValueError, match="temperature_c"):
        DispersionElement(kind="material", temperature_c=temp)


@pytest.mark.parametrize("kind", ["material", "prism_pair"])
@pytest.mark.parametrize("temp", [-273.150001, -273.15, -273.149999, -190., -100., -40., 0., 10., 20., 65.])
def test_stored_temperature(client, db, kind, temp):
    cid = client.post("/api/cases", json={"title": "材料温区"}).json()["id"]
    element = {"kind": kind, "temperature_c": temp, "insertion_mm": 1., "length_mm": 1.}
    response = client.post(
        f"/api/cases/{cid}/studies/run/ultrafast_dispersion_compressor",
        json={"version": "1", "provider": "BeamWeft", "inputs": {"elements": [element]}},
    )
    records = db.query(GeneratedContent).filter(GeneratedContent.case_id == cid).all()
    if temp <= -273.15:
        assert response.status_code in (400, 422)
        assert "temperature_c" in response.text or "温度" in response.text
        assert records == []
        return
    assert response.status_code == 200
    output = response.json()
    assert output["status"] == "completed"
    assert len(records) == 1 and records[0].content["output"]["warnings"] == output["warnings"]
    warnings = output["warnings"]
    if temp == 20.:
        assert not warnings
    else:
        assert any("线性热光" in w and "未核实" in w and f"{temp} °C" in w for w in warnings)


@pytest.mark.parametrize("material", ["fused_silica", "yag", "sapphire_e", "sapphire_o"])
@pytest.mark.parametrize("kind", ["material", "prism_pair"])
def test_nonlinear_reference_disclosed_only_for_database_estimates(material, kind):
    el = dict(kind=kind, material=material, length_mm=1., insertion_mm=1.)
    for wavelength, custom in [(800., False), (1064., False), (1064., True)]:
        if custom:
            el["n2_m2_per_w"] = 1e-20
        out = compress(Compressor(wavelength_nm=wavelength, elements=[el, el]))
        assert out["b_integral_complete"] and out["b_integral_rad"] > 0.
        notes = [q for q in out["warnings"] if "n₂" in q]
        if wavelength == 800. or custom:
            assert not notes
        else:
            assert len(notes) == 1 and "800 nm" in notes[0] and "1064.0 nm" in notes[0]


def test_temperature_note_with_missing_or_nonlinear_model():
    for material, expected in [("air", "缺少热光修正"), ("mgo_ln_e", "内置的温度项")]:
        notes = compress(Compressor(elements=[dict(kind="material", material=material, temperature_c=48.)]))["warnings"]
        assert any(expected in q and "未核实" in q for q in notes)

