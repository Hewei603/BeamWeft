/**
 * BeamWeft hero v3 — "Silent Monolith" end-pumped, passively Q-switched solid-state laser.
 *
 * Layout along the optical axis (world X, 1 unit = 66.7 mm on the 1 m table):
 *   fiber-coupled 808 nm pump head → HR (flat) → Nd:YVO₄ in a water-cooled copper sink
 *   (cavity midpoint, matches solveThermalCavity's mid-cavity thermal lens) → Cr:YAG
 *   saturable absorber → OC (R = 500 mm) → LBO SHG oven → 532 nm output.
 *
 * Everything sits on a black M6 / 25 mm breadboard. Black anodized mounts, stainless posts,
 * no neon: the only saturated colours are the pump glow and the laser light itself.
 */

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TABLE_PITCH = 0.375; // 25 mm, with x = 0 on a hole column and z = 0 between rows
const FOOT_HEIGHT = 0.05;
const OVEN_HALF_LENGTH = 0.23;
const PORT_LENGTH = 0.033;
const PORT_RADIUS = 0.03;
const RING_BEVEL = 0.008;
const SHG_X = 0.38;

export const HERO_LAYOUT = {
  pumpX: -4.85,
  hrX: -3.6,
  crystalX: -2.25,
  qsX: -1.48,
  ocX: -0.9,
  shgX: SHG_X,
  shgExitX: SHG_X + OVEN_HALF_LENGTH + PORT_LENGTH,
  tableY: -1.55,
};

/** Cavity parameters used by the HUD (HR → OC distance on the table). */
export const HERO_CAVITY = {
  lengthMm: 180,
  r1Mm: Infinity,
  r2Mm: 500,
  thermalK: 3000, // f_th [mm] = K / P_pump [W]
  pumpMinW: 9,
  pumpMaxW: 21,
};

function makeMaterials() {
  return {
    black: new THREE.MeshStandardMaterial({ color: 0x0a0c0d, metalness: 0.62, roughness: 0.34 }),
    blackMatte: new THREE.MeshStandardMaterial({ color: 0x08090a, metalness: 0.35, roughness: 0.62 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x80878a, metalness: 1.0, roughness: 0.26 }),
    copper: new THREE.MeshStandardMaterial({ color: 0x3a2418, metalness: 0.9, roughness: 0.52 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x070808, metalness: 0.1, roughness: 0.72 }),
  };
}

function roundedRectShape(w, h, r) {
  const x = w / 2;
  const y = h / 2;
  const s = new THREE.Shape();
  s.moveTo(-x + r, -y);
  s.lineTo(x - r, -y);
  s.quadraticCurveTo(x, -y, x, -y + r);
  s.lineTo(x, y - r);
  s.quadraticCurveTo(x, y, x - r, y);
  s.lineTo(-x + r, y);
  s.quadraticCurveTo(-x, y, -x, y - r);
  s.lineTo(-x, -y + r);
  s.quadraticCurveTo(-x, -y, -x + r, -y);
  return s;
}

/** Plate in the (z, y) plane with a central bore, thickness along X. */
function borePlate(w, h, bore, depth, mat) {
  const shape = roundedRectShape(w, h, Math.min(w, h) * 0.07);
  const hole = new THREE.Path();
  hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.01,
    bevelSegments: 2,
    curveSegments: 16,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

/** Dimensions include the bevel, so adjoining faces meet and the bore stays clear. */
function ringTube(rOuter, rInner, length, mat) {
  const depth = length - 2 * RING_BEVEL;
  const shape = new THREE.Shape();
  shape.absarc(0, 0, rOuter - RING_BEVEL, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, rInner + RING_BEVEL, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: RING_BEVEL,
    bevelSize: RING_BEVEL,
    bevelSegments: 2,
    curveSegments: 20,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

function cylinderX(r, len, mat, seg = 32) {
  const geo = new THREE.CylinderGeometry(r, r, len, seg);
  geo.rotateZ(Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

/** Move the foot under the post, never the optical element off its prescribed axis position. */
function addFoot(group, mats, worldX, wide = false) {
  const offsetX = Math.round(worldX / TABLE_PITCH) * TABLE_PITCH - worldX;
  const base = new THREE.Mesh(new RoundedBoxGeometry(wide ? 0.96 : 0.3, FOOT_HEIGHT, wide ? 0.56 : 0.64, 2, 0.012), mats.black);
  base.position.set(offsetX, HERO_LAYOUT.tableY + FOOT_HEIGHT / 2, 0);
  group.add(base);
  for (const side of [-1, 1]) {
    const x = offsetX + (wide ? side * TABLE_PITCH : 0);
    const z = side * TABLE_PITCH / 2;
    const y = HERO_LAYOUT.tableY + FOOT_HEIGHT;
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.073, 0.073, 0.055, 20), mats.steel);
    head.position.set(x, y + 0.0275, z);
    const socket = new THREE.Mesh(new THREE.CircleGeometry(0.041, 6).rotateX(-Math.PI / 2), mats.blackMatte);
    socket.position.set(x, y + 0.0555, z);
    group.add(head, socket);
  }
}

/** Stainless post + black post holder + base clamp down to the breadboard. */
function postAssembly(topY, mats, worldX) {
  const g = new THREE.Group();
  const tableY = HERO_LAYOUT.tableY;
  const holderTop = tableY + 0.46;
  const postLen = topY - holderTop + 0.12;
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, postLen, 28), mats.steel);
  post.position.y = holderTop - 0.12 + postLen / 2;
  g.add(post);

  const holderLen = holderTop - (tableY + FOOT_HEIGHT);
  const holder = new THREE.Mesh(new THREE.CylinderGeometry(0.086, 0.086, holderLen, 32), mats.black);
  holder.position.y = tableY + FOOT_HEIGHT + holderLen / 2;
  g.add(holder);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.094, 0.094, 0.026, 32), mats.black);
  collar.position.y = holderTop - 0.013;
  g.add(collar);

  const thumb = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 16), mats.black);
  thumb.rotation.x = Math.PI / 2;
  thumb.position.set(0, holderTop - 0.09, -0.115);
  g.add(thumb);

  addFoot(g, mats, worldX);
  return g;
}

/** Kinematic mirror mount (front/back plate, two adjusters, optic, post). */
function createMirrorMount({ facing, opticMat, mats, worldX }) {
  const g = new THREE.Group();
  const front = borePlate(0.62, 0.62, 0.175, 0.085, mats.black);
  g.add(front);
  const back = borePlate(0.62, 0.62, 0.2, 0.085, mats.black);
  back.position.x = -0.16 * facing;
  g.add(back);

  // Pivot ball + two fine adjusters with knurled knobs behind the back plate
  for (const [y, z, knob] of [
    [0.22, -0.22, false],
    [0.22, 0.22, true],
    [-0.22, -0.22, true],
  ]) {
    const rod = cylinderX(0.016, 0.3, mats.steel, 14);
    rod.position.set(-0.1 * facing, y, z);
    g.add(rod);
    if (knob) {
      const k = cylinderX(0.05, 0.1, mats.black, 24);
      k.position.set(-0.3 * facing, y, z);
      g.add(k);
    }
  }
  const optic = cylinderX(0.165, 0.05, opticMat, 56);
  optic.position.x = 0.02 * facing;
  g.add(optic);

  // Only the stationary back plate rests on the post. The front plate must be free to tilt.
  const post = postAssembly(-0.32, mats, worldX + back.position.x);
  post.position.x = back.position.x;
  g.add(post);
  return g;
}

/** Approach the table tangentially, then lie flat without a spline dipping below the surface. */
function laidCable(mats, radius, from, control, landing, end) {
  landing.y = end.y = HERO_LAYOUT.tableY + radius;
  const curve = new THREE.CurvePath();
  curve.add(new THREE.CubicBezierCurve3(from, control, landing.clone().lerp(end, -0.2), landing));
  curve.add(new THREE.LineCurve3(landing, end));
  return new THREE.Mesh(new THREE.TubeGeometry(curve, 48, radius, 10, false), mats.rubber);
}

/** Water-cooled copper sink with the Nd:YVO₄ crystal sandwiched in the middle. */
function createGainHead(mats) {
  const g = new THREE.Group();
  const sink = new THREE.Mesh(new RoundedBoxGeometry(0.58, 0.17, 0.52, 2, 0.02), mats.copper);
  sink.position.y = -0.14;
  g.add(sink);
  const clamp = new THREE.Mesh(new RoundedBoxGeometry(0.58, 0.12, 0.52, 2, 0.02), mats.copper);
  clamp.position.y = 0.115;
  g.add(clamp);
  for (const x of [-0.2, 0.2]) {
    for (const z of [-0.18, 0.18]) {
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.03, 16), mats.steel);
      screw.position.set(x, 0.19, z);
      const shank = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.11, 12), mats.steel);
      shank.position.set(x, 0, z);
      g.add(screw, shank);
    }
  }

  const crystalMat = new THREE.MeshPhysicalMaterial({
    color: 0x3a1a1e,
    roughness: 0.04,
    metalness: 0,
    transparent: true,
    opacity: 0.62,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    emissive: new THREE.Color(0xff2a3c),
    emissiveIntensity: 0.4,
    depthWrite: false,
  });
  const crystal = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.11, 0.11), crystalMat);
  crystal.renderOrder = 5;
  g.add(crystal);

  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xff3048,
    transparent: true,
    opacity: 0.4,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 0.06), glowMat);
  glow.renderOrder = 6;
  g.add(glow);

  // Water fittings + hoses vanishing into the dark behind the bench
  for (const x of [-0.16, 0.16]) {
    const fit = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.16, 16), mats.steel);
    fit.rotation.x = Math.PI / 2;
    fit.position.set(x, -0.15, 0.33);
    g.add(fit);
    g.add(laidCable(mats, 0.026,
      new THREE.Vector3(x, -0.15, 0.41),
      new THREE.Vector3(x, -0.15, 1.06),
      new THREE.Vector3(x + 0.08, 0, 1.55),
      new THREE.Vector3(x + 0.35, 0, 3.61)));
  }

  // Heavy pedestal down to the table (monolithic, slightly inset)
  addFoot(g, mats, HERO_LAYOUT.crystalX, true);
  const top = -0.225;
  const h = top - (HERO_LAYOUT.tableY + FOOT_HEIGHT);
  const pedestal = new THREE.Mesh(new RoundedBoxGeometry(0.4, h, 0.44, 2, 0.02), mats.black);
  pedestal.position.y = top - h / 2;
  g.add(pedestal);

  const light = new THREE.PointLight(0xff2f45, 0, 2.6, 2);
  light.position.set(0, 0.05, 0.25);
  g.add(light);
  return { group: g, crystalMat, glowMat, light };
}

/** Cr:YAG passive Q-switch in a round rotation mount. */
function createQSwitch(mats) {
  const g = new THREE.Group();
  const housing = ringTube(0.208, 0.08, 0.146, mats.black);
  g.add(housing);
  const lock = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.1, 12), mats.steel);
  lock.position.set(0, 0.24, 0);
  g.add(lock);
  const discMat = new THREE.MeshPhysicalMaterial({
    color: 0x5c3a1c,
    roughness: 0.05,
    transparent: true,
    opacity: 0.6,
    clearcoat: 1,
    emissive: new THREE.Color(0xffb46a),
    emissiveIntensity: 0,
    depthWrite: false,
  });
  const disc = cylinderX(0.08, 0.035, discMat, 40);
  g.add(disc);
  const post = postAssembly(-0.208, mats, HERO_LAYOUT.qsX);
  g.add(post);
  return { group: g, discMat };
}

/** Temperature-stabilised LBO oven for 1064 → 532 nm SHG. */
function createSHGOven(mats) {
  const g = new THREE.Group();
  // A 4.8 mm square crystal channel traverses the entire housing. The metal
  // ferrules stop at the two end faces and expose a clear 4 mm diameter.
  const halfSide = 0.036;
  const bevel = 0.006;
  const section = roundedRectShape(0.36 - 2 * bevel, 0.32 - 2 * bevel, 0.024);
  const slot = new THREE.Path();
  const a = halfSide + bevel;
  slot.moveTo(-a, -a);
  slot.lineTo(-a, a);
  slot.lineTo(a, a);
  slot.lineTo(a, -a);
  slot.closePath();
  section.holes.push(slot);
  const halfDepth = OVEN_HALF_LENGTH - bevel;
  const bodyGeo = new THREE.ExtrudeGeometry(section, {
    depth: 2 * halfDepth, curveSegments: 8, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2,
  });
  bodyGeo.translate(0, 0, -halfDepth).rotateY(Math.PI / 2);
  g.add(new THREE.Mesh(bodyGeo, mats.black));
  const lbo = new THREE.Mesh(
    new THREE.BoxGeometry(0.225, halfSide * 2, halfSide * 2),
    new THREE.MeshPhysicalMaterial({
      color: 0xd1e7e4, roughness: 0.04, transparent: true, opacity: 0.22, depthWrite: false,
    }),
  );
  lbo.name = 'LBO';
  lbo.renderOrder = 5;
  g.add(lbo);
  const lid = new THREE.Mesh(new RoundedBoxGeometry(0.4, 0.03, 0.3, 2, 0.01), mats.blackMatte);
  lid.position.y = 0.175;
  g.add(lid);
  for (const sx of [-1, 1]) {
    const port = ringTube(0.068, PORT_RADIUS, PORT_LENGTH, mats.steel);
    port.position.x = sx * (OVEN_HALF_LENGTH + PORT_LENGTH / 2);
    g.add(port);
  }
  const exitMat = new THREE.MeshBasicMaterial({
    color: 0x6dff9e,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true, // A zero-thickness disc needs only one face per pixel.
  });
  const exitGlow = new THREE.Mesh(new THREE.CircleGeometry(PORT_RADIUS, 32).rotateY(Math.PI / 2), exitMat);
  exitGlow.position.x = HERO_LAYOUT.shgExitX - HERO_LAYOUT.shgX;
  g.add(exitGlow);
  g.add(laidCable(mats, 0.018,
    new THREE.Vector3(-0.1, 0.0, 0.18),
    new THREE.Vector3(-0.1, 0.0, 0.85),
    new THREE.Vector3(0, 0, 1.35),
    new THREE.Vector3(0.4, 0, 3.4)));
  const post = postAssembly(-0.16, mats, HERO_LAYOUT.shgX);
  g.add(post);
  return { group: g, exitMat };
}

/** Fiber-coupled 808 nm pump head with a faint volumetric pump cone into the crystal. */
function createPumpHead(mats, coneLength) {
  const g = new THREE.Group();
  const tube = cylinderX(0.1, 0.66, mats.blackMatte, 40);
  g.add(tube);
  for (const x of [-0.22, 0.12, 0.31]) {
    const band = cylinderX(0.108, 0.03, mats.blackMatte, 40);
    band.position.x = x;
    g.add(band);
  }
  const sma = cylinderX(0.045, 0.14, mats.steel, 24);
  sma.position.x = -0.4;
  g.add(sma);
  g.add(laidCable(mats, 0.022,
    new THREE.Vector3(-0.47, 0, 0),
    new THREE.Vector3(-1.25, 0, 0),
    new THREE.Vector3(-1.25, 0, 1.8),
    new THREE.Vector3(-1.6, 0, 4)));
  const post = postAssembly(-0.1, mats, HERO_LAYOUT.pumpX);
  g.add(post);

  const coneGeo = new THREE.CylinderGeometry(0.028, 0.085, coneLength, 32, 1, true);
  coneGeo.rotateZ(-Math.PI / 2);
  coneGeo.translate(0.33 + coneLength / 2, 0, 0);
  const coneMat = new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0.0 }, uColor: { value: new THREE.Color(0xff2f45) } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      uniform vec3 uColor;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float facing = abs(dot(normalize(vN), normalize(vV)));
        float a = pow(facing, 2.2) * uOpacity;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.renderOrder = 6;
  g.add(cone);
  return { group: g, coneMat };
}

export function createResonatorHero() {
  const mats = makeMaterials();
  const L = HERO_LAYOUT;
  const group = new THREE.Group();

  const hrOptic = new THREE.MeshPhysicalMaterial({
    color: 0x0e1214,
    metalness: 0.9,
    roughness: 0.07,
    clearcoat: 1,
    iridescence: 1,
    iridescenceIOR: 1.5,
    iridescenceThicknessMinimum: 320,
    iridescenceThicknessMaximum: 620,
  });
  const ocOptic = new THREE.MeshPhysicalMaterial({
    color: 0x6f8f8a,
    metalness: 0.15,
    roughness: 0.05,
    transparent: true,
    opacity: 0.38,
    clearcoat: 1,
    iridescence: 0.85,
    iridescenceIOR: 1.45,
    iridescenceThicknessMinimum: 260,
    iridescenceThicknessMaximum: 520,
    depthWrite: false,
  });

  const hr = createMirrorMount({ facing: 1, opticMat: hrOptic, mats, worldX: L.hrX });
  hr.position.x = L.hrX;
  const oc = createMirrorMount({ facing: -1, opticMat: ocOptic, mats, worldX: L.ocX });
  oc.position.x = L.ocX;
  const gain = createGainHead(mats);
  gain.group.position.x = L.crystalX;
  const qs = createQSwitch(mats);
  qs.group.position.x = L.qsX;
  const shg = createSHGOven(mats);
  shg.group.position.x = L.shgX;
  const coneLength = L.crystalX - 0.18 - (L.pumpX + 0.33);
  const pump = createPumpHead(mats, coneLength);
  pump.group.position.x = L.pumpX;
  group.add(hr, oc, gain.group, qs.group, shg.group, pump.group);

  // Batch all static optomechanical hardware by shared PBR material (70+ meshes -> 5 draw calls)
  const staticMats = new Set(Object.values(mats));
  const buckets = new Map();
  const toRemove = [];
  group.updateMatrixWorld(true);
  group.traverse(obj => {
    if (!obj.isMesh || !staticMats.has(obj.material)) return;
    const g = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    }
    g.applyMatrix4(obj.matrixWorld);
    if (!buckets.has(obj.material)) buckets.set(obj.material, []);
    buckets.get(obj.material).push(g);
    toRemove.push(obj);
  });
  for (const obj of toRemove) {
    obj.parent?.remove(obj);
    obj.geometry.dispose();
  }
  for (const [mat, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (merged) group.add(new THREE.Mesh(merged, mat));
  }

  // Single overhead light shaft falling on the gain head through faint haze
  const rayHeight = 7.2;
  const rayGeo = new THREE.CylinderGeometry(0.16, 1.05, rayHeight, 48, 1, true);
  const rayMat = new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 }, uColor: { value: new THREE.Color(0xbcd6e0) } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying float vH;
      void main() {
        vH = uv.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      uniform vec3 uColor;
      varying vec3 vN;
      varying vec3 vV;
      varying float vH;
      void main() {
        float facing = abs(dot(normalize(vN), normalize(vV)));
        float a = pow(facing, 1.6) * uOpacity * mix(0.45, 1.0, vH) * smoothstep(0.0, 0.12, vH);
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
  const ray = new THREE.Mesh(rayGeo, rayMat);
  ray.position.set(L.crystalX, L.tableY + rayHeight / 2, 0.1);
  ray.renderOrder = 4;
  group.add(ray);

  // Fade the bench in place. Dropping the mounts through the table detaches
  // the resonator from its fixed optical axis during the hand-off to chapter 1.
  const surfaces = new Map();
  group.traverse(obj => {
    const mat = obj.material;
    if (!mat?.isMeshStandardMaterial) return;
    if (!mat.transparent) {
      mat.transparent = true;
      obj.renderOrder = -2;
    }
    surfaces.set(mat, mat.opacity);
  });
  let lastWeight = 1;

  /**
   * @param {number} charge  0..1 pump energy stored since the last Q-switch release
   * @param {number} flash   0..1 decaying giant-pulse flash
   * @param {number} pumpN   0..1 normalised pump power
   * @param {number} weight  0..1 hero presence
   */
  function animate(charge, flash, pumpN, weight) {
    if (lastWeight !== weight) {
      for (const [mat, base] of surfaces) mat.opacity = base * weight;
      lastWeight = weight;
    }
    flash *= weight;
    const store = 0.25 + 0.75 * charge * charge;
    const pumpLevel = (0.45 + 0.55 * pumpN) * weight;
    gain.crystalMat.emissiveIntensity = (0.18 + 0.9 * store) * pumpLevel + flash * 0.4;
    gain.glowMat.opacity = (0.12 + 0.55 * store) * pumpLevel + flash * 0.35;
    gain.light.intensity = (0.25 + 1.4 * store) * pumpLevel + flash * 1.2;
    pump.coneMat.uniforms.uOpacity.value = (0.05 + 0.08 * pumpN) * weight * (0.7 + 0.3 * charge);
    qs.discMat.emissiveIntensity = flash * 1.6 * weight;
    shg.exitMat.opacity = (0.22 + flash * 0.75) * weight;
    rayMat.uniforms.uOpacity.value = (0.1 + 0.03 * charge + flash * 0.05) * weight;
  }

  return { group, animate, mats };
}

/** Black M6 / 25 mm breadboard, lit only by the beam, the pump glow and a faint overhead falloff. */
export function createBreadboard() {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTint: { value: new THREE.Color(0x5ef08c) },
      uTint2: { value: new THREE.Color(0x5ef08c) },
      uPumpCol: { value: new THREE.Color(0xff2f45) },
      uBg: { value: new THREE.Color(0x030405) },
      uSplitX: { value: 99 },
      uSplitRange: { value: new THREE.Vector2(-0.35, 0.35) },
      uStartX: { value: -7.5 },
      uEndX: { value: 7.5 },
      uEndSoft: { value: 0.3 },
      uFlash: { value: 0 },
      uPump: { value: 0 },
      uPumpX: { value: HERO_LAYOUT.crystalX },
      uBeamGlow: { value: 1 },
      uWaistX: { value: 0.4 },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uTint, uTint2, uPumpCol, uBg;
      uniform vec2 uSplitRange;
      uniform float uSplitX, uStartX, uEndX, uEndSoft, uFlash, uPump, uPumpX, uBeamGlow, uWaistX;
      varying vec3 vWorld;
      void main() {
        vec2 p = vWorld.xz;
        float pitch = ${TABLE_PITCH};
        vec2 cell = (fract(p / pitch + vec2(0.5, 0.0)) - 0.5) * pitch;
        float d = length(cell);
        float aa = max(fwidth(d), 1e-4) * 1.3;
        float holeR = 0.05;
        float hole = 1.0 - smoothstep(holeR - aa, holeR + aa, d);
        float rim = (1.0 - smoothstep(holeR, holeR + 0.02 + aa, d)) * (1.0 - hole);

        float inX = smoothstep(uStartX - 0.3, uStartX + 0.3, p.x) * (1.0 - smoothstep(uEndX - uEndSoft, uEndX + 0.3, p.x));
        vec3 beamCol = mix(uTint, uTint2, smoothstep(uSplitX + uSplitRange.x, uSplitX + uSplitRange.y, p.x));
        float beamLight = exp(-p.y * p.y * 1.3) * inX;
        float streak = exp(-p.y * p.y * 60.0) * inX;
        float waistPool = exp(-((p.x - uWaistX) * (p.x - uWaistX) * 0.5 + p.y * p.y * 1.2));
        float pumpPool = exp(-((p.x - uPumpX) * (p.x - uPumpX) * 1.4 + p.y * p.y * 2.0)) * uPump;

        float overhead = 0.45 + 0.55 * exp(-dot(p - vec2(-1.6, -0.2), p - vec2(-1.6, -0.2)) * 0.035);
        vec3 surf = vec3(0.017, 0.019, 0.021) * overhead;
        vec3 lit = beamCol * (beamLight * (0.10 + uFlash * 0.55) + waistPool * 0.04) * uBeamGlow
                 + uPumpCol * pumpPool * 0.22;
        vec3 col = surf + lit * 0.5 + beamCol * streak * (0.035 + uFlash * 0.3) * uBeamGlow;
        col = mix(col, col * 0.12, hole);
        col += (vec3(0.045, 0.05, 0.055) * overhead + lit * 1.2) * rim * 0.55;

        float dist = length(vWorld - cameraPosition);
        float fade = exp(-pow(max(dist - 2.5, 0.0) * 0.105, 2.0));
        col = mix(uBg, col, fade);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(64, 40), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = HERO_LAYOUT.tableY;
  return { mesh, mat };
}

/** Very faint cold haze far behind the bench so dark mounts read as silhouettes. */
export function createBackHaze() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(0x1a262b) }, uIntensity: { value: 1 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 q = vUv - vec2(0.44, 0.36);
        float g = exp(-(q.x * q.x * 7.0 + q.y * q.y * 26.0));
        gl_FragColor = vec4(uColor * g * uIntensity, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(70, 22), mat);
  mesh.position.set(-1.5, 3.2, -11);
  mesh.renderOrder = -1;
  return { mesh, mat };
}
