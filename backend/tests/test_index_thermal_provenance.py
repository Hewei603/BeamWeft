"""Provenance of index_info must separate a spectral fit from thermal coverage."""
import math

import pytest

from app.physics.materials import index_info, index_of
from app.physics.ultrafast import compress
from app.workbench.ultrafast import Compressor


@pytest.mark.parametrize("material", ["fused_silica", "mgo_ln_e", "air", "gdvo4_o", "nbk7"])
@pytest.mark.parametrize("bad", [-math.inf, -500.0, -273.15, math.nan, math.inf])
def test_index_report_explains_invalid_temperature(material, bad):
    info = index_info(material, 850.0, bad)
    assert math.isnan(info.n) and math.isnan(info.k) and info.in_range is False
    assert "温度" in info.temperature_note and "绝对零度" in info.temperature_note
    assert info.confidence == "invalid"
    with pytest.raises(ValueError, match="温度"):
        index_of(material, 850.0, bad)


@pytest.mark.parametrize("material,reference,basis", [
    ("fused_silica", 20.0, "线性热光"),
    ("gdvo4_o", 23.0, "线性热光"),
    ("air", 20.0, "缺少热光"),
    ("nbk7", 20.0, "缺少热光"),
    ("mgo_ln_e", 20.0, "温度项"),
])
@pytest.mark.parametrize("temp", [-210.0, -39.0, 0.0, 20.0, 23.0, 40.0, 500.0])
def test_temperature_qualification_matches_optical_calculation(material, reference, basis, temp):
    info = index_info(material, 850.0, temp)
    assert info.n == index_of(material, 850.0, temp).real
    el = dict(kind="material", material=material, temperature_c=temp, length_mm=0.1, n2_m2_per_w=0.0)
    out = compress(Compressor(wavelength_nm=850.0, elements=[el, el]))
    if temp == reference:
        assert not info.temperature_note
    else:
        assert basis in info.temperature_note and "未核实" in info.temperature_note
        assert material in info.temperature_note and str(temp) in info.temperature_note
        assert info.confidence != "high"
        assert out["warnings"].count(info.temperature_note) == 1


def test_wavelength_warning_is_independent_of_temperature_warning():
    info = index_info("fused_silica", 3800.0, -10.0)
    assert math.isfinite(info.n) and info.in_range is False
    el = dict(kind="material", material="fused_silica", temperature_c=-10.0)
    result = compress(Compressor(wavelength_nm=3800.0, elements=[el]))
    assert any("3800 nm" in note and "超出" in note for note in result["warnings"])
    assert info.temperature_note in result["warnings"]

