import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PALETTE_CATEGORIES,
  PALETTE_ITEMS,
  SYSTEM_TEMPLATES,
  appendElementGroup,
  attachFrontPumpArm,
  canBypassElement,
  duplicateOptic,
  filterPaletteItems,
  firstElementShiftControl,
  isElementBypassed,
  shiftFirstElementGap,
  toggleElementBypass,
} from '../src/components/benchPresets.js';
import { benchLayout } from '../src/components/benchGeometry.js';
import { emittingSource, isSourceActive, unspecifiedSource } from '../src/components/mainBeamSource.js';

const ALLOWED_ELEMENT_KEYS = new Set([
  'uid', 'component_origin', 'index_reference', 'medium_role', 'name',
  'clear_aperture', 'kind', 'prescription', 'length_mm', 'n', 'focal_mm',
  'radius_mm', 'aoi_deg', 'brewster', 'substrate_n', 'front_radius_mm',
  'back_radius_mm', 'gradient_per_mm', 'matrix_t', 'matrix_s',
]);
const ALLOWED_KINDS = new Set(['space', 'lens', 'mirror', 'thick_lens', 'grin', 'matrix', 'registered']);

test('all palette items and system templates strictly adhere to OpticalElement schema', () => {
  assert.equal(PALETTE_CATEGORIES.length, 7);
  assert.ok(PALETTE_ITEMS.length >= 25);
  assert.equal(SYSTEM_TEMPLATES.length, 5);

  for (const item of PALETTE_ITEMS) {
    if (item.build) {
      const el = item.build();
      assert.ok(ALLOWED_KINDS.has(el.kind), `${item.id} has valid kind ${el.kind}`);
      for (const key of Object.keys(el)) {
        assert.ok(ALLOWED_ELEMENT_KEYS.has(key), `${item.id} has unexpected field ${key}`);
      }
      if (el.kind === 'registered') {
        assert.ok(el.prescription?.study, `${item.id} prescription needs study`);
        assert.ok(el.prescription?.version, `${item.id} prescription needs version`);
        assert.ok(el.prescription?.provider, `${item.id} prescription needs provider`);
        assert.equal(el.prescription?.method, undefined, `${item.id} prescription must not use legacy method key`);
      }
    }
    if (item.buildElements) {
      for (const el of item.buildElements()) {
        assert.ok(ALLOWED_KINDS.has(el.kind), `${item.id} child has valid kind ${el.kind}`);
        for (const key of Object.keys(el)) {
          assert.ok(ALLOWED_ELEMENT_KEYS.has(key), `${item.id} child has unexpected field ${key}`);
        }
      }
    }
  }

  for (const tpl of SYSTEM_TEMPLATES) {
    const project = tpl.build();
    assert.ok(project.system.elements.length >= 3, `${tpl.id} builds at least 3 elements`);
    for (const el of project.system.elements) {
      assert.ok(ALLOWED_KINDS.has(el.kind), `${tpl.id} element ${el.name} has valid kind`);
      for (const key of Object.keys(el)) {
        assert.ok(ALLOWED_ELEMENT_KEYS.has(key), `${tpl.id} element ${el.name} has unexpected field ${key}`);
      }
    }
    for (const plane of project.observation_planes || []) {
      assert.ok(['element_depth', 'fixed_z'].includes(plane.position_reference));
    }
    for (const path of project.incident_paths || []) {
      assert.ok(path.shared_interactions !== undefined);
      assert.equal(path.shared_actions, undefined);
    }
  }
});

test('emittingSource and isSourceActive distinguish live emitting beams from unspecified drafts', () => {
  const off = unspecifiedSource();
  assert.equal(isSourceActive({ mode: 'single_pass', source: off }), false);

  const on = emittingSource({ radius_mm: 0.4, m2: 1.1 });
  assert.equal(isSourceActive({ mode: 'single_pass', source: on }), true);
  assert.equal(on.tangential.radius_mm, 0.4);
  assert.equal(on.tangential.m2, 1.1);
  assert.equal(on.tangential.wavefront, 'waist');
});

test('firstElementShiftControl unlocks cavity M1 spacing without mutating benchGeometry contracts', () => {
  const tpl = SYSTEM_TEMPLATES.find(t => t.id === 'folded_thermal');
  const project = tpl.build();
  const { positions } = benchLayout(project);
  const ctrl = firstElementShiftControl(project, positions);
  assert.equal(ctrl.kind, 'first_gap');
  assert.equal(ctrl.value, 12);

  const shifted = shiftFirstElementGap(project, ctrl, 25);
  assert.equal(shifted.system.elements[1].length_mm, 25);
});

test('toggleElementBypass produces StrictInput-valid air space and restores exact snapshot', () => {
  const tpl = SYSTEM_TEMPLATES.find(t => t.id === 'folded_thermal');
  const project = tpl.build();
  // End mirror cannot be bypassed in standing-wave cavity
  assert.equal(canBypassElement(project, 0), false);
  // Thermal lens (index 3) can be bypassed
  assert.equal(canBypassElement(project, 3), true);
  const originalLens = project.system.elements[3];
  assert.equal(originalLens.kind, 'lens');
  assert.equal(originalLens.focal_mm, 180);

  const bypassed = toggleElementBypass(project, 3);
  const bypassedEl = bypassed.system.elements[3];
  assert.equal(bypassedEl.kind, 'space');
  assert.equal(bypassedEl.n, 1);
  assert.equal(isElementBypassed(bypassedEl), true);
  for (const key of Object.keys(bypassedEl)) {
    assert.ok(ALLOWED_ELEMENT_KEYS.has(key), `bypassed element must not contain extra key ${key}`);
  }

  const restored = toggleElementBypass(bypassed, 3);
  const restoredEl = restored.system.elements[3];
  assert.equal(restoredEl.kind, 'lens');
  assert.equal(restoredEl.focal_mm, 180);
  assert.equal(isElementBypassed(restoredEl), false);
});

test('duplicateOptic, appendElementGroup, and attachFrontPumpArm preserve cavity integrity', () => {
  const plano = SYSTEM_TEMPLATES.find(t => t.id === 'plano_concave').build();
  const dup = duplicateOptic(plano, 2); // Duplicate OC inserts before end mirror
  assert.equal(dup.system.elements.length, 4);
  assert.equal(dup.system.elements.at(-1).name, '输出镜 OC');

  const combo = PALETTE_ITEMS.find(i => i.id === 'combo_telescope');
  const expanded = appendElementGroup(plano, combo.buildElements());
  assert.equal(expanded.system.elements.length, 6);
  assert.equal(expanded.system.elements.at(-1).name, '输出镜 OC');

  const pumped = attachFrontPumpArm(plano, plano.system.elements[0].uid);
  assert.equal(pumped.project.incident_paths.length, 1);
  assert.equal(pumped.project.incident_paths[0].wavelength_nm, 808);
  assert.equal(pumped.project.incident_paths[0].shared_interactions[plano.system.elements[0].uid], 'transmit_thin');
});

test('filterPaletteItems matches Chinese and English optics aliases including 反射镜, 腔镜, 透镜, 晶体', () => {
  const mirrors = filterPaletteItems(PALETTE_ITEMS, { query: '反射镜' });
  const mirrorIds = mirrors.map(i => i.id);
  for (const id of ['mirror_flat', 'mirror_concave', 'mirror_convex', 'mirror_oc', 'custom_dichroic']) {
    assert.ok(mirrorIds.includes(id), `expected 反射镜 search to match ${id}`);
  }

  for (const [term, expectedId] of [
    ['腔镜', 'mirror_concave'],
    ['镜片', 'plate'],
    ['透镜', 'lens_thin'],
    ['晶体', 'gain_crystal'],
    ['mirror', 'mirror_flat'],
    ['lens', 'lens_thick'],
    ['crystal', 'nonlinear_crystal'],
  ]) {
    const matched = filterPaletteItems(PALETTE_ITEMS, { query: term });
    assert.ok(matched.some(item => item.id === expectedId), `query "${term}" should match ${expectedId}`);
  }
});
