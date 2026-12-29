"""A 12 W triangle lasting 6 ns, after an intensity transmission of 1/4."""
import pytest

from app.workbench.service import _reported_quantities, validate_finish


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
    assert result.status == "partial" and claim not in result.summary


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
