"""Frequency-domain envelope propagation. Time in fs, length in mm and |A|² in W."""
import math
import numpy as np

from .materials import MaterialError, index_info, n_real, dispersion_derivatives, gvd_fs2_per_mm, tod_fs3_per_mm, resolve_material, load_materials
from .tmm import phase_dispersion
from .coating_tool import _read_stack

C = .000299792458  # mm/fs


def _validate_dispersion_material(material, wavelength_nm, temperature_c, warnings=None):
    try:
        info = index_info(material, wavelength_nm, temperature_c)
    except MaterialError as exc:
        raise ValueError(
            f"材料库中未找到「{material}」，请改用已注册材料（如 fused_silica、bk7、sapphire_o）。"
        ) from exc
    if not math.isfinite(info.n):
        raise ValueError(
            f"材料「{info.material}」的色散公式在 {wavelength_nm:g} nm 处无有效实折射率解（超出透过波段或接近吸收极点），请核对波长或材料。"
        )
    if not info.in_range and warnings is not None:
        note = f"{info.material} 的色散在 {wavelength_nm:g} nm 超出标定区间，使用模型外推值。"
        if note not in warnings:
            warnings.append(note)
    return info


def grating_dispersion(wavelength_nm, line_density_per_mm, separation_mm, aoi_deg, passes=1, order=1):
    if not (-90.0 < aoi_deg < 90.0):
        raise ValueError(f"光栅入射角 aoi_deg={aoi_deg:g}° 须严格落在 (-90°, 90°) 内。")
    wavelength = wavelength_nm*1e-6
    pitch = 1/line_density_per_mm
    sin_beta = order*wavelength/pitch-math.sin(math.radians(aoi_deg))
    if abs(sin_beta) >= 1.0:
        raise ValueError(
            f"光栅衍射级次 m={order} 在波长 {wavelength_nm:g} nm、刻线密度 {line_density_per_mm:g} mm⁻¹、"
            f"入射角 {aoi_deg:g}° 下为消逝波或掠射（|sin β|={abs(sin_beta):.4g} ≥ 1），无传播衍射级。"
        )
    cosine = math.sqrt(1-sin_beta**2)
    gdd = -passes*separation_mm*order**2*wavelength**3/(math.tau*C**2*pitch**2*cosine**3)
    tod = -3*gdd*wavelength/(math.tau*C)*(1+order*wavelength*sin_beta/(pitch*cosine**2))
    return gdd,tod


def prism_dispersion(material,wavelength_nm,temperature_c,separation_mm,insertion_mm,passes=1):
    # Minimum-deviation Brewster geometry at the carrier. For the other
    # frequencies the physical entrance angle and apex stay fixed.
    wave = wavelength_nm/1000
    n = n_real(material,wavelength_nm,temperature_c)
    d1,d2,_ = dispersion_derivatives(material,wavelength_nm,temperature_c)
    # Snell twice: d(exit angle)/dn = 2 and d²(exit angle)/dn² = 4n-2/n³ at Brewster.
    angular1 = 2*d1
    angular2 = 2*d2 + (4*n-2/n**3)*d1**2
    # Reference-plane optical path R cos(delta) for the separated, tip-to-tip pair.
    path2 = -separation_mm*angular1**2
    path3 = -3*separation_mm*angular1*angular2
    gdd = wave**3*path2/(math.tau*(C*1000)**2)*1000
    tod = -wave**4*(3*path2+wave*path3)/(math.tau**2*(C*1000)**3)*1000
    return (passes*(gdd+insertion_mm*gvd_fs2_per_mm(material,wavelength_nm,temperature_c)),
            passes*(tod+insertion_mm*tod_fs3_per_mm(material,wavelength_nm,temperature_c)))


def _initial(p):
    if p.waveform is not None:
        t = np.asarray(p.waveform.time_ns,dtype=float)*1e6
        span = p.window_fs or (t[-1]-t[0])*1.5
    else:
        width = p.pulse_fwhm_fs
        if width is None:
            bandwidth = C*1e6*p.spectral_fwhm_nm/p.wavelength_nm**2
            width = (.441271 if p.shape == "gaussian" else .314833)/bandwidth
        span = p.window_fs or width*24
    dt = span/p.samples
    times = (np.arange(p.samples)-p.samples//2)*dt
    if p.waveform is not None:
        source = p.waveform.channels[0]
        t -= .5*(t[0]+t[-1])
        phase = np.unwrap(source.phase_rad) if source.phase_rad is not None else np.zeros_like(t)
        field = np.sqrt(np.interp(times,t,source.power_w,left=0.,right=0.))*np.exp(1j*np.interp(times,t,phase))
        return times,field
    field = (np.exp(-2*math.log(2)*(times/width)**2) if p.shape=="gaussian"
             else 1/np.cosh(np.clip(times/width*2*np.arccosh(math.sqrt(2)),-700,700)))
    return times,(field*math.sqrt(p.pulse_energy_j/(np.sum(field**2)*dt*1e-15))).astype(complex)


def _fwhm(x,y):
    peak=int(np.argmax(y))
    level=y[peak]/2
    left=np.flatnonzero(y[:peak]<level)
    right=np.flatnonzero(y[peak+1:]<level)
    if not left.size or not right.size:
        return None
    def cross(i):
        return x[i]+(x[i+1]-x[i])*(level-y[i])/(y[i+1]-y[i])
    return float(cross(peak+right[0])-cross(left[-1]))


def _readout(times,field,wavelength):
    dt=times[1]-times[0]
    power=abs(field)**2
    spectrum=np.fft.fftshift(abs(np.fft.ifft(field)*len(field))**2)
    freq=np.fft.fftshift(np.fft.fftfreq(len(times),dt))
    width=_fwhm(times,power)
    bandwidth=_fwhm(freq,spectrum)
    return {"time_fs":times.tolist(),"power_w":power.tolist(),"frequency_offset_thz":(freq*1000).tolist(),
            "spectral_density":(spectrum*dt**2).tolist(),"pulse_fwhm_fs":width,"spectral_fwhm_thz":bandwidth*1000 if bandwidth else None,
            "time_bandwidth_product":width*bandwidth if width and bandwidth else None,"peak_power_w":float(max(power)),
            "pulse_energy_j":float(np.sum(power)*dt*1e-15),"power_waveform":{"time_ns":(times*1e-6).tolist(),
            "channels":[{"uid":"fundamental","wavelength_nm":wavelength,"power_w":power.tolist(),"phase_rad":np.unwrap(np.angle(field)).tolist()}]}}


def compress(p):
    times,field=_initial(p)
    omega=-math.tau*np.fft.fftfreq(len(times),times[1]-times[0])
    gdd=tod=b_integral=0.
    rows=[]
    warnings=[]
    b_complete=True
    for el in p.elements:
        b2=b3=0.
        if el.kind=="grating_pair":
            b2,b3=grating_dispersion(p.wavelength_nm,el.line_density_per_mm,el.separation_mm,el.aoi_deg,el.passes,el.order)
        elif el.kind=="prism_pair":
            _validate_dispersion_material(el.material, p.wavelength_nm, el.temperature_c, warnings)
            try:
                b2,b3=prism_dispersion(el.material,p.wavelength_nm,el.temperature_c,el.separation_mm,el.insertion_mm,el.passes)
            except (ValueError, ZeroDivisionError) as exc:
                raise ValueError(f"棱镜对材料「{el.material}」在 {p.wavelength_nm:g} nm 处色散求导失败，请核对波长与材料透过波段。") from exc
        elif el.kind=="material":
            _validate_dispersion_material(el.material, p.wavelength_nm, el.temperature_c, warnings)
            try:
                b2=el.passes*el.length_mm*gvd_fs2_per_mm(el.material,p.wavelength_nm,el.temperature_c)
                b3=el.passes*el.length_mm*tod_fs3_per_mm(el.material,p.wavelength_nm,el.temperature_c)
            except (ValueError, ZeroDivisionError) as exc:
                raise ValueError(f"材料「{el.material}」在 {p.wavelength_nm:g} nm 处色散求导失败，请核对波长与材料透过波段。") from exc
        else:
            b2,b3=el.gdd_fs2*el.passes,el.tod_fs3*el.passes
            if el.stack is not None:
                stack,_,missing=_read_stack(el.stack)
                if missing:
                    raise ValueError("；".join(missing))
                reflection=phase_dispersion(stack,p.wavelength_nm,el.aoi_deg,el.polarization)
                if reflection["gdd_r_fs2"] is None or reflection["tod_r_fs3"] is None:
                    return {"status":"partial","stages":rows,"warnings":["所给膜系反射相位为零振幅或导数未收敛。"]}
                b2=el.passes*reflection["gdd_r_fs2"]
                b3=el.passes*reflection["tod_r_fs3"]
        gdd+=b2
        tod+=b3
        glass=(el.length_mm if el.kind=="material" else el.insertion_mm if el.kind=="prism_pair" else 0)*el.passes
        if glass:
            n2=el.n2_m2_per_w
            if n2 is None:
                n2=load_materials()[resolve_material(el.material)].get("thermo_mechanical",{}).get("n2_m2_per_w")
                if n2 is None:
                    b_complete=False
                    warnings.append(f"{el.material} 缺少非线性折射率，本级材料未计入累计 B 积分。")
            if n2:
                # Integrate the changing peak intensity through the dispersive element.
                spectrum=np.fft.fft(field)
                fractions,weights=np.polynomial.legendre.leggauss(12)
                modal_peak=sum(w*np.max(abs(np.fft.ifft(spectrum*np.exp(1j*(x+1)/2*(b2*omega**2/2+b3*omega**3/6))))**2)
                               for x,w in zip(fractions,weights))/2
                b_integral+=math.tau/(p.wavelength_nm*1e-9)*n2*2*modal_peak/(math.pi*(el.spot_radius_mm*1e-3)**2)*glass*1e-3
        spectral=np.fft.fft(field)
        occupied=abs(spectral)**2>1e-7*max(abs(spectral)**2)
        delay=b2*omega+b3*omega**2/2
        if occupied.any() and np.ptp(delay[occupied])>=np.ptp(times):
            warnings.append("频谱内的群延迟展开超过时间窗，时域包络存在 FFT 周期折返。")
        field=np.fft.ifft(spectral*np.exp(1j*(b2*omega**2/2+b3*omega**3/6)))
        rows.append({"kind":el.kind,"gdd_fs2":b2,"tod_fs3":b3,"cumulative_gdd_fs2":gdd,"cumulative_tod_fs3":tod,
                     "b_integral_rad":b_integral,"peak_power_w":float(np.max(abs(field)**2))})
    result=_readout(times,field,p.wavelength_nm)
    if p.waveform is not None:
        result["power_waveform"]["channels"][0]["uid"]=p.waveform.channels[0].uid
    return {"status":"partial" if any("FFT" in w for w in warnings) else "completed","warnings":warnings,
            "b_integral_complete":b_complete,**result,"stages":rows,"gdd_fs2":gdd,"tod_fs3":tod,"b_integral_rad":b_integral}


def propagate_pulse(p):
    times,field=_initial(p)
    omega=-math.tau*np.fft.fftfreq(len(times),times[1]-times[0])
    dz=p.length_mm/p.steps
    linear=np.exp(dz/2*(1j*(p.beta2_fs2_per_mm*omega**2/2+p.beta3_fs3_per_mm*omega**3/6)-p.loss_per_mm/2))
    initial_energy=float(np.sum(abs(field)**2)*(times[1]-times[0])*1e-15)
    if p.mode=="gnlse":
        for _ in range(p.steps):
            field=np.fft.ifft(np.fft.fft(field)*linear)
            field*=np.exp(1j*p.gamma_per_w_mm*dz*abs(field)**2)
            field=np.fft.ifft(np.fft.fft(field)*linear)
        result=_readout(times,field,p.wavelength_nm)
    else:
        # |A_j|² is power; choose coupling ratios proportional to each photon frequency.
        second_nm=p.second_nm or p.wavelength_nm
        ratio1=second_nm/(second_nm+p.wavelength_nm)
        harmonic_nm=1/(1/p.wavelength_nm+1/second_nm)
        distinct=p.mode=="sfg"
        field2=field*math.sqrt(p.second_energy_j/initial_energy) if distinct else np.zeros_like(field)
        fields=np.stack((field,field2,np.zeros_like(field)))
        transfer=np.array([linear,np.exp(1j*dz/2*(p.second_gvm_fs_per_mm*omega+p.second_beta2_fs2_per_mm*omega**2/2)),
            np.exp(1j*dz/2*(p.gvm_fs_per_mm*omega+p.harmonic_beta2_fs2_per_mm*omega**2/2))])
        def rhs(u,z):
            a,b,c=u
            phase=np.exp(1j*p.delta_k_per_mm*z)
            scale=1j*p.coupling_per_sqrt_w_mm
            if distinct:
                return scale*np.array([ratio1*b.conj()*c*phase,(1-ratio1)*a.conj()*c*phase,a*b*phase.conjugate()])
            return scale*np.array([a.conj()*c*phase,np.zeros_like(b),a**2*phase.conjugate()])
        for j in range(p.steps):
            fields=np.fft.ifft(np.fft.fft(fields)*transfer)
            z=j*dz
            k1=rhs(fields,z)
            k2=rhs(fields+dz*k1/2,z+dz/2)
            k3=rhs(fields+dz*k2/2,z+dz/2)
            k4=rhs(fields+dz*k3,z+dz)
            fields+=dz/6*(k1+2*k2+2*k3+k4)
            fields=np.fft.ifft(np.fft.fft(fields)*transfer)
        result=_readout(times,fields[0],p.wavelength_nm)
        result["harmonic"]=_readout(times,fields[2],harmonic_nm)
        result["second_energy_j"] = float(np.sum(abs(fields[1])**2)*(times[1]-times[0])*1e-15)
        incident_width=_fwhm(times,abs(field)**2)
        result["walkoff_length_mm"] = incident_width/abs(p.gvm_fs_per_mm) if p.gvm_fs_per_mm and incident_width else None
    warnings = []
    optical_cycle_fs = p.wavelength_nm / (C * 1e6)
    if result.get("pulse_fwhm_fs") is not None and result["pulse_fwhm_fs"] < 2.0 * optical_cycle_fs:
        warnings.append(
            f"输出脉宽 ({result['pulse_fwhm_fs']:.3g} fs) 已低于 2 个光周期（{2.0 * optical_cycle_fs:.3g} fs），"
            "慢变包络近似（SVEA）不再适用，请核对非线性强度、色散或步长。"
        )
    spec = result.get("spectral_density") or []
    if len(spec) >= 16:
        peak_spec = max(spec)
        if peak_spec > 0 and max(spec[0], spec[-1]) > 1e-3 * peak_spec:
            warnings.append("频谱已扩展至 FFT 采样边界，存在频域混叠，请减小时间步长或增加采样点数。")
    return {"status":"completed","warnings":warnings,"initial_energy_j":initial_energy,**result}
