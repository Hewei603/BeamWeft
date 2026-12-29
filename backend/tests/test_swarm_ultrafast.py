"""Independent Gaussian dispersion, harmonic identity and optimizer checks."""
import json
import math

import pytest

from app.models import ExperimentCase, GeneratedContent
from app.physics.ultrafast import compress, propagate_pulse
from app.workbench.studies import run_study
from app.workbench.study_search import SearchAxis, StudySearch, run_search
from app.workbench.study_tolerance import StudyTolerance, inspect_tolerance
from app.workbench.ultrafast import ULTRAFAST, Compressor, PulsePropagation


def gaussian_width(fwhm_fs, gdd_fs2):
    return fwhm_fs * math.hypot(1, 4 * math.log(2) * gdd_fs2 / fwhm_fs**2)


@pytest.mark.parametrize("gdd", [500_000, -500_000, 2400**2 / math.pi])
def test_linear_dispersion_cannot_pass_on_fft_replicas_even_when_energy_is_conserved(gdd):
    # The last case puts every discrete spectral phase on a multiple of 2π.
    # Window-edge intensity and energy tests alone would see a perfect pulse.
    config = PulsePropagation(length_mm=1000, beta2_fs2_per_mm=gdd / 1000, steps=1)
    result = propagate_pulse(config)
    assert gaussian_width(100, gdd) > 10_000
    assert result["pulse_energy_j"] == pytest.approx(config.pulse_energy_j, rel=1e-10, abs=0)
    assert result["status"] == "partial"
    assert "FFT" in result["message"] and "window_fs" in result["message"]
    assert result["message"] in result["warnings"]


def test_adequate_window_reproduces_the_broadened_gaussian_without_a_warning():
    config = PulsePropagation(length_mm=1000, beta2_fs2_per_mm=500, steps=4, window_fs=80_000, samples=4096)
    result = propagate_pulse(config)
    width = gaussian_width(100, 500_000)
    peak = 2 * math.sqrt(math.log(2) / math.pi) * 1e-9 / (width * 1e-15)
    assert result["status"] == "completed" and not result["warnings"]
    assert result["pulse_fwhm_fs"] == pytest.approx(width, rel=2e-5)
    assert result["peak_power_w"] == pytest.approx(peak, rel=2e-5)


def test_partitioning_dispersion_must_not_bypass_window_check():
    element = {"kind": "chirped_mirror", "gdd_fs2": 10_000}
    one = compress(Compressor(elements=[{**element, "passes": 50}]))
    many = compress(Compressor(elements=[element] * 50))
    assert one["gdd_fs2"] == many["gdd_fs2"] == 500_000
    assert one["status"] == many["status"] == "partial"
    assert len(many["warnings"]) == 1


@pytest.mark.parametrize(("mode", "wavelength"), [("shg", 400), ("sfg", 480)])
def test_second_colour_only_changes_the_sum_frequency_carrier(mode, wavelength):
    config = PulsePropagation(mode=mode, wavelength_nm=800, second_nm=1200,
                              coupling_per_sqrt_w_mm=1e-4, steps=8)
    result = propagate_pulse(config)
    assert result["status"] == "completed"
    harmonic = result["harmonic"]
    assert harmonic["pulse_energy_j"] > 0
    assert harmonic["power_waveform"]["channels"][0]["wavelength_nm"] == pytest.approx(wavelength)
    if mode == "shg":
        without_second = propagate_pulse(config.model_copy(update={"second_nm": None}))
        assert harmonic == without_second["harmonic"]


def search(db, study, params, path, samples, upper):
    case = ExperimentCase(title="Gaussian pulse", goal="minimize width", cavity_type="custom")
    db.add(case)
    db.commit()
    bind = db.get_bind()
    base = run_study(bind, case.id, study, "BeamWeft", params)
    request = StudySearch(run_id=base["study_record"]["id"], axes=[{"paths": [path], "samples": samples}],
                          measures=[{"output": "pulse_fwhm_fs", "direction": "min", "upper": upper}])
    report = run_search(bind, case.id, request, {study.name: (study, "BeamWeft")})
    tolerance = inspect_tolerance(bind, case.id, StudyTolerance(
        search_id=report["id"], row_index=report["preferred_indices"][0], axis_index=0))
    return report, tolerance


def test_wrapped_pulse_cannot_win_a_real_study_search_or_pass_tolerance(db):
    report, tolerance = search(db, ULTRAFAST[1], {"length_mm": 1000, "beta2_fs2_per_mm": 10, "steps": 1},
                               ["beta2_fs2_per_mm"], [[10], [500]], 300)
    assert report["status"] == "partial" and report["preferred_indices"] == [0]
    invalid = report["rows"][1]
    assert invalid["state"] == "unavailable" and "window_fs" in invalid["message"]
    assert db.get(GeneratedContent, invalid["run_id"]).content["available_outputs"] == {}
    assert tolerance["upper"]["termination"] == "unknown"


@pytest.mark.parametrize(("start", "stop"), [(1, 6), (6, 1)])
def test_discrete_pass_count_search_finds_the_exact_compensation_in_either_order(db, start, stop):
    params = {"samples": 512, "elements": [{"kind": "chirped_mirror", "gdd_fs2": 4000},
                                            {"kind": "chirped_mirror", "gdd_fs2": -1000, "passes": 1}]}
    report, tolerance = search(db, ULTRAFAST[0], params, ["elements", 1, "passes"],
                               {"start": [start], "stop": [stop], "count": 6}, 200)
    assert report["status"] == "completed" and report["feasible"] == 6
    assert [row["coordinates"] for row in report["rows"] if row.get("preferred")] == [[4]]
    assert [station["position"] for station in tolerance["stations"]] == list(range(1, 7))
    assert tolerance["lower"]["termination"] == tolerance["upper"]["termination"] == "edge"


def test_new_execution_preserves_fractions_and_archived_grid_coordinates():
    axis = SearchAxis(paths=[["count"], ["offset"]], samples={"start": [1, 0.1], "stop": [6, 0.7], "count": 6})
    original = axis.points()
    assert original[2][0] == 3.0000000000000004  # A legacy grid must still match its saved readings.
    exact = axis.for_execution().points()
    assert [row[0] for row in exact] == list(range(1, 7))
    assert [row[1] for row in exact] == [row[1] for row in original]
    assert axis.points() == original
    fractional = SearchAxis(paths=[["count"]], samples={"start": [1], "stop": [2], "count": 3})
    assert fractional.for_execution().points() == [[1], [1.5], [2]]


@pytest.mark.parametrize("window, samples, warning", [(80_000, 64, "混叠"), (120, 4096, "时间窗")])
def test_fft_boundaries_stop_publication_in_both_solvers(window, samples, warning):
    inputs = dict(pulse_fwhm_fs=100, window_fs=window, samples=samples)
    for result in (compress(Compressor(**inputs)), propagate_pulse(PulsePropagation(**inputs, steps=1))):
        assert result["status"] == "partial"
        assert warning in result["message"]


def test_walkoff_outside_the_window_is_detected_on_the_harmonic_channel():
    config = PulsePropagation(mode="shg", gvm_fs_per_mm=2400, coupling_per_sqrt_w_mm=1e-4)
    result = propagate_pulse(config)
    assert result["status"] == "partial"
    assert "谐波" in result["message"] and "window_fs" in result["message"]
    extended = propagate_pulse(config.model_copy(update={"window_fs": 8000}))
    assert extended["status"] == "completed"
    assert extended["harmonic"]["pulse_fwhm_fs"] == pytest.approx(2400, rel=.02)


def test_coarse_shg_cannot_publish_created_energy_and_fine_shg_matches_the_exact_solution():
    config = PulsePropagation(mode="shg", coupling_per_sqrt_w_mm=.02, steps=1)
    coarse = propagate_pulse(config)
    assert coarse["status"] == "partial" and "steps" in coarse["message"]
    assert coarse["energy_balance"]["relative_error"] > .2
    fine = propagate_pulse(config.model_copy(update={"steps": 64}))
    assert fine["status"] == "completed" and fine["energy_balance"]["relative_error"] < 1e-8
    # Perfectly phase matched, no walkoff, loss or dispersion. At each time,
    # depleted pump and harmonic solve the coupled ODE as sech² and tanh².
    peak = 2 * math.sqrt(math.log(2) / math.pi) * config.pulse_energy_j / (config.pulse_fwhm_fs * 1e-15)
    expected = peak * math.tanh(math.sqrt(peak) * config.coupling_per_sqrt_w_mm * config.length_mm)**2
    assert fine["harmonic"]["peak_power_w"] == pytest.approx(expected, rel=1e-7)


@pytest.mark.parametrize("mode", ["shg", "sfg"])
def test_physical_attenuation_and_optional_second_input_are_in_the_energy_budget(mode):
    config = PulsePropagation(mode=mode, loss_per_mm=.5, length_mm=2, steps=8, second_energy_j=2e-9)
    result = propagate_pulse(config)
    balance = result["energy_balance"]
    assert result["status"] == "completed" and balance["relative_error"] < 1e-12
    assert balance["input_j"] == pytest.approx(3e-9 if mode == "sfg" else 1e-9, rel=1e-12, abs=0)
    assert balance["absorbed_j"] == pytest.approx(1e-9 * (1 - math.exp(-1)), rel=1e-12, abs=0)


def test_negligible_kerr_term_cannot_disguise_a_full_fft_revival():
    config = PulsePropagation(length_mm=1000, beta2_fs2_per_mm=2400**2 / math.pi / 1000,
                              gamma_per_w_mm=1e-18, steps=128)
    output = propagate_pulse(config)
    assert output["pulse_fwhm_fs"] == pytest.approx(100, rel=1e-4)
    assert output["status"] == "partial" and "window_fs" in output["message"]


def test_long_soliton_is_not_rejected_by_a_linear_group_delay_estimate():
    t0 = 50 / (2 * math.acosh(math.sqrt(2)))
    config = PulsePropagation(shape="sech2", pulse_fwhm_fs=50, length_mm=1000, steps=512,
                              beta2_fs2_per_mm=-30, gamma_per_w_mm=.002, pulse_energy_j=2e-15 * 30 / (t0 * .002))
    output = propagate_pulse(config)
    assert output["status"] == "completed" and output["warnings"] == []
    assert output["pulse_fwhm_fs"] == pytest.approx(50, rel=5e-4)


@pytest.mark.parametrize("mode", ["shg", "sfg"])
@pytest.mark.parametrize("params", [{"gvm_fs_per_mm": 38400}, {"harmonic_beta2_fs2_per_mm": 256 * 2400**2 / math.pi}])
def test_harmonic_revival_cannot_hide_excessive_walkoff_or_dispersion(mode, params):
    config = PulsePropagation(mode=mode, coupling_per_sqrt_w_mm=1e-4, steps=128, **params)
    output = propagate_pulse(config)
    assert output["status"] == "partial"
    assert "谐波" in output["message"] and "window_fs" in output["message"]


def test_second_input_walkoff_is_checked_in_sfg_only():
    config = PulsePropagation(mode="sfg", second_gvm_fs_per_mm=2400, steps=16)
    output = propagate_pulse(config)
    assert output["status"] == "partial" and "window_fs" in output["message"]
    assert propagate_pulse(config.model_copy(update={"mode": "shg"}))["status"] == "completed"


@pytest.mark.parametrize("mode", ["shg", "sfg"])
def test_runge_kutta_divergence_produces_a_saveable_diagnostic_instead_of_nan(mode):
    result = propagate_pulse(PulsePropagation(mode=mode, steps=4, coupling_per_sqrt_w_mm=.5))
    assert result["status"] == "partial" and "steps" in result["message"]
    assert "power_waveform" not in result
    json.dumps(result, allow_nan=False)
