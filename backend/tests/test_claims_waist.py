"""A waist label can follow the radius in a list of optical parameters."""
import pytest

from app.workbench.service import _calculated_values, validate_finish


def check(statement, *, tool="analyze_optical_system", status="completed"):
    analysis = {
        "status": status,
        "wavelength_nm": 650.,
        "input": {"q_real_mm": 0., "radius_mm": 1.},
        "waists": [{"radius_mm": .02068571548445}],
        "system": {"elements": [{"focal_mm": 100.}, {"length_mm": 120.}]},
    }
    output = ({"analysis": analysis, "project": {"waist_radius_mm": 100.}}
              if tool == "save_optical_project" else analysis)
    values = _calculated_values(tool, output)
    request = dict(status="completed", summary="已保存计算结果。", evidence_tool_call_ids=[1],
                   facts=[dict(kind="calculated", statement=statement)])
    return validate_finish(request, {1: "completed"}, tools={1: tool},
                           quantities={1: values} if values is not None else {})


def test_saved_model_can_only_cite_its_completed_analysis():
    statement = "采用 650 nm 波长、1.0 mm 入射高斯束腰半径、M²=1 和 100 mm 薄透镜。"
    tool = "save_optical_project"
    assert check(statement, tool=tool).status == "completed"
    assert check(statement, tool=tool, status="partial").status == "partial"
    assert check("束腰半径为 100 mm。", tool=tool).status == "partial"
    assert _calculated_values(tool, {"project": {"waist_radius_mm": 1.}}) is None


@pytest.mark.parametrize("statement", [
    "采用 650 nm 波长、1.0 mm 入射高斯束腰半径、M²=1 和 100 mm 薄透镜，透镜后空气段长 120 mm。",
    "650 nm 波长，20.686 µm 束腰半径，瑞利长度 2.068 mm。",
    "650 nm wavelength, 1.0 mm input Gaussian waist radius, 100 mm lens.",
])
def test_trailing_waist_label_belongs_to_the_previous_value(statement):
    result = check(statement)
    assert result.status == "completed"
    assert result.facts[0].statement == statement


@pytest.mark.parametrize("statement", [
    "采用 650 nm 波长、2.0 mm 入射高斯束腰半径、M²=1 和 100 mm 薄透镜。",
    "采用 532 nm 波长、1.0 mm 入射高斯束腰半径、M²=1 和 100 mm 薄透镜。",
    "650 nm 波长，20.687 µm 束腰半径，瑞利长度 2.068 mm。",
    "650 nm wavelength, 2.0 mm input Gaussian waist radius, 100 mm lens.",
    "100 mm 束腰半径。",
    "1.0 mm 束腰半径为 100 mm。",
    "1.0 mm 入射高斯束腰半径、输出束腰半径为 100 mm。",
    "1.0 mm 入射高斯束腰半径、输出功率 100 W。",
])
def test_trailing_label_still_requires_the_correct_quantity_and_scope(statement):
    result = check(statement)
    assert result.status == "partial"
    assert statement not in result.model_dump_json()
