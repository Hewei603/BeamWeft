import math

import pytest

from app.physics import beam
from app.workbench.optics import OpticalElement, OpticalSystem, _matrix, analyze_system


@pytest.mark.parametrize("index,length", [(1.46, 3.2), (1.79, 8.5), (2.12, 10.)])
def test_brewster_path_and_internal_beam(index, length):
    plate = OpticalElement(kind="space",name="plate",length_mm=length,n=index,brewster=True)
    assert _matrix(plate,"tangential")[0,1] == pytest.approx(length/index**3, rel=1e-13)
    assert _matrix(plate,"sagittal")[0,1] == pytest.approx(length/index, rel=1e-13)
    result = analyze_system(OpticalSystem(mode="single_pass",wavelength_nm=795,input_radius_mm=.6,elements=[plate]))
    assert result["planes"]["tangential"]["samples"][0]["radius_mm"] == pytest.approx(.6*index, rel=1e-13)
    assert result["planes"]["sagittal"]["samples"][0]["radius_mm"] == pytest.approx(.6, rel=1e-13)


@pytest.mark.parametrize("angle,focal", [(13.5, 200), (41.2,-90)])
def test_coddington_focus(angle, focal):
    lens = OpticalElement(kind="lens",name="lens",aoi_deg=angle,focal_mm=focal)
    cosine = math.cos(math.radians(angle))
    for axis, expected in (("tangential", focal*cosine),("sagittal", focal/cosine)):
        assert -1/_matrix(lens,axis)[1,0] == pytest.approx(expected,rel=1e-13)


def test_immersed_thick_lens():
    system = OpticalSystem(mode="single_pass",wavelength_nm=780,input_radius_mm=.5,elements=[
        {"name":"liquid","kind":"space","n":1.33,"length_mm":2},
        {"name":"glass","kind":"thick_lens","index_reference":{"model":"nbk7"},"length_mm":5,
         "front_radius_mm":134,"back_radius_mm":-85},
        {"name":"oil","kind":"space","n":1.47,"length_mm":2}])
    glass = system.elements[1]
    c1 = (1.33-glass.n)/134
    c2 = (glass.n-1.47)/-85
    expected = beam.matrix(1,0,c2,1) @ beam.slab(5,glass.n) @ beam.matrix(1,0,c1,1)
    assert _matrix(glass,"tangential") == pytest.approx(expected,rel=1e-13)

def test_oblique_parallel_plate_between_different_ambient_indices():
    import math
    from app.workbench.optics import OpticalSystem, _matrix
    system=OpticalSystem(mode="single_pass",input_radius_mm=.5,wavelength_nm=850,elements=[
        {"kind":"space","name":"upstream","n":1.31,"length_mm":1},
        {"kind":"thick_lens","name":"flat faces","n":1.7,"length_mm":5,"aoi_deg":21},
        {"kind":"space","name":"downstream","n":1.42,"length_mm":1}])
    angle=math.radians(21)
    cosine=math.cos(angle)
    invariant=1.31*math.sin(angle)
    m=math.sqrt(1-(invariant/1.42)**2)/cosine
    mat=_matrix(system.elements[1],"tangential")
    assert mat[0,0]==pytest.approx(m,rel=1e-13)
    assert mat[1,1]==pytest.approx(1/m,rel=1e-13)
    assert mat[0,1]==pytest.approx(m*5/1.7*cosine**2/(1-(invariant/1.7)**2),rel=1e-13)
