"""Check the exact decimal prescription before classifying an ill-conditioned round trip."""
import math
from decimal import Decimal

import pytest

from app.physics import beam
from app.physics.toolkit import run_cavity_design
from app.study_api import MissingStudyInput
from app.workbench.optics import OpticalSystem, analyze_system
from app.workbench.sampled_field import _cavity_axis


def resonator(r1, r2, gaps):
    return OpticalSystem(mode="standing_wave", wavelength_nm=917, elements=[
        {"kind": "mirror", "name": "hr", "radius_mm": r1},
        *({"kind": "space", "name": "gap", "length_mm": length, "n": n} for length, n in gaps),
        {"kind": "mirror", "name": "oc", "radius_mm": r2},
    ])


@pytest.mark.parametrize("length,r1,r2", [
    (49., None, 49.), (49., 49., 147.), (107., 321., 107.), (49., 12.25, 36.75),
    (1., .25, .75), (293., 219.75, 73.25), (100., -100., 200.),
])
def test_exact_boundary_never_publishes_a_unique_mode(length, r1, r2):
    system = resonator(r1, r2, [(length, 1)])
    result = analyze_system(system, stamp=False)
    assert not result["stable_both_planes"]
    for plane in result["planes"].values():
        assert not plane["stable"] and "input" not in plane and not plane["samples"]
    with pytest.raises(MissingStudyInput):
        _cavity_axis(system, "tangential")
    design = run_cavity_design({"R1_mm": r1 or "flat", "R2_mm": r2 or "flat", "L_mm": length})
    assert design["analysis"]["thermal_lens_limit_kind"] == "cold_marginal"
    assert not design["analysis"]["stable"] and not design["beam_envelope"]["points"]
    assert not beam.two_mirror_cavity(r1 or math.inf, r2 or math.inf, length, 917)["stable"]


@pytest.mark.parametrize("radius", [49., 107., 211., 3516.])
def test_plane_concave_immediate_neighbors_are_distinct(radius):
    for direction in (-math.inf, math.inf):
        length = math.nextafter(radius, direction)
        system = resonator(None, radius, [(length, 1)])
        result = analyze_system(system, stamp=False)
        assert result["stable_both_planes"] is (length < radius)
        if length < radius:
            z_rayleigh = math.sqrt(length * float(Decimal(str(radius)) - Decimal(str(length))))
            assert result["planes"]["tangential"]["input"]["q_imag_mm"] == pytest.approx(z_rayleigh, rel=1e-12)
            assert _cavity_axis(system, "sagittal")[0].imag == pytest.approx(z_rayleigh, rel=1e-12)


def test_plate_reduced_distance_and_decimal_split():
    # 11.4 + 51/1.5 + 3.6 = 49 mm exactly. The physical length is 66 mm.
    system = resonator(None, 49., [(11.4, 1.), (51., 1.5), (3.6, 1.)])
    assert not analyze_system(system, stamp=False)["stable_both_planes"]
    design = run_cavity_design({"R1_mm": "flat", "R2_mm": 49., "L_mm": 66.,
                                "crystal": {"n": 1.5, "thickness_mm": 51., "position_mm": 11.4}})
    assert not design["analysis"]["stable"]
    assert not design["beam_envelope"]["points"]
    shorter = resonator(None, 49., [(11.4, 1.), (51., 1.5), (3.5, 1.)])
    assert analyze_system(shorter, stamp=False)["stable_both_planes"]


def test_oblique_mirror_requires_independent_axes():
    system = resonator(None, 100., [(100., 1.)])
    system.elements[-1].aoi_deg = 30.
    result = analyze_system(system, stamp=False)
    assert not result["planes"]["tangential"]["stable"]
    assert result["planes"]["sagittal"]["stable"]



def test_external_matrices_and_unknown_index_are_not_reconstructed(monkeypatch):
    from app.workbench.optics import axis_geometry

    def forbidden(*args, **kwargs):
        pytest.fail("geometry-only matrix evaluation must preserve the supplied transform")

    monkeypatch.setattr(beam, "cavity_mode_q", forbidden)
    if hasattr(beam, "two_mirror_mode"):
        monkeypatch.setattr(beam, "two_mirror_mode", forbidden)
    system = resonator(None, 49., [(49., 1.)])
    # Override the supplied, physical 49 mm spacing by a solved 17 mm forward transform.
    forward = [beam.free_space(17.), beam.mirror_curved(49.)]
    for n in (1., None):
        system.elements[1].n = n
        _, axis = axis_geometry(system, "tangential", forward)
        assert axis["stable"] and axis["m"] == pytest.approx(1. - 34./49.)
        if n is not None:
            assert axis["g_product"] == pytest.approx(1. - 17./49.)
        else:
            assert "g_product" not in axis


def test_catalog_slab_uses_resolved_matrix(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("avoid reconstructing a catalog index")

    if hasattr(beam, "two_mirror_mode"):
        monkeypatch.setattr(beam, "two_mirror_mode", forbidden)
    system = resonator(None, 200., [(90., 1.)]).model_dump()
    gap = system["elements"][1]
    gap.pop("n")
    gap["index_reference"] = {"model": "fused_silica"}
    result = analyze_system(system, stamp=False)
    n = result["system"]["elements"][1]["n"]
    assert 1.3 < n < 1.6
    assert result["planes"]["tangential"]["m"] == pytest.approx(1. - 2*90./n/200.)


def test_design_air_gap_preserves_exact_boundary():
    from app.workbench.optics import air_gap

    system = resonator(None, 49., [(49., 1.)]).model_dump()
    system["elements"][1] = air_gap("air", 49.)
    assert not analyze_system(system, stamp=False)["stable_both_planes"]


def test_matrix_only_geometry_cannot_require_a_gaussian_q(monkeypatch):
    from app.workbench.optics import axis_geometry

    def forbidden(*args, **kwargs):
        pytest.fail("matrix-only telemetry must not require an eigenmode")

    monkeypatch.setattr(beam, "cavity_mode_q", forbidden)
    system = resonator(None, 100., [(37., 1.)]).model_dump()
    system["elements"][1]["length_mm"] = 13.
    system["elements"].insert(1, {"kind": "matrix", "name": "drift", "matrix_t": [1, 24, 0, 1]})
    _, axis = axis_geometry(OpticalSystem(**system), "sagittal")
    assert axis["stable"] and axis["m"] == pytest.approx(.26)


def test_empty_geometry_is_rejected_before_selecting_a_mirror():
    from app.workbench.authoring import EditableSystem
    from app.workbench.optics import axis_geometry

    with pytest.raises(ValueError):
        axis_geometry(EditableSystem(mode="standing_wave", elements=[]), "tangential")
