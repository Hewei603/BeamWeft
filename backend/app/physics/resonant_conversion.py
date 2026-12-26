"""Single-resonant OPO buildup and saturated intracavity CW frequency doubling."""
import math
import numpy as np
from scipy.special import ellipj, ellipkm1
from scipy.optimize import brentq
from .constants import EPSILON_0,C_LIGHT,H_PLANCK


def intracavity_shg(p):
    survival=(1-p.passive_loss)*(1-p.output_transmission)
    loss=-math.log(survival)
    small_gain=p.small_signal_log_gain-p.reabsorption_log_loss
    interference=abs(1+np.exp(1j*p.return_phase_rad))**2 if p.coherent_double_pass else 1.
    def balance(coefficient):
        eta=coefficient*interference
        excess=small_gain-loss
        if excess<=0:
            power=0.
        else:
            linear=loss/p.saturation_power_w+eta
            power=2*excess/(linear+math.sqrt(linear**2+4*eta*excess/p.saturation_power_w))
        generated=eta*power**2
        stimulated=power*small_gain/(1+power/p.saturation_power_w)
        return {"single_pass_coefficient_per_w":coefficient,"circulating_w":power,
                "harmonic_output_w":generated*p.harmonic_extraction,"generated_harmonic_w":generated,
                "linear_loss_w":loss*power,"gain_power_w":stimulated,
                "balance_residual_w":stimulated-generated-loss*power}
    optimum=loss/(interference*p.saturation_power_w) if interference>0 else None
    samples=np.linspace(0,max(2*(optimum or 0),2*p.coefficient_per_w),101)
    return {"status":"completed",**balance(p.coefficient_per_w),"optimal_coefficient_per_w":optimum,
            "curve":[balance(v) for v in samples],
            "assumptions":["采用单纵模稳态饱和增益与小单程损耗近似；多纵模拍频和绿光强度噪声需时域模式数据。"]}


def _opo_threshold_drive(target_gain,detuning):
    """First dimensionless pump intensity attaining a prescribed signal gain."""
    if abs(detuning)<1e-8:
        return target_gain**2
    def residual(drive):
        beta = drive-detuning**2
        root = math.sqrt(abs(beta))
        if beta>0 and root>40:
            return root+.5*math.log(drive)-math.log(root)-target_gain
        sinc = (math.sinh(root) if beta>0 else math.sin(root))/root if root else 1.
        return math.asinh(math.sqrt(drive)*abs(sinc))-target_gain
    # |sin θ|≤1 gives an analytic lower bound to the threshold intensity.
    # The next |sin θ| maximum attains the bound, so at most one period is needed.
    decay = math.exp(-target_gain)
    first_angle = abs(detuning)*2*decay/(1+decay*decay)
    last_angle = max(0.,first_angle-math.tau)
    prev = max(0.,detuning**2-first_angle**2)
    for theta in np.linspace(first_angle,last_angle,65)[1:]:
        upper = max(0.,detuning**2-theta**2)
        if residual(upper)>=0:
            return brentq(residual,prev,upper)
        prev = upper
    return brentq(residual,prev,detuning**2+target_gain**2)


def nanosecond_opo(p):
    wl=p.pump_nm*1e-9
    sig=p.signal_nm*1e-9
    idler=1/(1/wl-1/sig)
    ws=math.tau*C_LIGHT/sig
    wi=math.tau*C_LIGHT/idler
    area=p.area_mm2*1e-6
    length=p.length_mm*1e-3
    kappa=2*ws*wi*(p.d_eff_pm_per_v*1e-12)**2/(p.n_pump*p.n_signal*p.n_idler*EPSILON_0*C_LIGHT**3)
    roundtrip=2*p.cavity_length_mm*1e-3/C_LIGHT
    loss=-math.log(p.signal_reflectivity)+2*p.signal_loss_per_mm*p.length_mm
    survival=math.exp(-loss)
    lost=-math.expm1(-loss)
    threshold_gain=math.asinh(math.sqrt(math.expm1(loss))) if loss<40 else loss/2+math.log(2)
    detuning = p.phase_mismatch_per_mm*p.length_mm/2
    cw=area*_opo_threshold_drive(threshold_gain,detuning)/(kappa*length**2)
    tau=p.duration_ns*1e-9/math.sqrt(2*math.log(2))
    buildup=roundtrip/(4*tau)*math.log(p.buildup_power_ratio)
    fluence=2.25*tau/(kappa*length**2)*_opo_threshold_drive(buildup+.5*loss+math.log(2),detuning)
    if p.waveform is not None:
        source_t=np.asarray(p.waveform.time_ns)*1e-9
        source_p=np.asarray(p.waveform.channels[0].power_w)
        positive=np.flatnonzero(source_p>0)
        start=source_t[max(0,positive[0]-1)] if len(positive) else source_t[0]
        end=source_t[min(len(source_t)-1,positive[-1]+1)] if len(positive) else source_t[-1]
        # Measure the supplied pulse duration at its actual half-height.
        above=np.flatnonzero(source_p>=.5*np.max(source_p))
        width=source_t[above[-1]]-source_t[above[0]] if len(above)>1 else 0.
        if width:
            tau=width/math.sqrt(2*math.log(2))
            buildup=roundtrip/(4*tau)*math.log(p.buildup_power_ratio)
            fluence=2.25*tau/(kappa*length**2)*_opo_threshold_drive(buildup+.5*loss+math.log(2),detuning)
        def pump(t):
            return np.interp(t,source_t,source_p,left=0.,right=0.)
    else:
        start,end=-4*tau,4*tau
        def pump(t):
            return p.pump_energy_j/(tau*math.sqrt(math.pi/2))*np.exp(-2*(t/tau)**2)
    # Discretize the retarded-time ring map; different time bins within a
    # roundtrip are independent slices with the same roundtrip delay.
    bins=max(1,math.ceil(32*roundtrip/(tau*math.sqrt(2*math.log(2)))))
    dt=roundtrip/bins
    count=max(1,math.ceil((end-start)/dt))
    times=start+(np.arange(count)+.5)*dt
    incident=pump(times)
    pump_out,signal_out,idler_out=(np.zeros(count) for _ in range(3))
    seed=p.seed_photons*H_PLANCK*C_LIGHT/sig/roundtrip
    circulation=np.full(min(bins,count),seed)
    q=wl/sig
    parasitic = np.zeros(count)
    spontaneous = seed*lost
    for j,peak in enumerate(incident):
        slot=j%bins
        s=circulation[slot]
        # The Manley–Rowe invariants eliminate two amplitudes. The remaining
        # rotation obeys d(theta)/dz=sqrt(kappa/A)*sqrt(P_s/q + P_p*sin²theta).
        if peak>0 and s>0:
            # Jacobi solution of the depleted three-wave equation. Fold by the
            # physical half-period to evaluate weak seeds and back-conversion
            # accurately, including complementary moduli close to zero.
            gain_seed=s/q
            maximum=peak
            if abs(detuning)>1e-8:
                # (dx/dz)²=4κ/A · x (x_max-x) (x+x_seed), where x is the
                # depleted pump power. Mismatch shifts both nonzero roots.
                linear=peak-gain_seed-detuning**2*area/(kappa*length**2)
                split=math.hypot(linear,2*math.sqrt(peak*gain_seed))
                if linear >= 0:
                    maximum=(split+linear)/2
                    gain_seed=peak*gain_seed/maximum
                else:
                    positive_seed=(split-linear)/2
                    maximum=peak*gain_seed/positive_seed
                    gain_seed=positive_seed
            total = maximum+gain_seed
            complementary = gain_seed/total
            modulus = 1-complementary
            quarter = ellipkm1(complementary)
            u = (length*math.sqrt(kappa*total/area))%(2*quarter)
            u = min(u,2*quarter-u)
            if u < quarter/2:
                sn,_,dn,_ = ellipj(u,modulus)
                depleted = maximum*complementary*(sn/dn)**2
            else:
                _,cn,_,_ = ellipj(quarter-u,modulus)
                depleted = maximum*cn**2
        else:
            depleted=0.
        signal=s+q*depleted
        pump_out[j]=peak-depleted
        signal_out[j]=signal*(1-p.signal_reflectivity)
        idler_out[j]=(1-q)*depleted
        parasitic[j]=signal*(p.signal_reflectivity-survival)
        circulation[slot]=signal*survival+spontaneous
    def energy(values):return float(np.sum(values)*dt)
    # After the last pump slice, every remaining signal bin follows a
    # geometric series. Account for its full energy without allocating a grid
    # proportional to the photon lifetime or to the cavity length.
    queued_energy=energy(circulation)
    output_share=(1-p.signal_reflectivity)/lost
    signal_tail=queued_energy*output_share
    heat_tail=queued_energy*(1-output_share)
    signal_energy=energy(signal_out)+signal_tail
    incident_energy=energy(incident)
    pump_energy=energy(pump_out)
    idler_energy=energy(idler_out)
    seed_energy=seed*len(circulation)*dt+count*dt*spontaneous
    parasitic_energy=energy(parasitic)+heat_tail
    ledger=math.fsum([incident_energy,seed_energy,-pump_energy,-signal_energy,-idler_energy,-parasitic_energy])

    selected=np.unique(np.r_[np.linspace(0,count-1,min(count,2048),dtype=int),np.argmax(idler_out),np.argmax(signal_out)])
    # Keep the delay bins for the first unpumped transit in physical time order.
    slots=np.arange(len(circulation))
    first_tick=slots+np.maximum(0,np.ceil((count-slots)/bins)).astype(np.int64)*bins
    order=np.argsort(first_tick)
    ring_times=start+(first_tick[order]+.5)*dt
    ring_signal=circulation[order]*(1-p.signal_reflectivity)
    picked=np.unique(np.r_[np.linspace(0,len(order)-1,min(len(order),1024),dtype=int),np.argmax(ring_signal)])
    rt_ns=roundtrip*1e9
    t_plot=times[selected]*1e9
    channels_p=[arr[selected] for arr in (pump_out,signal_out,idler_out)]
    first_ns=ring_times[picked]*1e9
    first_w=ring_signal[picked]
    if first_ns[0]>t_plot[-1]+2*dt*1e9:
        first_ns=np.r_[t_plot[-1]+dt*1e9,first_ns[0]-dt*1e9,first_ns]
        first_w=np.r_[0.,0.,first_w]
    # The waveform resolves the pumped interval and first unpumped transit.
    # The exact continuation is also exported, independent of the drawing.
    t_plot=np.r_[t_plot,first_ns]
    pump_plot=np.r_[channels_p[0],np.zeros_like(first_w)]
    signal_plot=np.r_[channels_p[1],first_w]
    idler_plot=np.r_[channels_p[2],np.zeros_like(first_w)]
    # Retain resolved delayed replicas whenever they fit the exchange format.
    # For very high Q, keep the exact periodic template above and connect its
    # subsequent roundtrip-averaged exponential envelope with conserved energy.
    remaining=signal_tail*survival
    tail_mode="resolved"
    if remaining>0:
        turns=math.ceil(-math.log(1e-12)/loss)
        template_t=ring_times[picked]*1e9
        template_p=ring_signal[picked]
        if (len(template_t)+2)*turns <= 4000-len(t_plot):
            if bins>len(ring_times)+1:
                template_t=np.r_[template_t[0]-dt*1e9,template_t,template_t[-1]+dt*1e9]
                template_p=np.r_[0.,template_p,0.]
            turn=np.arange(1,turns+1)[:,None]
            tail_t=(template_t+rt_ns*turn).ravel()
            tail_w=(template_p*np.exp(-loss*turn)).ravel()
        else:
            tail_mode="roundtrip_mean_after_first"
            offsets=np.linspace(0.,-math.log(1e-12),513)
            lifetime=rt_ns/loss
            # Start the average at the end of the first time-bin exposure.
            tail_t=t_plot[-1]+.5*dt*1e9+lifetime*offsets
            tail_w=np.exp(-offsets)
            tail_w*=remaining/(np.trapezoid(tail_w,tail_t)*1e-9)
        t_plot=np.r_[t_plot,tail_t]
        pump_plot=np.r_[pump_plot,np.zeros_like(tail_w)]
        signal_plot=np.r_[signal_plot,tail_w]
        idler_plot=np.r_[idler_plot,np.zeros_like(tail_w)]
    # Transport each channel's integrated energy through the bounded
    # piecewise-linear display grid. The underlying full-bin integrals are above.
    for arr,joules in ((pump_plot,pump_energy),(signal_plot,signal_energy),(idler_plot,idler_energy)):
        integral=float(np.trapezoid(arr,t_plot))*1e-9
        if integral>0:
            arr *= joules/integral
    channels=[{"uid":uid,"wavelength_nm":wave,"power_w":arr.tolist()}
              for uid,wave,arr in (("pump",p.pump_nm,pump_plot),("signal",p.signal_nm,signal_plot),("idler",idler*1e9,idler_plot))]
    return {"energy_balance":{"seed_input_j":seed_energy,"parasitic_loss_j":parasitic_energy,
                             "stored_change_j":0.,"residual_j":ledger},
            "ringdown":{"roundtrip_ns":rt_ns,"survival_per_roundtrip":survival,"photon_lifetime_ns":rt_ns/loss,
                       "first_transit_time_ns":(ring_times*1e9).tolist(),"first_transit_signal_w":ring_signal.tolist(),
                       "bin_duration_ns":dt*1e9,"signal_energy_j":signal_tail,"parasitic_loss_j":heat_tail,
                       "waveform_tail_representation":tail_mode},
            "status":"completed","cw_threshold_w":cw,"threshold_fluence_j_cm2":fluence/1e4,
            "threshold_energy_j":fluence*area,"pump_energy_j":incident_energy,"residual_pump_j":pump_energy,
            "signal_energy_j":signal_energy,"idler_energy_j":idler_energy,"idler_nm":idler*1e9,
            "depletion_fraction":1-pump_energy/incident_energy if incident_energy>0 else 0.,
            "time_ns":t_plot.tolist(),"pump_w":pump_plot.tolist(),"signal_w":signal_plot.tolist(),"idler_w":idler_plot.tolist(),
            "power_waveform":{"time_ns":t_plot.tolist(),"channels":channels},
            "assumptions":["输出能量含完整腔衰减。超出波形容纳的往返数时，交换波形保留首个无泵往返，此后用逐圈平均包络；ringdown 保存可重建各圈波形的时间模板。","脉冲阈值采用 Brosnan–Byer 高增益高斯脉冲估算，脉冲能量包含给定失配的三波耗尽及实际腔延迟。"]}
