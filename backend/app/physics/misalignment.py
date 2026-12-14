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


def cavity_misalignment(p):
    from ..workbench.optics import _matrix,analyze_system
    system=p.system
    geometry=analyze_system(system,profile=False,stamp=False)
    if not geometry["stable_both_planes"]:
        return {"status":"unstable","trajectory":[],"sensitivity":[]}
    elems=system.elements
    standing=system.mode=="standing_wave"
    forward=list(range(1 if standing else 0,len(elems)))
    trip=[(j,False) for j in forward]+([(j,True) for j in reversed(forward[:-1])]+[(0,True)] if standing else [])
    axes=("tangential","sagittal")
    adjusted={error.uid:error for error in p.errors}
    known={e.uid for e in elems}
    unknown=set(adjusted)-known
    if unknown or (p.output_uid is not None and p.output_uid not in known):
        raise ValueError("失调元件或输出参考面的标识未出现在谐振腔中。")
    exit_at=next((i for i,e in enumerate(elems) if e.uid==p.output_uid),len(elems)-1)
    trajectory=[{"uid":e.uid,"z_mm":sum(x.length_mm for x in elems[:i+1])} for i,e in enumerate(elems)]
    sensitivity=[]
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
            local[:2,2]=deflection*getattr(adjusted.get(e.uid),error_key,0.)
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
        for i,vec in path.items():
            trajectory[i]["offset_"+suffix+"_mm"]=float(vec[0])
            trajectory[i]["angle_"+suffix+"_mrad"]=float(vec[1]*1000)
        for i,e in enumerate(elems):
            if e.kind not in {"mirror","lens","thick_lens"}: continue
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
    ordered=sorted(sensitivity,key=lambda e:(e["parameter"],-e["abs_offset_mm_per_unit"]))
    def sensitivity_plot(parameter):
        group=[e for e in ordered if e["parameter"]==parameter]
        return {"labels":[e["uid"]+" · "+e["axis"] for e in group],
                "value":[e["abs_offset_mm_per_unit"] for e in group]}
    return {"status":"completed","trajectory":trajectory,"sensitivity":ordered,
            "sensitivity_plot":sensitivity_plot("tilt_urad"),"decenter_plot":sensitivity_plot("decenter_um"),
            "output":trajectory[exit_at]}
