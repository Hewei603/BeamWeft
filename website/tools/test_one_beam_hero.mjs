import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createResonatorHero, HERO_LAYOUT as layout, HERO_CAVITY } from './one-beam-hero-v3.js';

// Test the actual merged meshes without a DOM, GPU or renderer.
const { group, mats, animate } = createResonatorHero();
group.updateMatrixWorld(true);
const mm = 15 / 1000;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} differs from ${b}`);

function shoot(origin, direction) {
  return new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction))
    .intersectObject(group, true);
}

test('the cavity centre and mirror spacing agree with the thermal model', () => {
  near(layout.ocX - layout.hrX, HERO_CAVITY.lengthMm * mm);
  near(layout.crystalX, (layout.hrX + layout.ocX) / 2);
});

test('the LBO oven passes rays in both directions across a 4 mm clear aperture', () => {
  for (const dir of [-1, 1]) {
    const x = layout.shgX - dir * 0.36;
    for (const [y, z] of [[0, 0], [0, 0.029], [-0.029, 0], [0.0205, 0.0205]]) {
      const hits = shoot([x, y, z], [dir, 0, 0]).filter(hit => hit.distance < 0.72);
      assert.ok(hits.some(hit => hit.object.name === 'LBO'));
      assert.ok(hits.every(hit => hit.object.material.opacity < 1));
      const exit = hits.find(hit => hit.object.material.blending === THREE.AdditiveBlending);
      near(exit.point.x, layout.shgExitX);
    }
    const [ring] = shoot([x, 0.05, 0], [dir, 0, 0]);
    assert.equal(ring.object.material, mats.steel);
    near(Math.abs(ring.point.x - layout.shgX), layout.shgExitX - layout.shgX);
  }
});

test('twelve mounting bolts sit on the threaded grid and no cable penetrates the table', () => {
  const pitch = 25 * mm;
  const steel = group.children.find(child => child.material === mats.steel);
  // Each cap has a centre vertex on its lower face, where it touches the foot.
  const pos = steel.geometry.attributes.position;
  const centres = new Map();
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(pos.getY(i) - (layout.tableY + 0.05)) > 1e-5) continue;
    const x = pos.getX(i), z = pos.getZ(i);
    const ix = Math.round(x / pitch), iz = Math.round(z / pitch - 0.5);
    if (Math.abs(x - ix * pitch) < 1e-5 && Math.abs(z - (iz + 0.5) * pitch) < 1e-5) {
      centres.set(`${ix},${iz}`, [x, z]);
    }
  }
  assert.equal(centres.size, 12);
  for (const [x, z] of centres.values()) {
    const [foot] = shoot([x, layout.tableY - 0.1, z], [0, 1, 0]);
    assert.equal(foot.object.material, mats.black);
    near(foot.point.y, layout.tableY);
  }
  const cables = group.children.find(child => child.material === mats.rubber);
  const low = new THREE.Box3().setFromObject(cables).min.y;
  assert.ok(low >= layout.tableY - 1e-5 && low < layout.tableY + 0.002);
});

test('scroll fade leaves the mounts fixed and restores the original material opacity', () => {
  const lbo = group.getObjectByName('LBO');
  const alpha = lbo.material.opacity;
  const before = new THREE.Box3().setFromObject(group);
  animate(0.8, 0, 0.6, 0.5);
  near(mats.black.opacity, 0.5);
  near(lbo.material.opacity, alpha * 0.5);
  assert.ok(before.equals(new THREE.Box3().setFromObject(group)));
  animate(0.8, 0, 0.6, 1);
  near(mats.black.opacity, 1);
  near(lbo.material.opacity, alpha);
});
