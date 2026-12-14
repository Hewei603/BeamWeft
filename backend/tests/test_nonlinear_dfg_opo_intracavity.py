import math

import pytest

from app.physics.crystal_orientation import phase_matched_coefficients
from app.physics.nonlinear_power import single_pass
from app.physics.resonant_conversion import intracavity_shg, nanosecond_opo
from app.workbench.nonlinear_power import DFGInput
from app.workbench.resonant_conversion import IntracavitySHG, OPO


@pytest.mark.parametrize("crystal,pm_type,plane", [("bbo","I",None), ("lbo","I",None),
                                                  ("ktp","II",None), ("mgo_ln","I","qpm")])
def test_temperature_tunes_collinear_tensor_solution(crystal, pm_type, plane):
    cold, warm = [phase_matched_coefficients(crystal, 1070, temperature_c=t, pm_type=pm_type, plane=plane)
                  for t in (24, 65)]
    for row in (cold, warm):
        assert abs(row["phase_mismatch_per_mm"]) < 1e-7
        assert abs(row["d_eff_pm_per_v"]) > 0.1
    key = "angle_deg" if plane is None else "poling_period_um"
    assert cold[key] != pytest.approx(warm[key], abs=1e-5)


def test_opa_depleted_power_obeys_both_photon_flux_invariants():
    p = DFGInput(material="sample", length_mm=2, effective_area_mm2=.1, temperature_c=25,
                 valid_temperature_c=[20,40], valid_wavelength_nm=[400,3000], d_eff_pm_per_v=4,
                 pump_nm=540,signal_nm=850,n_pump=1.8,n_signal=1.8,n_idler=1.8,pump_w=2e4,signal_w=1)
    row = single_pass(p)
    assert row["signal_gain"] > 1 and row["idler_output_w"] > 0
    assert row["manley_rowe_relative_residual"] < 1e-10
    assert row["pump_depletion_w"] == pytest.approx(row["idler_output_w"] + row["signal_output_w"]-p.signal_w, abs=1e-8)


def test_opo_gain_threshold_and_external_energy_ledger():
    p = OPO(signal_reflectivity=.75, pump_energy_j=.001)
    row = nanosecond_opo(p)
    assert row["cw_threshold_w"] > 0 and row["threshold_energy_j"] > 0
    assert row["idler_energy_j"] > 0 and row["signal_energy_j"] > 0
    assert row["pump_energy_j"] == pytest.approx(
        row["residual_pump_j"]+row["signal_energy_j"]+row["idler_energy_j"], rel=1e-7)
    lower = nanosecond_opo(p.model_copy(update={"signal_reflectivity":.8}))
    assert lower["cw_threshold_w"] < row["cw_threshold_w"]


def test_optimal_cw_doubling_balances_saturated_gain_and_losses():
    p = IntracavitySHG()
    optimum = intracavity_shg(p)["optimal_coefficient_per_w"]
    peak = intracavity_shg(p.model_copy(update={"coefficient_per_w":optimum}))
    assert peak["balance_residual_w"] == pytest.approx(0,abs=1e-12)
    for factor in (.8, 1.2):
        adjacent = intracavity_shg(p.model_copy(update={"coefficient_per_w":factor*optimum}))
        assert adjacent["harmonic_output_w"] < peak["harmonic_output_w"]

def test_nonciritical_lbo_temperature_matches_published_1064_shg_range():
    from scipy.optimize import brentq
    def mismatch(t):
        return phase_matched_coefficients("lbo",1064,temperature_c=t,pm_type="I",plane="xy",
                angle_deg=0,assignment=("o","o","e"))["phase_mismatch_per_mm"]
    assert 145 < brentq(mismatch,100,200) < 154

@pytest.mark.parametrize("r,length", [(.9,50.),(1-1e-13,9.1e6)])
def test_signal_ringdown_energy_and_waveform_at_high_q(r,length):
    import numpy as np
    from app.workbench.nonlinear_power import PowerWaveform
    out=nanosecond_opo(OPO(signal_reflectivity=r,cavity_length_mm=length))
    wf=PowerWaveform.model_validate(out["power_waveform"])
    assert len(wf.time_ns)<=4097 and out["ringdown"]["signal_energy_j"]>0
    assert abs(out["energy_balance"]["residual_j"])/out["pump_energy_j"] < 1e-10
    for channel,key in zip(wf.channels,("residual_pump_j","signal_energy_j","idler_energy_j")):
        assert np.trapezoid(channel.power_w,wf.time_ns)*1e-9 == pytest.approx(out[key],rel=1e-9,abs=1e-28)
