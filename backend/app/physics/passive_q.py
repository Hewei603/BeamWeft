"""Uniform-mode passively Q-switched laser with ground- and excited-state absorber loss.

The state consists of upper-level ions, cavity photons, unbleached absorber
fraction, and time-integrated optical loss channels. Time is in microseconds.
"""
import math
import numpy as np
from scipy.integrate import solve_ivp
from scipy.optimize import brentq
from .laser_dynamics import _parameters


def passive_q_switch(args, *, rtol=2e-8, atol=1e-12, periodic_tolerance=None, max_periods=None):
    p = _parameters(args)
    rt = p["rt"]
    cold_loss = -args.cavity_passes*math.log(args.initial_transmission)/rt
    residual_loss = -args.cavity_passes*math.log(args.maximum_transmission)/rt
    bleachable = cold_loss - residual_loss
    esa_ratio = args.excited_absorption_cm2 / args.ground_absorption_cm2
    absorber_rate = args.cavity_passes*args.ground_absorption_cm2*1e-4/(rt*args.absorber_area_mm2*1e-6)
    nref = p["nth"] + cold_loss/p["k"]
    rate = p["pump_rate"]/nref
    bleach = p["bleach"]*nref
    inversion_steady = rate/(1/p["tau"]+rate*bleach)
    alpha = args.ground_absorption_cm2 * args.area_mm2/(args.emission_cm2*args.absorber_area_mm2)
    result = {"signal_nm":args.signal_nm,"second_threshold_alpha":alpha,"threshold_inversion_count":nref}
    if inversion_steady <= 1:
        if inversion_steady * nref > p["total_ions"]:
            raise ValueError("被动调 Q 储能稳态反转超过可用离子数，请核对掺杂、面积、长度与泵浦饱和。")
        warnings = ["阈值反转超过可用离子数，当前冷态损耗下无法起振。"] if nref > p["total_ions"] else []
        return {**result,"status":"completed","operating_state":"below_threshold","average_power_w":0.,
                "warnings":warnings,"power_waveform":None,"energy_balance":{"stimulated_optical_power_w":0.,
                "matched_absorbed_power_w":p["matched"]*(1-bleach*inversion_steady)}}

    def rhs(t, y):
        n,log_s,g = y[:3]
        s = math.exp(min(80., max(-90., log_s)))
        stimulated = p["k"]*(nref*n-p["transparency"])*s
        source = rate*(1-bleach*n)
        loss = residual_loss + bleachable*(g + esa_ratio*(1-g))
        upper_decay = n/p["tau"]
        return 1e-6*np.array([source-upper_decay-stimulated,
            p["k"]*(nref*n-p["transparency"])-p["gamma_open"]-loss+args.spontaneous_beta*upper_decay/s,
            (1-g)/(args.absorber_lifetime_us*1e-6)-absorber_rate*nref*s*g,
            p["gamma_out"]*s,p["gamma_passive"]*s,loss*s,(1-args.spontaneous_beta)*upper_decay,source])

    def peak_event(t,y):
        return rhs(t,y)[1]
    def jacobian(t,y):
        n,u,g = y[:3]
        s = math.exp(min(80.,max(-90.,u)))
        spontaneous = args.spontaneous_beta/(p["tau"]*s)
        slope = bleachable*(1-esa_ratio)
        loss = residual_loss+bleachable*esa_ratio+slope*g
        J = np.zeros((8,8))
        J[0,0] = -rate*bleach-1/p["tau"]-p["k"]*nref*s
        J[0,1] = -p["k"]*(nref*n-p["transparency"])*s
        J[1,:3] = (p["k"]*nref+spontaneous,-spontaneous*n,-slope)
        J[2,1:3] = (-absorber_rate*nref*s*g,-1/(args.absorber_lifetime_us*1e-6)-absorber_rate*nref*s)
        J[3,1],J[4,1],J[5,1],J[5,2] = p["gamma_out"]*s,p["gamma_passive"]*s,loss*s,slope*s
        J[6,0],J[7,0] = (1-args.spontaneous_beta)/p["tau"],-rate*bleach
        return J*1e-6
    peak_event.direction = -1
    recharge_us = -math.log1p(-1/inversion_steady)*1e6/(1/p["tau"]+rate*bleach)
    chunk = max(2*recharge_us,args.absorber_lifetime_us)
    y = np.zeros(8)
    y[1] = math.log(1/nref)
    y[2] = 1.
    previous = None
    log = []
    t = 0.
    tol_periodic = args.periodic_tolerance if periodic_tolerance is None else periodic_tolerance
    period_limit = args.max_periods if max_periods is None else max_periods
    for iteration in range(period_limit):
        sol = solve_ivp(rhs, (t,t+chunk),y,method="Radau",jac=jacobian,rtol=rtol,atol=atol,
                        max_step=chunk/30,dense_output=True,events=peak_event)
        if not sol.success:
            return {**result,"status":"partial","warnings":[sol.message],"convergence_log":log}
        if sol.y[0].max() * nref > p["total_ions"]:
            raise ValueError("被动调 Q 反转超过可用离子数，请核对掺杂、面积、长度与泵浦饱和。")
        events = [(float(ti),yi) for ti,yi in zip(sol.t_events[0],sol.y_events[0]) if math.exp(yi[1])>1e-7]
        for ti,yi in events:
            if previous is not None:
                prev_t, prev_y, prev_sol = previous
                period = ti-prev_t
                energies = (yi[3:] - prev_y[3:])*(nref*p["el"])
                delta = yi[0]-prev_y[0]+math.exp(yi[1])-math.exp(prev_y[1])
                residual = energies[-1]-sum(energies[:-1])-delta*nref*p["el"]
                error = abs(residual)/max(energies[-1],1e-300)
                settled = (len(log)>0 and abs(period/log[-1]["period_us"]-1)<tol_periodic
                           and abs(energies[0]/log[-1]["energy_j"]-1)<tol_periodic)
                log.append({"period_us":period,"energy_j":float(energies[0]),"relative_residual":error})
                if settled:
                    times = np.unique(np.r_[prev_t,prev_sol.t[(prev_sol.t>prev_t)&(prev_sol.t<ti)],
                                              sol.t[(sol.t>prev_t)&(sol.t<ti)],ti])
                    def state(at):
                        return (prev_sol if at<=prev_sol.t[-1] else sol).sol(at)
                    watts = p["gamma_out"]*nref*p["el"]
                    peak = math.exp(yi[1])*watts
                    def half(t):
                        return state(t)[1] - yi[1] + math.log(2)
                    crossings = [brentq(half,a,b) for a,b in zip(times,times[1:]) if half(a)*half(b)<0]
                    if len(crossings)<2:
                        continue
                    fwhm_us = period - (crossings[-1]-crossings[0])
                    # A peak-to-peak integral is periodic. Rotate to its minimum
                    # so the saved waveform contains one unsplit pulse.
                    dark = min(times,key=lambda v: state(v)[1])
                    grid = np.unique(np.r_[times,np.linspace(prev_t,ti,513),crossings])
                    offsets = (grid-dark)%period
                    order = np.argsort(offsets)
                    offsets,indices = np.unique(offsets[order],return_index=True)
                    power = np.array([math.exp(state(v)[1])*watts for v in grid[order[indices]]])
                    ns = np.r_[offsets,period]*1000
                    ground = np.array([state(v)[2] for v in grid[order[indices]]])
                    absorber_loss = residual_loss+bleachable*(ground+esa_ratio*(1-ground))
                    losses = -np.expm1(-(p["gamma_open"]+absorber_loss)*rt)
                    profile = {"time_ns":ns.tolist(),"power_w":np.r_[power,power[0]].tolist(),
                               "roundtrip_loss":np.r_[losses,losses[0]].tolist()}
                    return {**result,"status":"completed" if error<1e-6 else "partial","operating_state":"limit_cycle",
                            "repetition_rate_hz":1e6/period,"pulse_energy_j":float(energies[0]),
                            "peak_power_w":float(peak),"fwhm_ns":float(fwhm_us*1000),"average_power_w":float(energies[0]*1e6/period),
                            "absorber_heat_w":float(energies[2]*1e6/period),"energy_balance":{"relative_residual":error,
                            "excitation_j":float(energies[-1]),"absorber_j":float(energies[2]),"residual_j":float(residual),
                            "stimulated_optical_power_w":float((sum(energies[:3])+(math.exp(yi[1])-math.exp(prev_y[1]))*nref*p["el"])*1e6/period),
                            "matched_absorbed_power_w":float(energies[-1]*1e6/period*p["ep"]/(p["el"]*args.pump_yield))},
                            "profile":profile,"waveform":profile,"power_waveform":{"time_ns":profile["time_ns"],"channels":[{"uid":"fundamental",
                            "wavelength_nm":args.signal_nm,"power_w":profile["power_w"]}]},"warnings":[],"convergence_log":log}
            previous = ti,yi,sol
        t,y = sol.t[-1], sol.y[:,-1]
    return {**result,"status":"partial","operating_state":"no_periodic_pulse","convergence_log":log,
            "warnings":["在给定积分时间内尚未检出收敛的被动调 Q 周期。"]}
