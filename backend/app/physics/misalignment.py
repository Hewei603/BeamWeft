"""Closed ray axis of a coplanar cavity with affine mirror and lens perturbations."""
import math
import numpy as np
from scipy.integrate import quad
from scipy.special import ndtr


def _through_aperture(ap,center,width):
    """Integrate the rotated bivariate normal in aperture-local coordinates."""
    a,b = ap.width_mm/2,(ap.height_mm or ap.width_mm)/2
    phi=math.radians(ap.angle_deg)
    rot=np.array([[math.cos(phi),math.sin(phi)],[-math.sin(phi),math.cos(phi)]])
    mu=rot @ (np.asarray(center)-[ap.center_t_mm,ap.center_s_mm])
    covariance=rot @ np.diag((np.asarray(width)/2)**2) @ rot.T
    std=math.sqrt(covariance[0,0])
    beta=covariance[1,0]/covariance[0,0]
    sigma=math.sqrt(covariance[1,1]-beta*covariance[0,1])
    def integrand(u):
        x=mu[0]+u*std
        ymax=b*math.sqrt(max(0.,1-(x/a)**2)) if ap.shape=="ellipse" else b
        mean_y=mu[1]+beta*(x-mu[0])
        return math.exp(-u*u/2)/math.sqrt(math.tau)*(ndtr((ymax-mean_y)/sigma)-ndtr((-ymax-mean_y)/sigma))
    low,high=max(-12.,(-a-mu[0])/std),min(12.,(a-mu[0])/std)
    return quad(integrand,low,high,epsabs=1e-13,epsrel=1e-10)[0] if low<high else 0.


def _build_hot_cavity_from_scan(scan_cfg, thermal_focal_mm):
    from ..workbench.alignment_study import Cavity

    L = float(scan_cfg.cavity_length_mm)
    z_c = float(scan_cfg.crystal_start_mm)
    half = float(scan_cfg.gain_length_mm) / 2.0
    z_m = z_c + half
    z_e = z_c + float(scan_cfg.gain_length_mm)
    aps = sorted(list(getattr(scan_cfg, "intracavity_apertures", None) or ()), key=lambda a: float(a.z_mm))

    hr_ap = min((float(a.diameter_mm) for a in aps if float(a.z_mm) <= 1e-9), default=None)
    oc_ap = min((float(a.diameter_mm) for a in aps if float(a.z_mm) >= L - 1e-9), default=None)
    interior_aps = [a for a in aps if 1e-9 < float(a.z_mm) < L - 1e-9]

    hr_el = {"uid": "hr", "kind": "mirror", "name": "HR", "radius_mm": scan_cfg.input_radius_mm}
    if hr_ap is not None:
        hr_el["clear_aperture"] = {"shape": "ellipse", "width_mm": hr_ap}
    elems = [hr_el]
    # Avoid duplicating an aperture right on a boundary between adjacent segments by assigning it once.
    assigned_ids: set[int] = set()

    def _seg_aps(z0: float, z1: float, include_end: bool = False):
        picked = []
        for idx, ap in enumerate(interior_aps):
            if idx in assigned_ids:
                continue
            za = float(ap.z_mm)
            if (za >= z0 - 1e-9) and (za <= z1 + 1e-9 if include_end else za < z1 - 1e-9):
                picked.append(ap)
                assigned_ids.add(idx)
        return picked

    def _emit_segment(z0: float, z1: float, uid: str, name: str, extra: dict, include_end: bool = False):
        if z1 <= z0 + 1e-12:
            return
        seg_aps = _seg_aps(z0, z1, include_end=include_end)
        if not seg_aps:
            elems.append({"uid": uid, "kind": "space", "name": name, "length_mm": z1 - z0, **extra})
            return
        cur = z0
        pidx = 0
        for aidx, ap in enumerate(seg_aps):
            za = max(z0, min(z1, float(ap.z_mm)))
            if za > cur + 1e-12:
                elems.append({"uid": f"{uid}_{pidx}" if pidx else uid, "kind": "space", "name": name, "length_mm": za - cur, **extra})
                pidx += 1
            elems.append({
                "uid": f"ap_{uid}_{aidx}",
                "kind": "space",
                "name": f"{ap.name} Ø{float(ap.diameter_mm):g}mm",
                "length_mm": 0.0,
                "clear_aperture": {"shape": "ellipse", "width_mm": float(ap.diameter_mm)},
            })
            cur = za
        if z1 > cur + 1e-12:
            elems.append({"uid": f"{uid}_{pidx}" if pidx else uid, "kind": "space", "name": name, "length_mm": z1 - cur, **extra})

    _emit_segment(0.0, z_c, "front_gap", "Front gap", {})
    _emit_segment(z_c, z_m, "crystal_front", "Crystal front half", {"n": scan_cfg.crystal_index, "medium_role": "gain"})
    if thermal_focal_mm is not None and math.isfinite(thermal_focal_mm) and abs(thermal_focal_mm) > 0:
        elems.append({"uid": "thermal_lens", "kind": "lens", "name": "Thermal lens", "focal_mm": float(thermal_focal_mm)})
    _emit_segment(z_m, z_e, "crystal_rear", "Crystal rear half", {"n": scan_cfg.crystal_index, "medium_role": "gain"})
    _emit_segment(z_e, L, "rear_gap", "Rear gap", {}, include_end=True)

    oc_el = {"uid": "oc", "kind": "mirror", "name": "OC", "radius_mm": scan_cfg.output_radius_mm}
    if oc_ap is not None:
        oc_el["clear_aperture"] = {"shape": "ellipse", "width_mm": oc_ap}
    elems.append(oc_el)
    return Cavity.model_validate({"mode": "standing_wave", "wavelength_nm": scan_cfg.signal_nm, "elements": elems})


def _inject_thermal_lens(system, focal_mm, gain_uid=None):
    from ..workbench.alignment_study import Cavity

    if focal_mm is None or not math.isfinite(focal_mm) or focal_mm == 0:
        return system
    elems = [e.model_dump(mode="json") for e in system.elements]
    idx = None
    if gain_uid:
        idx = next((i for i, e in enumerate(elems) if e.get("uid") == gain_uid), None)
    else:
        idx = next((i for i, e in enumerate(elems) if e.get("medium_role") == "gain"), None)
    if idx is None:
        raise ValueError("未在 system 中找到要注入热透镜的增益晶体元件（请指定 gain_uid 或设置 medium_role='gain'）。")
    rod = elems[idx]
    if rod.get("kind") != "space" or not rod.get("length_mm"):
        raise ValueError("注入热透镜的增益元件须为具有正长度的 space 介质段。")
    half = float(rod["length_mm"]) / 2.0
    first_half = {**rod, "uid": f"{rod['uid']}_front", "length_mm": half}
    # The physical entrance stop stays at the front face when inserting the hot lens.
    second_half = {**rod, "uid": f"{rod['uid']}_rear", "length_mm": half, "clear_aperture": None}
    lens = {"uid": "thermal_lens", "kind": "lens", "name": "Thermal lens", "focal_mm": float(focal_mm)}
    new_elems = [*elems[:idx], first_half, lens, second_half, *elems[idx + 1:]]
    data = system.model_dump(mode="json")
    data["elements"] = new_elems
    return Cavity.model_validate(data)


def _error_value(perturbation, key):
    if perturbation is None:
        return 0.0
    if key == "tilt_t_urad":
        return float(perturbation.tilt_t_urad) + 1000.0 * float(getattr(perturbation, "tilt_t_mrad", 0.0))
    if key == "tilt_s_urad":
        return float(perturbation.tilt_s_urad) + 1000.0 * float(getattr(perturbation, "tilt_s_mrad", 0.0))
    return float(getattr(perturbation, key, 0.0))


def cavity_misalignment(p):
    from ..workbench.optics import _matrix, analyze_system

    thermal_state = None
    if p.thermal_cavity is not None:
        from ..workbench.thermo_laser_study import run_coupled_scan
        scan_res = run_coupled_scan(p.thermal_cavity)
        rows = scan_res.get("rows") or []
        if p.thermal_pump_index >= len(rows):
            raise ValueError(f"thermal_pump_index={p.thermal_pump_index} 超出热腔工况数量 ({len(rows)})。")
        row = rows[p.thermal_pump_index]
        if row.get("status") != "ok":
            return {"status": "unstable", "trajectory": [], "sensitivity": [], "thermal_state": row}
        f_th = row.get("thermal_focal_mm")
        system = _build_hot_cavity_from_scan(p.thermal_cavity, f_th)
        thermal_state = {
            "pump_w": row.get("pump_w"),
            "output_w": row.get("output_w"),
            "thermal_focal_mm": f_th,
            "thermal_power_dioptres": row.get("thermal_power_dioptres"),
            "mode_radius_mm": row.get("mode_radius_mm"),
        }
    else:
        system = p.system
        if p.thermal_focal_mm is not None:
            system = _inject_thermal_lens(system, p.thermal_focal_mm, p.gain_uid)
            thermal_state = {"thermal_focal_mm": float(p.thermal_focal_mm), "source": "explicit_thermal_focal_mm"}

    geometry=analyze_system(system,profile=False,stamp=False)
    if not geometry["stable_both_planes"]:
        return {"status":"unstable","trajectory":[],"sensitivity":[], **({"thermal_state": thermal_state} if thermal_state else {})}
    elems=system.elements
    standing=system.mode=="standing_wave"
    forward=list(range(1 if standing else 0,len(elems)))
    trip=[(j,False) for j in forward]+([(j,True) for j in reversed(forward[:-1])]+[(0,True)] if standing else [])
    axes=("tangential","sagittal")
    adjusted={error.uid:error for error in p.errors}
    known={e.uid for e in elems}
    unknown=set(adjusted)-known
    if unknown or (p.output_uid is not None and p.output_uid not in known):
        raise ValueError(f"失调元件或输出参考面的标识未出现在谐振腔中（未知：{sorted(unknown)}；可用：{sorted(known)}）。")
    exit_at=next((i for i,e in enumerate(elems) if e.uid==p.output_uid),len(elems)-1)
    total_length = sum(x.length_mm for x in elems)
    if any(z > total_length + 1e-9 for z in (p.probe_positions_mm or ())):
        raise ValueError(f"probe_positions_mm 超出腔长 [0, {total_length:g}] mm。")
    trajectory=[{"uid":e.uid,"z_mm":sum(x.length_mm for x in elems[:i+1])} for i,e in enumerate(elems)]
    sensitivity=[]
    plane_paths = {}
    for plane,suffix in zip(axes,("t","s")):
        transfers=[]
        for i,reverse in trip:
            e=elems[i]
            m=_matrix(e,plane,system.wavelength_nm)
            if reverse:
                a,b,c,d=m.ravel()
                m=np.array([[d,b],[c,a]])
            local=np.eye(3)
            local[:2,:2]=m
            deflection=np.zeros(2)
            if e.kind=="mirror":
                deflection[1]=2e-6*(math.cos(math.radians(e.aoi_deg)) if plane=="sagittal" else 1.)
                error_key="tilt_"+suffix+"_urad"
            else:
                deflection=(np.eye(2)-m)[:,0]*.001
                error_key="decenter_"+suffix+"_um"
            local[:2,2]=deflection*_error_value(adjusted.get(e.uid),error_key)
            transfers.append((i,local,deflection))
        def closed(unit=None):
            rt=np.eye(3)
            matrices=[]
            for i,base,deflection in transfers:
                mat=base.copy()
                if unit is not None:
                    mat[:2,2]=deflection if i==unit else 0.
                matrices.append(mat)
                rt=mat @ rt
            x=np.r_[np.linalg.solve(np.eye(2)-rt[:2,:2],rt[:2,2]),1.]
            points={0:x[:2].copy()} if standing else {}
            for (idx,_),mat in zip(trip[:len(forward)],matrices):
                x=mat @ x
                points[idx]=x[:2].copy()
            return points
        path=closed()
        plane_paths[suffix] = path
        for i,vec in path.items():
            trajectory[i]["offset_"+suffix+"_mm"]=float(vec[0])
            trajectory[i]["offset_"+suffix+"_um"]=float(vec[0]*1000.0)
            trajectory[i]["angle_"+suffix+"_mrad"]=float(vec[1]*1000)
        for i,e in enumerate(elems):
            if e.kind not in {"mirror","lens","thick_lens"}:
                continue
            derivative=closed(i)[exit_at]
            sensitivity.append({"uid":e.uid,"axis":suffix,"parameter":"tilt_urad" if e.kind=="mirror" else "decenter_um",
                                "offset_mm_per_unit":float(derivative[0]),"angle_mrad_per_unit":float(1000*derivative[1]),
                                "abs_offset_mm_per_unit":abs(float(derivative[0]))})
    for i,(e,row) in enumerate(zip(elems,trajectory)):
        if e.clear_aperture:
            if i:
                center=[trajectory[i-1]["offset_"+s+"_mm"] for s in ("t","s")]
                width=[geometry["planes"][plane]["elements"][i-1]["radius_mm"] for plane in axes]
            else:
                center=[trajectory[-1]["offset_"+s+"_mm"] for s in ("t","s")] if not standing else [row["offset_"+s+"_mm"] for s in ("t","s")]
                width=[geometry["planes"][plane]["input"]["radius_mm"] for plane in axes]
            row["clipping_loss"]=1-_through_aperture(e.clear_aperture,center,width)

    probes = []
    if p.probe_positions_mm:
        z_starts = []
        acc = 0.0
        for e in elems:
            z_starts.append((acc, acc + e.length_mm))
            acc += e.length_mm
        for z_req in p.probe_positions_mm:
            zf = float(z_req)
            entry = {"z_mm": zf}
            for plane, suffix in zip(axes, ("t", "s")):
                vec = None
                if zf <= 1e-12 and 0 in plane_paths[suffix]:
                    vec = plane_paths[suffix][0]
                else:
                    for idx, (z0, z1) in enumerate(z_starts):
                        e = elems[idx]
                        if e.length_mm > 0 and z0 - 1e-12 <= zf <= z1 + 1e-12:
                            prev_vec = plane_paths[suffix].get(idx - 1, plane_paths[suffix].get(0))
                            dz = max(0.0, min(e.length_mm, zf - z0))
                            m_part = _matrix(e.model_copy(update={"length_mm": dz}), plane, system.wavelength_nm)
                            vec = m_part @ prev_vec
                            break
                        if abs(zf - z1) <= 1e-12 and idx in plane_paths[suffix]:
                            vec = plane_paths[suffix][idx]
                            break
                if vec is None:
                    vec = plane_paths[suffix][len(elems) - 1]
                off_mm = float(vec[0])
                entry[f"offset_{suffix}_mm"] = off_mm
                entry[f"offset_{suffix}_um"] = off_mm * 1000.0
                entry[f"abs_offset_{suffix}_um"] = abs(off_mm) * 1000.0
                entry[f"angle_{suffix}_mrad"] = float(vec[1] * 1000.0)
            probes.append(entry)

    ordered=sorted(sensitivity,key=lambda e:(e["parameter"],-e["abs_offset_mm_per_unit"]))
    def sensitivity_plot(parameter):
        group=[e for e in ordered if e["parameter"]==parameter]
        return {"labels":[e["uid"]+" · "+e["axis"] for e in group],
                "value":[e["abs_offset_mm_per_unit"] for e in group]}
    out = {"status":"completed","trajectory":trajectory,"sensitivity":ordered,
           "sensitivity_plot":sensitivity_plot("tilt_urad"),"decenter_plot":sensitivity_plot("decenter_um"),
           "output":trajectory[exit_at]}
    if thermal_state is not None:
        out["thermal_state"] = thermal_state
    if probes:
        out["probes"] = probes
    return out
