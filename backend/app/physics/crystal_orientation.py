"""Source-versioned principal-plane indices and tensor projection at audited lines.

Uses the existing material evaluator and principal-plane ellipse geometry.
Only the explicitly audited line/polarization combinations are exposed here.
"""
import math
from scipy.optimize import brentq

from .materials import load_materials,n_real
from .nonlinear import _inplane_index,energy_conserving_third


CONFIGURATIONS={
    "ktp_1064_type_ii": {"crystal":"KTP","dataset":"ktp_eksma2022","plane":"xy",
        "first_nm":1064.,"second_nm":1064.,"angle_symbol":"φ",
        "polarizations":["o，沿 z","e，xy 平面本征偏振","e，xy 平面本征偏振"],
        "tensor_formula":"d15 sin²φ + d24 cos²φ",
        "tensor_basis":"目录给出|d15|=1.95、|d24|=3.9 pm/V；采用同号正值的显式轴约定假设，未将符号当作本批晶体实测。"},
    "lbo_1064_532_type_ii": {"crystal":"LBO","dataset":"lbo_eksma2022","plane":"yz",
        "first_nm":1064.,"second_nm":532.,"angle_symbol":"θ",
        "polarizations":["o，沿 x","e，yz 平面本征偏振","o，沿 x"],
        "tensor_formula":"d31 cosθ",
        "tensor_basis":"采用目录d31=+1.05 pm/V（给定不确定度±0.09）；固定轴及相位约定，未实施不确定度传播。"},
}


def orientation_coefficients(configuration,angle_deg):
    spec=CONFIGURATIONS[configuration]
    l1,l2=spec["first_nm"],spec["second_nm"]
    l3=energy_conserving_third(l1,l2)
    wavelengths=[l1,l2,l3]
    axes=[tuple(n_real(spec["dataset"]+"_"+axis,wavelength) for axis in "xyz") for wavelength in wavelengths]
    angle=math.radians(angle_deg)
    if spec["plane"]=="xy":
        indices=[axes[0][2],_inplane_index(axes[1][1],axes[1][0],angle),
                 _inplane_index(axes[2][1],axes[2][0],angle)]
        d_eff=1.95*math.sin(angle)**2+3.9*math.cos(angle)**2
        theta,phi=90.,angle_deg
    else:
        indices=[axes[0][0],_inplane_index(axes[1][1],axes[1][2],angle),axes[2][0]]
        d_eff=1.05*math.cos(angle)
        theta,phi=angle_deg,90.
    mismatch=math.tau*1e6*(indices[2]/l3-indices[0]/l1-indices[1]/l2)
    return {"angle_deg":angle_deg,"theta_deg":theta,"phi_deg":phi,"plane":spec["plane"],
        "first_nm":l1,"second_nm":l2,"sum_nm":l3,
        "n_first":indices[0],"n_second":indices[1],"n_sum":indices[2],
        "d_eff_pm_per_v":d_eff,"phase_mismatch_per_mm":mismatch,
        "waves":[{"wave":label,"wavelength_nm":wl,"polarization":polarization,"effective_index":index,
                  "nx":ax[0],"ny":ax[1],"nz":ax[2]}
                 for label,wl,polarization,index,ax in zip(["第一输入","第二输入","和频输出"],wavelengths,spec["polarizations"],indices,axes)]}


def resolve_orientation(configuration,angle_deg=None):
    spec=CONFIGURATIONS[configuration]
    source=load_materials()[spec["dataset"]+"_x"]["source_url"]
    if angle_deg is None:
        def mismatch(angle):return orientation_coefficients(configuration,angle)["phase_mismatch_per_mm"]
        if mismatch(0.)*mismatch(90.)>0:
            raise ValueError("所选主平面及偏振在0–90°内无相位匹配根；不能将边界角当成匹配角。")
        angle_deg=brentq(mismatch,0.,90.,xtol=1e-11)
        mode="phase_matched"
    else:
        mode="specified_angle"
    return {**orientation_coefficients(configuration,angle_deg),"angle_mode":mode,"crystal":spec["crystal"],
        "dispersion_dataset":spec["dataset"],"source_url":source,
        "tensor_formula":spec["tensor_formula"],"tensor_basis":spec["tensor_basis"],
        "angle_convention":"φ 从+x向+y，θ=90°" if spec["plane"]=="xy" else "θ 从+z向+y，φ=90°",
        "validity":{"temperature_c":[20.,20.],"wavelengths_nm":sorted(set([spec["first_nm"],spec["second_nm"],energy_conserving_third(spec["first_nm"],spec["second_nm"])])),
                    "basis":"只核验所列离散波长及目录室温公式作为20°C的条件工况；无温度调谐、波长外推或任意空间方向认证。"}}
