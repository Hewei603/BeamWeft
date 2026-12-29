"""Principal-plane phase matching, tensor projection and Poynting-vector walkoff."""
import math
import numpy as np
from scipy.optimize import brentq, minimize_scalar

from .materials import load_materials,n_real,index_info
from .nonlinear import _inplane_index,energy_conserving_third,_TYPE_ASSIGNMENTS


class NoPhaseMatch(ValueError):
    """A negative root search still carries the material-domain evidence."""

    def __init__(self, warnings):
        super().__init__("给定温度、偏振和主平面内没有相位匹配根。")
        self.warnings = warnings


def crystal_temperature_evidence(temperature_c):
    """Separate the point used for the coefficients from a documented fit range.

    The bundled nonlinear datasets give no common temperature calibration bounds.
    These are the existing phase-match screening limits, not material data.
    """
    temperature = float(temperature_c)
    if not math.isfinite(temperature) or temperature <= -273.15:
        raise ValueError("晶体工况温度必须高于绝对零度。")
    low, high = -50., 300.
    warnings = []
    if not low <= temperature <= high:
        warnings.append(
            f"温度 {temperature} °C 超出常见晶体热光系数标定区间的通用警戒范围（{low:g} 至 {high:g} °C）。"
            "未核实该材料的标定温区，结果仅供外推试算。"
        )
    return {"evaluated_c": temperature, "calibration_range_c": None,
            "guard_range_c": [low, high], "warnings": warnings}


def nonlinear_family(material):
    key = material.lower().strip().replace(":", "_").replace("-","_")
    return {"ppln":"mgo_ln","mgo_ppln":"mgo_ln","mgoppln":"mgo_ln","kd*p":"dkdp"}.get(key,key)


def phase_matched_coefficients(material,first_nm,second_nm=None,temperature_c=20.,pm_type="I",
                               plane=None,*,angle_deg=None,assignment=None,tensor=None,dataset=None,
                               poling_period_um=None, phi_deg=None):
    """Contract the optical-frame d matrix with the three principal-plane modes."""
    family = nonlinear_family(material)
    families = load_materials()["_meta"]["nonlinear_crystals"]
    if family not in families:
        raise ValueError(f"材料库中没有 {material} 的非线性张量与主轴色散。")
    data = families[family]
    if dataset=="catalogue":
        axes=data.get("catalogue_axes",data["axes"])
    else:
        axes = data["axes"] if not dataset else [dataset+"_"+axis for axis in "xyz"]
    second_nm = first_nm if second_nm is None else second_nm
    wavelengths = np.array([first_nm,second_nm,energy_conserving_third(first_nm,second_nm)])
    temperature = crystal_temperature_evidence(temperature_c)
    infos = [[index_info(axis,wl,temperature_c) for axis in axes] for wl in wavelengths]
    indices = np.array([[item.n for item in row] for row in infos])
    warnings = sorted({f"{item.material}：{item.wavelength_nm:g} nm 超出色散实测区间。"
                       for row in infos for item in row if not item.in_range})
    warnings.extend(temperature["warnings"])
    if not np.isfinite(indices).all() or (indices <= 0).any():
        raise ValueError("晶体色散模型在参与波长处无有效正折射率，请核对波长和材料。")
    d = np.asarray(tensor if tensor is not None else data["d"])
    if d.shape != (3,6):
        raise ValueError("光学主轴系压缩张量需为 3×6（xx, yy, zz, yz, zx, xy）。")
    cartesian = np.eye(3)
    planes = [plane] if plane else (["yz","xz"] if axes[0]==axes[1] else ["xy","yz","xz"])
    candidates = []
    for cut in planes:
        qpm = cut=="qpm"
        fixed,origin,turn = {"xy":(2,0,1),"yz":(0,2,1),"xz":(1,2,0),"qpm":(2,0,1)}[cut]
        polarizations = [assignment] if assignment else ([("o","o","o")] if qpm else _TYPE_ASSIGNMENTS[pm_type])
        for pols in polarizations:
            def modes(angle):
                k = math.cos(angle)*cartesian[origin]+math.sin(angle)*cartesian[turn]
                inside = math.cos(angle)*cartesian[turn]-math.sin(angle)*cartesian[origin]
                polar = np.array([cartesian[fixed] if p == "o" else inside for p in pols])
                n = np.sum((polar/indices)**2,axis=1)**-.5
                return k,polar,n
            def mismatch(angle):
                n = modes(angle)[2]/wavelengths
                return math.tau*1e6*(n[2]-n[1]-n[0])
            if angle_deg is not None or qpm:
                angle = math.radians(angle_deg or 0)
            else:
                lo,hi = 0., math.pi/2
                if mismatch(lo)*mismatch(hi)>0:
                    continue
                angle = brentq(mismatch,lo,hi,xtol=1e-14)
            k,polar,n = modes(angle)
            def projection(p):
                a,b,out = p
                contracted = [*(a*b),a[1]*b[2]+a[2]*b[1],a[2]*b[0]+a[0]*b[2],a[0]*b[1]+a[1]*b[0]]
                return float(out @ d @ contracted)
            def rotation(phi):
                cs,sn = math.cos(phi),math.sin(phi)
                return np.array([[cs,-sn,0],[sn,cs,0],[0,0,1]])
            # Polarizations here are displacement eigenvectors. E=ε⁻¹D,
            # S∥E×(k×E). Positive T points toward increasing cut angle.
            tangential = math.cos(angle)*cartesian[turn]-math.sin(angle)*cartesian[origin]
            sagittal = cartesian[fixed]
            if axes[0]==axes[1] and not qpm and cut in ("xz","yz") and (plane is None or phi_deg is not None):
                # Phase matching fixes θ alone. The crystal tensor still depends
                # on azimuth. Choose its maximum when the user omits the cut φ.
                current_phi = math.atan2(k[1],k[0])
                if phi_deg is None:
                    def objective(delta):
                        return -abs(projection(polar @ rotation(delta).T))
                    offsets = np.arange(24)*math.tau/24
                    best = offsets[np.argmin([objective(v) for v in offsets])]
                    offset = minimize_scalar(objective,method="bounded",
                        bounds=(best-math.pi/12,best+math.pi/12),options={"xatol":1e-13}).x
                else:
                    offset = math.radians(phi_deg)-current_phi
                R = rotation(offset)
                k, polar, tangential, sagittal = R@k, polar@R.T, R@tangential, R@sagittal
            deff = projection(polar)
            field = polar / indices**2
            flow = np.cross(field,np.cross(k,field))
            transverse = np.column_stack((flow@tangential,flow@sagittal))
            walks = 1000*np.arctan2(transverse,(flow@k)[:,None])
            walkoff = float(np.linalg.norm(walks[2]))
            delta = mismatch(angle)
            period = poling_period_um
            grating = 0.
            if qpm:
                period = poling_period_um or (math.tau*1000/abs(delta) if delta else None)
                grating = math.copysign(math.tau*1000/period,delta) if period else 0.
                deff *= 2/math.pi
            candidates.append({"crystal":family.upper(),"dispersion_axes":axes,"plane":cut,"angle_deg":math.degrees(angle),
                "theta_deg":math.degrees(math.acos(k[2])),"phi_deg":math.degrees(math.atan2(k[1],k[0]))%360,
                "first_nm":first_nm,"second_nm":second_nm,"sum_nm":float(wavelengths[2]),
                "n_first":float(n[0]),"n_second":float(n[1]),"n_sum":float(n[2]),"d_eff_pm_per_v":deff,
                "walkoff_mrad":walkoff,"walkoff_xy_mrad":walks.tolist(),"assignment":list(pols),"phase_mismatch_per_mm":delta-grating,
                "qpm_wavevector_per_mm":grating,"poling_period_um":period,"point_group":data["group"],
                "confidence":"out_of_range" if warnings else "model","warnings":warnings,
                "temperature_evidence":temperature,
                "tensor_source":"运行输入提供的光学主轴系实测或标定张量" if tensor is not None else data["source"]})
    if not candidates:
        raise NoPhaseMatch(warnings)
    return max(candidates,key=lambda row:abs(row["d_eff_pm_per_v"]))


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


def orientation_coefficients(configuration,angle_deg,first_nm=None,second_nm=None,temperature_c=20.):
    spec=CONFIGURATIONS[configuration]
    l1,l2=first_nm or spec["first_nm"],second_nm or spec["second_nm"]
    l3=energy_conserving_third(l1,l2)
    wavelengths=[l1,l2,l3]
    axes=[tuple(n_real(spec["dataset"]+"_"+axis,wavelength,temperature_c) for axis in "xyz") for wavelength in wavelengths]
    angle=math.radians(angle_deg)
    if spec["plane"]=="xy":
        indices=[axes[0][2],_inplane_index(axes[1][1],axes[1][0],angle),
                 _inplane_index(axes[2][1],axes[2][0],angle)]
        assignment = ("o","e","e")
        theta,phi=90.,angle_deg
    else:
        indices=[axes[0][0],_inplane_index(axes[1][1],axes[1][2],angle),axes[2][0]]
        assignment = ("o","e","o")
        theta,phi=angle_deg,90.
    mismatch=math.tau*1e6*(indices[2]/l3-indices[0]/l1-indices[1]/l2)
    generic=phase_matched_coefficients(spec["crystal"],l1,l2,temperature_c,plane=spec["plane"],
                                      angle_deg=angle_deg,assignment=assignment,dataset=spec["dataset"])
    return {**generic,"angle_deg":angle_deg,"theta_deg":theta,"phi_deg":phi,"plane":spec["plane"],
        "first_nm":l1,"second_nm":l2,"sum_nm":l3,
        "n_first":indices[0],"n_second":indices[1],"n_sum":indices[2],
        "phase_mismatch_per_mm":mismatch,
        "waves":[{"wave":label,"wavelength_nm":wl,"polarization":polarization,"effective_index":index,
                  "nx":ax[0],"ny":ax[1],"nz":ax[2]}
                 for label,wl,polarization,index,ax in zip(["第一输入","第二输入","和频输出"],wavelengths,spec["polarizations"],indices,axes)]}


def resolve_orientation(configuration,angle_deg=None,first_nm=None,second_nm=None,temperature_c=20.):
    spec=CONFIGURATIONS[configuration]
    source=load_materials()[spec["dataset"]+"_x"]["source_url"]
    if angle_deg is None:
        def mismatch(angle):return orientation_coefficients(configuration,angle,first_nm,second_nm,temperature_c)["phase_mismatch_per_mm"]
        if mismatch(0.)*mismatch(90.)>0:
            raise ValueError("所选主平面及偏振在0–90°内无相位匹配根；不能将边界角当成匹配角。")
        angle_deg=brentq(mismatch,0.,90.,xtol=1e-11)
        mode="phase_matched"
    else:
        mode="specified_angle"
    values=orientation_coefficients(configuration,angle_deg,first_nm,second_nm,temperature_c)
    return {**values,"angle_mode":mode,"crystal":spec["crystal"],
        "dispersion_dataset":spec["dataset"],"source_url":source,
        "tensor_formula":spec["tensor_formula"],"tensor_basis":spec["tensor_basis"],
        "angle_convention":"φ 从+x向+y，θ=90°" if spec["plane"]=="xy" else "θ 从+z向+y，φ=90°",
        "validity":{"temperature_c":[temperature_c,temperature_c],"wavelengths_nm":sorted(set(values[k] for k in ("first_nm","second_nm","sum_nm"))),
                    "basis":"主轴色散与热光模型在本次指定工况求值，非线性系数取目录值。"}}
