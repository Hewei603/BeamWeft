"""Downstream qualification must follow the recorded input, even for identical pulses."""
from copy import deepcopy

import pytest

from app.models import GeneratedContent
from app.study_api import Port, StrictInput, Study
from app.workbench import tools
from app.workbench.nonlinear_power import WAVEFORM_PORT
from app.workbench.studies import preview_connected_study


SOURCE = "ultrafast_dispersion_compressor"
RECEIVER = "waveform_receiver_readout"


@pytest.fixture
def path(client):
    case = client.post("/api/cases", json={"title": "Receiver trace"}).json()["id"]
    return f"/api/cases/{case}"


def submit(client, path, name, args, links=None, **kwargs):
    study, provider = tools.STUDIES[name]
    return client.post(path + "/studies/run/" + name, json={
        "provider": provider, "version": study.version, "inputs": args,
        "connections": links or {}, **kwargs})


def read(client, path, run, field):
    return client.get(path + f"/studies/runs/{run}/output", params={"port": field})


def pulse(temp, prism=False):
    el = (dict(kind="prism_pair", material="bk7", insertion_mm=7, separation_mm=137) if prism
          else dict(kind="material", material="ktp_z", length_mm=18))
    return dict(wavelength_nm=800 if prism else 930, pulse_fwhm_fs=80, pulse_energy_j=8e-9,
                window_fs=2048, samples=512, elements=[dict(el, temperature_c=temp, n2_m2_per_w=0.)])


def detector(label, wl, fraction=.5):
    return dict(channel_uid="fundamental", wavelength_nm=wl, receiver_label=label,
                registration=label, spectral_transmission=fraction, publish_waveform=True)


def edge(run, port="power_waveform"):
    return {"waveform": dict(run_id=run, port=port)}


def triangular(wl):
    return dict(time_ns=[-1., 0., 1.],
                channels=[dict(uid="fundamental", wavelength_nm=wl, power_w=[0., 42., 0.])])


@pytest.mark.parametrize("prism", [True, False])
def test_completed_chain_retains_scope_across_two_filters_only_on_their_branch(client, path, prism):
    src = pulse(-172.75, prism)
    wl = src["wavelength_nm"]
    graph = dict(title="Compare filtered and direct channels", nodes=[
        dict(uid=key, kind="study", label=key, method=method, inputs=args)
        for key, method, args in (
            ("far", RECEIVER, detector("far", wl, .25)),
            ("ref", RECEIVER, dict(detector("ref", wl), waveform=triangular(wl))),
            ("near", RECEIVER, detector("near", wl)),
            ("src", SOURCE, src),
        )], edges=[
            dict(from_node="src", from_port="power_waveform", to_node="near", to_input="waveform", registration="near"),
            dict(from_node="near", from_port="waveform", to_node="far", to_input="waveform", registration="far"),
        ])
    chain = client.post(path + "/chains", json={"graph": graph}).json()["id"]
    url = path + f"/chains/{chain}"
    result = client.post(url + "/run", json={}).json()
    assert result == client.get(url + f"/runs/{result['id']}").json()
    assert result["status"] == "completed" and result["warnings"] == []
    nodes = {x["uid"]: x for x in result["nodes"]}
    assert nodes["ref"]["outputs"]["peak_power_w"]["value"] == 21.
    assert not nodes["ref"].get("warnings")
    notes = nodes["src"]["warnings"]
    assert len(notes) == 1 and "-172.75" in notes[0] and "温区" in notes[0]
    for name, parent in (("near", "src"), ("far", "near")):
        node = nodes[name]
        assert node["warnings"] == notes
        assert node["connections"]["waveform"]["run_id"] == nodes[parent]["study_run_id"]
        saved = client.get(path + f"/studies/runs/{node['study_run_id']}").json()
        assert saved["output"]["warnings"] == saved["output"]["scope_warnings"] == notes
        assert "project_evidence" not in saved
        for key in ("peak_power_w", "energy_j", "waveform"):
            port = node["outputs"][key]["port"]
            assert read(client, path, saved["id"], key).json()["port"] == port == saved["available_outputs"][key]
            assert port["scope_warnings"] == notes
    assert nodes["far"]["outputs"]["peak_power_w"]["value"] == nodes["near"]["outputs"]["peak_power_w"]["value"] / 4


def test_equal_waveforms_keep_distinct_thermal_basis_on_reuse(client, path):
    # This glass has no thermal correction in the stored model.
    warm, cold = [submit(client, path, SOURCE, pulse(t, True)).json() for t in (20., -112.5)]
    assert warm["power_waveform"] == cold["power_waveform"]
    args = detector("comparison", 800)
    def run(source):
        return submit(client, path, RECEIVER, args, edge(source["study_record"]["id"])).json()
    a, b = run(warm), run(cold)
    assert a["peak_power_w"] == b["peak_power_w"]
    assert a["study_record"]["id"] != b["study_record"]["id"]
    assert not a.get("warnings") and not run(warm).get("warnings")
    cached = submit(client, path, RECEIVER, {}, reuse_inputs_from=b["study_record"]["id"]).json()
    for report in (run(cold), cached):
        assert report["study_record"]["execution"] == "reused"
        assert report["study_record"]["id"] == b["study_record"]["id"]
        assert report["warnings"] == b["warnings"] == cold["warnings"]
        assert "缺少热光" in report["warnings"][0]


@pytest.mark.parametrize("temp", [20., -34.5])
def test_b_integral_issues_stay_on_the_source(client, path, temp):
    args = pulse(temp)
    args["elements"][0].pop("n2_m2_per_w")
    source = submit(client, path, SOURCE, args).json()
    assert source["b_integral_complete"] is False and any("B 积分" in w for w in source["warnings"])
    target = submit(client, path, RECEIVER, detector("exit", 930), edge(source["study_record"]["id"])).json()
    received = target["study_record"]["available_outputs"]["peak_power_w"]["scope_warnings"]
    assert received == target.get("warnings", [])
    assert not any("B 积分" in w for w in received)
    assert len(received) == int(temp != 20.)
    if received:
        assert "温区" in received[0]


@pytest.mark.parametrize("field", ["power_waveform", "pulse_energy_j"])
@pytest.mark.parametrize("temp", [20., -74.25])
def test_port_scope_is_consistent_in_history_lookup_and_saved_study(client, path, field, temp):
    source = submit(client, path, SOURCE, pulse(temp)).json()
    record = source["study_record"]
    port = read(client, path, record["id"], field).json()["port"]
    assert port == record["available_outputs"][field]
    assert client.get(path + "/studies/runs").json()["items"][0]["available_outputs"][field] == port
    assert port["scope_warnings"] == source["warnings"]
    assert len(port["scope_warnings"]) == int(temp != 20.)


def test_preview_inherits_spectral_and_thermal_limits_once(client, db, path):
    args = dict(wavelength_nm=3800., pulse_fwhm_fs=100.,
                elements=[dict(kind="material", material="fused_silica", temperature_c=-10.)] * 2)
    source = submit(client, path, SOURCE, args).json()
    item = preview_connected_study(db, int(path.split("/")[-1]), *tools.STUDIES[RECEIVER],
                                   detector("exit", 3800.), edge(source["study_record"]["id"]))
    assert len(item["warnings"]) == 2
    assert sum("温区" in line for line in item["warnings"]) == 1
    assert sum("外推" in line for line in item["warnings"]) == 1
    assert len(client.get(path + "/studies/runs").json()["items"]) == 1


@pytest.mark.parametrize("bad", ["unscoped", [" "], [None], {"temperature": -80}])
def test_malformed_provider_scope_never_becomes_a_published_value(client, path, monkeypatch, bad):
    class Reading(StrictInput):
        voltage: float
    unit = Port(quantity="meter.voltage", label="Output", unit="V", scale=1)
    method = Study("bad_receipt", "Test meter", "1", "Synthetic.", Reading,
                   lambda x: {"value": x.voltage, "scope_warnings": bad}, output_ports={"value": unit})
    monkeypatch.setitem(tools.STUDIES, method.name, (method, "fixture"))
    response = submit(client, path, method.name, {"voltage": 3.25})
    assert response.status_code == 422 and "scope_warnings" in response.text
    assert not client.get(path + "/studies/runs").json()["items"]


@pytest.mark.parametrize("temp", [-273.15, -310., -51.5])
@pytest.mark.parametrize("via_receiver", [True, False])
def test_legacy_scope_guard_follows_saved_links_without_rewriting_them(client, db, path, temp, via_receiver):
    # Three samples stand in for the old data. No archived model is re-evaluated here.
    case = int(path.split("/")[-1])
    def store(name, inputs, links, field):
        record = GeneratedContent(case_id=case, content_type="scientific_study", content={
            "definition": {"name": name}, "connections": links, "inputs": inputs,
            "available_outputs": {field: WAVEFORM_PORT.model_dump(mode="json")},
            "output": {field: triangular(930)}})
        db.add(record)
        db.commit()
        return record
    src = store(SOURCE, pulse(temp), {}, "power_waveform")
    prior = store(RECEIVER, detector("intermediate", 930), edge(src.id), "waveform") if via_receiver else src
    port = "waveform" if via_receiver else "power_waveform"
    original = deepcopy(prior.content)
    point = read(client, path, prior.id, port)
    target = submit(client, path, RECEIVER, detector("final", 930), edge(prior.id, port))
    db.refresh(prior)
    assert prior.content == original
    if temp <= -273.15:
        assert point.status_code == target.status_code == 422 and "绝对零度" in target.text
    else:
        notes = point.json()["port"]["scope_warnings"]
        assert notes == target.json()["warnings"]
        assert len(notes) == 1 and str(temp) in notes[0] and "历史" in notes[0] and "温区" in notes[0]
        assert target.json()["peak_power_w"] == 21.
