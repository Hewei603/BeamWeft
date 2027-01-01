import test from 'node:test';
import assert from 'node:assert/strict';
import {benchExportSnapshot, chainExportSnapshot, exportableDiagram} from '../src/components/exportSnapshot.js';
import {exportBomCsv, exportEngineeringReportHtml} from '../src/components/exportEngine.js';
import {canBypassElement, isElementBypassed, toggleElementBypass} from '../src/components/benchPresets.js';

const en = (_, text) => text;
const project = (focal = 50) => ({
  title: 'Bench',
  system: {mode:'single_pass', wavelength_nm:1064, elements:[
    {uid:'L1', name:'Lens', kind:'lens', focal_mm:focal},
  ]},
  assumptions:['Measured setup'],
});
const locked = draft => ({...draft, parts:[{element_index:0, locked_parameters:['kind','focal_mm']}]});

test('bypassing one project leaves same-UID optics in another project and its locks intact', () => {
  const a = project(), b = locked(project(175));
  const bypassed = toggleElementBypass(a, 0);
  assert.equal(isElementBypassed(b.system.elements[0], b), false);
  assert.equal(canBypassElement(b, 0), false);
  assert.equal(toggleElementBypass(b, 0), b);
  const bypassedB = toggleElementBypass(b, 0, true);
  assert.equal(canBypassElement(bypassedB, 0), false);
  assert.equal(toggleElementBypass(bypassedB, 0), bypassedB);
  assert.deepEqual(toggleElementBypass(bypassedB, 0, true), b);
  assert.deepEqual(toggleElementBypass(bypassed, 0), a);
});

test('undo, re-bypass in a fork and reloading the old revision restore independent snapshots', () => {
  const initial = project(), fork = project(-90);
  const beforeUndo = toggleElementBypass(initial, 0);
  assert.equal(isElementBypassed(initial.system.elements[0], initial), false);
  const other = toggleElementBypass(fork, 0);
  const reopened = JSON.parse(JSON.stringify(beforeUndo));
  reopened.system.elements[0].index_reference.wavelength_nm = 1064;
  assert.deepEqual(toggleElementBypass(reopened, 0), initial);
  assert.deepEqual(toggleElementBypass(other, 0), fork);
  assert.deepEqual(toggleElementBypass(beforeUndo, 0), initial);
});

test('restore requires a matching placeholder, unique intact record and permitted target', () => {
  const saved = toggleElementBypass(project(), 0);
  const line = saved.assumptions.at(-1);
  for (const assumptions of [[], [line, line], [line.slice(0,-3)], [line.replace('"uid":"L1"', '"uid":"other"')]]) {
    const damaged = {...saved, assumptions};
    assert.equal(canBypassElement(damaged, 0), false);
    assert.equal(toggleElementBypass(damaged, 0), damaged);
  }
  const replacement = {...project(230), assumptions:saved.assumptions};
  assert.equal(isElementBypassed(replacement.system.elements[0], replacement), false);
  const tagged = globalThis.structuredClone(saved);
  tagged.system.elements[0].component_origin = {instance_uid:'M1'};
  assert.equal(toggleElementBypass(tagged, 0, true), tagged);
  const moved = globalThis.structuredClone(saved);
  moved.system.elements[0].length_mm = 15;
  assert.equal(toggleElementBypass(moved, 0), moved);
});

test('bench report and BOM use only current readings and label a draft separately from its saved parent', () => {
  const result = {planes:{tangential:{radii_mm:[0.212]}, sagittal:{radii_mm:[0.307]}}};
  const base = {draft:project(), revision:12, result};
  const saved = benchExportSnapshot(base, en);
  assert.equal(saved.tag, 'rev12');
  assert.equal(saved.bomRows[0].w_t_um, 212);
  const edited = {...base, draft:project(-27), needsPreview:true, dirty:true};
  for (const conditions of [{result:undefined}, {result:null}, {pending:true}]) {
    const snapshot = benchExportSnapshot({...edited,...conditions}, en);
    assert.equal(snapshot.tag, 'draft-design');
    assert.doesNotMatch(snapshot.source, /#12/);
    assert.equal(snapshot.bomRows[0].focal_mm, -27);
    assert.equal(snapshot.bomRows[0].w_t_um, '');
    assert.equal(snapshot.bomRows[0].w_s_um, '');
    assert.ok(!snapshot.analysis);
  }
  const preview = benchExportSnapshot({...edited, result:{planes:{tangential:{radii_mm:[0.411]}}}}, en);
  assert.equal(preview.tag, 'draft-preview');
  assert.equal(preview.bomRows[0].w_t_um, 411);
  assert.equal(preview.bomRows[0].w_s_um, '');
});

test('bench and chain BOMs include each incident optic once, scoped to its own path', () => {
  const draft=project();
  draft.incident_paths=['north','south'].map((uid,i)=>({uid,target_uid:'L1',through_uid:'L1',elements:[
    {uid:'air',kind:'space',length_mm:8+i},{uid:'L1',kind:'lens',focal_mm:20+i},
  ]}));
  draft.incident_paths.push({uid:'direct',target_uid:'L1',through_uid:'L1'});
  const result={planes:{tangential:{radii_mm:[0.2]}},material_indices:[
    {path_uid:'north',element_uid:'air',n:1.0002},{path_uid:'south',element_uid:'air',n:1.0003},
  ]};
  const graph={nodes:[{kind:'layout',label:'Train',uid:'unit',project:draft}]};
  for(const [stage,rows] of [['Bench',benchExportSnapshot({draft,result},en).bomRows],
    ['Train',chainExportSnapshot({graph},en).bomRows]]){
    assert.equal(rows.length,5);
    assert.deepEqual(rows.filter(r=>r.kind==='lens').map(r=>[r.stage,r.z_start_mm,r.focal_mm]),[
      [stage,0,50],[stage+' / north',8,20],[stage+' / south',9,21],
    ]);
    assert.equal(rows[0].w_t_um,stage==='Bench'?200:'');
    assert.deepEqual([rows[1].n,rows[3].n],stage==='Bench'?[1.0002,1.0003]:['','']);
    assert.ok(rows.slice(1).every(r=>r.w_t_um===''));
  }
});

test('chain design export excludes old execution, receiver and receipt metadata after editing or save-only', () => {
  const graph = {nodes:[{kind:'layout', uid:'path', project:project()}, {uid:'receiver', inputs:{wavelength_nm:532}}]};
  const run = {chain_id:18,id:25,status:'completed',nodes:[{uid:'receiver', outputs:{
    energy_j:{port:{quantity:'optics.time-window-energy'},value:0.05},
  }}]};
  const original = chainExportSnapshot({graph,head:18,run}, en);
  assert.equal(original.tag, 'v18-run25');
  assert.equal(original.receivers[0].energyJ, 0.05);
  const changed = {nodes:[{kind:'layout', uid:'path', project:project(200)}]};
  for (const [state,tag] of [
    [{head:18, dirty:true}, 'draft-design'], [{head:18, pending:true}, 'draft-design'],
    [{head:19}, 'v19-design'], [{head:null}, 'draft-design'],
  ]) {
    const snapshot = chainExportSnapshot({graph:changed,run,...state}, en);
    assert.equal(snapshot.tag, tag);
    assert.equal(snapshot.run, null);
    assert.deepEqual(snapshot.receivers, []);
    assert.doesNotMatch(snapshot.source, /#25|#18/);
    assert.equal(snapshot.bomRows[0].focal_mm, 200);
  }
});

test('previous curves and pending section previews cannot be captured by SVG, PNG or report export', () => {
  const svg = {closest:()=>null, querySelector:()=>null};
  assert.equal(exportableDiagram(svg), svg);
  assert.equal(exportableDiagram({...svg,closest:()=>({})}), null);
  assert.equal(exportableDiagram({...svg,querySelector:()=>({})}), null);
  assert.equal(exportableDiagram(null), null);
});

function networkBench({mixed = false, wavelength = 532} = {}) {
  const draft = project();
  if (!mixed) draft.system.elements = [];
  draft.network = {
    wavelength_nm:wavelength,
    components:[{uid:'one'}, {uid:'two'}],
    links:[{a:{component:'one',port:'3'}, b:{component:'two',port:'1'}}],
  };
  const result = {
    status:'completed',
    planes:{tangential:{radii_mm:[0.218]}},
    network:{wavelength_nm:wavelength ?? draft.system.wavelength_nm, status:'partial'},
  };
  const diagram = {closest:()=>null, querySelector:()=>null};
  const path = mixed ? {...diagram} : null;
  const root = {querySelector:selector => ({
    'svg.port-diagram':diagram, 'svg.bench-svg':path,
  })[selector] ?? null};
  return {inputs:{draft,revision:42,result,networkView:true},root,diagram,path};
}

test('pure and mixed networks target the port SVG itself, independent of sequential path data', () => {
  for (const mixed of [false, true]) {
    const {inputs,root,diagram,path} = networkBench({mixed});
    const network = benchExportSnapshot(inputs, en);
    assert.equal(network.hasContent, true);
    assert.equal(network.getDiagram(root), diagram);
    assert.deepEqual(network.bomRows, []);
    assert.match(network.networkReport.subtitle, /Port network.*532 nm/);
    assert.deepEqual(network.networkReport.kpis.map(k=>k.value), ['532 nm','2','1','partial']);
    const ordered = benchExportSnapshot({...inputs,networkView:false}, en);
    assert.equal(ordered.hasContent, mixed);
    assert.equal(ordered.getDiagram(root), path);
    assert.equal(ordered.networkReport, null);
    assert.notEqual(ordered.tag, network.tag);
    if (mixed) assert.equal(ordered.bomRows[0].w_t_um, 218);
  }
});

test('network exports inherit wavelength only when omitted and never borrow pending or mismatched readings', () => {
  const {inputs,root,diagram} = networkBench({mixed:true,wavelength:null});
  const saved = benchExportSnapshot(inputs, en);
  assert.equal(saved.getDiagram(root), diagram);
  assert.match(saved.networkReport.subtitle,/1064 nm/);
  for (const changes of [
    {pending:true}, {result:null}, {result:{status:'completed'}},
    {result:{network:{status:'completed', wavelength_nm:532}}},
  ]) {
    const snapshot = benchExportSnapshot({...inputs,...changes}, en);
    assert.equal(snapshot.getDiagram(root), null);
    assert.equal(snapshot.networkReport.kpis.at(-1).value, 'No current readings');
    assert.deepEqual(snapshot.bomRows, []);
  }
  const empty = benchExportSnapshot({...inputs,draft:project()}, en);
  assert.equal(empty.hasContent, false);
  assert.equal(empty.getDiagram(root), null);
  diagram.closest = () => diagram;
  assert.equal(saved.getDiagram(root), null);
});

test('a serialization failure cannot silently produce a successful report without the requested diagram', () => {
  const brokenSvg = {cloneNode(){throw Error('diagram serialization failed');}};
  assert.throws(()=>exportEngineeringReportHtml({title:'Network',svgElement:brokenSvg}), /diagram serialization failed/);
});

test('downloaded BOM identifies the data source on every row, including design-only drafts', async t => {
  const snapshot = benchExportSnapshot({draft:project(),dirty:true}, en);
  let downloaded;
  t.mock.method(globalThis.URL, 'createObjectURL', blob => {downloaded = blob; return 'blob:test';});
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const originalDocument = globalThis.document;
  globalThis.document = {createElement:()=>({click(){}})};
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  exportBomCsv(snapshot.bomRows, 'test', 'en', snapshot.source);
  const [header,row] = (await downloaded.text()).split('\r\n');
  assert.match(header, /w_S \(um\),Source$/);
  assert.ok(row.endsWith(',,,"'+snapshot.source+'"'));
});
