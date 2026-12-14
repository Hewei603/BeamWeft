import math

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

def test_design_absorber_path_computes_measured_below_threshold_case():
    from app.design.solver import solve_design
    sample={"absorber_material":"Cr4+:YAG","absorber_initial_transmission_pct":80,
            "laser_wavelength_nm":1064,"pump_wavelength_nm":808,"pump_power_w":.001,
            "active_length_mm":10,"cavity_optical_length_mm":200,"oc_transmission_pct":10,
            "area_mm2":.28}
    result=solve_design({k:{"value":v} for k,v in sample.items()},[])
    assert result["status"]=="completed"
    assert result["passive_q"]["result"]["operating_state"]=="below_threshold"
