"""Thin-film transfer-matrix (characteristic-matrix / Abeles) solver.

Computes reflectance ``R``, transmittance ``T`` and absorptance ``A`` of a
stratified isotropic multilayer coating on a semi-infinite substrate, for finite
incidence angles below grazing and s/p polarization, with dispersive (and optionally lossy)
layer indices.

Physics reference: Born & Wolf, *Principles of Optics*, and H. A. Macleod,
*Thin-Film Optical Filters* (characteristic matrix in tilted-admittance form).
Clean-room implementation from the published formulation.

Sign convention: complex index ``n - i k`` with ``k >= 0`` for loss; the
physical branch of ``cos(theta)`` is enforced so evanescent/lossy waves decay
into the medium.

Length units: layer thicknesses and wavelength in **nanometres** (they appear
only as the ratio ``d/lambda`` inside the phase, so any consistent unit works).
"""
from __future__ import annotations

import cmath
import math
from dataclasses import dataclass, field
from decimal import Context, Decimal, localcontext

import numpy as np

from .materials import index_of


@dataclass
class Layer:
    """One coating layer.

    Provide either a material name (resolved through the dispersion engine at the
    query wavelength) or a fixed complex index ``n`` (n - i k).  ``thickness_nm``
    is the physical thickness.
    """

    thickness_nm: float
    material: str | None = None
    n: complex | None = None

    def index_at(self, wavelength_nm: float) -> complex:
        if self.material is not None:
            return index_of(self.material, wavelength_nm)
        if self.n is not None:
            return complex(self.n)
        raise ValueError("Layer needs either a material name or an explicit index n")


@dataclass
class Stack:
    """A coating: incident medium, ordered layers (incident side first), substrate."""

    layers: list[Layer] = field(default_factory=list)
    incident: str | complex = "air"
    substrate: str | complex = "fused_silica"

    def incident_index(self, wavelength_nm: float) -> complex:
        return index_of(self.incident, wavelength_nm) if isinstance(self.incident, str) else complex(self.incident)

    def substrate_index(self, wavelength_nm: float) -> complex:
        return index_of(self.substrate, wavelength_nm) if isinstance(self.substrate, str) else complex(self.substrate)


def _cutoff_cos_squared(n: float, incident: float, angle: float) -> float:
    """Recompute Snell's radicand before the rounded sine loses which side of cutoff we are on."""
    # The decimal expansion preserves the original binary64 inputs. At
    # |angle| <= 90°, the sine series remainder after x^59 is < 1e-70.
    with localcontext(Context(prec=60)):
        rad = Decimal.from_float(float(angle)) * Decimal(
            "3.141592653589793238462643383279502884197169399375105820974944592"
        ) / 180
        term = sine = rad
        for k in range(2, 60, 2):
            term *= -rad * rad / (k * (k + 1))
            sine += term
        ratio = Decimal.from_float(incident) * sine / Decimal.from_float(n)
        return float((1 - ratio) * (1 + ratio))


def _check_product_condition(factors, limit):
    """Check amplification of a perturbation in each layer using actual partial products.

    A local error dL contributes P dL S, with P and S the preceding and
    following matrices. Use their infinity norms instead of multiplying
    individual norm bounds, which can grow even for a sequence of identities.
    """
    a = d = 1
    b = c = 0
    for prefix_norm, cs, upper, lower in reversed(factors):
        suffix_norm = max(abs(a) + abs(b), abs(c) + abs(d))
        layer_norm = abs(cs) + max(abs(upper), abs(lower))
        if prefix_norm * layer_norm * suffix_norm > limit:
            raise ValueError("膜系内部相消超出可分辨范围，请核对层厚、角度与波长。")
        # Prepend this layer to the suffix for the next check.
        a, b, c, d = (cs * a + upper * c, cs * b + upper * d,
                      lower * a + cs * c, lower * b + cs * d)


def _resolved_matrix(indices, thicknesses, wavelength, angle, pol, incident, transverse):
    """Multiply resonant layer matrices before rounding to binary64.

    Grazing linewidths shrink with normal flux. In frustrated total internal
    reflection, large evanescent terms can cancel even at moderate angles.
    Use an isolated precision context so concurrent studies cannot change it.
    """
    from mpmath import mp

    ctx = mp.clone()
    ctx.dps = 80
    ci = ctx.cospi(ctx.mpf(float(angle)) / 180)
    n0 = ctx.mpc(incident)
    a = d = bound = size = ctx.one
    b = c = scale = ctx.zero
    factors = []
    for index, thickness in zip(indices, thicknesses):
        n = ctx.mpc(complex(index))
        q2 = (n - n0) * (n + n0) + (n0 * ci)**2
        if n != n0 and index == transverse:
            q2 = ctx.zero
        q = ctx.sqrt(q2)
        length = 2 * ctx.pi * float(thickness) / float(wavelength)
        phase = length * q
        if abs(phase) > ctx.mpf("1e20"):
            raise ValueError("膜层相位超出可分辨范围，请核对波长和膜厚单位。")
        # Remove a positive factor exp(|Im phase|) from both trig functions.
        attenuation = abs(phase.imag)
        front = ctx.exp(ctx.j * phase - attenuation)
        back = ctx.exp(-ctx.j * phase - attenuation)
        cs = (front + back) / 2
        factor = (front - back) / (2 * q) if q else ctx.j * length
        scale += attenuation
        if pol == "s":
            upper, lower = factor, factor * q2
        else:
            upper, lower = factor * q2 / (n * n), factor * n * n
        prefix_norm = max(abs(a) + abs(b), abs(c) + abs(d))
        a, b = a * cs + b * lower, a * upper + b * cs
        c, d = c * cs + d * lower, c * upper + d * cs
        bound *= abs(cs) + max(abs(upper), abs(lower))
        size = max(abs(a), abs(b), abs(c), abs(d))
        if not size:
            raise ValueError("膜系内部相消超出可分辨范围，请核对层厚、角度与波长。")
        if size > 1e90:
            a, b, c, d = a / size, b / size, c / size, d / size
            # Keep the same common scale in every split P L S.
            cs, upper, lower = cs / size, upper / size, lower / size
            bound /= size
            scale += ctx.log(size)
            size = ctx.one
        factors.append((prefix_norm, cs, upper, lower))
    # Reserve 40 decimal digits. A loose global bound only triggers the
    # tighter check, never a rejection by itself.
    limit = size * ctx.mpf("1e40")
    if bound > limit:
        _check_product_condition(factors, limit)
    return complex(a), complex(b), complex(c), complex(d), float(scale)


def _cos_theta(n: complex, n0_sin0: complex, n0: complex, angle: float) -> complex:
    """Physical-branch cos(theta) in a medium of index ``n = n' - i n''``.

    ``n0_sin0 = n_incident * sin(theta_incident)`` is conserved (Snell).  With
    the ``n - ik`` convention the physical (forward) branch is fixed by
    **forward power flow**: ``Re(n*cos) >= 0``. For a purely evanescent wave,
    the forward factor exp(-i kz z) decays when ``Im(n*cos) <= 0``.
    """
    n = complex(n)
    sin2 = (n0_sin0 / n) ** 2
    radicand = 1.0 - sin2
    # Below 1e-3, subtraction can amplify sine roundoff by more than
    # three orders of magnitude. Re-evaluate, never clamp an interval to zero.
    # Preserve an explicitly matched wavevector (e.g. an index supplied
    # as n0*sin(theta) in the caller's binary64 arithmetic). No tolerance
    # band is used: the two adjacent representable indices are distinct.
    if n != n0_sin0 and not n0.imag and abs(radicand) < 1e-3:
        if n.imag:
            from mpmath import mp

            ctx = mp.clone()
            ctx.dps = 80
            index = ctx.mpc(n)
            transverse = n0.real * ctx.sinpi(ctx.mpf(float(angle)) / 180)
            radicand = complex((index - transverse) * (index + transverse) / (index * index))
        else:
            radicand = _cutoff_cos_squared(n.real, n0.real, angle)
    cos = cmath.sqrt(radicand)
    ncos = n * cos
    if ncos.real < 0 or (ncos.real == 0 and ncos.imag > 0):
        cos = -cos
    return cos


def _admittance(n: complex, cos_theta: complex, pol: str) -> complex:
    """Tilted optical admittance in free-space-cancelled units (n*cos or n/cos)."""
    if pol == "s":
        return n * cos_theta
    if pol == "p":
        return n / cos_theta
    raise ValueError("pol must be 's' or 'p'")


def solve_RT(
    layers_n: np.ndarray,
    layers_d_nm: np.ndarray,
    wavelength_nm: float,
    aoi_deg: float,
    pol: str,
    n_incident: complex,
    n_substrate: complex,
    *, amplitudes: bool = False,
) -> tuple[float, float, float]:
    """Core single-wavelength single-polarization solve.

    Returns ``(R, T, A)`` with ``A = 1 - R - T``.

    Assumes a **lossless incident medium** (the closed-form ``R = |r|^2`` and
    ``T = 4 Re(eta0) Re(eta_s)/|eta0 B + C|^2`` are exact only then). The substrate and layers may be
    lossy. Exactly at grazing incidence only the one-sided limits of a
    homogeneous path and of a single interface are returned. A general
    layered system may be resonant, and has zero incident normal flux.
    An index exactly equal to the computed transverse index is treated
    as specifying cutoff. Adjacent inputs are evaluated at higher precision.

    Parameters use raw arrays so this stays a tight numeric kernel; higher-level
    callers use :func:`spectrum` / the coating tool.
    """
    if pol not in ("s", "p"):
        raise ValueError("pol must be 's' or 'p'")

    n0 = complex(n_incident)
    ns = complex(n_substrate)
    if not -90 <= aoi_deg <= 90:
        raise ValueError("Angle of incidence must be within ±90 degrees")
    theta0 = math.radians(aoi_deg)
    if abs(aoi_deg) == 90:
        if ns == n0 and all(d == 0 or n == n0 for n, d in zip(layers_n, layers_d_nm)):
            if amplitudes:
                return 0., 1., 0., 0j, 1.+0j
            return 0., 1., 0.
        if any(d != 0 for d in layers_d_nm):
            raise ValueError("At 90 degrees the incident normal flux vanishes. Evaluate a finite angle below 90.")
        if amplitudes:
            return 1., 0., 0., (-1.+0j if pol == "s" else 1.+0j), 0j
        return 1., 0., 0.
    n0_sin0 = n0 * math.sin(theta0)

    # Near grazing, sin(theta0) can round to unity while cos(theta0) is
    # still resolvable. Reuse that cosine in every exactly matched medium.
    cos0 = abs(math.cos(theta0))
    grazing = cos0 < math.ulp(1.) ** .25 and len(layers_n) > 0
    if cos0 < math.ulp(1.) ** .25:
        cos0 = math.sin(math.radians(90. - abs(aoi_deg)))
    coss = cos0 if ns == n0 else _cos_theta(ns, n0_sin0, n0, aoi_deg)
    eta0 = _admittance(n0, cos0, pol)
    # A scaled forward substrate field keeps the p admittance finite at the
    # critical angle. Its normal flux is Re(conj(E) H) in both polarizations.
    exit_e, exit_h = (1.0, ns * coss) if pol == "s" else (coss, ns)

    # Characteristic matrix of the stack (product of layer matrices).
    m11, m12, m21, m22 = 1.0, 0.0, 0.0, 1.0
    log_scale = 0.0
    lossless = not n0.imag and not ns.imag
    attenuation_sum = 0.
    phase_sum = 0.
    peak = magnitude = 1.
    cancellation = False
    wavenumber = math.tau / float(wavelength_nm)
    for n_layer, d_nm in zip(layers_n, layers_d_nm):
        n_layer = complex(n_layer)
        cosj = cos0 if n_layer == n0 else _cos_theta(n_layer, n0_sin0, n0, aoi_deg)
        phase_scale = wavenumber * float(d_nm)
        delta = phase_scale * n_layer * cosj
        attenuation = abs(delta.imag)
        lossless = lossless and not n_layer.imag
        attenuation_sum += attenuation
        phase_sum += abs(delta)
        if attenuation > 1:
            # Evaluate exp(±iδ) after removing their common positive scale.
            # This retains the reflected field even when transmission underflows.
            forward = cmath.exp(complex(-delta.imag - attenuation, delta.real))
            backward = cmath.exp(complex(delta.imag - attenuation, -delta.real))
            cd, sd = (forward + backward) / 2, (forward - backward) / (2j)
            log_scale += attenuation
        else:
            cd, sd = cmath.cos(delta), cmath.sin(delta)
        # sin(delta)/delta approaches 1 at normal wavevector cutoff.
        factor = phase_scale * (sd / delta if delta != 0 else 1.0)
        if pol == "s":
            b_layer, c_layer = factor, factor * (n_layer * cosj) ** 2
        else:
            b_layer, c_layer = factor * cosj ** 2, factor * n_layer ** 2
        upper, lower = 1j * b_layer, 1j * c_layer
        # Right-multiply the cumulative 2×2 characteristic matrix by this layer.
        m11, m12 = m11 * cd + m12 * lower, m11 * upper + m12 * cd
        m21, m22 = m21 * cd + m22 * lower, m21 * upper + m22 * cd
        # Lossless reflectors can also produce an exponentially large product.
        magnitude = max(abs(m11), abs(m12), abs(m21), abs(m22))
        peak = max(peak, magnitude)
        # An inverse section can cancel a reflecting prefix, then amplify
        # its roundoff until the final magnitude hides that cancellation.
        if magnitude < peak / 4 and peak > 1. and peak * peak * phase_sum > 1e4:
            cancellation = True
        if magnitude > 1e100:
            m11, m12 = m11 / magnitude, m12 / magnitude
            m21, m22 = m21 / magnitude, m22 / magnitude
            log_scale += math.log(magnitude)
            # This rescaling changes units, not the optical field gain.
            peak /= magnitude
            magnitude = 1.

    # Normal flux vanishes at grazing, and two evanescent barriers can
    # cancel exponentially large terms at a transmission resonance. A small
    # residual in R+T alone cannot identify a resolved answer.
    # A reflecting prefix followed by its inverse amplifies phase errors
    # by the square of the field gain. Include this even at normal incidence.
    if (grazing or cancellation or (len(layers_n) > 1 and attenuation_sum > 2.)
            or phase_sum * math.ulp(1.) > 1e-10 * cos0):
        m11, m12, m21, m22, log_scale = _resolved_matrix(
            layers_n, layers_d_nm, wavelength_nm, aoi_deg, pol, n0, n0_sin0)
        if ns == n0:
            exit_e, exit_h = 1., eta0

    b = m11 * exit_e + m12 * exit_h
    c = m21 * exit_e + m22 * exit_h

    denom = eta0 * b + c
    r = (eta0 * b - c) / denom
    R = abs(r) ** 2
    # Transmittance into a (possibly lossy) substrate.
    exit_flux = (exit_e.conjugate() * exit_h).real
    T = 4.0 * eta0.real * exit_flux * math.exp(-2 * log_scale) / abs(denom) ** 2
    A = 1.0 - R - T
    if not math.isfinite(A) or A < -1e-10:
        raise ValueError("被动膜系功率超出物理范围，请核对消光系数、角度、膜厚和波长。")
    if lossless and abs(A) > 1e-10:
        raise ValueError("无损膜系功率不守恒，当前结果不可用。请核对角度、膜厚和波长。")
    if amplitudes:
        return R,T,A,r,2*eta0*exit_e*math.exp(-log_scale)/denom
    return R, T, A


def _resolve_indices(stack: Stack, wavelength_nm: float) -> tuple[np.ndarray, np.ndarray, complex, complex]:
    layers_n = np.array([ly.index_at(wavelength_nm) for ly in stack.layers], dtype=complex)
    layers_d = np.array([ly.thickness_nm for ly in stack.layers], dtype=float)
    n0 = stack.incident_index(wavelength_nm)
    ns = stack.substrate_index(wavelength_nm)
    return layers_n, layers_d, n0, ns


def solve_stack(stack: Stack, wavelength_nm: float, aoi_deg: float = 0.0, pol: str = "avg") -> dict:
    """Solve one wavelength for a :class:`Stack`.

    ``pol`` may be ``'s'``, ``'p'`` or ``'avg'`` (unpolarized mean).  Returns a
    dict with ``R``, ``T``, ``A`` (and per-polarization values when ``avg``).
    """
    layers_n, layers_d, n0, ns = _resolve_indices(stack, wavelength_nm)

    def one(p: str) -> tuple[float, float, float]:
        return solve_RT(layers_n, layers_d, wavelength_nm, aoi_deg, p, n0, ns)

    if pol in ("s", "p"):
        R,T,A,r,t = solve_RT(layers_n,layers_d,wavelength_nm,aoi_deg,pol,n0,ns,amplitudes=True)
        return {"R":R,"T":T,"A":A,"pol":pol,"r":r,"t":t,"phase_r_rad":cmath.phase(r) if r else None}
    if pol == "avg":
        rs, ts, as_ = one("s")
        rp, tp, ap = one("p")
        return {
            "R": 0.5 * (rs + rp),
            "T": 0.5 * (ts + tp),
            "A": 0.5 * (as_ + ap),
            "R_s": rs,
            "R_p": rp,
            "T_s": ts,
            "T_p": tp,
            "pol": "avg",
        }
    raise ValueError("pol must be 's', 'p' or 'avg'")


def phase_dispersion(stack, wavelength_nm, aoi_deg=0., pol="s"):
    """Seven-point local phase derivatives with respect to omega in rad/fs."""
    omega = math.tau * 299.792458 / wavelength_nm
    optical_time = sum(abs(layer.index_at(wavelength_nm))*layer.thickness_nm for layer in stack.layers)/299.792458
    step = min(omega*.001,.005/max(optical_time,1.))
    center = solve_stack(stack,wavelength_nm,aoi_deg,pol)
    result = {}
    previous = {}
    best = {}
    active = {ch for ch in ("r","t") if abs(center[ch])>=1e-14}
    for channel in ("r","t"):
        result.update({f"phase_{channel}_rad":cmath.phase(center[channel]) if channel in active else None,
                       f"gd_{channel}_fs":None,f"gdd_{channel}_fs2":None,f"tod_{channel}_fs3":None})
    for _ in range(22):
        if not active or omega+step==omega:
            break
        points = [solve_stack(stack, math.tau*299.792458/(omega+j*step),aoi_deg,pol)
                  if j else center for j in range(-3,4)]
        for ch in active.copy():
            # The transfer numerator and denominator are smooth even when their
            # quotient changes phase over an extremely narrow cavity linewidth.
            # Recover them up to a common constant from t and r/t. This includes
            # the dispersive entrance/exit admittances in the differentiated data.
            amplitudes=np.array([row[ch] for row in points])
            transmission=np.array([row["t"] for row in points])
            if np.min(abs(transmission))>1e-120:
                scaled=transmission[3]/transmission
                factors=[(amplitudes/center[ch]*scaled,1),(scaled,-1)]
            else:
                factors=[(amplitudes/center[ch],1)]
            values=np.zeros(3)
            for factor,sign in factors:
                change=factor-1
                first=np.dot([-1,9,-45,0,45,-9,1],change)/(60*step)
                second=np.dot([2,-27,270,-490,270,-27,2],change)/(180*step**2)
                third=np.dot([1,-8,13,0,-13,8,-1],change)/(8*step**3)
                values+=sign*np.imag([first,second-first**2,third-3*second*first+2*first**3])
            # Compare adjacent resolutions; near a resonance the linewidth can
            # be much narrower than the inverse physical optical thickness.
            if ch in previous:
                scale=np.maximum(abs(values),np.maximum(1., optical_time**np.arange(1,4)))
                roundoff=64*np.finfo(float).eps/step**np.arange(1,4)
                error=float(max(abs(values-previous[ch])/(1e-7*scale+roundoff)))
                if ch not in best or error < best[ch][0]:
                    best[ch]=(error,values)
                if error<1:
                    active.remove(ch)
            previous[ch]=values
        step*=.5
    for ch,(error,values) in best.items():
        if error<=1:
            for label,value in zip((f"gd_{ch}_fs",f"gdd_{ch}_fs2",f"tod_{ch}_fs3"),values):
                result[label]=float(-value)
    return result


def spectrum(
    stack: Stack,
    wl_grid_nm: np.ndarray,
    aoi_deg: float = 0.0,
    pol: str = "avg",
) -> dict:
    """R/T/A over a wavelength grid.  Returns arrays keyed ``wl_nm``, ``R``, ``T``, ``A``."""
    wl = np.asarray(wl_grid_nm, dtype=float)
    R = np.empty_like(wl)
    T = np.empty_like(wl)
    A = np.empty_like(wl)
    for i, w in enumerate(wl):
        res = solve_stack(stack, float(w), aoi_deg=aoi_deg, pol=pol)
        R[i], T[i], A[i] = res["R"], res["T"], res["A"]
    result = {"wl_nm": wl, "R": R, "T": T, "A": A}
    polarizations = ("s","p") if pol == "avg" else (pol,)
    for p in polarizations:
        rows = [phase_dispersion(stack,float(w),aoi_deg,p) for w in wl]
        for key in rows[0] if rows else ():
            result[key if p == pol else key+"_"+p] = np.array([row[key] for row in rows],dtype=float)
        for key in ("r","t"):
            result[key if p == pol else key+"_"+p] = np.array([solve_stack(stack,float(w),aoi_deg,p)[key] for w in wl])
    return result
