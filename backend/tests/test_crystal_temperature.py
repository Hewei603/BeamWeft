"""One thermal applicability decision for cuts, frozen coefficients and chains."""
from copy import deepcopy
import math

import pytest
from pydantic import ValidationError

from app.physics.crystal_orientation import phase_matched_coefficients
from app.physics.nonlinear_power import single_pass
from app.physics.toolkit import run_phase_match
from app.workbench.chain_builder import CONVERT, OSC, compile_laser_chain
from app.workbench.crystal_orientation import (
    DirectionalCrystal, ResolvedCrystalPulse, directional_conversion, resolved_crystal_pulse,
)
from app.workbench.nonlinear_power import NonlinearCascade, SFGInput, SFGParameters, nonlinear_cascade


def wave():
    return {"time_ns": [0, 10], "channels": [
        {"uid": uid, "wavelength_nm": 1064, "power_w": [1., 1.]} for uid in ("a", "b")
    ]}


@pytest.mark.parametrize("temperature, limited", [
    (math.nextafter(-50., -math.inf), True), (-50., False), (20., False),
    (300., False), (math.nextafter(300., math.inf), True),
])
def test_guard_uses_unrounded_temperature_and_includes_endpoints(temperature, limited):
    cut = phase_matched_coefficients("bbo", 1064, temperature_c=temperature)
    preset = directional_conversion(DirectionalCrystal(configuration="lbo_1064_532_type_ii",
                                                        temperature_c=temperature, angle_deg=42.2))
    assert cut["temperature_evidence"] == preset["temperature_evidence"]
    assert bool(cut["warnings"]) == limited
    assert (preset["status"] == "partial") == limited
    if limited:
        assert str(temperature) in cut["warnings"][0]


@pytest.mark.parametrize("material, temperature", [("bbo", 5000.), ("lbo", -55.), ("ktp", 301.), ("kdp", 40.)])
def test_phase_direction_and_pulse_share_evidence(material, temperature):
    phase = run_phase_match({"crystal": material, "lambda1_nm": 1064, "temperature_c": temperature})
    result = directional_conversion(DirectionalCrystal(material=material, temperature_c=temperature))
    model = result["resolved_model"]
    evidence = phase["temperature_evidence"]
    assert result["temperature_evidence"] == model["temperature_evidence"] == evidence
    assert evidence["calibration_range_c"] is model["valid_temperature_c"] is None
    assert evidence["evaluated_c"] == temperature and evidence["guard_range_c"] == [-50, 300]
    assert result["warnings"] == phase["warnings"] == evidence["warnings"]
    pulse = resolved_crystal_pulse(ResolvedCrystalPulse(
        resolved_model=model, waveform=wave(), ports=["a", "b", "out"]))
    converted = single_pass(SFGInput(**model, first_w=1, second_w=1))
    assert pulse["stages"][0]["parameters"] == model
    assert pulse["stages"][0]["temperature_evidence"] == evidence
    expected = "completed" if -50 <= temperature <= 300 else "partial"
    assert phase["status"] == result["status"] == pulse["status"] == converted["status"] == expected
    if expected == "partial":
        assert result["confidence"] == "out_of_range"
        assert evidence["warnings"][0] in pulse["warnings"][0]
    else:
        assert not pulse["warnings"] and result["confidence"] == "model"


def test_frozen_temperature_cannot_be_edited_or_silenced_and_manual_ranges_still_apply():
    model = directional_conversion(DirectionalCrystal(material="bbo", temperature_c=350))["resolved_model"]
    with pytest.raises(ValidationError, match="冻结工况"):
        SFGParameters.model_validate({**model, "temperature_c": 351})
    copied = deepcopy(model)
    copied["temperature_evidence"]["warnings"] = []
    assert SFGParameters.model_validate(copied).temperature_evidence["warnings"]
    legacy = {k: v for k, v in model.items() if k != "temperature_evidence"}
    with pytest.raises(ValidationError, match="有效温度区间"):
        SFGParameters.model_validate({**legacy, "valid_temperature_c": [10, 50]})
    legacy["valid_temperature_c"] = [350, 350]
    cascade = nonlinear_cascade(NonlinearCascade(waveform=wave(), stages=[
        {"model": legacy, "ports": ["a", "b", "out"]}]))
    assert cascade["status"] == "partial" and len(cascade["warnings"]) == 1


def test_temperature_tuning_keeps_outside_samples_separate_from_nominal_point():
    result = run_phase_match({"crystal": "bbo", "lambda1_nm": 1064, "temperature_c": 295,
                              "temperature_range_c": [285, 310]})
    assert result["status"] == "completed" and not result["warnings"]
    tuning = result["tuning"]
    assert tuning["outside_temperature_guard"] == [t > 300 for t in tuning["temperature_c"]]


def test_trial_cut_and_compiled_chain_do_not_publish_out_of_guard_results(client):
    cid = client.post("/api/cases", json={"title": "Crystal temperature evidence"}).json()["id"]
    root = f"/api/cases/{cid}"
    response = client.post(root + "/studies/run/crystal_directional_conversion", json={
        "provider": "BeamWeft", "version": "1", "inputs": {"material": "ktp", "temperature_c": 315}})
    assert response.status_code == 200, response.text
    trial = response.json()
    assert trial["status"] == "partial" and not trial["study_record"]["available_outputs"]
    assert "converted_power_w" in trial
    graph = compile_laser_chain({"stages": [{"type": OSC, "thermal": False},
                                          {"type": CONVERT, "crystal": {"material": "bbo", "temperature_c": -60}}]})
    saved = client.post(root + "/chains", json={"graph": graph.model_dump(mode="json", by_alias=True)})
    assert saved.status_code == 200, saved.text
    response = client.post(root + f"/chains/{saved.json()['id']}/run")
    assert response.status_code == 200, response.text
    run = response.json()
    crystal = next(n for n in run["nodes"] if n["uid"].endswith("-crystal"))
    assert run["status"] == crystal["status"] == "partial"
    assert "-60" in crystal["warnings"][0] and not crystal["outputs"]
    assert not run["spatial"]["conversions"] and not run["spatial"]["receivers"]
    assert any("通用警戒" in issue["message"] for issue in run["spatial"]["issues"])


def test_oscillator_adapter_does_not_drop_a_trial_only_coefficient_flag():
    with pytest.raises(ValueError, match="通用警戒"):
        compile_laser_chain({"stages": [{"type": OSC, "operation": "ultrafast"},
            {"type": CONVERT, "operation": "opo", "second_nm": 1550,
             "crystal": {"material": "MgO:PPLN", "plane": "qpm", "temperature_c": 320}}]})
