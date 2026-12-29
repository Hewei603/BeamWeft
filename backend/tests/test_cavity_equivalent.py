"""Equivalent unpowered paths preserve mode decisions at the two-mirror limit."""
import pytest

from app.workbench.optics import OpticalElement, OpticalSystem, analyze_system, axis_geometry


def cavity(part, gap, target=49.):
    return OpticalSystem(mode="standing_wave", wavelength_nm=917., elements=[
        dict(kind="mirror", name="flat"),
        dict(name="section", **part),
        dict(kind="space", length_mm=gap, name="air"),
        dict(kind="mirror", name="end", radius_mm=target),
    ])


@pytest.mark.parametrize(("part", "gap"), [
    (dict(kind="matrix", matrix_t=[1, 0, 0, 1]), 49.),
    (dict(kind="matrix", matrix_t=[1, 12, 0, 1]), 37.),
    (dict(kind="matrix", matrix_t=[1, -11, 0, 1]), 60.),
    (dict(kind="grin", gradient_per_mm=0, n=1.5, length_mm=24.), 33.),
    (dict(kind="thick_lens", n=1.5, length_mm=24.), 33.),
])
def test_unpowered_section_boundary_and_neighbors(part, gap):
    for distance in (gap - .25, gap, gap + .25):
        sys = cavity(part, distance)
        result = analyze_system(sys, stamp=False)
        assert result["stable_both_planes"] is (distance < gap)
        for axis in ("tangential", "sagittal"):
            plane = result["planes"][axis]
            assert bool(plane.get("input")) is (distance < gap)
            assert axis_geometry(sys, axis)[1]["stable"] is (distance < gap)
            if distance < gap:
                assert plane["input"]["q_imag_mm"]**2 == pytest.approx(48.75 * .25)


def test_drifting_axis_only():
    sys = cavity(dict(kind="matrix", matrix_t=[1, 12, 0, 1], matrix_s=[1, 7, 0, 1]), 37.)
    planes = analyze_system(sys, stamp=False)["planes"]
    assert not planes["tangential"]["stable"]
    assert planes["sagittal"]["stable"]
    assert planes["sagittal"]["input"]["q_imag_mm"]**2 == pytest.approx(44 * 5)


def test_do_not_strip_focusing_or_magnifying_matrix():
    sys = cavity(dict(kind="matrix", matrix_t=[1, 0, -.003, 1], matrix_s=[2, 0, 0, .5]), 38.)
    sys.elements.insert(1, OpticalElement(kind='space', name='before', length_mm=11.))
    for axis in ("tangential", "sagittal"):
        m, info = axis_geometry(sys, axis)
        assert info["m"] == pytest.approx(m.trace() * .5)
        assert info["m"] != pytest.approx(-1.)
