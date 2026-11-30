"""Independent reduced-ray matrix check by the nonlinear review partition."""
import math

import numpy as np
import pytest

from app.physics.thermo_resonator import rod_mode, solve_operating_point
from app.workbench.thermo_laser_study import CoupledLaserScan


@pytest.mark.parametrize("index,dioptres", [(1.,0.),(1.82,0.),(1.82,3.),(1.82,10.),(2.4,-2.)])
def test_air_equivalent_thermal_power_against_reduced_ray_roundtrip(index, dioptres):
    p=CoupledLaserScan(operation="cw",crystal_index=index,input_radius_mm=600.,output_radius_mm=300.)
    # Construct in (x,n*theta), independent of product beam/interface helpers.
    a=p.crystal_start_mm+p.gain_length_mm/(2*index)
    b=p.cavity_length_mm-p.crystal_start_mm-p.gain_length_mm+p.gain_length_mm/(2*index)
    left=np.array([[1.,a],[0.,1.]])
    right=np.array([[1.,b],[0.,1.]])
    lens=np.array([[1.,0.],[-dioptres/1000,1.]])
    mirror1=np.array([[1.,0.],[-2/p.input_radius_mm,1.]])
    mirror2=np.array([[1.,0.],[-2/p.output_radius_mm,1.]])
    matrix=mirror1@left@lens@right@mirror2@right@lens@left
    roots=np.roots([matrix[1,0],matrix[1,1]-matrix[0,0],-matrix[0,1]])
    q=next(r for r in roots if r.imag>0)
    q_screen=q+a  # Reduced q is q_medium/n; physical beam radius is continuous.
    radius=math.sqrt(-p.signal_nm*1e-6/(math.pi*(1/q_screen).imag))
    actual,trace=rod_mode(p,dioptres)
    assert trace==pytest.approx(np.trace(matrix)/2,abs=1e-12)
    assert actual==pytest.approx(radius,rel=1e-12)


def test_feedback_deposited_heat_has_an_independent_complete_energy_account():
    p=CoupledLaserScan(operation="cw",cavity_length_mm=45,output_radius_mm=500,pump_radius_mm=.45)
    pump=30.
    excited=pump*p.absorption_fraction*p.pump_yield*p.pump_nm/p.signal_nm
    calls=[]

    def rates(_,power,area,fraction,refined):
        stimulated=excited*.6*fraction
        calls.append((area,fraction,stimulated))
        return {"converged":True,"status":"completed","stimulated_w":stimulated,"output_w":stimulated*.8}

    result=solve_operating_point(p,pump,rates)
    assert result["status"]=="ok"
    fluorescence=p.fluorescence_escape_fraction*(excited-result["stimulated_w"])
    assert result["heat_w"]+fluorescence+result["stimulated_w"]==pytest.approx(pump*p.absorption_fraction)
    assert len(calls)>2
    assert calls[-1][1]!=pytest.approx(calls[0][1],rel=.001)
    assert result["iteration_log"][-1]["relative_residual"]<=p.relative_tolerance
