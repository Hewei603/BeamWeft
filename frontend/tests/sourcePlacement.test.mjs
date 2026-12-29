import assert from 'node:assert/strict';
import test from 'node:test';
import {appendOptic, emptyProject, starterProject} from '../src/components/benchGeometry.js';
import {filterPaletteItems, PALETTE_ITEMS} from '../src/components/benchPresets.js';
import {withIncidentWavelength} from '../src/components/sharedMedium.js';
import {changeMainBeam, injectedSourceSpec, injectedSourceStudy, placeSource} from '../src/components/sourcePlacement.js';

const settings = {
  wavelength_nm: 976.5, power_w: 7.1, length_mm: 145,
  source: {tangential:{radius_mm:.32, wavefront:'waist',m2:1.7}, sagittal:{radius_mm:.27,wavefront:'waist',m2:1.3}},
};

test('source category starts with a standalone source and separates the pump assembly',()=>{
  const cards = filterPaletteItems(PALETTE_ITEMS,{category:'sources',query:'泵浦'});
  assert.equal(cards[0].action,'custom_source');
  assert.ok(!cards.some(item=>item.action==='attach_pump'));
  assert.ok(filterPaletteItems(PALETTE_ITEMS,{category:'combos'}).some(item=>item.action==='attach_pump'));
});

test('a custom pump starts a single-pass path with a lossless gap, no gain or resonator',()=>{
  const empty=emptyProject();
  const {project}=placeSource(empty,settings);
  assert.equal(empty.system.elements.length,0);
  assert.equal(project.system.mode,'single_pass');
  assert.equal(project.system.wavelength_nm,settings.wavelength_nm);
  assert.deepEqual(project.system.source,settings.source);
  assert.deepEqual(project.system.elements.map(e=>[e.kind,e.length_mm,e.n]),[['space',145,1]]);
  const [stage]=project.single_pass_power.stages;
  assert.equal(stage.element_uid,project.system.elements[0].uid);
  assert.equal(stage.law.retained.low,1);
  assert.equal(project.single_pass_power.input_w.low,7.1);
  const next=appendOptic(project,{kind:'lens',focal_mm:40,name:'lens'});
  assert.deepEqual(next.system.source,settings.source);
  assert.equal(next.system.elements.length,2);
  assert.equal(next.single_pass_power.stages.length,1,'a new lens has no assumed transmission');
  const tuned=changeMainBeam(project,{...project.system,wavelength_nm:915});
  assert.equal(tuned.single_pass_power.wavelength_nm,915);
  const saved=JSON.parse(JSON.stringify(project));
  saved.single_pass_power.stages[0].law.retained.basis='measured';
  assert.equal(changeMainBeam(saved,tuned.system).single_pass_power.wavelength_nm,976.5);
});

test('a new incident pump on an existing resonator preserves cavity mode, shapes and independent inputs',()=>{
  const host=starterProject('standing_wave');
  const before=JSON.parse(JSON.stringify(host));
  const target_uid=host.system.elements[1].uid;
  const {project,pathUid}=placeSource(host,{...settings,target_uid});
  assert.deepEqual(host,before);
  assert.deepEqual(project.system,host.system);
  const path=project.incident_paths[0];
  assert.equal(path.uid,pathUid);
  assert.equal(path.target_uid,target_uid);
  assert.deepEqual(path.sagittal,settings.source.sagittal);
  assert.deepEqual(path.elements.map(e=>e.kind),['space']);
  assert.equal(path.power_budget.stages[0].scope,'arm');
  assert.equal(withIncidentWavelength(path,1030).power_budget.wavelength_nm,1030);
  assert.equal(placeSource(host,{...settings,main:true}),null);
  assert.equal(placeSource(host,{...settings,target_uid:'missing'}),null);
});

test('an unlit path can take a main source without moving its existing optics',()=>{
  const host=appendOptic(emptyProject(),{kind:'lens',focal_mm:70,name:'lens'});
  const {project}=placeSource(host,{...settings,main:true});
  assert.deepEqual(project.system.elements,host.system.elements);
  assert.deepEqual(project.system.source,settings.source);
  assert.deepEqual(project.single_pass_power.stages,[]);
  const tuned=changeMainBeam(project,{...project.system,wavelength_nm:919});
  assert.equal(tuned.single_pass_power.wavelength_nm,919);
  assert.equal(tuned.single_pass_power.input_w.low,settings.power_w);
  assert.equal(project.single_pass_power.wavelength_nm,settings.wavelength_nm);
  assert.deepEqual(tuned.system.elements,host.system.elements);
});

test('a source with no loss entries preserves a calibrated, cited or interval power after tuning',()=>{
  const host=appendOptic(emptyProject(),{kind:'lens',focal_mm:45,name:'L'});
  const {project}=placeSource(host,{...settings,main:true});
  for(const provenance of [{basis:'measured'},{basis:'datasheet'},{basis:'calculated'},{high:8},{source:'logbook'}]){
    const single_pass_power={...project.single_pass_power,input_w:{low:settings.power_w,...provenance}};
    const tuned=changeMainBeam({...project,single_pass_power},{...project.system,wavelength_nm:919});
    assert.equal(tuned.single_pass_power,single_pass_power);
  }
});

test('injected source uses a single editable CW power and never overrides a linked calculation',()=>{
  const spec=injectedSourceSpec(settings,'arbitrary wavelength');
  assert.equal(spec.project.single_pass_power,null);
  assert.equal(spec.inputs.power_w,settings.power_w);
  assert.equal(spec.project.system.wavelength_nm,976.5);
  const layout={uid:'a',project:spec.project,stage_output:{node:'s'}};
  const source={uid:'s',section:'a',method:'continuous_power_waveform',inputs:spec.inputs};
  const graph={nodes:[layout,source],edges:[{from_node:'a',from_port:'v1/primary/wavelength',to_node:'s',to_input:'wavelength_nm'}]};
  assert.equal(injectedSourceStudy(graph,layout),source);
  graph.edges.push({from_node:'gain',to_node:'s',to_input:'power_w'});
  assert.equal(injectedSourceStudy(graph,layout),null);
});
