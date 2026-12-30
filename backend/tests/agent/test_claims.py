"""A 12 W triangle lasting 6 ns, after an intensity transmission of 1/4."""
import pytest

from app.agent.service import _reported_quantities, validate_finish


def report(summary, **fields):
    receiver = dict(peak_power_w=3., average_power_w=1.5, energy_j=9e-9,
                    wavelength_nm=492.5, channel_uid="blue", location={"label": "Sensor Ω"})
    raw = dict(status="completed", summary=summary, evidence_tool_call_ids=[2], **fields)
    return validate_finish(raw, {2: "completed"}, tools={2: "waveform_receiver_readout"},
                           quantities={2: tuple(_reported_quantities(receiver))})


@pytest.mark.parametrize("claim", [
    "The average power is 3 W.", "峰值功率 1.5 W", "Peak power 3000 mJ", "Output energy 9 mJ",
    "Peak power at 615 nm is 3 W", "Peak power 3 W at 615 nm", "Channel red peak power 3 W.",
    "Peak power is −3 W.", "The measured peak power is 3 W.", "Peak power on detector Q is 3 W.",
    "Output energy 3 W.", "Peak power 3 W from channel red", "Pulse energy 3 nJ.",
])
def test_unverified_claim_cannot_complete(claim):
    result = report(claim)
    assert result.status == "partial" and "未经验证" in result.summary
    # v2.1: never silently delete user-facing summary text; preserve it with a partial status notice.
    assert claim in result.summary


@pytest.mark.parametrize("claim", [
    "Peak power 3 W, cycle average 1.5 W.", "平均功率 1500 mW", "Channel blue peak power 3 W.",
    "Peak power at 492.5 nm is 3 W.", "Output energy 0.009 µJ.", "能量为 9000 pJ。",
    "Peak power on Sensor Ω is 3 W.", "Peak power 3 W at 492.5 nm",
])
def test_eligible_claim_can_complete(claim):
    result = report(claim)
    assert result.status == "completed" and result.summary == claim


@pytest.mark.parametrize("field", ["findings", "next_steps", "facts"])
def test_quarantine_all_user_visible_assertions(field):
    claim = "Channel red peak power is 3 W."
    item = dict(kind="calculated", statement=claim) if field == "facts" else claim
    result = report("Peak power 3 W.", **{field: [item]})
    assert result.status == "partial"
    assert claim not in result.model_dump_json()


def test_never_mix_channel_and_energy_from_distinct_observations():
    values = tuple(_reported_quantities({"rows": [
        dict(channel_uid="a", energy_j=12e-9), dict(channel_uid="b", energy_j=2e-9)]}))
    for channel, status in (("a", "partial"), ("b", "completed")):
        raw = dict(status="completed", summary=f"Channel {channel} energy is 2 nJ", evidence_tool_call_ids=[1])
        assert validate_finish(raw, {1: "completed"}, tools={1: "run_system_chain"},
                               quantities={1: values}).status == status


def test_unsupported_next_step_does_not_hide_separately_supported_results():
    result = report("Channel blue energy 9 nJ", findings=["Peak power 3 W."],
                    next_steps=["Output power 34 W.", "Check the receiver."])
    assert result.status == "partial"
    assert "未经验证" in result.summary and "9 nJ" in result.summary
    assert result.findings == ["Peak power 3 W."] and result.next_steps == ["Check the receiver."]


def test_mixed_report_keeps_independent_claims_and_preserves_markdown_tables():
    result = report("完成了计算。平均功率 34 W。仍需复核。\n\n"
                    "| Channel | Peak |\n|---|---|\n| red | 34 W |\n| unknown | 3 W |\n\n"
                    "Channel blue energy 9 nJ. Output power 99 W.")
    assert result.status == "partial"
    # v2.1: preserve valid Markdown tables instead of silently amputating table lines.
    assert all(s in result.summary for s in ("完成了计算", "仍需复核", "9 nJ", "| Channel | Peak |", "未经验证"))


def test_partial_diagnostic_cannot_supply_an_unverified_measurement_or_complete_a_task():
    raw = dict(status="completed", summary="Checked the beam. Peak power 3 W.", diagnostic_tool_call_ids=[7])
    result = validate_finish(raw, {7: "partial"}, tools={7: "run_system_chain"},
                             quantities={7: tuple(_reported_quantities({"peak_power_w": 3.}))})
    assert result.status == "partial" and result.diagnostic_tool_call_ids == [7]
    assert result.evidence_tool_call_ids == []
    assert "Checked the beam." in result.summary and "未经验证" in result.summary
    for recorded in ({}, {7: "completed"}, {7: "running"}):
        with pytest.raises(ValueError):
            validate_finish(raw, recorded)


def test_frozen_study_observables_and_field_snapshot_remain_distinct():
    row = dict(publishable=True, converged=True, heat_w=4., absorbed_w=11., pulse_energy_mj=.7)
    window = {"channels": [{"uid": "blue", "wavelength_nm": 445., "window_energy_j": .0004}]}
    study = dict(uid="source", study_run_id=17, status="completed", rows=[row], output_window=window)
    field = dict(uid="t", channel_uid="blue", wavelength_nm=445., field={"power_w": 14.})
    record = dict(chain_id=6, nodes=[dict(uid="source", study_run_id=17, status="completed")],
                  spatial=dict(status="completed", grid_convergence={"passed": True}, receivers=[field]),
                  design_proofs={"studies": [study]})

    def check(text):
        return validate_finish(dict(status="completed", summary=text, evidence_tool_call_ids=[4]),
                               {4: "completed"}, tools={4: "run_system_chain"},
                               quantities={4: tuple(_reported_quantities(record))}).status

    for text in ("热负荷 4 W，吸收 11 W", "脉冲能量 700 µJ", "Channel blue energy 400 µJ", "空间场功率 14 W"):
        assert check(text) == "completed"
    for text in ("输出功率 4 W", "热负荷 11 W", "输出峰值 14 W", "Channel red energy 400 µJ"):
        assert check(text) == "partial"
    study["study_run_id"] = 18
    assert check("热负荷 4 W") == "partial"
