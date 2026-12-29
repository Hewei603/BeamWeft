"""Compact stage channel names must survive compilation, execution and later edits."""
from copy import deepcopy

import pytest

from app.workbench.chain_builder import (
    AMP, COMPRESS, CONVERT, DETECT, OSC, StageSpec, append_chain_stage, compile_laser_chain,
)


def source(**options):
    return {"uid": "laser", "type": OSC, "operation": "injected", "wavelength_nm": 780,
            "inputs": {"power_w": .7}, **options}


def compile_stages(*stages):
    return {n.uid: n for n in compile_laser_chain({"stages": list(stages)}).nodes}


def test_choose_an_actual_residual_as_first_mixing_channel():
    stages = [source(wavelength_nm=1030, channel_uid="driver"),
              {"type": CONVERT, "operation": "shg", "channel_uid": "converted"}]
    mix = {"type": CONVERT, "operation": "sfg", "first_channel": "driver",
           "second_channel": "converted", "channel_uid": "mixed"}
    graph = compile_stages(*stages, mix)
    assert graph["stage03"].project.system.wavelength_nm == 1030
    process = graph["stage03-crystal"].inputs["stages"][0]
    assert process["ports"] == ["driver", "converted", "mixed"]
    assert process["model"]["first_nm"] == 1030 and process["model"]["second_nm"] == 515
    assert graph["stage03"].stage_output.wavelength_nm == pytest.approx(1030/3)
    for bad in ({"first_channel": "absent"}, {"first_channel": None}, {"wavelength_nm": 515},
                {"second_nm": 510}, {"inputs": {"ports": ["a", "b", "c"]}}):
        with pytest.raises(ValueError, match="通道|first_channel"):
            compile_stages(*stages, {**mix, **bad})


@pytest.mark.parametrize("stage", [
    source(channel_uid="red"),
    source(operation="ultrafast", wavelength_nm=920, channel_uid="pulse", inputs={"energy_j": 2e-9}),
    {"type": OSC, "uid": "laser", "channel_uid": "cw", "thermal": False},
])
def test_named_source_reaches_receiver_in_actual_waveform_and_spatial_run(client, stage):
    spec = {"stages": [stage, {"type": DETECT}]}
    case = client.post("/api/cases", json={"title": "channel propagation"}).json()["id"]
    root = f"/api/cases/{case}"
    saved = client.post(root + "/chains", json={"graph": spec})
    assert saved.status_code == 200, saved.text[:1200]
    reply = client.post(f"{root}/chains/{saved.json()['id']}/run")
    assert reply.status_code == 200, reply.text[:1200]
    run = reply.json()
    assert run["status"] == "completed", [n.get("message") for n in run["nodes"] if n["status"] != "completed"]
    key = next(n["study_run_id"] for n in run["nodes"] if n["uid"] == "laser-source")
    output = client.get(f"{root}/studies/runs/{key}").json()["output"]
    assert output["waveform"]["channels"][0]["uid"] == stage["channel_uid"]
    assert run["spatial"]["receivers"][0]["channel_uid"] == stage["channel_uid"]


@pytest.mark.parametrize("with_receiver", [False, True])
def test_subthreshold_source_preserves_zero_output_without_propagating_a_field(client, with_receiver):
    stages = [{"type": OSC, "operation": "passive_q", "thermal": False, "uid": "source",
               "inputs": {"pump_power_w": .01}}]
    if with_receiver:
        stages.append({"type": DETECT})
    case = client.post("/api/cases", json={"title": "subthreshold"}).json()["id"]
    root = f"/api/cases/{case}"
    saved = client.post(root + "/chains", json={"graph": {"stages": stages}})
    assert saved.status_code == 200, saved.text[:500]
    reply = client.post(f"{root}/chains/{saved.json()['id']}/run")
    assert reply.status_code == 200, reply.text[:500]
    run = reply.json()
    assert run["status"] == "partial"
    assert run["spatial"]["receivers"] == []
    assert "起振阈值" in run["spatial"]["issues"][0]["message"]
    key = next(n["study_run_id"] for n in run["nodes"] if n["uid"] == "source-oscillator")
    output = client.get(f"{root}/studies/runs/{key}").json()["output"]
    assert output["average_power_w"] == 0 and output["power_waveform"] is None


@pytest.mark.parametrize("thermal", [True, False])
def test_cw_channel_belongs_to_waveform_adapter_only(thermal):
    base = {"type": OSC, "uid": "cw", "thermal": thermal}
    nested = {**base, "inputs": {"channel_uid": "main"}}
    original = deepcopy(nested)
    graph = compile_stages(nested)
    assert graph == compile_stages({**base, "channel_uid": "main"})
    assert nested == original
    assert graph["cw-source"].inputs == {"channel_uid": "main"}
    solver = graph["cw-thermal" if thermal else "cw-oscillator"].inputs
    assert "channel_uid" not in solver.get("conditions", solver)
    assert graph["cw"].stage_output.channel_uid == "main"


def test_nested_alias_and_append_preserve_inherited_and_selected_channels():
    first = source(channel_uid="seed", inputs={"channel_uid": "seed", "power_w": .3})
    graph = compile_laser_chain({"stages": [first, {"type": AMP, "passes": 2}]})
    snapshot = graph.model_dump(mode="json", by_alias=True)
    assert compile_laser_chain(snapshot) == graph
    extended = append_chain_stage(snapshot, {"type": DETECT})
    assert extended.nodes[-1].inputs["channel_uid"] == "seed"
    assert graph.model_dump(mode="json", by_alias=True) == snapshot
    pulse = source(operation="ultrafast", inputs={"channel_uid": "pulse"})
    assert compile_stages(pulse, {"type": COMPRESS})["stage02"].stage_output.channel_uid == "pulse"


def test_conversion_names_and_detector_selection_are_distinct_from_monitoring():
    first = source(wavelength_nm=1030, channel_uid="infrared")
    shg = {"type": CONVERT, "operation": "shg", "inputs": {"channel_uid": "green"}}
    read = {"type": DETECT, "inputs": {"channel_uid": "infrared"}}
    graph = compile_stages(first, shg, {**read, "monitor_only": True}, read)
    assert graph["stage02-crystal"].inputs["stages"][0]["ports"] == ["infrared", "green"]
    assert "channel_uid" not in graph["stage02-crystal"].inputs
    assert graph["stage03-receiver"].inputs["channel_uid"] == "infrared"
    assert graph["stage03"].stage_output.channel_uid == "green"
    assert graph["stage03"].stage_output.wavelength_nm == 515
    assert graph["stage03"].project.system.wavelength_nm == 1030
    assert graph["stage04"].stage_output.channel_uid == "infrared"
    assert graph["stage04"].stage_output.wavelength_nm == 1030
    assert graph["stage04-receiver"].inputs["channel_uid"] == "infrared"


@pytest.mark.parametrize("spec", [
    source(channel_uid="main", inputs={"power_w": .5, "channel_uid": "other"}),
    source(channel_uid="   "), source(inputs={"channel_uid": 7}), source(channel_uid="missing", inputs={}),
    {"type": OSC, "operation": "active_q", "channel_uid": "other"},
    {"type": OSC, "operation": "passive_q", "thermal": False, "inputs": {"channel_uid": "other"}},
    {"type": CONVERT, "operation": "opo", "channel_uid": "other"},
    {"type": CONVERT, "operation": "shg", "channel_uid": "green", "inputs": {"stages": [{"ports": ["a", "b"]}]}},
    {"type": COMPRESS, "channel_uid": "other"},
    {"type": AMP, "inputs": {"channel_uid": "other"}},
    {"type": DETECT, "channel_uid": "a", "inputs": {"channel_uid": "b"}},
])
def test_conflicting_invalid_or_unsupported_channels_fail_before_solving(spec):
    with pytest.raises(ValueError, match="channel_uid"):
        compile_stages(spec)


def test_fixed_output_names_are_valid_assertions_and_cannot_override_the_physics():
    graph = compile_stages({"type": OSC, "operation": "active_q", "channel_uid": "fundamental"})
    assert graph["stage01"].stage_output.channel_uid == "fundamental"
    assert "channel_uid" not in graph["stage01-thermal"].inputs["conditions"]
    with pytest.raises(ValueError, match="通道"):
        compile_stages(source(wavelength_nm=1030, channel_uid="same"),
                       {"type": CONVERT, "operation": "shg", "channel_uid": "same"})


def test_ultrafast_default_is_single_pass_across_append_and_explicit_layouts_are_preserved():
    pulse = {"type": OSC, "operation": "ultrafast"}
    graph = compile_laser_chain({"stages": [pulse]})
    assert graph == append_chain_stage(None, StageSpec.model_validate(pulse))
    system = graph.nodes[0].project.system
    assert system.mode == "single_pass"
    assert [element.kind for element in system.elements] == ["space"]
    assert system.elements[0].medium_role is None
    cavity = append_chain_stage(None, {**pulse, "mode": "standing_wave"})
    assert cavity.nodes[0].project.system.mode == "standing_wave"
    project = cavity.nodes[0].project.model_dump(mode="json")
    authored = compile_stages({**pulse, "project": project})
    assert authored["stage01"].project.system == cavity.nodes[0].project.system
    assert compile_laser_chain(cavity.model_dump(mode="json", by_alias=True)) == cavity
