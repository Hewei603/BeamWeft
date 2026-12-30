import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rayleighRangeMm,
  solveLensFocus,
  solveThermalCavity,
  solveNonlinearStage,
  solveUltrafastCPA,
  airyIntensity,
} from './one-beam-physics.js';

test('Gaussian thin-lens focusing matches closed-form Self (1983) waist and location formulas', () => {
  const w0 = 0.25; // mm
  const lambda = 532; // nm
  const f = 100; // mm
  const s = 180; // object distance zLens - zWaistIn
  const res = solveLensFocus({
    w0Mm: w0,
    zWaistInMm: 0,
    lambdaNm: lambda,
    zLensMm: s,
    focalMm: f,
  });

  // Self (1983) exact magnification: m = f / sqrt((s - f)^2 + zR^2)
  const zR = (Math.PI * w0 * w0) / (lambda * 1e-6);
  const m = f / Math.hypot(s - f, zR);
  const expectedW0Out = m * w0;
  const expectedSPrime = f + (f * f * (s - f)) / ((s - f) ** 2 + zR * zR);

  assert.ok(Math.abs(res.zRInMm - zR) < 1e-12);
  assert.ok(Math.abs(res.w0OutMm - expectedW0Out) < 1e-12);
  assert.ok(Math.abs(res.zWaistOutMm - (s + expectedSPrime)) < 1e-11);
  // Continuity across the thin lens plane
  const wLeft = res.radiusAtMm(s - 1e-7);
  const wRight = res.radiusAtMm(s + 1e-7);
  assert.ok(Math.abs(wLeft - wRight) < 1e-6);
  assert.ok(Math.abs(res.radiusAtMm(res.zWaistOutMm) - expectedW0Out) < 1e-12);
});

test('Plano-concave resonator without thermal lens matches analytical cavity waist', () => {
  const L = 150;
  const R2 = 300;
  const lambda = 1064;
  const res = solveThermalCavity({
    lengthMm: L,
    r1Mm: Infinity,
    r2Mm: R2,
    fThermalMm: Infinity,
    lambdaNm: lambda,
  });
  assert.equal(res.stable, true);
  // g1 = 1, g2 = 1 - L/R2 = 0.5 => g1*g2 = 0.5, m = 2*g1*g2 - 1 = 0
  assert.ok(Math.abs(res.g1g2 - 0.5) < 1e-12);
  assert.ok(Math.abs(res.m - 0.0) < 1e-12);
  const expectedW0 = Math.sqrt(((lambda * 1e-6) / Math.PI) * Math.sqrt(L * (R2 - L)));
  assert.ok(Math.abs(res.w0Um - expectedW0 * 1000) < 1e-9);
});

test('Nonlinear phase matching follows exact sinc^2(deltaK * L / 2) and Airy first zero is at 3.8317', () => {
  const matched = solveNonlinearStage({ deltaKInvMm: 0, crystalLengthMm: 15 });
  assert.equal(matched.phaseFactor, 1);
  const firstZero = solveNonlinearStage({ deltaKInvMm: (2 * Math.PI) / 15, crystalLengthMm: 15 });
  assert.ok(firstZero.phaseFactor < 1e-15);
  assert.equal(airyIntensity(0), 1);
  assert.ok(airyIntensity(3.8317059702) < 1e-10);
});

test('Ultrafast CPA Gaussian stretching and transform-limited compression are exact', () => {
  const compressed = solveUltrafastCPA({ tau0Fs: 120, netGddFs2: 0, pulseEnergyUj: 3.0 });
  assert.equal(compressed.tauFs, 120);
  const stretched = solveUltrafastCPA({ tau0Fs: 120, netGddFs2: 100000, pulseEnergyUj: 3.0 });
  const expected = 120 * Math.sqrt(1 + ((4 * Math.LN2 * 100000) / (120 * 120)) ** 2);
  assert.ok(Math.abs(stretched.tauFs - expected) < 1e-10);
  assert.ok(rayleighRangeMm(0.1, 1000) > 31 && rayleighRangeMm(0.1, 1000) < 32);
});

test('End-pumped thermal resonator stays stable across 9..21 W pump range with continuous output beam', () => {
  for (const pumpW of [9, 12, 15, 18, 21]) {
    const sol = solveThermalCavity({
      lengthMm: 180,
      r1Mm: Infinity,
      r2Mm: 500,
      fThermalMm: 3000 / pumpW,
      lambdaNm: 1064,
    });
    assert.equal(sol.stable, true);
    assert.ok(sol.g1g2 > 0 && sol.g1g2 < 1);
    assert.ok(Math.abs(sol.outputRadiusAtMm(0) * 1000 - sol.wM2Um) < 1e-9);
    assert.ok(sol.outputRadiusAtMm(400) > sol.outputRadiusAtMm(0));
  }
});
