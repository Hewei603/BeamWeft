/**
 * BeamWeft One Beam — Deterministic Paraxial, Resonator, Nonlinear, Ultrafast & Diffraction Physics
 *
 * Pure ES module (zero DOM/Three.js dependencies) driving the real-time 3D beam envelope
 * and HUD readouts on beamweft.com. Every number displayed in the hero and scroll chapters
 * is computed analytically from these equations.
 *
 * Units: axial positions & radii in mm (displayed in mm or µm), wavelengths in nm,
 *        GDD in fs², pulse durations in fs, energy in µJ.
 */

const PI = Math.PI;
const LN2 = Math.LN2;

/** Complex arithmetic helpers: { re, im } */
export const cAdd = (a, b) => ({ re: a.re + b.re, im: a.im + b.im });
export const cMul = (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
export const cDiv = (a, b) => {
  const denom = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / denom, im: (a.im * b.re - a.re * b.im) / denom };
};

/** Rayleigh range z_R = pi * w0^2 / (lambda * M2), returned in mm. */
export function rayleighRangeMm(w0Mm, lambdaNm, m2 = 1) {
  const lambdaMm = lambdaNm * 1e-6;
  return (PI * w0Mm * w0Mm) / (lambdaMm * m2);
}

/** Complex Gaussian beam parameter q(z) = (z - z0) + i * z_R. */
export function complexQ(w0Mm, lambdaNm, zFromWaistMm = 0, m2 = 1) {
  return { re: zFromWaistMm, im: rayleighRangeMm(w0Mm, lambdaNm, m2) };
}

/** Exact ABCD propagation: q' = (A*q + B) / (C*q + D). */
export function propagateABCD(q, [A, B, C, D]) {
  const num = { re: A * q.re + B, im: A * q.im };
  const den = { re: C * q.re + D, im: C * q.im };
  return cDiv(num, den);
}

/** Extract 1/e² beam radius w (mm), wavefront radius R (mm), and waist parameters from q. */
export function beamParamsFromQ(q, lambdaNm, m2 = 1) {
  const invQ = cDiv({ re: 1, im: 0 }, q);
  const lambdaMm = lambdaNm * 1e-6;
  const negInvIm = Math.max(-invQ.im, 1e-18);
  const wMm = Math.sqrt((lambdaMm * m2) / (PI * negInvIm));
  const rCurvMm = Math.abs(invQ.re) < 1e-12 ? Infinity : 1 / invQ.re;
  const zRMm = q.im;
  const w0Mm = Math.sqrt((lambdaMm * m2 * Math.max(zRMm, 1e-18)) / PI);
  return { wMm, rCurvMm, zRMm, w0Mm, distFromWaistMm: q.re };
}

/**
 * Single thin-lens Gaussian beam transformation (drives Hero "Cursor = Lens" & Chapter 1).
 *
 * @param {object} opts
 * @param {number} opts.w0Mm        Input beam waist radius (mm)
 * @param {number} opts.zWaistInMm  Axial position of input waist (mm)
 * @param {number} opts.lambdaNm    Wavelength (nm)
 * @param {number} opts.zLensMm     Axial position of thin lens (mm)
 * @param {number} opts.focalMm     Thin lens focal length (mm)
 * @param {number} [opts.m2=1]      Beam quality factor M²
 */
export function solveLensFocus({ w0Mm, zWaistInMm, lambdaNm, zLensMm, focalMm, m2 = 1 }) {
  const zRIn = rayleighRangeMm(w0Mm, lambdaNm, m2);
  const qAtLensBefore = { re: zLensMm - zWaistInMm, im: zRIn };
  const qAtLensAfter = propagateABCD(qAtLensBefore, [1, 0, -1 / focalMm, 1]);
  const after = beamParamsFromQ(qAtLensAfter, lambdaNm, m2);
  const zWaistOutMm = zLensMm - qAtLensAfter.re;
  const wAtLensMm = beamParamsFromQ(qAtLensBefore, lambdaNm, m2).wMm;
  const intensityGain = (w0Mm / after.w0Mm) ** 2;
  const divergenceMrad = ((lambdaNm * 1e-6 * m2) / (PI * after.w0Mm)) * 1000;

  /** Exact analytical w(z) in mm at any axial coordinate zMm. */
  function radiusAtMm(zMm) {
    if (zMm <= zLensMm) {
      const dz = zMm - zWaistInMm;
      return w0Mm * Math.sqrt(1 + (dz / zRIn) ** 2);
    }
    const dz = zMm - zWaistOutMm;
    return after.w0Mm * Math.sqrt(1 + (dz / after.zRMm) ** 2);
  }

  return {
    lambdaNm,
    focalMm,
    zLensMm,
    w0InMm: w0Mm,
    zRInMm: zRIn,
    wAtLensMm,
    w0OutMm: after.w0Mm,
    w0OutUm: after.w0Mm * 1000,
    zWaistOutMm,
    zROutMm: after.zRMm,
    intensityGain,
    divergenceMrad,
    radiusAtMm,
  };
}

/**
 * Symmetric or asymmetric two-mirror resonator with optional mid-cavity thermal lens (Chapter 2).
 *
 * Uses round-trip ABCD matrix from M1 -> L/2 -> f_th -> L/2 -> M2 -> L/2 -> f_th -> L/2 -> M1.
 */
export function solveThermalCavity({
  lengthMm = 260,
  r1Mm = Infinity,
  r2Mm = 300,
  fThermalMm = 240,
  lambdaNm = 1064,
}) {
  const half = lengthMm / 2;
  const mul2 = (m2, m1) => [
    m2[0] * m1[0] + m2[1] * m1[2],
    m2[0] * m1[1] + m2[1] * m1[3],
    m2[2] * m1[0] + m2[3] * m1[2],
    m2[2] * m1[1] + m2[3] * m1[3],
  ];
  const space = d => [1, d, 0, 1];
  const lens = f => (Number.isFinite(f) && Math.abs(f) > 1e-9 ? [1, 0, -1 / f, 1] : [1, 0, 0, 1]);
  const mirror = r => (Number.isFinite(r) && Math.abs(r) > 1e-9 ? [1, 0, -2 / r, 1] : [1, 0, 0, 1]);

  // Half-pass from M1 (just after reflection) to M2 (just before reflection)
  const M_half = mul2(space(half), mul2(lens(fThermalMm), space(half)));
  // Full round trip starting just after M1
  const M_rt = mul2(mirror(r1Mm), mul2(M_half, mul2(mirror(r2Mm), M_half)));
  const [A, B, C, D] = M_rt;
  const m = 0.5 * (A + D);
  const stable = Math.abs(m) < 1 && Math.abs(B) > 1e-12;

  // Equivalent g-parameters for the effective single-pass matrix M_half + mirrors
  const g1 = M_half[0] - M_half[1] / (Number.isFinite(r1Mm) ? r1Mm : Infinity);
  const g2 = M_half[3] - M_half[1] / (Number.isFinite(r2Mm) ? r2Mm : Infinity);
  const g1g2 = g1 * g2;

  let wM1Mm = NaN;
  let wCrystalMm = NaN;
  let wM2Mm = NaN;
  let w0Mm = NaN;
  let zWaistMm = NaN;
  let qAtM1 = null;
  let qAtM2Out = null;

  if (stable) {
    const lambdaMm = lambdaNm * 1e-6;
    const invIm = -Math.sqrt(1 - m * m) / Math.abs(B);
    const invRe = (D - A) / (2 * B);
    qAtM1 = cDiv({ re: 1, im: 0 }, { re: invRe, im: invIm });
    wM1Mm = beamParamsFromQ(qAtM1, lambdaNm).wMm;
    const qAtCrystal = propagateABCD(qAtM1, space(half));
    wCrystalMm = beamParamsFromQ(qAtCrystal, lambdaNm).wMm;
    const qAfterCrystal = propagateABCD(qAtCrystal, lens(fThermalMm));
    const qAtM2 = propagateABCD(qAfterCrystal, space(half));
    qAtM2Out = qAtM2;
    wM2Mm = beamParamsFromQ(qAtM2, lambdaNm).wMm;
    const leftWaist = beamParamsFromQ(qAtM1, lambdaNm);
    const rightWaist = beamParamsFromQ(qAfterCrystal, lambdaNm);
    if (leftWaist.w0Mm <= rightWaist.w0Mm) {
      w0Mm = leftWaist.w0Mm;
      zWaistMm = Math.max(0, Math.min(half, -qAtM1.re));
    } else {
      w0Mm = rightWaist.w0Mm;
      zWaistMm = Math.max(half, Math.min(lengthMm, half - qAfterCrystal.re));
    }
  }

  function radiusAtMm(zMm) {
    if (!stable || !qAtM1) return 0.35;
    if (zMm <= half) {
      return beamParamsFromQ(propagateABCD(qAtM1, space(zMm)), lambdaNm).wMm;
    }
    const qAfter = propagateABCD(propagateABCD(qAtM1, space(half)), lens(fThermalMm));
    return beamParamsFromQ(propagateABCD(qAfter, space(zMm - half)), lambdaNm).wMm;
  }

  /** Output beam radius a distance dzMm beyond M2 (substrate lensing of the coupler neglected). */
  function outputRadiusAtMm(dzMm) {
    if (!stable || !qAtM2Out) return 0.35;
    return beamParamsFromQ(propagateABCD(qAtM2Out, space(Math.max(0, dzMm))), lambdaNm).wMm;
  }

  return {
    lengthMm,
    r1Mm,
    r2Mm,
    fThermalMm,
    lambdaNm,
    m,
    g1,
    g2,
    g1g2,
    stable,
    wM1Um: wM1Mm * 1000,
    wCrystalUm: wCrystalMm * 1000,
    wM2Um: wM2Mm * 1000,
    w0Um: w0Mm * 1000,
    zWaistMm,
    radiusAtMm,
    outputRadiusAtMm,
  };
}

/**
 * Nonlinear frequency conversion phase-matching & spatial walk-off (Chapter 3).
 * Models SHG/THG sinc²(Δk·L/2) conversion and Poynting-vector walk-off elongation.
 */
export function solveNonlinearStage({
  lambdaInNm = 532,
  harmonicOrder = 1.5, // e.g. 532 -> 354.67 nm (3rd harmonic from 1064) or 2.0 (SHG)
  crystalLengthMm = 15,
  walkoffMrad = 18.2,
  deltaKInvMm = 0.0,
  wInUm = 120,
  driveEta0 = 0.42,
}) {
  const arg = 0.5 * deltaKInvMm * crystalLengthMm;
  const sinc = Math.abs(arg) < 1e-9 ? 1 : Math.sin(arg) / arg;
  const phaseFactor = sinc * sinc;
  const efficiency = Math.tanh(Math.sqrt(driveEta0 * phaseFactor)) ** 2;
  const lambdaOutNm = lambdaInNm / harmonicOrder;
  const walkoffShiftUm = walkoffMrad * crystalLengthMm; // mrad * mm = µm
  const wOutXUm = wInUm / Math.sqrt(2);
  const wOutYUm = Math.hypot(wOutXUm, 0.5 * walkoffShiftUm);
  const ellipticity = wOutYUm / wOutXUm;
  return {
    lambdaInNm,
    lambdaOutNm,
    crystalLengthMm,
    walkoffMrad,
    deltaKInvMm,
    phaseFactor,
    efficiency,
    walkoffShiftUm,
    wOutXUm,
    wOutYUm,
    ellipticity,
  };
}

/**
 * Ultrafast chirped-pulse stretching / Treacy grating pair compression (Chapter 4).
 * Exact Gaussian temporal broadening: tau = tau0 * sqrt(1 + (4 ln 2 * GDD / tau0^2)^2).
 */
export function solveUltrafastCPA({
  tau0Fs = 120,
  netGddFs2 = 0,
  pulseEnergyUj = 3.2,
}) {
  const factor = (4 * LN2 * netGddFs2) / (tau0Fs * tau0Fs);
  const tauFs = tau0Fs * Math.sqrt(1 + factor * factor);
  // Peak power of a Gaussian pulse: P_peak = 0.9394 * E / tau
  const gaussianShapeFactor = 2 * Math.sqrt(LN2 / PI);
  const peakPowerMw = (gaussianShapeFactor * pulseEnergyUj * 1e-6) / (tauFs * 1e-15) / 1e6;
  return {
    tau0Fs,
    netGddFs2,
    tauFs,
    stretchRatio: tauFs / tau0Fs,
    pulseEnergyUj,
    peakPowerMw,
  };
}

/**
 * First-order Bessel function J1(x) approximation (Abramowitz & Stegun / series)
 * for exact Airy diffraction disk intensity I(x) = (2 J1(x) / x)^2 (Chapter 5).
 */
export function besselJ1(x) {
  const ax = Math.abs(x);
  if (ax < 1e-8) return 0.5 * x;
  if (ax < 8.0) {
    const y = x * x;
    const ans1 =
      x *
      (72362614232.0 +
        y *
          (-7895059235.0 +
            y *
              (242396853.1 +
                y * (-2972611.439 + y * (15704.4826 + y * -30.16036606)))));
    const ans2 =
      144725228442.0 +
      y *
        (2300535178.0 +
          y *
            (18583304.74 +
              y * (99447.43394 + y * (376.9991397 + y * 1.0))));
    return ans1 / ans2;
  }
  const z = 8.0 / ax;
  const y = z * z;
  const xx = ax - 2.356194491;
  const ans1 =
    1.0 +
    y *
      (0.183105e-2 +
        y * (-0.3516396496e-4 + y * (0.2457520174e-5 + y * -0.240337019e-6)));
  const ans2 =
    0.04687499995 +
    y *
      (-0.2002690873e-3 +
        y * (0.8449199096e-5 + y * (-0.88228987e-6 + y * 0.105787412e-6)));
  const res = Math.sqrt(0.636619772 / ax) * (Math.cos(xx) * ans1 - z * Math.sin(xx) * ans2);
  return x < 0 ? -res : res;
}

/** Normalized Airy intensity I(x) = [2 J1(x) / x]^2, with I(0) = 1 and first zero at x = 3.83170597. */
export function airyIntensity(x) {
  if (Math.abs(x) < 1e-6) return 1.0;
  const v = (2 * besselJ1(x)) / x;
  return v * v;
}
