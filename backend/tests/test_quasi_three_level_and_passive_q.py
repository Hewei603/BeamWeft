
import pytest

from app.physics.laser_dynamics import saturated_cw
from app.physics.passive_q import passive_q_switch
from app.workbench.laser_dynamics_studies import SaturatedCW
from app.workbench.passive_q import PassiveQSwitch


def test_yb_yag_reabsorption_threshold_rises_with_rod_temperature():
    args = SaturatedCW(pump_nm=942, signal_nm=1030, lifetime_us=950, emission_cm2=2.1e-20,
                       signal_absorption_cm2=1.3e-21, lower_level_energy_cm1=612)
    cold = saturated_cw(args)
    warm = saturated_cw(args.model_copy(update={"temperature_k": 343.15}))
    four = saturated_cw(args.model_copy(update={"signal_absorption_cm2": 0}))
    assert warm["threshold_pump_w"] > cold["threshold_pump_w"] > four["threshold_pump_w"]


def test_nd_yag_cr_yag_period_closes_its_optical_energy_budget():
    result = passive_q_switch(PassiveQSwitch(max_periods=6))
    assert result["status"] == "completed" and result["operating_state"] == "limit_cycle"
    assert result["energy_balance"]["relative_residual"] < 1e-6
    assert result["average_power_w"] == pytest.approx(result["pulse_energy_j"] * result["repetition_rate_hz"])
    assert 0 < result["fwhm_ns"] < 1e9 / result["repetition_rate_hz"]
    assert result["absorber_heat_w"] > 0
    assert len(result["power_waveform"]["channels"][0]["power_w"]) == len(result["power_waveform"]["time_ns"])

def test_passive_q_below_threshold_case():
    result = passive_q_switch(
        PassiveQSwitch(
            pump_power_w=0.001,
            initial_transmission=0.80,
            cavity_optical_length_mm=200,
            output_coupler_transmission=0.10,
            area_mm2=0.28,
            absorber_area_mm2=0.28,
            max_periods=2,
        )
    )
    assert result["status"] == "completed"
    assert result["operating_state"] == "below_threshold"
