/**
 * BeamWeft — "One Beam" Real-Time Optical WebGL Stage
 *
 * One unified Three.js renderer + postprocessing pipeline driven by deterministic
 * paraxial ABCD, thermal resonator, nonlinear conversion, ultrafast CPA, and
 * 2D Airy diffraction equations (./one-beam-physics.js).
 *
 * Aesthetic direction: Museum-grade precision optics (Zeiss/Leica dark-studio glass,
 * restrained bloom halation, real Tyndall dust illumination coupled to live w(z),
 * hairline millimeter floor grid, zero cheap neon clutter).
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  solveLensFocus,
  solveThermalCavity,
  solveNonlinearStage,
  solveUltrafastCPA,
} from './one-beam-physics.js';
import {
  HERO_LAYOUT,
  HERO_CAVITY,
  createResonatorHero,
  createBreadboard,
  createBackHaze,
} from './one-beam-hero-v3.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Physical coordinate mapping: world X in [-7.5, +7.5] <-> optical axis z in [0, 1000 mm] (1.0 m optical table)
const X_MIN = -7.5;
const X_MAX = 7.5;
const Z_SPAN_MM = 1000;
const xToMm = x => ((x - X_MIN) / (X_MAX - X_MIN)) * Z_SPAN_MM;
const mmToX = mm => X_MIN + (mm / Z_SPAN_MM) * (X_MAX - X_MIN);

// Real spectral palette (restrained, luminous, non-neon)
const COL_EMERALD = new THREE.Color(0x5ef08c);   // 532 nm coherent green
const COL_LIME = new THREE.Color(0xc7fc63);      // BeamWeft accent
const COL_VIOLET = new THREE.Color(0x9a78ff);    // 355 nm UV harmonic
const COL_RUBY = new THREE.Color(0xff7257);      // 800 nm Ti:Sapphire ultrafast
const COL_CYAN = new THREE.Color(0x58dfd2);      // 1064/diffraction diagnostic accent
const COL_IR = new THREE.Color(0x8a1414);        // 1064 nm intracavity (invisible; rendered as faint scatter)

// Two bars at 106 BPM: one passive Q-switch giant pulse per cycle in the v3 hero
const HERO_PULSE_PERIOD_S = (2 * 4 * 60) / 106;

/** High-contrast dark studio softbox environment map for optical glass reflections. */
function buildStudioEnvironment(renderer) {
  const w = 384;
  const h = 192;
  const data = new Float32Array(w * h * 4);
  const dir = new THREE.Vector3();
  const strips = [
    { look: [-0.35, 0.82, 0.45], color: [8.5, 9.0, 8.2], sx: 0.72, sy: 0.14 },
    { look: [0.68, 0.42, -0.60], color: [2.4, 5.8, 7.6], sx: 0.55, sy: 0.08 },
    { look: [0.80, 0.12, 0.58], color: [4.8, 5.2, 4.0], sx: 0.34, sy: 0.22 },
    { look: [-0.88, 0.20, -0.42], color: [1.8, 4.2, 3.6], sx: 0.50, sy: 0.12 },
    { look: [0.05, 0.96, -0.26], color: [2.2, 2.4, 2.5], sx: 0.65, sy: 0.30 },
  ].map(s => {
    const n = new THREE.Vector3(...s.look).normalize();
    const u = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), n).normalize();
    const v = new THREE.Vector3().crossVectors(n, u);
    return { ...s, n, u, v };
  });

  for (let y = 0; y < h; y++) {
    const lat = ((y + 0.5) / h - 0.5) * Math.PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    for (let x = 0; x < w; x++) {
      const lon = ((x + 0.5) / w - 0.5) * TAU;
      dir.set(cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon));
      const idx = (y * w + x) * 4;
      const base = 0.04 + 0.11 * Math.max(0, dir.y);
      let r = base * 0.88;
      let g = base * 1.0;
      let b = base * 1.04;
      for (const s of strips) {
        const d = dir.dot(s.n);
        if (d <= 0.42) continue;
        const hx = Math.abs(dir.dot(s.u) / (d * s.sx));
        const hy = Math.abs(dir.dot(s.v) / (d * s.sy));
        const edge = Math.max(hx, hy);
        const wgt = 1 - smoothstep(0.75, 1.12, edge);
        r += wgt * s.color[0];
        g += wgt * s.color[1];
        b += wgt * s.color[2];
      }
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 1;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(tex);
  tex.dispose();
  pmrem.dispose();
  return env;
}

/** Procedural precision biconvex optical lens (exact spherical sag + hairline anodized ring). */
function createPrecisionLens() {
  const group = new THREE.Group();
  const radius = 0.72;
  const roc = 3.2;
  const edgeHalf = 0.048;
  const sag = r => roc - Math.sqrt(Math.max(roc * roc - r * r, 0.001));
  const maxSag = sag(radius);

  const pts = [];
  const steps = 20;
  // Front convex surface (from axis r=0 to rim r=radius)
  for (let i = 0; i <= steps; i++) {
    const r = (i / steps) * radius;
    const z = edgeHalf + (maxSag - sag(r));
    pts.push(new THREE.Vector2(r, z));
  }
  // Micro-chamfered frosted rim edge
  pts.push(new THREE.Vector2(radius, edgeHalf * 0.85));
  pts.push(new THREE.Vector2(radius, -edgeHalf * 0.85));
  // Rear convex surface (back to axis r=0)
  for (let i = steps; i >= 0; i--) {
    const r = (i / steps) * radius;
    const z = -(edgeHalf + (maxSag - sag(r)));
    pts.push(new THREE.Vector2(r, z));
  }

  const glassGeo = new THREE.LatheGeometry(pts, 64);
  glassGeo.rotateZ(Math.PI / 2); // Align symmetry axis along world X
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xd9fff2,
    metalness: 0.02,
    roughness: 0.045,
    ior: 1.52,
    transmission: 0.93,
    thickness: 0.42,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    iridescence: 0.78,
    iridescenceIOR: 1.36,
    iridescenceThicknessMinimum: 200, iridescenceThicknessMaximum: 420,
    attenuationColor: new THREE.Color(0x88f5cf),
    attenuationDistance: 2.8,
  });
  const glass = new THREE.Mesh(glassGeo, glassMat);
  group.add(glass);

  // Ultra-slim precision anodized titanium bezel ring (looks like metrology optics, not chunky hardware)
  const bezelGeo = new THREE.TorusGeometry(radius + 0.024, 0.024, 20, 72);
  bezelGeo.rotateY(Math.PI / 2);
  const bezelMat = new THREE.MeshStandardMaterial({
    color: 0x1a2320,
    metalness: 0.86,
    roughness: 0.24,
  });
  const bezel = new THREE.Mesh(bezelGeo, bezelMat);
  group.add(bezel);

  // Subtle luminous AR-coating rim ring
  const arRingGeo = new THREE.TorusGeometry(radius + 0.002, 0.006, 12, 72);
  arRingGeo.rotateY(Math.PI / 2);
  const arRingMat = new THREE.MeshBasicMaterial({
    color: 0x9ef7c8,
    transparent: true,
    opacity: 0.36,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(arRingGeo, arRingMat));

  // Fine reticle tick marks around the bezel (4 cardinal hairline ticks)
  const tickMat = new THREE.LineBasicMaterial({
    color: 0xc7fc63,
    transparent: true,
    opacity: 0.35,
  });
  const tickPos = [];
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const r0 = radius + 0.055;
    const r1 = radius + 0.14;
    tickPos.push(0, Math.cos(a) * r0, Math.sin(a) * r0, 0, Math.cos(a) * r1, Math.sin(a) * r1);
  }
  const tickGeo = new THREE.BufferGeometry();
  tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(tickPos, 3));
  group.add(new THREE.LineSegments(tickGeo, tickMat));

  return group;
}

/** Procedural curved dielectric cavity mirror (HR/OC with iridescent coating). */
function createCurvedMirror({ facing = 1, tint = 0x8ef5db, accent = 0x9ee9ff } = {}) {
  const group = new THREE.Group();
  const radius = 0.68;
  const thick = 0.14;
  const roc = 4.2;
  const sag = r => roc - Math.sqrt(Math.max(roc * roc - r * r, 0.001));

  const pts = [];
  const steps = 16;
  // Front concave mirror face
  for (let i = 0; i <= steps; i++) {
    const r = (i / steps) * radius;
    pts.push(new THREE.Vector2(r, sag(r) * 0.75));
  }
  pts.push(new THREE.Vector2(radius, -thick));
  pts.push(new THREE.Vector2(0, -thick));

  const geo = new THREE.LatheGeometry(pts, 56);
  geo.rotateZ(facing > 0 ? -Math.PI / 2 : Math.PI / 2);
  const mat = new THREE.MeshPhysicalMaterial({
    color: tint,
    metalness: 0.18,
    roughness: 0.05,
    ior: 1.54,
    transmission: 0.72,
    thickness: 0.3,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    iridescence: 0.96,
    iridescenceIOR: 1.42,
    iridescenceThicknessMinimum: 240, iridescenceThicknessMaximum: 480,
    attenuationColor: new THREE.Color(accent),
    attenuationDistance: 1.6,
  });
  group.add(new THREE.Mesh(geo, mat));

  const collarGeo = new THREE.CylinderGeometry(radius + 0.03, radius + 0.03, thick + 0.02, 64, 1, true);
  collarGeo.rotateZ(Math.PI / 2);
  collarGeo.translate(facing > 0 ? -thick * 0.45 : thick * 0.45, 0, 0);
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0x161f1c,
    metalness: 0.88,
    roughness: 0.28,
    side: THREE.DoubleSide,
  });
  group.add(new THREE.Mesh(collarGeo, collarMat));

  const rimGeo = new THREE.TorusGeometry(radius + 0.015, 0.009, 12, 64);
  rimGeo.rotateY(Math.PI / 2);
  const rimMat = new THREE.MeshBasicMaterial({
    color: accent,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(rimGeo, rimMat));
  return group;
}

/** Procedural chamfered optical crystal prism (Gain / Nonlinear LBO/KGW crystal). */
function createOpticalCrystal({ length = 1.45, size = 0.42, tint = 0xb9ffd9, glow = 0x8c70ff } = {}) {
  const group = new THREE.Group();
  const s = size * 0.5;
  const ch = size * 0.14;
  const shape = new THREE.Shape();
  shape.moveTo(-s + ch, -s);
  shape.lineTo(s - ch, -s);
  shape.lineTo(s, -s + ch);
  shape.lineTo(s, s - ch);
  shape.lineTo(s - ch, s);
  shape.lineTo(-s + ch, s);
  shape.lineTo(-s, s - ch);
  shape.lineTo(-s, -s + ch);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: true,
    bevelThickness: 0.035,
    bevelSize: 0.025,
    bevelSegments: 3,
  });
  geo.center();
  geo.rotateY(Math.PI / 2); // Align optical length along X

  const mat = new THREE.MeshPhysicalMaterial({
    color: tint,
    metalness: 0.08,
    roughness: 0.035,
    ior: 1.62,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    iridescence: 0.92,
    iridescenceIOR: 1.4,
    iridescenceThicknessMinimum: 190, iridescenceThicknessMaximum: 460,
    emissive: new THREE.Color(glow),
    emissiveIntensity: 0.08,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 8;
  group.add(mesh);

  // Subtle inner optical-slab refraction tint (visible through the facets without blocking the beam)
  const innerMat = new THREE.MeshBasicMaterial({
    color: glow,
    transparent: true,
    opacity: 0.09,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.BackSide,
  });
  const innerMesh = new THREE.Mesh(geo, innerMat);
  innerMesh.scale.setScalar(0.96);
  innerMesh.renderOrder = 7;
  group.add(innerMesh);

  // Crisp luminous chamfer wireframe edges (architectural metrology feel)
  const edges = new THREE.EdgesGeometry(geo, 22);
  const edgeMat = new THREE.LineBasicMaterial({
    color: glow,
    transparent: true,
    opacity: 0.52,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const edgeLines = new THREE.LineSegments(edges, edgeMat);
  edgeLines.renderOrder = 9;
  group.add(edgeLines);

  return { group, mesh, mat, innerMat, edgeMat };
}

/** Procedural ruled diffraction grating pair (Chapter 4 — Ultrafast CPA). */
function createGratingPair() {
  const group = new THREE.Group();
  const gratingMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uOpacity: { value: 1 } },
    transparent: true,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime, uOpacity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        vec3 N = normalize(vNormal);
        float ndv = clamp(abs(dot(N, V)), 0.0, 1.0);
        float grooves = 0.5 + 0.5 * sin(vUv.x * 260.0);
        float phase = vUv.x * 4.5 + ndv * 3.8 + uTime * 0.25;
        vec3 irid = 0.5 + 0.5 * cos(phase + vec3(0.0, 1.9, 3.8));
        vec3 gold = vec3(0.76, 0.62, 0.34);
        vec3 col = mix(gold * (0.35 + 0.45 * ndv), irid, 0.45 * (1.0 - ndv) + 0.22 * grooves);
        float rim = smoothstep(0.45, 0.50, max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)));
        col += vec3(0.95, 0.72, 0.55) * rim * 0.45;
        gl_FragColor = vec4(col, uOpacity * 0.92);
      }
    `,
  });

  const makePlate = (x, y, z, rotY) => {
    const holder = new THREE.Group();
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.72, 0.065), gratingMat);
    holder.add(plate);
    const frame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.94, 0.74, 0.075)),
      new THREE.LineBasicMaterial({ color: 0xffa07a, transparent: true, opacity: 0.4 })
    );
    holder.add(frame);
    holder.position.set(x, y, z);
    holder.rotation.y = rotY;
    return holder;
  };

  const g1 = makePlate(-0.15, 0.34, -0.56, 0.44);
  const g2 = makePlate(1.55, -0.32, 0.56, 0.44);
  group.add(g1, g2);
  return { group, mat: gratingMat };
}

/** Procedural circular aperture iris + 2D Airy Diffraction Detector Plane (Chapter 5). */
function createApertureAndDetector() {
  const group = new THREE.Group();

  // Machined circular aperture iris at x = 0.55
  const irisGroup = new THREE.Group();
  const irisGeo = new THREE.RingGeometry(0.24, 0.76, 64);
  irisGeo.rotateY(Math.PI / 2);
  const irisMat = new THREE.MeshStandardMaterial({
    color: 0x121916,
    metalness: 0.88,
    roughness: 0.32,
    side: THREE.DoubleSide,
  });
  irisGroup.add(new THREE.Mesh(irisGeo, irisMat));
  const apertureRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.245, 0.008, 12, 64).rotateY(Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x7ef7c8,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  irisGroup.add(apertureRim);
  irisGroup.position.set(0.15, 0, 0);
  group.add(irisGroup);

  // Translucent detector plane at x = 2.25 rendering exact 2D Airy disk [2 J1(x)/x]^2 in GLSL!
  const detectorMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uTint: { value: new THREE.Color(0x78ffd0) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime, uOpacity;
      uniform vec3 uTint;
      varying vec2 vUv;

      // Exact polynomial/asymptotic J1(x) in GLSL for authentic Airy diffraction rings
      float besselJ1(float x) {
        float ax = abs(x);
        if (ax < 1e-5) return 0.5 * x;
        if (ax < 8.0) {
          float y = x * x;
          float a1 = x * (72362614232.0 + y * (-7895059235.0 + y * (242396853.1 + y * (-2972611.439 + y * (15704.4826 + y * -30.16036606)))));
          float a2 = 144725228442.0 + y * (2300535178.0 + y * (18583304.74 + y * (99447.43394 + y * (376.9991397 + y))));
          return a1 / a2;
        }
        float z = 8.0 / ax;
        float y = z * z;
        float xx = ax - 2.356194491;
        float a1 = 1.0 + y * (0.00183105 + y * (-0.00003516396 + y * (0.00000245752 - y * 0.000000240337)));
        float a2 = 0.04687499995 + y * (-0.000200269087 + y * (0.000008449199 + y * (-0.0000008822898 + y * 0.000000105787)));
        return sqrt(0.636619772 / ax) * (cos(xx) * a1 - z * sin(xx) * a2) * sign(x);
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float kr = r * 14.8;
        float j = kr < 1e-4 ? 1.0 : 2.0 * besselJ1(kr) / kr;
        float airy = j * j;
        // Log-compressed intensity to make outer Airy rings crisply legible like a real camera sensor
        float vis = pow(airy, 0.42);
        float breathe = 0.92 + 0.08 * sin(uTime * 1.4 - r * 3.0);

        // Subtle dark optical detector substrate + hairline reticle crosshair + circular scale
        float border = smoothstep(0.96, 1.0, max(abs(p.x), abs(p.y)));
        float crossH = smoothstep(0.009, 0.0, abs(p.y)) * step(0.14, abs(p.x)) * step(abs(p.x), 0.88);
        float crossV = smoothstep(0.009, 0.0, abs(p.x)) * step(0.14, abs(p.y)) * step(abs(p.y), 0.88);
        float scaleRing = smoothstep(0.012, 0.0, abs(r - 0.52)) * 0.22;
        float reticle = (crossH + crossV) * 0.16 + scaleRing + border * 0.42;

        vec3 coreCol = mix(uTint, vec3(0.96, 1.0, 0.92), smoothstep(0.45, 0.98, vis));
        vec3 bg = vec3(0.03, 0.055, 0.048);
        vec3 col = bg + coreCol * vis * 1.35 * breathe + vec3(0.65, 0.95, 0.78) * reticle;
        float alpha = (0.62 + vis * 0.38 + border * 0.35) * uOpacity;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.96));
      }
    `,
  });

  const detPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.78, 1.78), detectorMat);
  detPlane.rotation.y = -1.04; // Angled gracefully toward viewer so concentric Airy rings read clearly in 3D
  detPlane.position.set(1.92, 0, 0);
  group.add(detPlane);

  return { group, irisGroup, detectorMat };
}

/** Architectural millimeter floor grid + soft reflected beam glow directly on the obsidian floor. */
function createArchitecturalFloor() {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uWaistX: { value: 0.4 },
      uTint: { value: COL_EMERALD.clone() },
      uTint2: { value: COL_EMERALD.clone() },
      uSplitX: { value: 99.0 },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uWaistX, uSplitX;
      uniform vec3 uTint, uTint2;
      varying vec3 vWorld;
      void main() {
        vec2 p = vWorld.xz;
        float dist = length(p * vec2(0.55, 0.85));
        float fade = exp(-dist * dist * 0.022);

        // Fine 0.5-unit & major 2.0-unit architectural lines (subtle, anti-aliased)
        vec2 gMinor = abs(fract(p * 2.0 - 0.5) - 0.5) / max(fwidth(p * 2.0), vec2(1e-4));
        float minorLine = 1.0 - min(min(gMinor.x, gMinor.y), 1.0);
        vec2 gMajor = abs(fract(p * 0.5 - 0.5) - 0.5) / max(fwidth(p * 0.5), vec2(1e-4));
        float majorLine = 1.0 - min(min(gMajor.x, gMajor.y), 1.0);

        // Optical axis hairline projection directly beneath the beam (z = 0)
        float axisLine = exp(-abs(p.y) * 18.0) * 0.22;

        // Soft diffused reflection of the laser beam & focal waist on the matte obsidian floor
        float mixT = smoothstep(uSplitX - 0.45, uSplitX + 0.45, p.x);
        vec3 beamCol = mix(uTint, uTint2, mixT);
        float axisGlow = exp(-p.y * p.y * 0.95) * exp(-p.x * p.x * 0.045) * 0.11;
        float waistPool = exp(-((p.x - uWaistX) * (p.x - uWaistX) * 0.42 + p.y * p.y * 0.85)) * 0.16;

        vec3 gridCol = vec3(0.45, 0.62, 0.54) * (minorLine * 0.032 + majorLine * 0.075);
        vec3 col = gridCol + beamCol * (axisLine + axisGlow + waistPool);
        float alpha = clamp((minorLine * 0.04 + majorLine * 0.09 + axisLine + axisGlow + waistPool) * fade, 0.0, 0.55);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(42, 26), mat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.55;
  return { mesh: floor, mat };
}

/**
 * Volumetric Gaussian beam. Only physical profile changes require a new w(z) texture.
 * Uses a constant-width rectangular billboard ribbon + per-fragment DataTexture lookup
 * of w(x) and I(x), eliminating all triangle-diagonal trapezoid UV aliasing so 1/e²
 * caustic envelopes render with razor-smooth optical precision.
 */
function createVolumetricBeam(segments = 160) {
  const RIBBON_HALF = 1.65;
  const geo = new THREE.BufferGeometry();
  const vertCount = (segments + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const x = lerp(X_MIN, X_MAX, t);
    const v0 = i * 2;
    const v1 = v0 + 1;
    positions[v0 * 3] = x;
    positions[v1 * 3] = x;
    uvs[v0 * 2] = t;
    uvs[v0 * 2 + 1] = -1;
    uvs[v1 * 2] = t;
    uvs[v1 * 2 + 1] = 1;
    if (i < segments) {
      indices.push(v0, v1, v0 + 2, v1, v1 + 2, v0 + 2);
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  // Dynamic 1D RGBA8 DataTexture encoding [rWorld(x), intensity(x), 0, 1] for BOTH beam & Tyndall dust!
  const profileTexWidth = 256;
  const profileData = new Uint8Array(profileTexWidth * 4);
  const profileTex = new THREE.DataTexture(profileData, profileTexWidth, 1, THREE.RGBAFormat);
  profileTex.magFilter = THREE.LinearFilter;
  profileTex.minFilter = THREE.LinearFilter;
  profileTex.needsUpdate = true;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uProfile: { value: profileTex },
      uTint1: { value: COL_EMERALD.clone() },
      uTint2: { value: COL_EMERALD.clone() },
      uSplitX: { value: 99.0 },
      uEnvelopeWire: { value: 0.14 },
      uResonance: { value: 0.0 },
      uCavitySpan: { value: new THREE.Vector2(-0.95, 2.55) },
      uPulseTrain: { value: 0.0 },
      uEndX: { value: 7.5 },
      uStartX: { value: -7.5 },
      uStartSoft: { value: 1.1 },
      uSplitRange: { value: new THREE.Vector2(-0.55, 0.55) },
      uCoreGain: { value: 1.08 },
      uGaussGain: { value: 0.42 },
      uHaloGain: { value: 0.10 },
      uGain1: { value: 1.0 },
      uWhite1: { value: 1.0 },
      uWhite2: { value: 1.0 },
      uGain2: { value: 1.0 },
      uEndSoft: { value: 0.16 },
      uPulses: { value: [new THREE.Vector2(-99, 0), new THREE.Vector2(-99, 0), new THREE.Vector2(-99, 0), new THREE.Vector2(-99, 0)] },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      varying vec2 vUv;
      varying float vX;
      void main() {
        vUv = uv;
        vX = position.x;
        vec3 toCam = normalize(cameraPosition - position);
        vec3 perp = normalize(cross(vec3(1.0, 0.0, 0.0), toCam));
        // Constant half-width rectangular ribbon -> zero projective trapezoid diagonal shear!
        vec3 displaced = position + perp * (uv.y * ${RIBBON_HALF.toFixed(2)});
        gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime, uSplitX, uEnvelopeWire, uResonance, uPulseTrain, uEndX;
      uniform float uStartX, uStartSoft, uCoreGain, uGaussGain, uHaloGain, uGain1, uWhite1, uWhite2, uGain2, uEndSoft;
      uniform sampler2D uProfile;
      uniform vec3 uTint1, uTint2;
      uniform vec2 uCavitySpan, uSplitRange;
      uniform vec2 uPulses[4];
      varying vec2 vUv;
      varying float vX;

      void main() {
        float endFade = (1.0 - smoothstep(uEndX - uEndSoft, uEndX + 0.02, vX)) * smoothstep(uStartX, uStartX + uStartSoft, vX);
        if (endFade <= 0.001) discard;

        // Per-fragment smooth analytical lookup of exact w(x) and I(x)
        float u = clamp(vUv.x, 0.0, 1.0);
        vec4 prof = texture2D(uProfile, vec2(u, 0.5));
        float wWorld = max(0.036, prof.r * 0.8);
        float localI = clamp(prof.g * 3.2, 0.40, 3.2);

        // Exact radial world distance yDist normalized by local 1/e^2 waist radius w(z)
        float yDist = abs(vUv.y) * ${RIBBON_HALF.toFixed(2)};
        float r = yDist / wWorld;
        if (r > 4.4) discard;

        // Real Gaussian transverse intensity profile I(r) = exp(-2 * (r/w)^2)
        float core = exp(-pow(r / 0.22, 2.0));
        float gauss = exp(-2.0 * r * r);
        float halo = exp(-0.42 * r * r);

        // Razor-smooth anti-aliased 1/e^2 caustic envelope filament right at r = 1.0 (zero zigzag!)
        float fw = max(fwidth(r), 0.015);
        float causticEdge = (1.0 - smoothstep(0.0, max(0.055, fw * 1.6), abs(r - 1.0))) * uEnvelopeWire;

        // Ambient coherent phase flow + standing-wave interference inside resonator cavity
        float inCav = smoothstep(uCavitySpan.x, uCavitySpan.x + 0.12, vX) *
                      (1.0 - smoothstep(uCavitySpan.y - 0.12, uCavitySpan.y, vX));
        float standingWave = 1.0 + uResonance * inCav * (0.40 * cos(vX * 19.0) * cos(uTime * 3.2) + 0.45);
        float flow = 0.92 + 0.08 * sin(vX * 3.2 - uTime * 2.2);

        // Clicked Q-switched optical pulses
        float clickPulse = 0.0;
        for (int i = 0; i < 4; i++) {
          float px = uPulses[i].x;
          float pa = uPulses[i].y;
          if (pa > 0.001) {
            float d = (vX - px) / 0.48;
            clickPulse += pa * exp(-d * d);
          }
        }

        // Chapter 4 ultrafast CPA pulse train modulation
        float trainWave = pow(max(0.0, cos((vX * 0.72 - uTime * 2.9) * 3.14159)), 14.0);
        float cwDim = mix(1.0, 0.26 + 2.45 * trainWave, uPulseTrain);

        float specMix = smoothstep(uSplitX + uSplitRange.x, uSplitX + uSplitRange.y, vX);
        vec3 tint = mix(uTint1, uTint2, specMix);
        float regionGain = mix(uGain1, uGain2, specMix);

        float energy = ((core * uCoreGain * sqrt(localI) + gauss * uGaussGain * localI + halo * uHaloGain) * flow * standingWave * cwDim) * regionGain
                     + causticEdge * (0.58 + 0.28 * inCav)
                     + clickPulse * (core * 1.55 + gauss * 1.05 + halo * 0.34) * mix(0.7, 1.0, specMix);

        float whiten = clamp((core * 0.70 + clickPulse * 0.42) * mix(uWhite1, uWhite2, specMix), 0.0, 0.94);
        vec3 hotCore = mix(tint, vec3(0.97, 1.0, 0.94), whiten);
        gl_FragColor = vec4(hotCore * energy * endFade, clamp(energy * endFade, 0.0, 1.0));
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;

  /** Update 1D analytical lookup texture from any physical radiusAtMm(zMm) solver. */
  function syncFromSolver(radiusAtMm, wRefMm = 0.28, visualScale = 1.15) {
    let changed = false;
    for (let k = 0; k < profileTexWidth; k++) {
      const t = k / (profileTexWidth - 1);
      const x = lerp(X_MIN, X_MAX, t);
      const wMm = Math.max(0.015, radiusAtMm(xToMm(x)));
      const rWorld = clamp(0.026 + Math.pow(wMm / wRefMm, 0.80) * 0.175 * visualScale, 0.044, 0.56);
      const inten = clamp((wRefMm / wMm) ** 1.25, 0.42, 3.1);
      const r = Math.round(clamp(rWorld / 0.8, 0, 1) * 255);
      const i = Math.round(clamp(inten / 3.2, 0, 1) * 255);
      const offset = k * 4;
      if (profileData[offset] === r && profileData[offset + 1] === i) continue;
      profileData[offset] = r;
      profileData[offset + 1] = i;
      profileData[offset + 3] = 255;
      changed = true;
    }
    if (changed) profileTex.needsUpdate = true;
  }

  return { mesh, mat, profileTex, syncFromSolver };
}

/** Suspended airborne optical-lab dust motes illuminated strictly by the real-time w(z) Gaussian beam! */
function createTyndallDust(profileTex, count = 1350) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 3);

  // Deterministic pseudo-random so dust field is reproducible & balanced
  let s = 4219;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let i = 0; i < count; i++) {
    const x = lerp(X_MIN + 0.3, X_MAX - 0.3, rand());
    // Bias radial distribution gently near the optical axis so Tyndall scattering is rich & natural
    const r = Math.pow(rand(), 1.65) * 1.45;
    const ang = rand() * TAU;
    pos[i * 3] = x;
    pos[i * 3 + 1] = Math.sin(ang) * r;
    pos[i * 3 + 2] = Math.cos(ang) * r;
    seed[i * 3] = rand() * TAU;
    seed[i * 3 + 1] = 0.5 + rand() * 1.3;
    seed[i * 3 + 2] = 0.6 + rand() * 1.4;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uProfile: { value: profileTex },
      uTint1: { value: COL_EMERALD.clone() },
      uTint2: { value: COL_EMERALD.clone() },
      uSplitX: { value: 99.0 },
      uEndX: { value: 7.5 },
      uStartX: { value: -7.5 },
      uEndSoft: { value: 0.2 },
      uSplitRange: { value: new THREE.Vector2(-0.55, 0.55) },
      uFlash: { value: 0 },
      uPulses: { value: [new THREE.Vector2(-99, 0), new THREE.Vector2(-99, 0), new THREE.Vector2(-99, 0), new THREE.Vector2(-99, 0)] },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec3 aSeed;
      uniform float uTime, uPixelRatio, uSplitX, uEndX, uStartX, uEndSoft, uFlash;
      uniform vec2 uSplitRange;
      uniform sampler2D uProfile;
      uniform vec3 uTint1, uTint2;
      uniform vec2 uPulses[4];
      varying float vAlpha;
      varying vec3 vColor;

      void main() {
        vec3 p = position;
        float t = uTime * 0.24 * aSeed.y + aSeed.x;
        p.x += sin(t * 0.7) * 0.14;
        p.y += cos(t * 0.9 + aSeed.x) * 0.11;
        p.z += sin(t * 0.6 - aSeed.x) * 0.11;

        float u = clamp((p.x - (${X_MIN.toFixed(1)})) / ${(X_MAX - X_MIN).toFixed(1)}, 0.0, 1.0);
        vec4 prof = texture2D(uProfile, vec2(u, 0.5));
        float w = max(0.045, prof.r * 0.8);
        float inten = prof.g * 3.2;

        float radial = length(p.yz);
        float inBeam = exp(-2.2 * pow(radial / (w * 1.55), 2.0));
        float endFade = (1.0 - smoothstep(uEndX - uEndSoft, uEndX + 0.05, p.x)) * smoothstep(uStartX - 0.05, uStartX + 0.15, p.x);

        float pulseBoost = 0.0;
        for (int i = 0; i < 4; i++) {
          float d = (p.x - uPulses[i].x) / 0.55;
          pulseBoost += uPulses[i].y * exp(-d * d);
        }

        float twinkle = 0.72 + 0.28 * sin(uTime * 1.8 * aSeed.z + aSeed.x * 3.0);
        float lit = inBeam * (0.38 + 0.45 * inten + pulseBoost * 1.45) * endFade * (1.0 + uFlash * 2.6);
        vAlpha = clamp(0.012 + lit * twinkle, 0.0, 0.95);

        float specMix = smoothstep(uSplitX + uSplitRange.x, uSplitX + uSplitRange.y, p.x);
        vec3 baseTint = mix(uTint1, uTint2, specMix);
        vColor = mix(baseTint, vec3(0.96, 1.0, 0.94), clamp(lit * 0.6, 0.0, 0.85));

        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float size = (1.6 + 2.6 * aSeed.z * (0.35 + lit)) * uPixelRatio;
        gl_PointSize = clamp(size * (6.2 / max(1.0, -mv.z)), 1.0, 14.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = dot(c, c);
        if (d > 0.25) discard;
        float soft = exp(-d * 18.0);
        gl_FragColor = vec4(vColor, vAlpha * soft);
      }
    `,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 7;
  return { points, mat };
}

/** Floating focal-waist caliper ring that tracks the live analytical focal position z_waist! */
function createWaistMarker() {
  const group = new THREE.Group();
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.28, 0.0045, 12, 64).rotateY(Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0xc7fc63,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  group.add(ring);

  // Subtle vertical optical hairline tick downward toward floor
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, -0.32, 0, 0, -1.52, 0], 3));
  const line = new THREE.Line(
    lineGeo,
    new THREE.LineBasicMaterial({ color: 0xc7fc63, transparent: true, opacity: 0.24 })
  );
  group.add(line);
  return { group, ring, line };
}

/** Subtle cinema optical-film shader pass (micro-vignette + 1.2% analog sensor grain + micro CA). */
const OpticalFilmShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float r2 = dot(centered, centered);
      // Ultra-subtle optical chromatic edge dispersion (< 0.0012 at far corners)
      vec2 ca = centered * r2 * 0.0022;
      float cr = texture2D(tDiffuse, vUv + ca).r;
      float cg = texture2D(tDiffuse, vUv).g;
      float cb = texture2D(tDiffuse, vUv - ca).b;
      vec3 col = vec3(cr, cg, cb);

      // Gentle optical vignette framing right-of-center optical stage
      float vig = 1.0 - smoothstep(0.32, 1.02, r2) * 0.28;
      col *= vig;

      // Fine sRGB cinema sensor grain (1.0% amplitude, applied cleanly after OutputPass)
      float grain = (hash12(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * 0.011;
      col += grain;

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

/** Camera keyframe presets across Chapters 0..5 (left 38% kept serene for editorial copy). */
const CHAPTER_CAMERAS = [
  // 0: Hero — wide darkroom framing with lens (~52%) & focal waist (~81%) breathing cleanly right of hero copy
  { pos: new THREE.Vector3(-0.85, 0.72, 6.85), look: new THREE.Vector3(-0.05, -0.04, 0) },
  // 1: Paraxial ABCD — oblique close-up on floating biconvex lens & glowing 1/e^2 waist caustic
  { pos: new THREE.Vector3(0.35, 0.88, 5.25), look: new THREE.Vector3(0.18, -0.04, 0) },
  // 2: Resonator & Thermal Lensing — framing both curved dielectric mirrors & gain crystal with standing wave
  { pos: new THREE.Vector3(-0.45, 1.06, 6.75), look: new THREE.Vector3(0.05, -0.04, 0) },
  // 3: Nonlinear Conversion — angled macro into crystal facet as 532nm emerald converts to 355nm UV violet
  { pos: new THREE.Vector3(1.55, 0.82, 4.95), look: new THREE.Vector3(0.15, -0.02, 0) },
  // 4: Ultrafast CPA — sweeping along ruled gold diffraction gratings & flying 800nm pulse packets
  { pos: new THREE.Vector3(-0.85, 1.16, 5.65), look: new THREE.Vector3(0.05, 0.0, 0) },
  // 5: 2D Airy Diffraction — framing circular aperture & full translucent Airy detector with breathing room
  { pos: new THREE.Vector3(-0.35, 0.48, 5.45), look: new THREE.Vector3(0.45, 0.0, 0) },
];

// v3 hero: low camera skimming the breadboard, the cavity receding left into darkness,
// the 532 nm output receding away from the pump.
const CHAPTER_CAMERAS_V3 = [
  { pos: new THREE.Vector3(-9.0, 1.05, -3.6), look: new THREE.Vector3(2.0, -0.45, 0.3) },
  ...CHAPTER_CAMERAS.slice(1),
];

export async function mountOneBeamStage(host, { shouldRun, isCompact, onHudUpdate, onReady, heroScene = 'v2', getMusicTime }) {
  const v3 = heroScene === 'v3';
  const CAMS = v3 ? CHAPTER_CAMERAS_V3 : CHAPTER_CAMERAS;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: false,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.transmissionResolutionScale = isCompact() ? 0.45 : 0.65;

  const scene = new THREE.Scene();
  const bgHex = v3 ? 0x030405 : 0x050807;
  scene.background = new THREE.Color(bgHex);
  scene.fog = new THREE.FogExp2(bgHex, v3 ? 0.05 : 0.046);

  let env = buildStudioEnvironment(renderer);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.92;

  // Sculpted studio lighting (minimal, crisp specular highlights)
  const hemi = new THREE.HemisphereLight(0xd9f2e6, 0x0a130f, 0.72);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff8e6, 2.5);
  key.position.set(-2.5, 5.5, 4.2);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x8be4ff, 2.1);
  rim.position.set(3.2, 2.4, -4.5);
  scene.add(rim);

  const axisGlowLight = new THREE.PointLight(0x6dff9e, 1.4, 4.8, 2.0);
  axisGlowLight.position.set(0.5, 0.12, 0.35);
  scene.add(axisGlowLight);

  // Scene Actors
  const floor = v3 ? createBreadboard() : createArchitecturalFloor();
  scene.add(floor.mesh);

  let hero = null;
  let haze = null;
  let heroSpot = null;
  if (v3) {
    hero = createResonatorHero();
    scene.add(hero.group);
    haze = createBackHaze();
    scene.add(haze.mesh);
    heroSpot = new THREE.SpotLight(0xd6e8f2, 0, 16, 0.44, 0.85, 2);
    heroSpot.position.set(-2.1, 5.6, 1.6);
    heroSpot.target.position.set(-2.1, -1.2, 0);
    scene.add(heroSpot, heroSpot.target);
  }

  const lens = createPrecisionLens();
  scene.add(lens);

  const mirror1 = createCurvedMirror({ facing: 1, tint: 0x9ef7df, accent: 0x8effbf });
  const mirror2 = createCurvedMirror({ facing: -1, tint: 0xaadfff, accent: 0x8ad6ff });
  mirror1.position.set(-0.95, 0, 0);
  mirror2.position.set(2.55, 0, 0);
  scene.add(mirror1, mirror2);

  const crystal = createOpticalCrystal({ length: 1.45, size: 0.44, tint: 0xc2ffdf, glow: 0x9d7eff });
  crystal.group.position.set(0.80, 0, 0);
  scene.add(crystal.group);

  const gratings = createGratingPair();
  scene.add(gratings.group);

  const diffraction = createApertureAndDetector();
  scene.add(diffraction.group);

  const beam = createVolumetricBeam(144);
  scene.add(beam.mesh);

  const dust = createTyndallDust(beam.profileTex, 1350);
  scene.add(dust.points);

  const waistMarker = createWaistMarker();
  if (v3) waistMarker.line.visible = false;
  scene.add(waistMarker.group);

  const camera = new THREE.PerspectiveCamera(31, 1, 0.08, 80);

  // Post-processing composer (bloom + subtle optical film grain/CA)
  const supportsHDR = renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float');
  let fxaaPass = null;
  let composer = null;
  let bloomPass = null;
  let filmPass = null;

  function disposeComposer() {
    if (!composer) return;
    // EffectComposer.dispose() frees the ping-pong targets, not the custom passes.
    for (const pass of composer.passes) pass.dispose();
    bloomPass.materialHighPassFilter.dispose();
    composer.dispose();
    composer = bloomPass = filmPass = fxaaPass = null;
  }

  function setupComposer(width, height) {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = v3
      ? new UnrealBloomPass(new THREE.Vector2(width, height), 0.62, 0.42, 0.6)
      : new UnrealBloomPass(new THREE.Vector2(width, height), 0.42, 0.64, 0.58);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
    // The canvas MSAA flag does not affect offscreen render targets. Smooth
    // high-contrast edges in sRGB, before the grain pass and outside the DOM.
    if (v3) {
      fxaaPass = new ShaderPass(FXAAShader);
      fxaaPass.enabled = qualityLevel === 0;
      composer.addPass(fxaaPass);
    }
    filmPass = new ShaderPass(OpticalFilmShader);
    composer.addPass(filmPass);
  }

  // Interactive & scroll state
  let released = false;
  let visible = true;
  let frame = 0;
  let lastNow = 0;
  let clock = 0;
  let contextLost = false;
  let lastWidth = 0, lastHeight = 0, lastDpr = 0, lastCompact;
  const heroCopy = v3 && host.closest('[data-beam-universe]')?.querySelector('.beam-hero-copy');
  let heroZoom = 1, heroOffsetX = 0, heroOffsetY = 0;
  let qualityLevel = 0;
  let fastWindows = 0;
  let sampleTime = 0;
  let sampleCount = 0;

  let targetProgress = 0;
  let currentProgress = 0;
  let pointerX = 0.12; // Normalized [-1, 1]; default slightly right of center for balanced hero framing
  let pointerY = 0;
  let smoothPtrX = 0.12;
  let smoothPtrY = 0;

  // Up to 4 simultaneous Q-switched clicked optical pulses
  const pulses = [
    { x: -99, amp: 0, speed: 12.5 },
    { x: -99, amp: 0, speed: 12.5 },
    { x: -99, amp: 0, speed: 12.5 },
    { x: -99, amp: 0, speed: 12.5 },
  ];
  let nextPulse = 0;

  // v3 hero Q-switch cycle state
  let heroCycle = null;
  let heroFlash = 0;

  let lastHeroWeight = 0;
  function firePulse(startX = X_MIN) {
    // In the v3 hero the Q-switched pulse crosses the 1 m table in ~3 ns: render it as one flash
    if (v3 && lastHeroWeight > 0.5 && startX === X_MIN) {
      heroFlash = 1;
      return;
    }
    const p = pulses[nextPulse % pulses.length];
    nextPulse++;
    p.x = startX;
    p.amp = 1.15;
    p.speed = 13.5;
  }

  // Reusable vectors for zero-GC animation loop
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const c1 = new THREE.Color();
  const c2 = new THREE.Color();
  let lastHudEmit = 0;
  let lensSol, heroSol, cavSol;
  let lastHeroMix = -1, lastCavityMix = -1;
  let heroCharge = 0.6;
  const hrMm = xToMm(HERO_LAYOUT.hrX);
  const ocMm = xToMm(HERO_LAYOUT.ocX);
  const shgExitMm = xToMm(HERO_LAYOUT.shgExitX);
  const scaleCav = HERO_CAVITY.lengthMm / (ocMm - hrMm);

  function heroRadiusMm(zMm) {
    if (zMm <= ocMm) return heroSol.radiusAtMm(clamp((zMm - hrMm) * scaleCav, 0, HERO_CAVITY.lengthMm));
    const w = heroSol.outputRadiusAtMm(zMm - ocMm);
    return zMm >= shgExitMm ? w / Math.SQRT2 : w;
  }

  /** Compute exact live physics & pose every scene actor for continuous chapter progress t in [0, 5]. */
  function evaluateScene(t, dt, forceHud = false) {
    const ch = clamp(t, 0, 5);
    const i0 = Math.min(4, Math.floor(ch));
    const i1 = Math.min(5, i0 + 1);
    const frac = smoothstep(0, 1, ch - i0);

    // 1. Camera spline + subtle interactive parallax
    camPos.lerpVectors(CAMS[i0].pos, CAMS[i1].pos, frac);
    camLook.lerpVectors(CAMS[i0].look, CAMS[i1].look, frac);
    const wHero = v3 ? 1 - smoothstep(0.18, 0.6, ch) : 0;
    lastHeroWeight = wHero;
    if (v3) {
      // Swoop up and over the bench when leaving the hero, then a slow, heavy dolly while it is on screen
      if (i0 === 0) camPos.y += Math.sin(frac * Math.PI) * 1.4;
      camPos.x += Math.sin(clock * 0.11) * 0.24 * wHero;
      camPos.z += Math.cos(clock * 0.085) * 0.14 * wHero;
    }
    // Keep mobile composition lifted cleanly into upper showcase window above editorial copy
    if (isCompact()) {
      camPos.z *= 1.52;
      camPos.y -= 0.12;
      camLook.x = lerp(0.88, camLook.x + 0.50, smoothstep(0, 1.5, ch));
      camLook.y = -1.68;
      if (v3) {
        // Portrait: pull the whole resonator into the window above the hero copy
        camPos.x -= 4.6 * wHero;
        camPos.y += 0.35 * wHero;
        camPos.z -= 2.0 * wHero;
        camLook.x = lerp(camLook.x, -1.0, wHero);
        camLook.y = lerp(-1.68, -2.55, wHero);
      }
    }
    camPos.x += smoothPtrX * 0.28;
    camPos.y += -smoothPtrY * 0.18 + Math.sin(clock * 0.35) * 0.032;
    camera.position.copy(camPos);
    camera.lookAt(camLook);

    // Keep the pump connector in frame and clear the mobile heading. Fade
    // the crop correction out with the original camera track.
    if (v3) {
      const zoom = lerp(1, heroZoom, wHero);
      const x = heroOffsetX * wHero, y = heroOffsetY * wHero;
      const view = camera.view?.enabled && camera.view;
      if (camera.zoom !== zoom || (view?.offsetX ?? 0) !== x || (view?.offsetY ?? 0) !== y) {
        camera.zoom = zoom;
        camera.setViewOffset(camera.aspect, 1, x, y, camera.aspect, 1);
      }
    }

    // 2. Chapter weights (smooth crossfades between optical assemblies)
    const wLens = v3
      ? smoothstep(0.38, 0.9, ch) * (1 - smoothstep(1.35, 1.95, ch))
      : 1 - smoothstep(1.35, 1.95, ch);
    const wCav = smoothstep(1.45, 2.0, ch) * (1 - smoothstep(2.45, 3.0, ch));
    const wNonlin = smoothstep(2.45, 3.0, ch) * (1 - smoothstep(3.45, 4.0, ch));
    const wCpa = smoothstep(3.45, 4.0, ch) * (1 - smoothstep(4.45, 5.0, ch));
    const wDiff = smoothstep(4.45, 5.0, ch);

    // Hero & Ch1: Cursor slides lens cleanly along X in [-0.55, +0.85] so BOTH lens & waist stay crisply in-frame!
    const heroLensX = lerp(0.08, 0.22, smoothstep(0, 1, ch)) + smoothPtrX * 0.62 * (1 - smoothstep(0.75, 1.25, ch));
    const lensX = clamp(heroLensX, -0.58, 0.85);
    const zLensMm = xToMm(lensX);
    const focalMm = lerp(108, 92, smoothstep(0.25, 1.0, ch));

    // A stationary pump is independent of the pulse phase, dust and camera.
    // Cache the analytical solutions and the sampled beam profile separately.
    const lensChanged = !lensSol || lensSol.zLensMm !== zLensMm || lensSol.focalMm !== focalMm;
    if (lensChanged) {
      lensSol = solveLensFocus({ w0Mm: 0.28, zWaistInMm: 120, lambdaNm: 532, zLensMm, focalMm });
    }
    const fThMm = clamp(215 + 65 * Math.sin(clock * 0.48) + smoothPtrX * 45, 120, 420);
    const cavityChanged = wCav >= 0.01 && cavSol?.fThermalMm !== fThMm;
    if (cavityChanged) {
      cavSol = solveThermalCavity({ lengthMm: 160, r1Mm: Infinity, r2Mm: 300, fThermalMm: fThMm, lambdaNm: 1064 });
    }
    let profileChanged = wHero !== lastHeroMix || wCav !== lastCavityMix || cavityChanged ||
      (wHero < 1 && lensChanged);
    lastHeroMix = wHero;
    lastCavityMix = wCav;

    // 3. Pose each floating optical assembly smoothly (emerge vertically from dark studio space)
    lens.visible = wLens > 0.01;
    lens.position.set(lensX, (1 - wLens) * -2.2, 0);
    lens.scale.setScalar(0.25 + 0.75 * wLens);
    lens.rotation.y = smoothPtrX * 0.06;

    const cavSlide = 1 - wCav;
    mirror1.visible = wCav > 0.01;
    mirror2.visible = wCav > 0.01;
    mirror1.position.set(-0.95 - cavSlide * 1.4, cavSlide * 1.6, 0);
    mirror2.position.set(2.55 + cavSlide * 1.4, cavSlide * 1.6, 0);

    const wCrystal = Math.max(wCav, wNonlin);
    crystal.group.visible = wCrystal > 0.01;
    crystal.group.position.set(lerp(0.80, 0.72, wNonlin), (1 - wCrystal) * -2.0, 0);
    crystal.group.rotation.x = clock * 0.14 * wNonlin;
    crystal.group.rotation.y = smoothPtrX * 0.18 * wNonlin;
    crystal.edgeMat.color.lerpColors(COL_EMERALD, COL_VIOLET, wNonlin);
    crystal.edgeMat.opacity = 0.50 * wCrystal;
    crystal.innerMat.color.lerpColors(COL_EMERALD, COL_VIOLET, wNonlin);
    crystal.innerMat.opacity = 0.09 * wCrystal;
    crystal.mat.emissive.lerpColors(COL_EMERALD, COL_VIOLET, wNonlin);
    crystal.mat.opacity = 0.28 * wCrystal;

    gratings.group.visible = wCpa > 0.01;
    gratings.group.position.set(0, (1 - wCpa) * -2.2, 0);
    gratings.mat.uniforms.uTime.value = clock;
    gratings.mat.uniforms.uOpacity.value = wCpa;

    diffraction.group.visible = wDiff > 0.01;
    diffraction.group.position.set(0, (1 - wDiff) * 1.9, 0);
    diffraction.detectorMat.uniforms.uTime.value = clock;
    diffraction.detectorMat.uniforms.uOpacity.value = wDiff;

    // 4. Update real-time volumetric beam geometry & spectral color
    const cavityStartMm = xToMm(-0.95);
    const cavitySpanMm = xToMm(2.55) - cavityStartMm;
    const blendedRadiusMm = zMm => {
      const rLens = lensSol.radiusAtMm(zMm);
      if (wCav < 0.01) return rLens;
      const zInCav = clamp(((zMm - cavityStartMm) / cavitySpanMm) * cavSol.lengthMm, 0, cavSol.lengthMm);
      const rCav = cavSol.radiusAtMm(zInCav) * 0.95;
      return lerp(rLens, rCav, wCav);
    };
    // v3 hero: end-pumped, passively Q-switched resonator with live thermal lens
    let pumpW = 0;
    if (v3) {
      const pumpN = clamp((smoothPtrX + 1) / 2, 0, 1);
      pumpW = lerp(HERO_CAVITY.pumpMinW, HERO_CAVITY.pumpMaxW, pumpN);
      const fThermalMm = HERO_CAVITY.thermalK / pumpW;
      if (wHero > 0.001 && heroSol?.fThermalMm !== fThermalMm) {
        heroSol = solveThermalCavity({
          lengthMm: HERO_CAVITY.lengthMm, r1Mm: HERO_CAVITY.r1Mm, r2Mm: HERO_CAVITY.r2Mm,
          fThermalMm, lambdaNm: 1064,
        });
        profileChanged = true;
      }

      // Q-switch clock: follows the soundtrack bar grid when music is playing
      const musicT = getMusicTime?.();
      const tq = typeof musicT === 'number' && Number.isFinite(musicT) ? musicT : clock;
      const cycle = Math.floor(tq / HERO_PULSE_PERIOD_S);
      const phase = tq - cycle * HERO_PULSE_PERIOD_S;
      if (dt > 0) {
        if (heroCycle !== null && cycle !== heroCycle && wHero > 0.3) {
          heroFlash = 1;
        }
        heroCycle = cycle;
        heroCharge = phase / HERO_PULSE_PERIOD_S;
      }
      heroFlash *= Math.exp(-dt * 3.6);

      // The lens enters at 0.38. Clear the physical resonator before it arrives.
      const hardware = 1 - smoothstep(0.18, 0.38, ch);
      hero.group.visible = hardware > 0.001;
      haze.mesh.visible = wHero > 0.01;
      heroSpot.visible = wHero > 0.01;
      hero.animate(heroCharge, heroFlash, pumpN, hardware);
      haze.mat.uniforms.uIntensity.value = 0.55 + 0.45 * wHero;
      heroSpot.intensity = 16 * wHero;
      hemi.intensity = lerp(0.72, 0.14, wHero);
      key.intensity = lerp(2.5, 0.5, wHero);
      scene.environmentIntensity = lerp(0.92, 0.55, wHero);
      rim.intensity = lerp(2.1, 2.6, wHero);
      axisGlowLight.intensity = 1.4 * (1 - wHero);
      if (bloomPass) {
        bloomPass.strength = lerp(0.4, 0.62, wHero);
        bloomPass.radius = lerp(0.55, 0.42, wHero);
      }
    }

    if (profileChanged) {
      const radius = wHero === 1 ? heroRadiusMm : wHero <= 0.001 ? blendedRadiusMm
        : zMm => lerp(blendedRadiusMm(zMm), heroRadiusMm(zMm), wHero);
      beam.syncFromSolver(radius, 0.28, v3 ? lerp(0.8, 0.42, wHero) : 1.15);
    }

    // Wavelength color evolution across chapters
    c1.copy(COL_EMERALD);
    c1.lerp(COL_RUBY, wCpa);
    c1.lerp(COL_CYAN, wDiff * 0.65);

    c2.copy(c1);
    c2.lerp(COL_VIOLET, wNonlin);
    // v3 hero: invisible 1064 nm inside the cavity, 532 nm only after the LBO oven
    const fundamental = v3 ? 1 - smoothstep(0.38, 0.6, ch) : 0;
    if (v3) c1.lerp(COL_IR, fundamental);

    const heroSplit = v3 && wHero > 0.02;
    const splitX = heroSplit ? HERO_LAYOUT.shgExitX : wNonlin > 0.02 ? 0.72 : 99.0;
    const splitRange = beam.mat.uniforms.uSplitRange.value;
    if (heroSplit) splitRange.set(0, 0.025);
    else splitRange.set(-0.55, 0.55);
    dust.mat.uniforms.uSplitRange.value.copy(splitRange);
    // Diffuse spill on the table is wider than the change at the exit aperture.
    if (v3) floor.mat.uniforms.uSplitRange.value.set(heroSplit ? 0 : -0.35, heroSplit ? 0.6 : 0.35);
    const endX = lerp(7.5, 1.90, wDiff);
    const startX = v3 ? lerp(-7.5, HERO_LAYOUT.hrX + 0.03, fundamental) : -7.5;

    beam.mat.uniforms.uTime.value = clock;
    beam.mat.uniforms.uTint1.value.copy(c1);
    beam.mat.uniforms.uTint2.value.copy(c2);
    beam.mat.uniforms.uSplitX.value = splitX;
    beam.mat.uniforms.uEndX.value = endX;
    beam.mat.uniforms.uEnvelopeWire.value = (0.14 + 0.52 * smoothstep(0.55, 1.0, ch) * (1 - wDiff * 0.45)) * (1 - wHero);
    beam.mat.uniforms.uResonance.value = wCav;
    beam.mat.uniforms.uPulseTrain.value = wCpa;
    beam.mat.uniforms.uStartX.value = startX;
    beam.mat.uniforms.uStartSoft.value = v3 ? lerp(1.1, 0.05, wHero) : 1.1;
    if (v3) {
      beam.mat.uniforms.uCoreGain.value = lerp(1.08, 1.3, wHero);
      beam.mat.uniforms.uGaussGain.value = lerp(0.34, 0.26, wHero);
      beam.mat.uniforms.uHaloGain.value = lerp(0.03, 0.008, wHero);
      beam.mat.uniforms.uGain1.value = lerp(1.0, 0.3 + heroFlash * 1.6, wHero);
      beam.mat.uniforms.uWhite1.value = 0.6 * (1 - wHero);
      beam.mat.uniforms.uWhite2.value = lerp(0.6, 0.32 + 0.5 * heroFlash, wHero);
      beam.mat.uniforms.uGain2.value = lerp(1, 1 + 3.4 * heroFlash, wHero);
      dust.mat.uniforms.uFlash.value = heroFlash * wHero;
      beam.mat.uniforms.uEndSoft.value = lerp(0.16, 6.5, wHero);
      dust.mat.uniforms.uEndSoft.value = lerp(0.2, 6.5, wHero);
      floor.mat.uniforms.uEndSoft.value = lerp(0.3, 6.5, wHero);
    }

    // Advance clicked optical pulses
    for (let i = 0; i < pulses.length; i++) {
      const p = pulses[i];
      if (p.amp > 0.001) {
        p.x += p.speed * dt;
        if (p.x > endX + 0.8) p.amp = 0;
        else p.amp *= Math.exp(-dt * 0.35);
      }
      beam.mat.uniforms.uPulses.value[i].set(p.x, p.amp);
      dust.mat.uniforms.uPulses.value[i].set(p.x, p.amp);
    }

    dust.mat.uniforms.uTime.value = clock;
    dust.mat.uniforms.uTint1.value.copy(c1);
    dust.mat.uniforms.uTint2.value.copy(c2);
    dust.mat.uniforms.uSplitX.value = splitX;
    dust.mat.uniforms.uEndX.value = endX;
    dust.mat.uniforms.uStartX.value = startX;

    // Focal waist marker tracks exact analytical lensSol.zWaistOutMm during Hero & Ch 1!
    const waistX = clamp(mmToX(lensSol.zWaistOutMm), -5.0, 6.2);
    const showWaist = wLens;
    waistMarker.group.visible = showWaist > 0.04;
    waistMarker.group.position.set(waistX, 0, 0);
    waistMarker.ring.material.opacity = 0.52 * showWaist;

    axisGlowLight.position.set(wLens > 0.5 ? waistX : 0.6, 0.14, 0.45);
    axisGlowLight.color.copy(wNonlin > 0.5 ? COL_VIOLET : c1);

    floor.mat.uniforms.uWaistX.value = wLens > 0.5 ? waistX : 0.6;
    floor.mat.uniforms.uTint.value.copy(c1);
    floor.mat.uniforms.uTint2.value.copy(c2);
    floor.mat.uniforms.uSplitX.value = splitX;
    if (v3) {
      floor.mat.uniforms.uStartX.value = startX;
      floor.mat.uniforms.uEndX.value = endX;
      floor.mat.uniforms.uFlash.value = heroFlash * wHero;
      floor.mat.uniforms.uPump.value = (0.25 + 0.75 * heroCharge * heroCharge) * wHero * (pumpW / HERO_CAVITY.pumpMaxW);
    }

    // 5. Emit truthful analytical HUD snapshot (~18 Hz or forced on static frame)
    if (onHudUpdate && (forceHud || clock - lastHudEmit > 0.055)) {
      lastHudEmit = clock;
      const activeChapter = Math.round(ch);
      onHudUpdate({
        chapter: activeChapter,
        progress: ch,
        lens: lensSol,
        cavity: cavSol,
        nonlinear: activeChapter === 3 ? solveNonlinearStage({
          lambdaInNm: 532, harmonicOrder: 1.5, crystalLengthMm: 15, walkoffMrad: 18.2,
          deltaKInvMm: Math.abs(smoothPtrX) * 0.08 * wNonlin, wInUm: 125,
        }) : null,
        cpa: activeChapter === 4 ? solveUltrafastCPA({
          tau0Fs: 120, netGddFs2: smoothPtrX * 12000 * wCpa, pulseEnergyUj: 3.1,
        }) : null,
        hero: v3 && heroSol
          ? {
              pumpW,
              fThermalMm: heroSol.fThermalMm,
              g1g2: heroSol.g1g2,
              wCrystalUm: heroSol.wCrystalUm,
              lengthMm: heroSol.lengthMm,
              stable: heroSol.stable,
            }
          : null,
      });
    }
  }

  function fitHero(width, height, compact) {
    const aspect = width / height;
    heroZoom = Math.min(1, aspect / (compact ? 0.76 : 1.8));
    heroOffsetX = heroOffsetY = 0;
    if (!compact || aspect >= 1 || !heroCopy) return;
    // Only measure on resize. The copy can wrap differently across locales.
    const top = heroCopy.closest('[data-beam-chapter]').getBoundingClientRect().top;
    const space = heroCopy.getBoundingClientRect().top - top;
    const title = heroCopy.querySelector('h1').getBoundingClientRect();
    // The projected bench spans about 36% of the unzoomed portrait height.
    // On short screens keep the mounts beside the title, clear of the text.
    if (space < Math.min(180, 0.30 * heroZoom * height)) {
      const titleEdge = Math.min(0.55, title.right / width);
      const scale = clamp((0.90 - titleEdge) / 0.67, 0.52, 0.69);
      heroZoom *= scale;
      heroOffsetX = -aspect * Math.max(0.115, titleEdge - 0.44 + 0.20 * scale);
      heroOffsetY = 0.5 - 0.18 * heroZoom - (title.top + title.height / 2 - top) / height;
    } else {
      heroZoom = Math.min(heroZoom, (space - 36) / (0.36 * height));
      heroOffsetY = Math.max(0.28 * (1 - heroZoom) + Math.min(0.12, 90 / height),
        0.5 - (space - 18) / height);
    }
  }

  function resize() {
    if (released || contextLost) return false;
    const { width, height } = host.getBoundingClientRect();
    if (width <= 0 || height <= 0) return false;
    const compact = isCompact();
    const oldZoom = heroZoom, oldX = heroOffsetX, oldY = heroOffsetY;
    if (v3) fitHero(width, height, compact);
    const maxDpr = compact ? (v3 ? 2 : 1.25) : 1.5;
    const scale = [1, 0.82, 0.66, 0.66][qualityLevel];
    const dpr = scale * Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(1550000 / (width * height)));
    const useComposer = supportsHDR && !compact && qualityLevel < 3;
    if (width === lastWidth && height === lastHeight && dpr === lastDpr &&
        compact === lastCompact && useComposer === !!composer) {
      return oldZoom !== heroZoom || oldX !== heroOffsetX || oldY !== heroOffsetY;
    }
    lastWidth = width;
    lastHeight = height;
    lastDpr = dpr;
    lastCompact = compact;
    renderer.setDrawingBufferSize(width, height, dpr);
    renderer.transmissionResolutionScale = compact ? 0.45 : 0.65;
    camera.clearViewOffset();
    camera.zoom = 1;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    dust.points.geometry.setDrawRange(0, compact ? 650 : 1350);
    dust.mat.uniforms.uPixelRatio.value = dpr;
    if (!useComposer) {
      disposeComposer();
    } else {
      if (!composer) {
        setupComposer(width, height);
        // Work in physical pixels so a monitor or quality change cannot leave
        // a stale DPR on any of the internal bloom targets.
        composer.setPixelRatio(1);
      }
      composer.setSize(canvas.width, canvas.height);
      if (fxaaPass) fxaaPass.uniforms.resolution.value.set(1 / canvas.width, 1 / canvas.height);
    }
    return true;
  }

  function renderFrame() {
    if (composer) {
      if (filmPass) filmPass.uniforms.uTime.value = clock;
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
  }

  function tick(now) {
    frame = 0;
    if (released || contextLost || !visible || !shouldRun() || document.hidden) return;
    const gap = lastNow ? now - lastNow : 16.6;
    if (lastNow && gap < 600) {
      sampleTime += gap;
      sampleCount++;
    }
    // Drop the optional edge filter before reducing resolution or losing bloom.
    // Only restore a quality step after six consecutive windows with headroom.
    if (sampleCount >= 60) {
      const avg = sampleTime / sampleCount;
      sampleTime = sampleCount = 0;
      const limit = isCompact() || !supportsHDR ? 2 : 3;
      const restoreAA = fxaaPass && !fxaaPass.enabled && qualityLevel === 0;
      const spare = restoreAA ? avg < 17 : qualityLevel > 0 && avg < (v3 ? 18 : 21);
      fastWindows = spare ? fastWindows + 1 : 0;
      if (fxaaPass?.enabled && avg > 20) {
        fxaaPass.enabled = false;
      } else if (avg > (v3 ? 30 : 40) && qualityLevel < limit) {
        qualityLevel++;
        resize();
      } else if (fastWindows >= 6) {
        fastWindows = 0;
        if (restoreAA) fxaaPass.enabled = true;
        else {
          qualityLevel--;
          resize();
        }
      }
    }

    const dt = lastNow ? Math.min(0.06, gap / 1000) : 0.016;
    lastNow = now;
    clock += dt;

    const ptrBlend = 1 - Math.exp(-dt * 7.5);
    smoothPtrX += (pointerX - smoothPtrX) * ptrBlend;
    smoothPtrY += (pointerY - smoothPtrY) * ptrBlend;

    const scrollBlend = 1 - Math.exp(-dt * 12.5);
    currentProgress += (targetProgress - currentProgress) * scrollBlend;
    if (Math.abs(targetProgress - currentProgress) < 1e-6) currentProgress = targetProgress;
    if (Math.abs(pointerX - smoothPtrX) < 1e-6) smoothPtrX = pointerX;

    evaluateScene(currentProgress, dt);
    renderFrame();
    frame = requestAnimationFrame(tick);
  }

  function renderStatic() {
    if (released || contextLost || !visible || document.hidden) return;
    currentProgress = targetProgress;
    smoothPtrX = pointerX;
    smoothPtrY = pointerY;
    evaluateScene(currentProgress, 0, true);
    renderFrame();
  }

  function update() {
    cancelAnimationFrame(frame);
    frame = 0;
    lastNow = 0;
    sampleTime = 0;
    sampleCount = 0;
    fastWindows = 0;
    if (released || contextLost || !visible || document.hidden) return;
    resize();
    if (shouldRun()) {
      frame = requestAnimationFrame(tick);
    } else {
      renderStatic();
    }
  }

  function setProgress(p) {
    targetProgress = clamp(p, 0, 5);
    if (!shouldRun() && currentProgress !== targetProgress) renderStatic();
  }

  function setPointer(nx, ny) {
    pointerX = clamp(nx, -1, 1);
    pointerY = clamp(ny, -1, 1);
    if (!shouldRun()) renderStatic();
  }

  function setVisible(v) {
    if (visible === v) return;
    visible = v;
    update();
  }

  const ro = new ResizeObserver(() => {
    if (resize() && !shouldRun()) renderStatic();
  });

  function onContextLost(event) {
    event.preventDefault();
    contextLost = true;
    cancelAnimationFrame(frame);
    frame = 0;
    host.dataset.fallback = 'true';
    delete host.dataset.live;
  }

  function onContextRestored() {
    if (released) return;
    // Three restores buffers from CPU arrays, but a PMREM is a GPU-only texture.
    contextLost = false;
    env.dispose();
    env = buildStudioEnvironment(renderer);
    scene.environment = env.texture;
    disposeComposer();
    lastWidth = 0;
    delete host.dataset.fallback;
    host.dataset.live = 'true';
    update();
  }

  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  resize();
  evaluateScene(0, 0, true);
  // Compile only the visible first frame with the same color pipeline that
  // will render it. Let the intro and page controls run while the GPU works.
  if (renderer.extensions.has('KHR_parallel_shader_compile')) {
    const initial = new THREE.Group();
    scene.traverseVisible(obj => {
      if (obj.isMesh || obj.isLine || obj.isPoints) initial.children.push(obj);
    });
    renderer.setRenderTarget(composer?.readBuffer ?? null);
    const ready = renderer.compileAsync(initial, camera, scene);
    renderer.setRenderTarget(null);
    await ready;
  }
  if (!contextLost) {
    resize();
    evaluateScene(0, 0);
    renderFrame();
    onReady?.();
  }
  ro.observe(host);
  if (heroCopy) ro.observe(heroCopy);
  if (shouldRun()) update();

  return {
    update,
    setProgress,
    setPointer,
    setVisible,
    firePulse,
    dispose() {
      if (released) return;
      released = true;
      cancelAnimationFrame(frame);
      ro.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      disposeComposer();
      beam.profileTex.dispose();
      env.dispose();
      scene.traverse(obj => {
        obj.geometry?.dispose?.();
        if (obj.material) {
          for (const m of [obj.material].flat()) m.dispose?.();
        }
      });
      renderer.dispose();
      canvas.remove();
    },
  };
}
