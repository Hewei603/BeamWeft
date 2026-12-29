import pytest
from app.workbench.service import validate_finish, _reported_quantities


@pytest.mark.parametrize("name", ["list_inventory", "read_inventory_item", "search_knowledge", "search_literature"])
def test_lookup_cannot_establish_a_calculated_output(name):
    raw = {"status": "completed", "summary": "输出 99 W", "evidence_tool_call_ids": [4],
           "facts": [{"kind": "calculated", "statement": "输出 99 W"}]}
    result = validate_finish(raw, {4: "completed"}, tools={4: name})
    assert result.status == "partial"
    assert result.facts[0].kind == "hypothesis"
    assert "未经验证" in result.summary
    assert raw["facts"][0]["kind"] == "calculated"
    raw["facts"][0]["kind"] = "document"
    assert validate_finish(raw, {4: "completed"}, tools={4: name}).status == "completed"


def test_calculated_result_with_solver_evidence_can_complete():
    result = validate_finish({"status": "completed", "summary": "有计算记录", "evidence_tool_call_ids": [7],
                              "facts": [{"kind": "calculated", "statement": "不稳定"}]},
                             {7: "completed"}, tools={7: "analyze_optical_system"})
    assert result.status == "completed" and result.facts[0].kind == "calculated"


@pytest.mark.parametrize("name", ["read_tool_result", "read_beam_studies", "analyze_optical_system"])
def test_lookup_or_geometry_alone_cannot_confirm_watts(name):
    raw = dict(status="completed", summary="Calculated output power is 47.5 W.", evidence_tool_call_ids=[1])
    result = validate_finish(raw, {1: "completed"}, tools={1: name}, quantities={1: ()})
    assert result.status == "partial" and "47.5 W" not in result.summary
    assert raw["summary"].endswith("47.5 W.")


def test_reported_power_uses_cited_result_not_pump_or_another_tool():
    data = {"inputs": {"output_w": 8}, "pump_w": 8, "rows": [{"output_w": 0.012349}]}
    values = tuple(_reported_quantities(data))
    assert values == (("W", "", 0.012349),)
    for claim, expected in [("输出功率约为 12.35 mW", "completed"), ("Output power is 8 W", "partial")]:
        result = validate_finish(dict(status="completed", summary=claim, evidence_tool_call_ids=[2]),
                                 {1: "completed", 2: "completed"}, tools={1: "coupled_laser_scan", 2: "coupled_laser_scan"},
                                 quantities={1: (("W", "", 8),), 2: values})
        assert result.status == expected


def test_self_described_explanation_cannot_confirm_power():
    result = validate_finish(dict(status="completed", summary="输出功率为 18 瓦", explanation_only=True), {}, tools={})
    assert result.status == "partial"


@pytest.mark.parametrize("text,expected", [
    ("Port 3 output power is 1 W.", "completed"), ("端口3输出功率为1000 mW", "completed"),
    ("Port 3 output power is 3 W.", "partial"), ("端口4输出功率为1瓦", "partial"),
    ("Calculated waist radius is 71 mm.", "partial"), ("Calculated waist radius is 167.062 µm.", "completed"),
    ("At 1550 nm the waist radius is 167.062 µm.", "completed"),
    ("4 W input gives port 3 output power 1 W and port 4 output power 3 W.", "completed"),
    ("P_out = 47.5 W.", "partial"),
    ("I expect 3 W at port 3.", "partial"), ("I expect 1 W at port 3.", "completed"),
    ("束腰处的 1/e² 光斑半径为 503 μm。", "partial"),
    ("束腰处的 1/e² 光斑半径为 167.062 μm。", "completed"),
])
def test_scalars_are_bound_to_observable_and_port(text, expected):
    ports = {"ports": [{"port": "3", "outgoing_w": 1.}, {"port": "4", "outgoing_w": 3.}]}
    optic = {"input": {"radius_mm": .1670622812, "q_real_mm": 0.}}
    raw = dict(status="completed", summary=text, evidence_tool_call_ids=[1, 2],
               facts=[dict(kind="calculated", statement=text)])
    out = validate_finish(raw, {1: "completed", 2: "completed"},
                          tools={1: "solve_port_network", 2: "analyze_optical_system"},
                          quantities={1: tuple(_reported_quantities(ports)), 2: tuple(_reported_quantities(optic))})
    assert out.status == expected


def test_power_in_geometry_summary_without_structured_fact():
    result = validate_finish(dict(status="completed", evidence_tool_call_ids=[1],
                                  summary="The resonator will deliver 225 mW of optical power."),
                             {1: "completed"}, tools={1: "analyze_optical_system"}, quantities={1: ()})
    assert result.status == "partial" and "225 mW" not in result.summary
