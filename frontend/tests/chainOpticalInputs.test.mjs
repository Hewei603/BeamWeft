import assert from 'node:assert/strict';
import test from 'node:test';
import {chainOpticalInputRoles} from '../src/components/chainOpticalInputs.js';

function layout(uid, pathUids = []) {
  return {uid, kind:'layout', project:{
    system:{mode:'single_pass', wavelength_nm:741, elements:[]},
    incident_paths:pathUids.map(pathUid => ({uid:pathUid, wavelength_nm:741, elements:[]})),
  }};
}
const study = (uid, method, section) => ({uid, kind:'study', method, section});
const edge = (from_node, from_port, to_node, to_input) => ({from_node, from_port, to_node, to_input});
const link = (source, sourcePath, target, targetPath) => ({
  from:{node:source, path_uid:sourcePath, plane_uid:'exit'},
  to:{node:target, path_uid:targetPath, plane_uid:'entrance'},
});
const pathRoles = (roles, section, path = 'primary') => [...(roles.get(section)?.get(path) || [])];

test('geometric registration does not imply a propagated field on its target path', () => {
  const graph = {
    nodes:[layout('upstream', ['pump']), layout('downstream', ['reference', 'independent'])],
    physical_links:[link('upstream', 'primary', 'downstream', 'reference')],
  };
  const roles = chainOpticalInputRoles(graph);
  assert.deepEqual(pathRoles(roles, 'downstream', 'reference'), ['geometry-handoff']);
  assert.deepEqual(pathRoles(roles, 'downstream', 'independent'), []);
  assert.deepEqual(pathRoles(roles, 'downstream'), []);
  assert.deepEqual(pathRoles(roles, 'upstream', 'pump'), []);
  assert.deepEqual(chainOpticalInputRoles({nodes:[layout('single')]}), new Map());
});

test('an unresolved crystal still marks its reference and downstream local launch independently of wavelength', () => {
  const graph = {
    nodes:[
      layout('input', ['external']),
      layout('conversion', ['reference', 'unrelated']),
      layout('detector'),
      study('material', 'crystal_directional_conversion', 'conversion'),
      // The crystal length edge is authoritative when the stage's display association differs.
      study('pulse', 'resolved_crystal_pulse', 'input'),
      study('read', 'waveform_receiver_readout', 'detector'),
    ],
    edges:[
      edge('conversion', 'v1/primary/element/removed-crystal/length', 'material', 'length_mm'),
      edge('material', 'resolved_model', 'pulse', 'resolved_model'),
      edge('pulse', 'waveform', 'read', 'waveform'),
      edge('detector', 'v1/layout', 'read', 'layout'),
    ],
    physical_links:[
      link('input', 'primary', 'conversion', 'primary'),
      link('conversion', 'reference', 'detector', 'primary'),
    ],
  };
  const roles = chainOpticalInputRoles(graph);
  assert.deepEqual(pathRoles(roles, 'conversion'), ['geometry-handoff']);
  assert.deepEqual(pathRoles(roles, 'conversion', 'reference'), ['waveform-reference']);
  assert.deepEqual(pathRoles(roles, 'detector'), ['geometry-handoff', 'waveform-receiver']);
  assert.deepEqual(pathRoles(roles, 'conversion', 'unrelated'), []);
  assert.deepEqual(pathRoles(roles, 'input', 'external'), []);
});

test('typed receiver dependencies are recognized without a physical alignment', () => {
  const graph = {
    nodes:[
      layout('delivery', ['station-path', 'parallel']),
      study('wave', 'nonlinear_waveform_cascade', 'delivery'),
      {...study('read', 'waveform_receiver_readout', 'delivery'), inputs:{path_uid:'station-path'}},
    ],
    edges:[
      edge('delivery', 'v1/layout', 'read', 'layout'),
      edge('wave', 'waveform', 'read', 'waveform'),
    ],
  };
  const roles = chainOpticalInputRoles(graph);
  assert.deepEqual(pathRoles(roles, 'delivery', 'station-path'), ['waveform-receiver']);
  assert.deepEqual(pathRoles(roles, 'delivery', 'parallel'), []);
  assert.deepEqual(pathRoles(roles, 'delivery'), []);

  graph.edges.pop();
  graph.nodes[2].connections = {waveform:{run_id:41, port:'waveform'}};
  assert.deepEqual(pathRoles(chainOpticalInputRoles(graph), 'delivery', 'station-path'), ['waveform-receiver']);

  graph.edges[0].from_port = 'v1/primary/element/item/length';
  assert.deepEqual(chainOpticalInputRoles(graph), new Map());
});

test('waveform references follow the matched receiving route and leave an unrelated seed visible', () => {
  const graph = {
    nodes:[
      layout('amplifier', ['external-seed', 'exit-reference']),
      layout('delivery', ['detector-arm', 'seed-arm']),
      study('wave', 'nonlinear_waveform_cascade', 'amplifier'),
      {...study('read', 'waveform_receiver_readout', 'delivery'), inputs:{path_uid:'detector-arm'}},
    ],
    edges:[
      edge('amplifier', 'v1/layout', 'wave', 'layout'),
      edge('wave', 'waveform', 'read', 'waveform'),
      edge('delivery', 'v1/layout', 'read', 'layout'),
    ],
    physical_links:[
      link('amplifier', 'exit-reference', 'delivery', 'detector-arm'),
      link('amplifier', 'external-seed', 'delivery', 'seed-arm'),
    ],
  };
  const roles = chainOpticalInputRoles(graph);
  assert.deepEqual(pathRoles(roles, 'amplifier', 'exit-reference'), ['waveform-reference']);
  assert.deepEqual(pathRoles(roles, 'amplifier', 'external-seed'), []);
  assert.deepEqual(pathRoles(roles, 'delivery', 'detector-arm'), ['geometry-handoff', 'waveform-receiver']);
  assert.deepEqual(pathRoles(roles, 'delivery', 'seed-arm'), ['geometry-handoff']);
});

test('a bound Raman crystal keeps the actual Stokes seed visible and masks its generated output before a solve', () => {
  const graph = {
    nodes:[
      layout('crystal-bench', ['stokes-seed', 'stokes-exit']),
      layout('detector'),
      {...study('raman', 'nonlinear_waveform_cascade'),
        field_binding:{layout_uid:'crystal-bench',element_uid:'raman-crystal',stokes_path_uid:'stokes-seed'}},
      study('read', 'waveform_receiver_readout'),
    ],
    edges:[edge('raman', 'waveform', 'read', 'waveform'), edge('detector', 'v1/layout', 'read', 'layout')],
    physical_links:[link('crystal-bench', 'stokes-exit', 'detector', 'primary')],
  };
  const roles = chainOpticalInputRoles(graph);
  assert.deepEqual(pathRoles(roles, 'crystal-bench', 'stokes-seed'), []);
  assert.deepEqual(pathRoles(roles, 'crystal-bench', 'stokes-exit'), ['waveform-reference']);
  assert.deepEqual(pathRoles(roles, 'detector'), ['geometry-handoff', 'waveform-receiver']);
});

test('cross-section conversion links use the bound crystal route and avoid ambiguous source paths', () => {
  const seedLink = link('first-section', 'external-seed', 'next-section', 'external-seed');
  const graph = {
    nodes:[
      layout('first-section', ['converted-reference', 'external-seed']),
      layout('next-section', ['external-seed']),
      study('first', 'nonlinear_waveform_cascade', 'first-section'),
      study('material', 'crystal_directional_conversion', 'next-section'),
      study('next', 'resolved_crystal_pulse', 'next-section'),
    ],
    edges:[
      edge('first', 'waveform', 'next', 'waveform'),
      edge('material', 'resolved_model', 'next', 'resolved_model'),
      edge('next-section', 'v1/primary/element/crystal/length', 'material', 'length_mm'),
    ],
    physical_links:[link('first-section', 'converted-reference', 'next-section', 'primary'), seedLink],
  };
  const roles = chainOpticalInputRoles(graph);
  assert.deepEqual(pathRoles(roles, 'first-section', 'converted-reference'), ['waveform-reference']);
  assert.deepEqual(pathRoles(roles, 'first-section', 'external-seed'), []);
  seedLink.to.path_uid = 'primary';
  assert.deepEqual(pathRoles(chainOpticalInputRoles(graph), 'first-section', 'converted-reference'), []);
});
