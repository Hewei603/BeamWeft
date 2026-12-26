import test from 'node:test';
import assert from 'node:assert/strict';

import { buildOpticalBomRows, buildChainBomRows } from '../src/components/exportEngine.js';
import { savedPreview } from '../src/components/benchGeometry.js';
import {
  PALETTE_ITEMS,
  SYSTEM_TEMPLATES,
  canBypassElement,
  isElementBypassed,
  toggleElementBypass,
} from '../src/components/benchPresets.js';
import { reconcileSharedInteractions } from '../src/components/sharedInteractions.js';
import { initialScanAxes, reconcileScanAxes } from '../src/components/scanAxes.js';
import { isTabularAttachment } from '../src/components/studyResultValidity.js';
import { cursorBeamReadings } from '../src/components/benchCursorSamples.js';
import { crystalDescription, sectionRoleLabel } from '../src/components/crystalRecord.js';

test('DQ-P1-1: buildOpticalBomRows populates w_t_um/w_s_um from both live preview radii_mm and savedPreview baseline, plus thick_lens, aligned_lens_power, and material_indices', () => {
  const project = SYSTEM_TEMPLATES.find(t => t.id === 'folded_thermal').build();
  const cyl = { ...PALETTE_ITEMS.find(p => p.id === 'cylindrical_lens').build(), uid: 'cyl-1' };
  const thick = { ...PALETTE_ITEMS.find(p => p.id === 'lens_thick').build(), uid: 'thk-1' };
  const dispCrystal = {
    uid: 'disp-1',
    name: 'Nd:YAG 色散晶体',
    kind: 'space',
    length_mm: 6,
    n: null,
    medium_role: 'gain',
    index_reference: { model: 'Nd:YAG', wavelength_nm: 1030 },
  };
  project.system.elements.splice(3, 0, cyl, thick, dispCrystal);

  const count = project.system.elements.length;
  const fullSavedAnalysis = {
    mode: 'standing_wave',
    status: 'completed',
    material_indices: [{ path_uid: 'primary', element_uid: 'disp-1', model: 'Nd:YAG', n: 1.81633 }],
    planes: {
      tangential: {
        stable: true,
        m: 0.12,
        samples: [{ z_mm: 0, radius_mm: 0.22 }, { z_mm: 260, radius_mm: 0.31 }],
        elements: project.system.elements.map((e, i) => ({
          name: e.name,
          kind: e.kind,
          z_mm: i * 10,
          radius_mm: 0.2 + i * 0.015,
        })),
      },
      sagittal: {
        stable: true,
        m: 0.18,
        samples: [{ z_mm: 0, radius_mm: 0.21 }, { z_mm: 260, radius_mm: 0.29 }],
        elements: project.system.elements.map((e, i) => ({
          name: e.name,
          kind: e.kind,
          z_mm: i * 10,
          radius_mm: 0.18 + i * 0.012,
        })),
      },
    },
  };

  // 1. Saved revision baseline (savedPreview strips plane.elements into plane.radii_mm)
  const baseline = savedPreview(fullSavedAnalysis);
  assert.equal(baseline.planes.tangential.elements, undefined);
  const rowsFromSaved = buildOpticalBomRows(project, baseline);
  assert.equal(rowsFromSaved.length, count);
  for (let i = 0; i < count; i++) {
    assert.equal(rowsFromSaved[i].w_t_um, Number(((0.2 + i * 0.015) * 1000).toFixed(3)));
    assert.equal(rowsFromSaved[i].w_s_um, Number(((0.18 + i * 0.012) * 1000).toFixed(3)));
  }

  // 2. Live /optical-project/preview response (also only provides radii_mm)
  const livePreview = {
    mode: 'standing_wave',
    material_indices: fullSavedAnalysis.material_indices,
    planes: {
      tangential: { stable: true, radii_mm: project.system.elements.map((_, i) => 0.25 + i * 0.01) },
      sagittal: { stable: true, radii_mm: project.system.elements.map((_, i) => 0.24 + i * 0.01) },
    },
  };
  const rowsFromLive = buildOpticalBomRows(project, livePreview);
  assert.equal(rowsFromLive[0].w_t_um, 250);
  assert.equal(rowsFromLive[0].w_s_um, 240);

  // 3. Cylindrical lens, thick_lens, and dispersion index extraction
  const cylRow = rowsFromLive.find(r => r.name === '柱面镜');
  assert.match(String(cylRow.focal_mm), /100 \/ ∞/);
  const thickRow = rowsFromLive.find(r => r.name === '厚透镜');
  assert.equal(thickRow.radius_mm, '100 / -100');
  const dispRow = rowsFromLive.find(r => r.name === 'Nd:YAG 色散晶体');
  assert.equal(dispRow.n, 1.81633);

  // Chain BOM also formats thick_lens and cylindrical lens cleanly
  const chainRows = buildChainBomRows({
    nodes: [{ uid: 'st1', label: 'Stage 1', kind: 'layout', project }],
  });
  assert.equal(chainRows.find(r => r.name === '厚透镜').radius_mm, '100 / -100');
});

test('DQ-P1-3: element bypass blocks locked hardware, component_origin, and ring mirrors, restores shared_interactions, and recovers from project.assumptions across tabs/imports', () => {
  const tpl = SYSTEM_TEMPLATES.find(t => t.id === 'folded_thermal').build();

  // 1. Locked hardware blocked unless unlock=true
  const lockedProj = {
    ...tpl,
    parts: [{
      element_index: 3,
      ownership: 'owned',
      source: 'Stock #9',
      unknowns: [],
      locked_parameters: ['kind', 'focal_mm'],
    }],
  };
  assert.equal(canBypassElement(lockedProj, 3, false), false);
  assert.equal(canBypassElement(lockedProj, 3, true), true);

  // 2. component_origin elements blocked
  const compOriginProj = {
    ...tpl,
    system: {
      ...tpl.system,
      elements: tpl.system.elements.map((el, i) =>
        i === 3 ? { ...el, component_origin: { instance_uid: 'inst-1', model_revision_id: 2, version: 1, name: 'Mod', ordinal: 1 } } : el
      ),
    },
  };
  assert.equal(canBypassElement(compOriginProj, 3, false), false);

  // 3. Ring cavity mirrors blocked from bypass
  const ringProj = {
    title: 'Ring',
    system: {
      mode: 'ring',
      wavelength_nm: 1064,
      elements: [
        { uid: 'rm1', name: 'M1', kind: 'mirror', radius_mm: 100, aoi_deg: 12 },
        { uid: 'rs1', name: 'Arm', kind: 'space', length_mm: 120, n: 1, index_reference: { model: 'air' } },
      ],
    },
    parts: [],
  };
  assert.equal(canBypassElement(ringProj, 0, false), false);

  // 4. Folding mirror shared_interactions snapshot & restore + cross-tab project.assumptions recovery
  const foldMirrorUid = tpl.system.elements[5].uid; // 14° folding mirror M2
  const withPump = {
    ...tpl,
    incident_paths: [{
      uid: 'pump-arm',
      name: '808 nm Pump',
      wavelength_nm: 808,
      target_uid: tpl.system.elements[0].uid,
      through_uid: tpl.system.elements[6].uid,
      shared_interactions: {
        [tpl.system.elements[0].uid]: 'transmit_thin',
        [foldMirrorUid]: 'reflect',
      },
      elements: [],
    }],
  };

  const bypassedRaw = toggleElementBypass(withPump, 5);
  // OpticalProject.edit runs reconcileSharedInteractions, which trims M2 while it is a space
  const bypassed = reconcileSharedInteractions(withPump, bypassedRaw);
  assert.equal(bypassed.incident_paths[0].shared_interactions[foldMirrorUid], undefined);
  assert.ok(bypassed.assumptions.some(line => line.includes(foldMirrorUid)));

  // Simulate importing saved project on a fresh machine with a new UID not yet in in-memory bypassMemory
  const importedUid = 'fresh-imported-fold-uid';
  const importedAssumptions = bypassed.assumptions.map(line => line.replaceAll(foldMirrorUid, importedUid));
  const importedProject = {
    ...bypassed,
    assumptions: importedAssumptions,
    system: {
      ...bypassed.system,
      elements: bypassed.system.elements.map((el, i) => (i === 5 ? { ...el, uid: importedUid } : el)),
    },
  };
  assert.equal(isElementBypassed(importedProject.system.elements[5], importedProject), true);
  assert.equal(canBypassElement(importedProject, 5), true);

  const restored = toggleElementBypass(importedProject, 5);
  assert.equal(restored.system.elements[5].kind, 'mirror');
  assert.equal(restored.system.elements[5].radius_mm, 200);
  assert.equal(restored.incident_paths[0].shared_interactions[importedUid], 'reflect');
  assert.equal(restored.assumptions.some(line => line.includes(importedUid)), false);
});

test('DQ-P1-4: isTabularAttachment accepts tabular files and rejects binary/image attachments', () => {
  assert.equal(isTabularAttachment({ id: 1, filename: 'lab_power_mw.csv', mime_type: 'text/csv' }), true);
  assert.equal(isTabularAttachment({ id: 2, filename: 'iso11146_caustic.tsv' }), true);
  assert.equal(isTabularAttachment({ id: 3, filename: 'readings.xlsx' }), true);
  assert.equal(isTabularAttachment({ id: 4, filename: 'gaussian_spot_8bit.png', mime_type: 'image/png' }), false);
  assert.equal(isTabularAttachment({ id: 5, filename: 'synthetic_16bit.tif', mime_type: 'image/tiff' }), false);
  assert.equal(isTabularAttachment({ id: 6, filename: 'beam_profile.npy', mime_type: 'application/octet-stream' }), false);
  assert.equal(isTabularAttachment({ id: 7, filename: 'camera.pgm' }), false);
  assert.equal(isTabularAttachment({ id: 8, filename: 'bundle.beamweft' }), false);
});

test('DQ-P1-10: reconcileScanAxes snaps away from removed parameter when dispersion model is bound', () => {
  const catalog = {
    parameters: { length_mm: '长度 / mm', n: '折射率 n', radius_mm: '曲率 R / mm' },
    bounds: { length_mm: { minimum: 0 }, n: { minimum: 1, maximum: 5 }, radius_mm: {} },
    models: {
      space: { parameters: ['length_mm', 'n'] },
      mirror: { parameters: ['radius_mm'] },
    },
    devices: {},
  };
  const project = {
    system: {
      mode: 'single_pass',
      elements: [{ uid: 's1', name: 'Glass', kind: 'space', length_mm: 20, n: 1.5 }],
    },
    parts: [],
  };
  const initial = initialScanAxes(catalog, project);
  const userSelectedN = [{ element_index: 0, parameter: 'n', start: 1.4, stop: 1.6, count: 21 }, initial[1]];

  // Now bind dispersion model N-BK7 -> 'n' is no longer scannable
  const boundProject = {
    ...project,
    system: {
      ...project.system,
      elements: [{ uid: 's1', name: 'Glass', kind: 'space', length_mm: 20, n: null, index_reference: { model: 'N-BK7', wavelength_nm: 1064 } }],
    },
  };
  const reconciled = reconcileScanAxes(catalog, boundProject, userSelectedN);
  assert.equal(reconciled[0].parameter, 'length_mm');
  assert.equal(reconciled[0].element_index, 0);
  assert.ok(reconciled[0].start < reconciled[0].stop);

  // Empty elements returns [null, null]
  assert.deepEqual(reconcileScanAxes(catalog, { system: { elements: [] }, parts: [] }, reconciled), [null, null]);
});

test('DQ-P1-12: cursorBeamReadings and crystalDescription support English UI translator without breaking default Chinese', () => {
  const enUi = (_zh, en) => en;
  const rowsEn = cursorBeamReadings(null, 'standing_wave', { uid: 'p1', tangential: { m2: 1 } }, 0, enUi);
  assert.equal(rowsEn[0].name, 'Cavity mode');
  assert.equal(rowsEn[1].name, 'Incident beam');

  const crystal = {
    crystal_spec: {
      overall_length_mm: 10,
      segments: [{ material: 'Nd:YAG', role: 'gain', length_mm: 8, uncertain: true }],
    },
  };
  assert.equal(sectionRoleLabel('gain', enUi), 'Gain section');
  const descEn = crystalDescription(crystal, enUi);
  assert.match(descEn, /Gain section/);
  assert.match(descEn, /Recorded length 10 mm/);
  assert.doesNotMatch(descEn, /增益段|登记总厚度/);
});
