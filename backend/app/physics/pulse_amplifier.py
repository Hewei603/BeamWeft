"""Cumulative-fluence Frantz-Nodvik amplification for one prepared four-level stage."""
import math
import numpy as np
from scipy.integrate import cumulative_trapezoid
from scipy.optimize import brentq

from .constants import H_PLANCK,C_LIGHT
from .gain_medium import signal_absorption


def _fn_energy(energy, saturation_j, log_gain):
    x=np.asarray(energy,dtype=float)/saturation_j
    # log(expm1(x)) without overflowing for strongly saturated input pulses.
    with np.errstate(divide="ignore",invalid="ignore",over="ignore"):
        lex=np.where(x>50,x+np.log1p(-np.exp(-x)),np.log(np.expm1(x)))
    return saturation_j*np.logaddexp(0.,log_gain+lex)


def amplify_pulse(args):
    wave=args.waveform
    channel=wave.channels[0]
    times=np.asarray(wave.time_ns,dtype=float)*1e-9
    incident=np.asarray(channel.power_w,dtype=float)
    cumulative=np.r_[0.,cumulative_trapezoid(incident,times)]
    total=float(cumulative[-1])
    el=H_PLANCK*C_LIGHT/(channel.wavelength_nm*1e-9)
    area=args.area_mm2*1e-6
    sigma=(args.emission_cm2+signal_absorption(args))*1e-4
    saturation=el*area/sigma
    log_gain=math.log(args.small_signal_power_gain)
    stored=saturation*log_gain
    ions=args.ion_density_cm3*args.area_mm2*args.gain_length_mm*1e-3
    transparency=signal_absorption(args)*1e-4/sigma*ions
    if stored/el+transparency>ions:
        raise ValueError("小信号增益要求的反转超过该体积内可用离子数，请核对增益、截面、长度与掺杂。")
    def source(at):
        at=np.asarray(at,dtype=float)
        i=np.clip(np.searchsorted(times,at,side="right")-1,0,len(times)-2)
        dt=at-times[i]
        slope=(incident[i+1]-incident[i])/(times[i+1]-times[i])
        power=incident[i]+slope*dt
        energy=cumulative[i]+incident[i]*dt+.5*slope*dt*dt
        return np.maximum(0.,power),energy
    # A long Q-switch repetition record contains near-dark storage intervals.
    # Crop only tails whose maximally amplified contribution is <1e-8 Ein.
    # The initial gain is explicitly defined at this retained pulse's arrival.
    tail_fraction=1e-8/args.small_signal_power_gain
    start,end=times[0],times[-1]
    if total>0:
        def quantile(energy):
            i=min(len(times)-2,max(0,int(np.searchsorted(cumulative,energy,side="right")-1)))
            return brentq(lambda t:float(source(t)[1])-energy,times[i],times[i+1],xtol=1e-18)
        start=quantile(tail_fraction*total)
        end=quantile((1-tail_fraction)*total)
    duration=end-start
    equivalent_duration=total/max(float(np.max(incident)),1e-300) if total else 0.
    if total>0 and duration>args.lifetime_us*1e-6*.01:
        raise ValueError("脉冲有效持续时间超过上能级寿命的 1%，Frantz–Nodvik 无弛豫近似不适用；不能忽略间歇恢复或将重复率重建为连续放大。")
    if total>0 and equivalent_duration<10*args.lower_state_relaxation_ns*1e-9:
        raise ValueError("脉冲等效宽度 E/P峰值不足下能级弛豫时间的十倍，当前四能级饱和通量不适用；需有限下能级模型。")
    before=float(source(start)[1])
    retained=float(source(end)[1])-before
    tail=max(0.,total-retained)
    into=retained*args.input_transmission
    out_medium=float(_fn_energy(into,saturation,log_gain))
    extracted=max(0.,out_medium-into)
    residual_stored=stored-extracted
    if residual_stored < -1e-9*max(stored,1e-30):
        raise ValueError("放大级提取能量超出初始储能，数值或输入范围不可靠。")
    residual_stored=max(0.,residual_stored)
    def propagate(at):
        pin,ein=source(at)
        ein=np.maximum(0.,ein-before)*args.input_transmission
        pin=pin*args.input_transmission
        x=ein/saturation
        with np.errstate(divide="ignore",invalid="ignore",over="ignore"):
            lex=np.where(x>50,x+np.log1p(-np.exp(-x)),np.log(np.expm1(x)))
        logden=np.logaddexp(0.,log_gain+lex)
        gain=np.exp(log_gain+x-logden)
        pout=pin*gain*args.output_transmission
        eout=_fn_energy(ein,saturation,log_gain)
        return pout,pin,gain,eout
    grid=np.unique(np.r_[start,times[(times>start)&(times<end)],end])
    convergence=[]
    converged=False
    expected=out_medium*args.output_transmission
    for iteration in range(12):
        pout,pin,gain,eout=propagate(grid)
        integral=float(np.trapezoid(pout,grid))
        errors=np.abs((pout[:-1]+pout[1:])/2*np.diff(grid)-np.diff(eout)*args.output_transmission)
        relative=float(errors.sum()/max(expected,1e-30))
        convergence.append({"iteration":iteration,"samples":len(grid),"relative_energy_quadrature_error":relative})
        if relative<args.energy_tolerance:
            converged=True
            break
        if len(grid)>=4097 or iteration==11:
            break
        # Refine only offending intervals; all original non-dark input samples stay.
        target=args.energy_tolerance*max(expected,1e-30)/max(1,len(errors))
        choice=np.flatnonzero(errors>target)
        budget=4097-len(grid)
        if len(choice)>budget:
            choice=choice[np.argsort(errors[choice])[-budget:]]
        if not len(choice):
            break
        grid=np.unique(np.r_[grid,(grid[choice]+grid[choice+1])/2])
    time_ns=(grid*1e9).tolist()
    peak=float(np.max(pout))
    output_equivalent_duration=expected/peak if peak else 0.
    if expected>0 and output_equivalent_duration<10*args.lower_state_relaxation_ns*1e-9:
        raise ValueError("放大后等效脉宽过短，增益压缩已越过快下能级四能级近似；需有限下能级动态模型。")
    output_channel={"uid":channel.uid,"wavelength_nm":channel.wavelength_nm,"power_w":pout.tolist()}
    if channel.phase_rad is not None:
        output_channel["phase_rad"]=np.interp(grid,times,np.unwrap(channel.phase_rad)).tolist()
    input_loss=retained*(1-args.input_transmission)
    exit_loss=out_medium*(1-args.output_transmission)
    residual=stored+total-residual_stored-expected-input_loss-exit_loss-tail
    remaining_log=residual_stored/saturation
    recovery={}
    if args.repetition_rate_hz:
        available=1/args.repetition_rate_hz-duration
        if available < 0:
            raise ValueError("重复周期小于实际脉冲宽度。")
        decay=math.exp(-available/(args.lifetime_us*1e-6))
        equilibrium=math.log(args.equilibrium_power_gain or args.small_signal_power_gain)
        recovered_gain=equilibrium+(remaining_log-equilibrium)*decay
        recovery=dict(repetition_rate_hz=args.repetition_rate_hz, recovery_time_ns=available*1e9,
                      next_small_signal_gain=math.exp(recovered_gain), recovered_energy_j=(recovered_gain-remaining_log)*saturation)
    warnings=[]
    if not converged:
        warnings.append("导出波形在 4097 点/12轮限制内未达到能量积分精度，不可作为已收敛级联输入。")
    return {**recovery,"status":"completed" if converged else "partial","converged":converged,
        "operating_state":"amplified" if total and args.small_signal_power_gain>1 else "no_input" if not total else "passive",
        "signal_nm":channel.wavelength_nm,"input_energy_j":total,"output_energy_j":expected,
        "energy_gain":expected/total if total else None,"peak_output_w":peak,
        "saturation_fluence_j_cm2":el/sigma/1e4,"saturation_energy_j":saturation,
        "initial_stored_energy_j":stored,"extracted_energy_j":extracted,"remaining_stored_energy_j":residual_stored,
        "transparency_inversion_count":transparency,
        "initial_inversion_count":transparency+stored/el,"remaining_inversion_count":transparency+residual_stored/el,
        "remaining_small_signal_gain":math.exp(remaining_log),
        "pulse_duration_ns":duration*1e9,"equivalent_duration_ns":equivalent_duration*1e9,
        "output_equivalent_duration_ns":output_equivalent_duration*1e9,
        "lifetime_fraction":duration/(args.lifetime_us*1e-6),
        "waveform":{"time_ns":time_ns,"channels":[output_channel]},
        "profile":{"time_ns":time_ns,"input_power_w":source(grid)[0].tolist(),
                   "output_power_w":pout.tolist(),"instantaneous_gain":gain.tolist(),
                   "remaining_stored_j":np.maximum(0.,stored-(eout-(source(grid)[1]-before)*args.input_transmission)).tolist()},
        "energy_balance":{"initial_stored_j":stored,"incident_j":total,"remaining_stored_j":residual_stored,
                        "output_j":expected,"input_loss_j":input_loss,"output_loss_j":exit_loss,"omitted_tail_j":tail,
                        "residual_j":residual,"relative_residual":abs(residual)/max(stored+total,1e-30),
                        "exported_waveform_integral_j":integral,"waveform_relative_error":relative},
        "convergence_log":convergence,"warnings":warnings,"basis":args.basis,
        "summary":"按上游累积输入通量求饱和放大；瞬时增益随储能提取下降，输出波形与能量账本一致。",
        "assumptions":["单波长、均匀有效面积、单程行波、初始反转在脉冲入射时给定；F_sat=hν/σ，对应快下能级四能级近似。",
                       "采用迟延时间坐标，不求材料传播延迟、群速度色散、光谱展宽、自相位调制、ASE、横向分布或损伤。",
                       "初始增益取自脉冲抵达时刻。给出重复率时，脉冲间反转按上能级寿命向给定泵浦平衡值恢复。",
                       f"仅裁去能量误差上界受控的暗尾；所裁输入总能量 {tail:.6g} J 单列损失，未当成增益提取。",
                       "给定截面、寿命与初始增益必须对应相同材料、波长、偏振和温度；本次输入是计算依据，不等同实测。"]}
