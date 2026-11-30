from app.study_api import StrictInput, Study
from app.workbench.parameter_summary import frozen_input_summary, numerical_input_summary


def test_parameter_receipt_distinguishes_supplied_default_linked_and_legacy_values():
    inputs = {"pump":0, "radii":[.2,.3], "temperature":300, "regime":"cw", "basis":"private original text", "secret":"sk-not-an-engineering-parameter"}
    schema = {"properties":{"pump":{"title":"入射泵浦 / W"}, "regime":{"enum":["cw","active_q"]}}}
    rows = numerical_input_summary(inputs,schema,authored={"pump":0,"regime":"cw"},connections={"temperature":{}})
    assert {row["field"] for row in rows} == {"pump","radii","temperature","regime"}
    by_field = {row["field"]:row for row in rows}
    assert by_field["pump"] == {"field":"pump","label":"入射泵浦 / W","value":0,"origin":"本次提供"}
    assert by_field["radii"]["origin"] == "方法默认"
    assert by_field["temperature"]["origin"] == "关联记录"
    assert numerical_input_summary({"pump":1},schema)[0]["origin"] == "历史记录"
    assert numerical_input_summary({"x":float('nan'),"samples":list(range(100))},{}) == []


def test_independent_plot_units_survive_the_public_study_contract_without_changing_legacy_chart():
    class Inputs(StrictInput):
        x: float = 1
    original = ("时间 / ns", "功率 / W", [("输出","wave.t","wave.p","lines")])
    method = Study("pulse","脉冲","1","测试声明",Inputs,lambda _: {},chart=original,
        plots={"能量":["泵浦 / W","能量 / mJ",[["脉冲","rows.*.pump","rows.*.energy","lines+markers"]]]})
    exported = method.describe("BeamWeft")
    assert exported["chart"] == original
    assert exported["plots"]["能量"][1] == "能量 / mJ"
    assert exported["plots"]["能量"][2][0][2] == "rows.*.energy"


def test_saved_system_report_is_an_opt_in_frozen_receipt_contract():
    from app.workbench.saved_thermal_cavity import SAVED_THERMAL_CAVITY
    from app.workbench.thermo_laser_study import COUPLED_LASER
    report = SAVED_THERMAL_CAVITY.describe("BeamWeft")["report"]
    assert report == {"kind":"laser_system", "layout":"inputs.layout", "conditions":"inputs.conditions", "rows":"output.rows"}
    assert "report" not in COUPLED_LASER.describe("BeamWeft")


def test_nested_schema_parameters_keep_leaf_provenance_and_exclude_untyped_metadata():
    from pydantic import Field
    from app.workbench.laser_dynamics_studies import ActiveQSwitch
    class Coupled(StrictInput):
        laser: ActiveQSwitch = Field(default_factory=ActiveQSwitch, title="激光动力学")
        metadata: dict = Field(default_factory=dict)
    inputs = Coupled(laser={"lifetime_us":240},metadata={"secret":123}).model_dump()
    rows = numerical_input_summary(inputs,Coupled.model_json_schema(),authored={"laser":{"lifetime_us":240}})
    fields = {r["field"]:r for r in rows}
    assert fields["laser.lifetime_us"]["origin"] == "本次提供"
    assert fields["laser.emission_cm2"]["origin"] == "方法默认"
    assert "µs" in fields["laser.lifetime_us"]["label"]
    assert "laser.q_opening_ns" in fields
    assert "laser.basis" not in fields
    assert "metadata.secret" not in fields
    linked = numerical_input_summary(inputs,Coupled.model_json_schema(),authored={},connections={"laser":{}})
    assert all(r["origin"] == "关联记录" for r in linked if r["field"].startswith("laser."))


def test_cascade_parameters_select_the_actual_discriminated_branch():
    from app.workbench.nonlinear_power import NonlinearCascade
    inputs = {"stages":[
        {"model":{"process":"shg","fundamental_nm":1064,"d_eff_pm_per_v":2.1,"valid_temperature_c":[20,30]},"ports":["ir","green"]},
        {"model":{"process":"sfg","first_nm":1064,"second_nm":532,"n_sum":1.9},"ports":["ir","green","uv"]},
        {"model":{"process":"raman","gain_m_per_w":1e-11,"raman_shift_cm1":900},"ports":["ir","stokes"]},
    ]}
    rows = numerical_input_summary(inputs,NonlinearCascade.model_json_schema(),authored={"stages":[{}, {"model":{"n_sum":1.9}}]})
    fields = {r["field"]:r for r in rows}
    assert fields["stages.0.model.fundamental_nm"]["value"] == 1064
    assert fields["stages.1.model.second_nm"]["value"] == 532
    assert fields["stages.1.model.n_sum"]["origin"] == "本次提供"
    assert fields["stages.2.model.gain_m_per_w"]["value"] == 1e-11
    assert fields["stages.2.model.process"]["value"] == "raman"
    assert "stages.1.model.fundamental_nm" not in fields
    old = {"inputs":inputs,"definition":{"inputs":NonlinearCascade.model_json_schema()},
           "input_summary":[{"field":"stages.0.model.fundamental_nm","origin":"本次提供"}]}
    repaired = {r["field"]:r for r in frozen_input_summary(old)}
    assert repaired["stages.0.model.fundamental_nm"]["origin"] == "本次提供"
    assert repaired["stages.1.model.n_sum"]["origin"] == "历史记录"
    assert old["input_summary"] == [{"field":"stages.0.model.fundamental_nm","origin":"本次提供"}]
