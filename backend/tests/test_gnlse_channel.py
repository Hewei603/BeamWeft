"""A scalar frequency-preserving step cannot substitute a different same-color receiver channel."""
import pytest

from app.study_api import PublishedPort
from app.workbench.chain_adapters import RECEIVER
from app.workbench.studies import _available
from app.workbench.ultrafast import ULTRAFAST


@pytest.mark.parametrize("uid", ["signal-P", "signal-S"])
@pytest.mark.parametrize("gamma", [0., 1e-6])
def test_gnlse_preserves_registered_single_mode_at_receiver(uid, gamma):
    study = ULTRAFAST[1]
    result = study.compute(study.inputs(
        length_mm=25., gamma_per_w_mm=gamma, steps=6, window_fs=256000., samples=512,
        waveform={"time_ns": [-.128, -.024, 0., .024, .128], "channels": [
            {"uid": uid, "wavelength_nm": 1030., "power_w": [0., 0., 7500., 0., 0.]},
        ]},
    ))
    source = PublishedPort.model_validate(_available(study, result)["power_waveform"])
    wave = source.value_for(RECEIVER.input_ports["waveform"], result["power_waveform"], "aligned")
    args = RECEIVER.inputs(channel_uid=uid, wavelength_nm=1030., receiver_label="test", waveform=wave)
    readout = RECEIVER.compute(args)
    assert readout["channel_uid"] == uid
    assert readout["peak_power_w"] == pytest.approx(7500.)
    with pytest.raises(ValueError, match="通道"):
        RECEIVER.compute(args.model_copy(update={"channel_uid": "fundamental"}))


def test_unconnected_gnlse_default_channel_is_unchanged():
    result = ULTRAFAST[1].compute(ULTRAFAST[1].inputs(steps=3))
    assert result["power_waveform"]["channels"][0]["uid"] == "fundamental"
