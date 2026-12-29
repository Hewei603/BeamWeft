"""Frequency-domain envelope propagation. Time in fs, length in mm and |A|² in W."""
import math
import numpy as np

from .materials import validate_temperature, MaterialError, index_info, n_real, dispersion_derivatives, gvd_fs2_per_mm, tod_fs3_per_mm, resolve_material, load_materials
from .tmm import phase_dispersion
from .coating_tool import _read_stack

C = .000299792458  # mm/fs


def _validate_dispersion_material(material, wavelength_nm, temperature_c, warnings=None):
    validate_temperature(temperature_c)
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
    if warnings is not None and info.temperature_note and info.temperature_note not in warnings:
        warnings.append(info.temperature_note)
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


def _max_group_delay(spectrum, omega, gdd, tod, walkoff=0.):
    """Check group delay before FFT wrapping can disguise a dispersed pulse as a short one."""
    power = np.abs(spectrum)**2
    occupied = power > 1e-7 * power.max()
    if not occupied.any():
        return 0.
    freq = omega[occupied]
    return float(np.max(np.abs(walkoff + gdd * freq + tod * freq**2 / 2)))


def _at_time_edge(field):
    # Monitor both half-steps. A pulse can leave the time window and return
    # to the centre before the last step, with exactly the initial energy.
    edge = max(abs(field[0]), abs(field[-1]))
    return edge > 0 and edge > math.sqrt(1e-3) * np.max(abs(field))


def _input_energy_issue(p, times, field):
    """Compare the complete, piecewise-linear power trace with its FFT samples."""
    if p.waveform is None:
        return None
    # A disjoint pulse can fall wholly outside the chosen window, leaving
    # both ends dark and the smaller, sampled energy perfectly conserved.
    source = p.waveform.channels[0].power_w
    original = float(np.trapezoid(source, p.waveform.time_ns)) * 1e-9
    sampled = float(np.sum(abs(field)**2)) * (times[1] - times[0]) * 1e-15
    if not math.isfinite(original) or not math.isfinite(sampled):
        raise ValueError("输入波形能量超出可表示范围，请核对时间和功率单位。")
    if not math.isclose(sampled, original, rel_tol=1e-3):
        return (f"原始波形能量为 {original:.6g} J，FFT 重采样后为 {sampled:.6g} J，偏差超过 0.1%。"
                "请扩大 window_fs 以覆盖全部脉冲，并增加 samples 以解析窄脉冲。")
    return None


def _sampling_issue(result, max_delay=0., label="", crossed=False):
    """Conservative FFT grid checks. No claim of numerical convergence is implied by passing."""
    times = result["time_fs"]
    span_fs = len(times) * (times[1] - times[0])
    spectrum = result["spectral_density"]
    if max(spectrum[0], spectrum[-1]) > 1e-3 * max(spectrum):
        return f"{label}频谱已扩展至 FFT 采样边界，存在频域混叠，请减小时间步长或增加采样点数 samples。"
    if 2 * max_delay >= span_fs:
        return (f"{label}有效频谱内最大绝对群延迟 {max_delay:.5g} fs 已达到或超出 FFT 时间窗的一半"
                f"（{span_fs/2:.5g} fs），时域包络可能周期折返。请增大 window_fs 至超过"
                f" {2*max_delay:.5g} fs，并相应增加 samples，复核脉宽与峰值收敛。")
    power = result["power_w"]
    if crossed or max(power[0], power[-1]) > 1e-3 * result["peak_power_w"]:
        return (f"{label}FFT 时间窗边界功率超过峰值的 0.1%，包络可能截断或周期折返。"
                "请增大 window_fs 并相应增加 samples，复核脉宽与峰值收敛。")
    return None


def compress(p):
    times,field=_initial(p)
    input_issue = _input_energy_issue(p, times, field)
    # Every stage in this compressor is phase-only. For a measured input keep
    # the energy on the resampled grid, never the analytic pulse default.
    dt = times[len(times)//2 + 1] - times[len(times)//2]
    energy = p.pulse_energy_j if p.waveform is None else float(np.sum(abs(field)**2)*dt*1e-15)
    omega=-math.tau*np.fft.fftfreq(len(times),times[1]-times[0])
    gdd=tod=b_integral=0.
    rows=[]
    warnings=[]
    scope=[]
    b_complete=True
    max_delay = 0.
    crossed = _at_time_edge(field)
    for el in p.elements:
        b2=b3=0.
        if el.kind in ("material", "prism_pair"):
            # The dispersion model shapes the exported pulse. The B integral is a
            # separate diagnostic and its n2 limitations do not affect this field.
            start = len(warnings)
            _validate_dispersion_material(el.material, p.wavelength_nm, el.temperature_c, warnings)
            scope.extend(warnings[start:])
        if el.kind=="grating_pair":
            b2,b3=grating_dispersion(p.wavelength_nm,el.line_density_per_mm,el.separation_mm,el.aoi_deg,el.passes,el.order)
        elif el.kind=="prism_pair":
            try:
                b2,b3=prism_dispersion(el.material,p.wavelength_nm,el.temperature_c,el.separation_mm,el.insertion_mm,el.passes)
            except (ValueError, ZeroDivisionError) as exc:
                raise ValueError(f"棱镜对材料「{el.material}」在 {p.wavelength_nm:g} nm 处色散求导失败，请核对波长与材料透过波段。") from exc
        elif el.kind=="material":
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
                    return {"status":"partial","stages":rows,"warnings":[*warnings, "所给膜系反射相位为零振幅或导数未收敛。"]}
                b2=el.passes*reflection["gdd_r_fs2"]
                b3=el.passes*reflection["tod_r_fs3"]
        gdd+=b2
        tod+=b3
        glass=(el.length_mm if el.kind=="material" else el.insertion_mm if el.kind=="prism_pair" else 0)*el.passes
        if glass:
            n2=el.n2_m2_per_w
            if n2 is None:
                key = resolve_material(el.material)
                thermo = load_materials()[key].get("thermo_mechanical", {})
                n2 = thermo.get("n2_m2_per_w")
                reference_nm = thermo.get("n2_reference_nm")
                if n2 is not None and reference_nm is not None and p.wavelength_nm != reference_nm:
                    note = (f"{key} 的 B 积分采用 {reference_nm:g} nm 的非线性折射率 n₂，"
                            f"未校正到 {p.wavelength_nm} nm，仅供估算。")
                    if note not in warnings:
                        warnings.append(note)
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
        # Phase accumulates across stages, including repeated elements. Keep a
        # failed intermediate window even if a later stage cancels the chirp.
        max_delay = max(max_delay, _max_group_delay(spectral, omega, gdd, tod))
        field=np.fft.ifft(spectral*np.exp(1j*(b2*omega**2/2+b3*omega**3/6)))
        crossed = crossed or _at_time_edge(field)
        rows.append({"kind":el.kind,"gdd_fs2":b2,"tod_fs3":b3,"cumulative_gdd_fs2":gdd,"cumulative_tod_fs3":tod,
                     "b_integral_rad":b_integral,"peak_power_w":float(np.max(abs(field)**2))})
    result=_readout(times,field,p.wavelength_nm)
    if p.waveform is not None:
        result["power_waveform"]["channels"][0]["uid"]=p.waveform.channels[0].uid
    window_issue = input_issue or _sampling_issue(result, max_delay, crossed=crossed)
    # Check Parseval independently before using the invariant for ranking.
    # The edge-derived time step in _readout loses up to O(samples) ulps.
    rounding = math.ulp(1.0) * (len(times) + 16 * (1 + len(rows)) * math.log2(len(times)))
    if math.isclose(result["pulse_energy_j"], energy, rel_tol=rounding):
        result["pulse_energy_j"] = energy
    else:
        window_issue = window_issue or "纯相位色散计算未通过脉冲能量守恒检查，请核对采样和输入。"
    if window_issue:
        warnings.append(window_issue)
    return {"status":"partial" if window_issue else "completed","warnings":warnings,
            **({"message": window_issue} if window_issue else {}),
            **({"scope_warnings": scope} if scope else {}),
            "b_integral_complete":b_complete,**result,"stages":rows,"gdd_fs2":gdd,"tod_fs3":tod,"b_integral_rad":b_integral}


def propagate_pulse(p):
    times,field=_initial(p)
    omega=-math.tau*np.fft.fftfreq(len(times),times[1]-times[0])
    dz=p.length_mm/p.steps
    # Integrated linear dispersion is exact without nonlinear coupling. With
    # nonlinear evolution (e.g. a soliton), check only a single split step.
    nonlinear = p.gamma_per_w_mm if p.mode == "gnlse" else p.coupling_per_sqrt_w_mm
    length = dz if nonlinear else p.length_mm
    spectrum = np.fft.fft(field)
    max_delay = _max_group_delay(spectrum, omega, length * p.beta2_fs2_per_mm, length * p.beta3_fs3_per_mm)
    crossed = _at_time_edge(field)
    warnings = []
    issues = []
    input_issue = _input_energy_issue(p, times, field)
    if input_issue:
        issues.append(input_issue)
    linear=np.exp(dz/2*(1j*(p.beta2_fs2_per_mm*omega**2/2+p.beta3_fs3_per_mm*omega**3/6)-p.loss_per_mm/2))
    initial_energy=float(np.sum(abs(field)**2)*(times[1]-times[0])*1e-15)
    if not initial_energy > 0:
        raise ValueError("时间窗内没有非零脉冲，请核对输入波形、window_fs 和 samples。")
    if p.mode=="gnlse":
        phase_alias = False
        for _ in range(p.steps):
            field=np.fft.ifft(np.fft.fft(field)*linear)
            crossed = crossed or _at_time_edge(field)
            power = abs(field)**2
            phase = p.gamma_per_w_mm * dz * power
            if p.gamma_per_w_mm and not phase_alias:
                # Check the actual intersample phase change before exp() folds it
                # modulo 2π. Include the incoming phase so splitting z cannot
                # hide accumulated chirp. Exclude phase at dark samples.
                occupied = power > 1e-7 * power.max()
                pairs = occupied[1:] & occupied[:-1]
                before = np.angle(field[1:] * field[:-1].conj())
                phase_alias = bool(np.any(pairs & (abs(before + np.diff(phase)) >= math.pi)))
            field *= np.exp(1j * phase)
            field=np.fft.ifft(np.fft.fft(field)*linear)
            crossed = crossed or _at_time_edge(field)
        if phase_alias:
            issues.append("Kerr 相位在相邻有效时间点间达到或超过 π，存在频域混叠。"
                          "请增加 samples 以减小时间步长，并复核频谱收敛。")
        result=_readout(times,field,p.wavelength_nm)
        if p.waveform is not None:
            result["power_waveform"]["channels"][0]["uid"] = p.waveform.channels[0].uid
    else:
        # |A_j|² is power; choose coupling ratios proportional to each photon frequency.
        distinct=p.mode=="sfg"
        # RK4 samples the oscillatory coupling at the ends and midpoint.
        # For Δk·dz = 4πm all three phases coincide and energy still balances.
        # Resolve it as in the independent axial power solver (≤ 0.5 rad).
        if nonlinear and (not distinct or p.second_energy_j) and abs(p.delta_k_per_mm) * dz > .5:
            issues.append("每个传播步的相位失配超过 0.5 rad，转换效率可能因纵向混叠失真。"
                          "请增加 steps 使 |delta_k_per_mm| × length_mm / steps ≤ 0.5 并复核收敛。")
        second_nm=p.second_nm if distinct and p.second_nm is not None else p.wavelength_nm
        if not distinct and p.second_nm is not None and p.second_nm != p.wavelength_nm:
            warnings.append("SHG 只使用基频波长，已忽略 second_nm。若需两个波长相加，请选择 SFG。")
        ratio1=second_nm/(second_nm+p.wavelength_nm)
        harmonic_nm=1/(1/p.wavelength_nm+1/second_nm)
        field2=field*math.sqrt(p.second_energy_j/initial_energy) if distinct else np.zeros_like(field)
        fields=np.stack((field,field2,np.zeros_like(field)))
        harmonic_delay = 0.
        harmonic_crossed = False
        second_crossed = False
        if distinct and p.second_energy_j:
            # The secondary input is a rescaled copy of the incident field.
            second_delay = _max_group_delay(spectrum, omega, p.length_mm * p.second_beta2_fs2_per_mm,
                                            0., p.length_mm * p.second_gvm_fs_per_mm)
            if 2 * second_delay >= len(times) * (times[1] - times[0]):
                issues.append("第二束输入光的群延迟已达到或超出 FFT 时间窗的一半，请增大 window_fs 和 samples。")
        # Only the fundamental is attenuated by the linear split step. Sum
        # its actual loss before each half-step, including pump depletion.
        total_input = initial_energy + (p.second_energy_j if distinct else 0.)
        absorbed_j = 0.
        loss_per_sample = -math.expm1(-p.loss_per_mm * dz / 2) * (times[1] - times[0]) * 1e-15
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
            if loss_per_sample:
                absorbed_j += loss_per_sample * np.vdot(fields[0], fields[0]).real
            fields=np.fft.ifft(np.fft.fft(fields)*transfer)
            crossed = crossed or _at_time_edge(fields[0])
            second_crossed = second_crossed or (distinct and _at_time_edge(fields[1]))
            harmonic_crossed = harmonic_crossed or _at_time_edge(fields[2])
            z=j*dz
            with np.errstate(over="ignore", invalid="ignore"):
                k1=rhs(fields,z)
                k2=rhs(fields+dz*k1/2,z+dz/2)
                k3=rhs(fields+dz*k2/2,z+dz/2)
                k4=rhs(fields+dz*k3,z+dz)
                fields+=dz/6*(k1+2*k2+2*k3+k4)
                # Guard the norm as well as the amplitudes: a finite field
                # can still overflow when squared for the power readout.
                finite = math.isfinite(float(np.sum(abs(fields)**2)))
            if not finite:
                message = f"第 {j + 1} 步非线性耦合积分溢出，请增大 steps 并核对耦合强度和入射能量。"
                return {"status":"partial", "message":message, "warnings":[*warnings, *issues, message],
                        "initial_energy_j":initial_energy}
            if loss_per_sample:
                absorbed_j += loss_per_sample * np.vdot(fields[0], fields[0]).real
            mixed = np.fft.fft(fields)
            if j == 0:
                # The first generated slice travels furthest. A whole-window
                # walkoff in one step cannot be detected from edge power.
                harmonic_delay = _max_group_delay(mixed[2], omega, p.length_mm * p.harmonic_beta2_fs2_per_mm,
                                                  0., p.length_mm * p.gvm_fs_per_mm)
            fields=np.fft.ifft(mixed*transfer)
            crossed = crossed or _at_time_edge(fields[0])
            second_crossed = second_crossed or (distinct and _at_time_edge(fields[1]))
            harmonic_crossed = harmonic_crossed or _at_time_edge(fields[2])
        result=_readout(times,fields[0],p.wavelength_nm)
        result["harmonic"]=_readout(times,fields[2],harmonic_nm)
        result["second_energy_j"] = float(np.sum(abs(fields[1])**2)*(times[1]-times[0])*1e-15)
        total_output = result["pulse_energy_j"] + result["second_energy_j"] + result["harmonic"]["pulse_energy_j"]
        relative_error = abs(total_output + float(absorbed_j) - total_input) / total_input
        result["energy_balance"] = {"input_j": total_input, "output_j": total_output,
                                    "absorbed_j": float(absorbed_j), "relative_error": relative_error}
        if relative_error > 1e-3:
            issues.append(f"计入线性损耗后脉冲能量收支相对误差为 {relative_error:.4g}，超过 0.1%。"
                          "请增加传播步数 steps 并复核转换效率收敛。")
        if second_crossed and not issues:
            issues.append("第二束输入光已达到 FFT 时间窗边界，请增大 window_fs 和 samples。")
        harmonic_issue = _sampling_issue(result["harmonic"], harmonic_delay, "谐波或和频光的", harmonic_crossed)
        if harmonic_issue:
            issues.append(harmonic_issue)
        incident_width=_fwhm(times,abs(field)**2)
        result["walkoff_length_mm"] = incident_width/abs(p.gvm_fs_per_mm) if p.gvm_fs_per_mm and incident_width else None
    optical_cycle_fs = p.wavelength_nm / (C * 1e6)
    if result.get("pulse_fwhm_fs") is not None and result["pulse_fwhm_fs"] < 2.0 * optical_cycle_fs:
        issues.append(
            f"输出脉宽 ({result['pulse_fwhm_fs']:.3g} fs) 已低于 2 个光周期（{2.0 * optical_cycle_fs:.3g} fs），"
            "慢变包络近似（SVEA）不再适用，请核对非线性强度、色散或步长。"
        )
    window_issue = _sampling_issue(result, max_delay, crossed=crossed)
    if window_issue:
        issues.append(window_issue)
    return {"status":"partial" if issues else "completed","warnings":warnings + issues,
            **({"message": " ".join(issues)} if issues else {}), "initial_energy_j":initial_energy,**result}
