"""Model limits must follow evidence through ranking and tolerance calculations."""
from copy import deepcopy

import pytest

from app.models import ExperimentCase, GeneratedContent
from app.workbench.studies import run_study
from app.workbench.study_search import StudyReassessment, StudySearch, reassess_search, run_search
from app.workbench.study_tolerance import StudyTolerance, inspect_tolerance
from app.workbench.tools import STUDIES


@pytest.fixture
def comparison(db):
    case = ExperimentCase(title="Pulse window", goal="", cavity_type="custom")
    db.add(case)
    db.commit()
    study, provider = STUDIES["ultrafast_dispersion_compressor"]
    bind = db.get_bind()
    base = run_study(bind, case.id, study, provider, {
        "wavelength_nm": 800, "pulse_fwhm_fs": 50, "pulse_energy_j": 1e-9,
        "elements": [{"kind": "material", "material": "nbk7", "length_mm": 20,
                      "temperature_c": 20, "n2_m2_per_w": 0},
                     {"kind": "chirped_mirror", "gdd_fs2": 0}]})
    search = StudySearch(run_id=base["study_record"]["id"], axes=[
        {"paths": [["elements", 0, "temperature_c"]], "samples": [[20], [80], [-273.15], [-274]]},
        {"paths": [["elements", 1, "gdd_fs2"]], "samples": [[0], [-900]]}],
        measures=[{"output": "pulse_fwhm_fs", "upper": 80, "direction": "min"}])
    return bind, case.id, run_search(bind, case.id, search, STUDIES)


def test_reassessment_retains_limits_on_cached_and_other_recorded_measures(comparison):
    bind, case, report = comparison
    for measure in [None, {"output": "pulse_fwhm_fs", "upper": 60, "direction": "min"},
                    {"output": "peak_power_w", "lower": 16000, "direction": "max"}]:
        if measure:
            report = reassess_search(bind, case, StudyReassessment(search_id=report["id"], measures=[measure]))
        cold, warm = report["rows"][1], report["rows"][3]
        assert cold["preferred"] and warm["preferred"]
        assert cold["values"] == warm["values"]  # No temperature law for this glass.
        assert not cold.get("scope_warnings")
        assert warm["scope_warnings"] == report["scope_warnings"]
        assert any("80.0 °C" in note and "试算" in note for note in warm["scope_warnings"])
        assert all(r["state"] == "unavailable" and not r.get("preferred") and not r.get("run_id")
                   for r in report["rows"][4:])


def test_tolerance_reports_only_contributing_limits_and_stops_at_invalid_temperature(comparison):
    bind, case, report = comparison

    def inspect(axis, scope):
        return inspect_tolerance(bind, case, StudyTolerance(
            search_id=report["id"], axis_index=axis, row_index=0, scope=scope))

    assert not inspect(1, "slice").get("scope_warnings")
    all_settings = inspect(1, "all")
    assert all_settings["nominal"]["scope_warnings"] == report["scope_warnings"]
    assert all(station["scope_warnings"] == report["scope_warnings"] for station in all_settings["stations"])
    lower = inspect(0, "slice")["lower"]
    assert lower["stop"]["position"] == -273.15 and lower["stop"]["state"] == "unknown"
    assert lower["margin"] == 0


def test_phase_only_elements_cannot_win_an_energy_comparison_by_roundoff(comparison):
    bind, case, report = comparison
    targets = [{"output": "pulse_energy_j", "direction": "target", "target": 1e-9}]
    ranked = reassess_search(bind, case, StudyReassessment(search_id=report["id"], measures=targets))
    assert ranked["preferred_indices"] == [0, 1, 2, 3]
    assert all(row["values"]["pulse_energy_j"] == 1e-9 for row in ranked["rows"][:4])


@pytest.mark.parametrize("temperature", [80., -273.15])
def test_archived_grid_does_not_bypass_material_limits(db, comparison, temperature):
    bind, case, report = comparison
    # Simulate the saved run and grid from before port qualifications existed.
    run = db.get(GeneratedContent, report["rows"][3]["run_id"])
    old = deepcopy(run.content)
    old["inputs"]["elements"][0]["temperature_c"] = temperature
    old["output"].pop("scope_warnings")
    for port in old["available_outputs"].values():
        port.pop("scope_warnings", None)
    run.content = old
    grid = db.get(GeneratedContent, report["id"])
    saved = deepcopy(grid.content)
    saved.pop("scope_warnings")
    for row in saved["rows"]:
        row.pop("scope_warnings", None)
    grid.content = saved
    db.commit()
    args = StudyReassessment(search_id=grid.id, measures=[{"output": "pulse_fwhm_fs", "upper": 80}])
    check = StudyTolerance(search_id=grid.id, axis_index=0, row_index=1, scope="all")
    if temperature == 80.:
        revised = reassess_search(bind, case, args)
        assert "80.0 °C" in revised["rows"][3]["scope_warnings"][0]
        assert inspect_tolerance(bind, case, check)["scope_warnings"]
    else:
        with pytest.raises(ValueError, match="绝对零度"):
            reassess_search(bind, case, args)
        with pytest.raises(ValueError, match="绝对零度"):
            inspect_tolerance(bind, case, check)
    db.refresh(run)
    db.refresh(grid)
    assert run.content == old and grid.content == saved
