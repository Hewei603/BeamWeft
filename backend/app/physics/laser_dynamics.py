"""Uniform four-level CW and actively Q-switched laser rate equations.

N and S are the total upper-state excitations and cavity photons. For a standing
wave cavity, k=2*sigma/(A*t_rt), dN=Rp-N/tau-k*N*S and
dS=k*N*S-gamma*S+beta*N/tau. Loss rates are -log(power survival)/t_rt.
No fitted pulse shape, slope-efficiency shortcut, or target-derived output is used.
"""
from __future__ import annotations

import math
import numpy as np
from scipy.integrate import solve_ivp
from scipy.optimize import brentq, minimize_scalar
from scipy.signal import find_peaks

from .constants import H_PLANCK, C_LIGHT
from .gain_medium import signal_absorption, pump_bleaching


def _parameters(args, q_loss=0.):
    passes = getattr(args,"cavity_passes",2)
    rt = passes * args.cavity_optical_length_mm * 1e-3 / C_LIGHT
    absorption = signal_absorption(args)
    sigma = (args.emission_cm2 + absorption) * 1e-4
    area = args.area_mm2 * 1e-6
    k = passes * sigma / (area * rt)
    out = -math.log1p(-args.output_coupler_transmission) / rt
    passive = -math.log1p(-args.roundtrip_passive_loss) / rt
    switch = -math.log1p(-q_loss) / rt
    gamma = out + passive + switch
    tau = args.lifetime_us * 1e-6
    ep = H_PLANCK * C_LIGHT / (args.pump_nm * 1e-9)
    el = H_PLANCK * C_LIGHT / (args.signal_nm * 1e-9)
    absorbed = args.pump_power_w * args.absorption_fraction
    matched = absorbed * args.pump_mode_fraction
    rate = matched * args.pump_yield / ep
    total_ions = args.ion_density_cm3 * args.area_mm2 * args.gain_length_mm * 1e-3
    transparency = absorption / (args.emission_cm2 + absorption) * total_ions
    nth = gamma / k + transparency
    bleach = pump_bleaching(args) / total_ions
    at_threshold = args.pump_yield * (1 - bleach*nth)
    threshold_matched = nth * ep / (tau * at_threshold) if at_threshold > 0 and nth <= total_ions else None
    fraction = args.absorption_fraction * args.pump_mode_fraction
    threshold_incident = threshold_matched / fraction if fraction and threshold_matched is not None else None
    return dict(rt=rt, k=k, gamma_out=out, gamma_passive=passive, gamma_open=gamma,
                tau=tau, ep=ep, el=el, absorbed=absorbed, matched=matched, pump_rate=rate,
                nth=nth, transparency=transparency, bleach=bleach, scale_j=nth*el, threshold_matched=threshold_matched,
                threshold_incident=threshold_incident, total_ions=total_ions)


def _threshold_warnings(p):
    if p["nth"] > p["total_ions"]:
        return ["阈值反转超过有效体积可用离子数，完全反转也无法补偿腔损耗；无可达泵浦阈值。"]
    return []


def _common(args, p):
    return {
        "pump_nm": args.pump_nm, "signal_nm": args.signal_nm,
        "threshold_pump_w": p["threshold_incident"],
        "threshold_absorbed_w": (p["threshold_matched"] / args.pump_mode_fraction
                                 if args.pump_mode_fraction and p["threshold_matched"] is not None else None),
        "threshold_matched_absorbed_w": p["threshold_matched"],
        "roundtrip_time_ns": p["rt"]*1e9,
        "photon_lifetime_open_ns": 1e9/p["gamma_open"],
        "threshold_inversion_count": p["nth"],
        "transparency_inversion_count": p["transparency"],
        "transparency_density_cm3": p["transparency"]/(args.area_mm2*args.gain_length_mm*1e-3),
        "basis": args.basis,
        "assumptions": [
            "均匀有效横模与快速下能级弛豫；温度和截面决定透明反转及净增益。",
            "area_mm2 是均匀有效体积横截面积；泵浦在该体积均匀沉积，忽略纵向空间烧孔、上转换和多模竞争。",
            f"cavity_optical_length_mm 为一次通过增益的腔段总光程，每往返通过增益 {args.cavity_passes} 次，损耗按往返功率计。",
            "泵浦模式份额之外的吸收另列为未建模吸收；不把它自动认作热。荧光与无源损耗的沉积位置也不能由此模型决定。",
            "能量账本按激光光子等效上能级储能计量；量子亏损包括快速能级弛豫，不解析荧光谱或瞬态晶格升温。",
            "未求解横向模竞争、M²、光谱/变换极限或实际损伤；它们不能由脉冲功率推定。",
        ],
    }


def saturated_cw(args):
    """Analytic saturated steady state of the same four-level equations (beta=0)."""
    p = _parameters(args)
    n = min(p["pump_rate"]/(1/p["tau"]+p["bleach"]*p["pump_rate"]), p["nth"])
    net_rate = p["pump_rate"]*(1 - p["bleach"]*n)
    s = max(0., (net_rate-p["nth"]/p["tau"])/p["gamma_open"])
    if n > p["total_ions"]:
        raise ValueError("所需上能级粒子数超过增益体积内可用离子数；请核对掺杂、面积、长度或采用泵浦饱和模型。")
    power = p["el"]*p["gamma_out"]*s
    fluorescence = p["el"]*n/p["tau"]
    passive = p["el"]*p["gamma_passive"]*s
    excitation = net_rate*p["el"]
    cold_matched = p["matched"]
    p["matched"] *= (1 - p["bleach"]*n)
    quantum_defect = p["matched"]-excitation
    residual = p["matched"]-quantum_defect-fluorescence-passive-power
    result = {**_common(args,p), "status":"completed", "converged":True,
        "operating_state":"lasing" if s>0 else "below_threshold",
        "output_power_w":power, "average_power_w":power,
        "inversion_count":n, "cavity_photon_count":s,
        "upper_state_fraction":n/p["total_ions"],
        "slope_efficiency": args.absorption_fraction*args.pump_mode_fraction*args.pump_yield
                            *args.pump_nm/args.signal_nm*p["gamma_out"]/p["gamma_open"]*max(0.,1-p["bleach"]*p["nth"])
                            if p["threshold_incident"] is not None else 0.,
        "energy_balance":{
            "matched_absorbed_power_w":p["matched"], "excitation_power_w":excitation,
            "quantum_defect_power_w":quantum_defect, "stimulated_optical_power_w":power+passive,
            "output_power_w":power, "passive_loss_power_w":passive, "q_switch_loss_power_w":0.,
            "fluorescence_power_w":fluorescence, "unmodeled_absorbed_power_w":p["absorbed"]-cold_matched,
            "bleached_transmitted_w":cold_matched-p["matched"],"stored_energy_change_j":0., "residual_w":residual,
            "relative_residual":abs(residual)/max(p["matched"],1e-30)},
        "warnings":_threshold_warnings(p), "summary":"饱和稳态输出，阈上反转钳制在往返净增益等于损耗的位置。"}
    if n/p["total_ions"] > .1:
        result["warnings"].append("上能级占比超过 10%；恒定吸收与弱泵浦饱和近似需要实验核对。")
    return result


def ideal_q_thermal_predictor(args):
    """Cheap ideal instantaneous-Q periodic inversion map; never a final waveform.

    Between ideal pulses, N recovers exactly under constant pumping and decay.
    Each instantaneous pulse follows ni-nf=ln(ni/nf), with inversion normalized
    to the open-cavity threshold. This deliberately neglects finite gate timing,
    build-up, pumping during the pulse and hold-off loss. It predicts only the
    thermal root's stimulated-energy term; a complete finite-switch calculation
    must correct and revalidate the operating point before publication.
    """
    p=_parameters(args,args.q_open_loss)
    period=1/args.repetition_rate_hz
    recovery=-math.expm1(-period/p["tau"])
    ninfinity=p["pump_rate"]*p["tau"]/p["nth"]
    no_start=args.spontaneous_beta==0 and args.seed_photons==0
    if ninfinity<=1+1e-8 or no_start:
        ni=nf=ninfinity
        stimulated=0.
        map_residual=0.
    else:
        replenished=ninfinity*recovery
        decay=1-recovery
        # Solve in log(nf), avoiding underflow at strong extraction and the
        # trivial root nf=ni of the depletion equation.
        def invariant(log_nf):
            nf=math.exp(log_nf)
            ni=replenished+decay*nf
            # ni-nf-log(ni/nf); the log-domain solve retains strongly depleted nf.
            return ni-nf-math.log(ni)+log_nf
        upper=invariant(0.)
        if upper<=0:  # below double-precision resolution near threshold
            ni=nf=ninfinity
            stimulated=0.
            map_residual=abs(upper)
        else:
            log_nf=brentq(invariant,-max(50.,2*replenished+10),0.,xtol=1e-13)
            nf=math.exp(log_nf)
            ni=replenished+decay*nf
            stimulated=(ni-nf)*p["scale_j"]/period
            map_residual=abs(invariant(log_nf))/max(1.,ni)
    output=stimulated*p["gamma_out"]/p["gamma_open"]
    excitation=p["pump_rate"]*p["el"]
    return {"status":"prediction","converged":True,"periods":0,
        "rate_method":"ideal_instantaneous_q_predictor","final_rate_precision":False,
        "average_power_w":output,"output_power_w":output,
        "operating_state":"prediction_only","pulse_energy_j":None,"fwhm_ns":None,"peak_power_w":None,
        "prediction":{"inversion_before_over_threshold":ni,"inversion_after_over_threshold":nf,
            "inversion_fixed_point_relative_residual":map_residual,
            "assumption":"瞬时理想Q脉冲与完整周期指数恢复；仅预测热根，不作为有限开关脉冲或最终输出。"},
        "energy_balance":{"stimulated_optical_power_w":stimulated,"excitation_power_w":excitation,
            "fluorescence_power_w":max(0.,excitation-stimulated)},
        "convergence_log":[],"warnings":[],"numerical_convergence":{"verified":False}}


def _one_period(args, p, start, *, refine=False):
    period = 1/args.repetition_rate_hz
    rise, hold, fall = (getattr(args,key)*1e-9 for key in ("q_opening_ns","q_hold_open_ns","q_closing_ns"))
    closed = period-rise-hold-fall
    # Gain above closed loss invalidates the assumed energy-storage stage. Do not
    # silently miss a hold-off pulse during a long, stiff integration interval.
    gh = -math.log1p(-args.q_closed_loss)/p["rt"]
    gl = -math.log1p(-args.q_open_loss)/p["rt"]
    r = p["pump_rate"]/p["nth"]
    recovery = 1/p["tau"] + p["pump_rate"]*p["bleach"]
    predicted = r/recovery+(start[0]-r/recovery)*math.exp(-closed*recovery)
    if (max(start[0],predicted)*p["nth"]-p["transparency"])*p["k"] >= p["gamma_out"]+p["gamma_passive"]+gh:
        raise ValueError("闭态 Q 开关损耗不足以压住储能期增益，存在预激光/关断失败；请提高闭态损耗或降低泵浦。")
    gamma_base = p["gamma_out"]+p["gamma_passive"]
    edges=[0.,closed,closed+rise,closed+rise+hold,period]
    step=args.max_step_ns*1e-9/(2 if refine else 1)
    rtol=args.rtol/(4 if refine else 1)
    # Counters: output, passive, switch, escaping fluorescence, stimulated photons.
    y=np.array([*start,0.,0.,0.,0.,0.],dtype=float)
    parts=[]
    nfev=0
    def loss(t, index):
        if index==0:
            return gh
        if index==2:
            return gl
        fraction=(t-edges[index])/(edges[index+1]-edges[index])
        fraction=.5-.5*math.cos(math.pi*min(1.,max(0.,fraction)))
        return (1-fraction)*gh+fraction*gl if index==1 else (1-fraction)*gl+fraction*gh
    for i,(a,b) in enumerate(zip(edges,edges[1:])):
        if i==1:
            y[1]+=args.seed_photons/p["nth"]
        def rhs(t,z):
            n,s=max(0.,z[0]),max(0.,z[1])
            spontaneous=n/p["tau"]
            stimulated=p["k"]*(p["nth"]*n-p["transparency"])*s
            qloss=loss(t,i)
            return [r*(1-p["bleach"]*p["nth"]*n)-spontaneous-stimulated,
                    stimulated-(gamma_base+qloss)*s+args.spontaneous_beta*spontaneous,
                    p["gamma_out"]*s,p["gamma_passive"]*s,qloss*s,
                    (1-args.spontaneous_beta)*spontaneous,stimulated]
        sol=solve_ivp(rhs,(a,b),y,method="Radau",rtol=rtol,
                      atol=np.array([1e-11,1e-16,1e-12,1e-12,1e-12,1e-12,1e-12]),
                      max_step=(max((b-a)/16,step) if i==0 else step),dense_output=True)
        if not sol.success or not np.isfinite(sol.y).all():
            raise ValueError("调 Q 速率方程未收敛："+sol.message)
        if min(sol.y[0].min(),sol.y[1].min()) < -1e-10:
            raise ValueError("调 Q 数值解出现负粒子数，请缩小步长并核对时间尺度。")
        if sol.y[0].max()*p["nth"] > p["total_ions"]:
            raise ValueError("储能反转超过有效增益体积可用离子数，四能级恒定吸收近似失效。")
        nfev+=sol.nfev
        parts.append((i,sol))
        y=sol.y[:,-1].copy()
        y[:2]=np.maximum(0.,y[:2])
    # Resolve the pulse, not merely the long repetition period. Adaptive nodes
    # are retained; dense interpolation is only used within accepted ODE steps.
    times=[]
    for i,sol in parts:
        count=40 if i==0 else max(16,min(4000,math.ceil((edges[i+1]-edges[i])/(step/2))))
        times.extend(np.linspace(edges[i],edges[i+1],count+1))
        times.extend(sol.t)
    times=np.unique(times)
    def value(t):
        i=min(3,max(0,int(np.searchsorted(edges,t,side="right")-1)))
        return parts[i][1].sol(t)
    states=np.array([value(t) for t in times]).T
    powers=np.maximum(0.,states[1])*p["scale_j"]*p["gamma_out"]
    peak_index=int(np.argmax(powers))
    peak_time=times[peak_index]
    peak=float(powers[peak_index])
    if 0<peak_index<len(times)-1:
        fit=minimize_scalar(lambda t:-max(0.,value(t)[1])*p["scale_j"]*p["gamma_out"],
                            bounds=(times[peak_index-1],times[peak_index+1]),method="bounded",
                            options={"xatol":1e-16})
        peak_time=float(fit.x)
        peak=float(-fit.fun)
    half=peak/2
    left=np.flatnonzero((times<peak_time)&(powers<half))
    right=np.flatnonzero((times>peak_time)&(powers<half))
    fwhm=None
    if len(left) and len(right) and peak>0:
        def crossing(t):
            return max(0.,value(t)[1])*p["scale_j"]*p["gamma_out"]-half
        lo=brentq(crossing,times[left[-1]],peak_time,xtol=1e-16)
        hi=brentq(crossing,peak_time,times[right[0]],xtol=1e-16)
        fwhm=(hi-lo)*1e9
    peaks,_=find_peaks(powers,height=max(peak*.1,p["pump_rate"]*p["el"]*5,1e-6),prominence=peak*.1)
    count=len(peaks)
    # A numerical or truncated boundary maximum is not a complete pulse.
    pulse=count>=1 and fwhm is not None
    if not pulse:
        fwhm=None
    eout=float(y[2]*p["scale_j"])
    delta=float((y[0]+y[1]-start[0]-start[1])*p["scale_j"])
    seed=args.seed_photons*p["el"]
    mean_count = float(y[5])*p["nth"]*p["tau"]/((1-args.spontaneous_beta)*period) if args.spontaneous_beta < 1 else float(np.trapezoid(states[0], times))*p["nth"]/period
    excitation=p["pump_rate"]*(1-p["bleach"]*mean_count)*p["el"]
    losses=[float(x*p["scale_j"]) for x in y[2:6]]
    residual=excitation*period+seed-delta-sum(losses)
    balance_scale=max(excitation*period+seed,abs(delta),sum(losses),1e-30)
    matched = p["matched"]*(1-p["bleach"]*mean_count)
    balance={"matched_absorbed_power_w":matched,"excitation_power_w":excitation,
        "quantum_defect_power_w":matched-excitation,
        "stimulated_optical_power_w":float(y[6]*p["scale_j"]/period),
        "output_power_w":losses[0]/period,"passive_loss_power_w":losses[1]/period,
        "q_switch_loss_power_w":losses[2]/period,"fluorescence_power_w":losses[3]/period,
        "unmodeled_absorbed_power_w":p["absorbed"]-p["matched"],
        "bleached_transmitted_w":p["matched"]-matched,
        "seed_energy_j":seed,"stored_energy_change_j":delta,"residual_j":residual,
        "normalization_energy_j":balance_scale,"relative_residual":abs(residual)/balance_scale}
    return dict(end=y[:2],cycle_output_energy_j=eout,average_power_w=eout/period,
        peak_power_w=peak,peak_time_ns=(peak_time-closed)*1e9,fwhm_ns=fwhm,pulse_count=count,
        energy_balance=balance,upper_state_fraction=float(states[0].max()*p["nth"]/p["total_ions"]),
        waveform={"time_ns":((times-closed)*1e9).tolist(),"power_w":powers.tolist(),
                  "inversion":states[0].tolist(),
                  "roundtrip_loss":[1-math.exp(-(gamma_base+loss(t,min(3,max(0,int(np.searchsorted(edges,t,side='right')-1)))))*p["rt"]) for t in times]},
        nfev=nfev)


def active_q_switch(args):
    """Integrate complete repetition periods, then verify the final period at finer resolution."""
    p=_parameters(args,args.q_open_loss)
    if args.spontaneous_beta==0 and args.seed_photons==0:
        # S(0)=0 is an invariant manifold of dS=(kN-gamma)S. An exponential
        # intensity pulse must never be manufactured from this zero solution.
        inversion=p["pump_rate"]/(1/p["tau"]+p["bleach"]*p["pump_rate"])
        if inversion>p["total_ions"]:
            raise ValueError("零光子储能稳态超过可用离子数，需包含泵浦饱和或提供真实启动源。")
        duration=1e9/args.repetition_rate_hz
        start=duration-args.q_opening_ns-args.q_hold_open_ns-args.q_closing_ns
        times=[-start,0.,args.q_opening_ns,args.q_opening_ns+args.q_hold_open_ns,duration-start]
        p["matched"] *= 1-p["bleach"]*inversion
        excitation=inversion/p["tau"]*p["el"]
        loss_open=1-math.exp(-p["gamma_open"]*p["rt"])
        loss_closed=1-(1-args.output_coupler_transmission)*(1-args.roundtrip_passive_loss)*(1-args.q_closed_loss)
        return {**_common(args,p),"status":"partial","operating_state":"no_start","converged":True,"periods":0,
            "output_power_w":0.,"average_power_w":0.,"cycle_output_energy_j":0.,"pulse_energy_j":None,
            "peak_power_w":0.,"peak_time_ns":None,"fwhm_ns":None,"pulse_count":0,
            "upper_state_fraction":inversion/p["total_ions"],"repetition_rate_hz":args.repetition_rate_hz,
            "convergence_log":[{"period":0,"boundary_relative_change":0.,"pulse_energy_relative_change":0.,
                "cycle_output_energy_j":0.,"energy_relative_residual":0.,"start_inversion_over_threshold":inversion/p["nth"],
                "end_inversion_over_threshold":inversion/p["nth"]}],
            "numerical_convergence":{"verified":True,"method":"Exact invariant S=0; N=Rp*tau periodic steady state"},
            "energy_balance":{"matched_absorbed_power_w":p["matched"],"excitation_power_w":excitation,
                "quantum_defect_power_w":p["matched"]-excitation,"stimulated_optical_power_w":0.,
                "output_power_w":0.,"passive_loss_power_w":0.,"q_switch_loss_power_w":0.,
                "fluorescence_power_w":excitation,"unmodeled_absorbed_power_w":p["absorbed"]-p["matched"],
                "seed_energy_j":0.,"stored_energy_change_j":0.,"residual_j":0.,"relative_residual":0.},
            "waveform":{"time_ns":times,"power_w":[0.]*5,"inversion":[inversion/p["nth"]]*5,
                        "roundtrip_loss":[loss_closed,loss_closed,loss_open,loss_open,loss_closed]},
            "pulse_waveform":{"time_ns":times,"power_w":[0.]*5},
            "power_waveform":{"time_ns":times,"channels":[{"uid":"fundamental","wavelength_nm":args.signal_nm,"power_w":[0.]*5}]},
            "warnings":[*_threshold_warnings(p), "自发耦合与每周期注入种子均为零，零光子初态严格不自启动；稳态无激光脉冲。"],
            "summary":"零光子不变解：N=Rpτ，S=0；没有伪造触发光子或脉冲波形。"}
    start=np.array([0.,0.])
    log=[]
    previous_energy=None
    converged=False
    consecutive=0
    last=None
    for period in range(1,args.max_periods+1):
        last_start=start.copy()
        last=_one_period(args,p,start)
        end=last["end"]
        state_change=max(abs(end[0]-start[0])/max(abs(end[0]),abs(start[0]),1e-8),
                         abs(end[1]-start[1])/max(abs(end[1]),abs(start[1]),1e-10))
        energy=last["cycle_output_energy_j"]
        energy_change=(abs(energy-previous_energy)/max(energy,previous_energy,1e-15)
                       if previous_energy is not None else None)
        log.append({"period":period,"boundary_relative_change":float(state_change),
                    "pulse_energy_relative_change":energy_change,"cycle_output_energy_j":energy,
                    "energy_relative_residual":last["energy_balance"]["relative_residual"],
                    "start_inversion_over_threshold":float(start[0]),"end_inversion_over_threshold":float(end[0])})
        consecutive=(consecutive+1 if energy_change is not None and state_change<args.periodic_tolerance
                     and energy_change<args.periodic_tolerance else 0)
        if consecutive>=2:
            converged=True
            break
        start=end
        previous_energy=energy
    numerical={"verified":False,"method":"Radau; split at every Q-switch phase; dense-output FWHM roots",
               "max_step_ns":args.max_step_ns,"rtol":args.rtol,"nfev_final_period":last["nfev"]}
    if args.verify_numerics:
        fine=_one_period(args,p,last_start,refine=True)
        comparisons={key:abs(fine[key]-last[key])/max(abs(fine[key]),abs(last[key]),1e-20)
                     for key in ("cycle_output_energy_j","peak_power_w")}
        if fine["fwhm_ns"] is not None and last["fwhm_ns"] is not None:
            comparisons["fwhm_ns"]=abs(fine["fwhm_ns"]-last["fwhm_ns"])/fine["fwhm_ns"]
        same_pulses=fine["pulse_count"]==last["pulse_count"] and (fine["fwhm_ns"] is None)==(last["fwhm_ns"] is None)
        numerical.update(verified=same_pulses and max(comparisons.values())<.005,
                         relative_changes=comparisons,refined_max_step_ns=args.max_step_ns/2,
                         acceptance_relative_tolerance=.005)
        last=fine
    warnings=_threshold_warnings(p)
    if not converged:
        warnings.append("达到最大周期数仍未达到周期稳态，当前脉冲参数仅属于末次暂态周期。")
    if not numerical["verified"]:
        warnings.append("最终周期尚未通过时间步长减半与容差收紧的数值独立性核验。")
    if last["energy_balance"]["relative_residual"]>1e-6:
        warnings.append("能量守恒相对残差超过 10⁻⁶，此次数值结果不可用于设计。")
    no_seed=args.spontaneous_beta==0 and args.seed_photons==0
    if no_seed:
        state="no_start"
        warnings.append("自发耦合与注入种子均为零，零光子初态不自启动；未生成任何脉冲。")
    elif last["pulse_count"]==0:
        state="no_resolved_pulse"
        warnings.append("当前泵浦与开门时序没有产生完整、可分辨的调 Q 脉冲；脉宽和单脉冲能量不发布。")
    elif last["pulse_count"]>1:
        state="multiple_pulses"
        warnings.append("一个调制周期出现多个显著脉冲；周期总能量不能作为单脉冲能量。")
    else:
        state="single_pulse"
    if last["fwhm_ns"] is not None and last["fwhm_ns"]<3*p["rt"]*1e9:
        warnings.append("脉宽小于三个往返时间，均场速率方程精度不足，需行波/场传播模型验证。")
    incomplete = bool(warnings)
    if last["upper_state_fraction"]>.1:
        warnings.append("上能级占比超过 10%；恒定吸收与忽略泵浦饱和的近似需要核验。")
    final={k:v for k,v in last.items() if k not in ("end","nfev")}
    width=max(100.,4*(last["fwhm_ns"] or 0.))
    selection=[i for i,t in enumerate(last["waveform"]["time_ns"]) if abs(t-last["peak_time_ns"])<=width]
    pulse_view={key:[values[i] for i in selection] for key,values in last["waveform"].items()}
    return {**_common(args,p),**final,"status":"partial" if incomplete else "completed",
        "operating_state":state,"converged":converged,"periods":period,"convergence_log":log,
        "numerical_convergence":numerical,"output_power_w":last["average_power_w"],
        "pulse_energy_j":last["cycle_output_energy_j"] if state=="single_pulse" else None,
        "fwhm_ns":last["fwhm_ns"] if state=="single_pulse" else None,
        "pulse_waveform":pulse_view,
        "power_waveform":{"time_ns":last["waveform"]["time_ns"],"channels":[{
            "uid":"fundamental","wavelength_nm":args.signal_nm,"power_w":last["waveform"]["power_w"]}]},
        "repetition_rate_hz":args.repetition_rate_hz,"warnings":warnings,
        "summary":"按完整周期积分反转与腔内光子数；波形、峰值、半高宽和能量来自同一速率方程解。"}
