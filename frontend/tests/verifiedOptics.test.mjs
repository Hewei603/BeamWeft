import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import * as cards from '../src/components/benchPresets.js';
import { emptyProject } from '../src/components/benchGeometry.js';
import { placeChainOptic } from '../src/components/chainOpticalPlacement.js';
import { runHighlights } from '../src/components/chainRunSummary.js';
import { chainExportSnapshot } from '../src/components/exportSnapshot.js';

const {presets} = JSON.parse(readFileSync(new URL('../../backend/app/workbench/element_catalog.json', import.meta.url),'utf8'));

test('chain placements use the signed values printed on the specific card, including shared backend editors', () => {
  const node = {uid:'arm',kind:'layout',project:emptyProject()};
  const graph = {nodes:[node],edges:[]};
  const expected = {
    mirror_convex:{kind:'mirror',radius_mm:-200},mirror_concave:{kind:'mirror',radius_mm:200},
    mirror_oc:{kind:'mirror',radius_mm:250},thermal_lens:{kind:'lens',focal_mm:180},
    lens_thin:{kind:'lens',focal_mm:100},gain_crystal:{length_mm:8,n:1.82},
    q_switch:{length_mm:20},air_gap:{length_mm:50},cryag:{length_mm:2},
    isolator:{length_mm:15},nonlinear_crystal:{length_mm:12},
  };
  for (const [id,properties] of Object.entries(expected)) {
    const card=cards.PALETTE_ITEMS.find(item=>item.id===id);
    const model=cards.palettePrescription(card,presets);
    const placed=placeChainOptic(graph,node,null,model).project.system.elements[0];
    for(const [key,value] of Object.entries(properties)) assert.equal(placed[key],value,id);
  }
  assert.equal(cards.palettePrescription({presetKey:'missing'},presets),null);
  assert.equal(node.project.system.elements.length,0);
});

test('an unreadable module library cannot be replaced by an empty list and a failed write cannot commit', t => {
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(()=>{if(original)Object.defineProperty(globalThis,'localStorage',original);else delete globalThis.localStorage;});
  let data='[null]', fail=false;
  Object.defineProperty(globalThis,'localStorage',{value:{
    getItem:()=>data,
    setItem:(_,text)=>{if(fail)throw Error('quota');data=text;},
  },configurable:true});
  const elements=[{kind:'lens',name:'光源',uid:'L',focal_mm:60}];
  assert.equal(cards.loadSavedGroups(),null);
  assert.throws(()=>cards.saveCustomGroup('a',elements));
  assert.equal(data,'[null]');
  data='[]';
  const [saved]=cards.saveCustomGroup('a',elements);
  fail=true;
  assert.throws(()=>cards.saveCustomGroup('b',elements),/quota/);
  assert.throws(()=>cards.deleteCustomGroup(saved.id),/quota/);
  assert.deepEqual(cards.loadSavedGroups(),[saved]);
});

test('unrelated pulse widths and generic powers cannot become receiver measurements or report fields', () => {
  const output=(quantity,unit,value)=>({value,port:{quantity,unit}});
  const unrelated={uid:'other',outputs:{pulse_fwhm_fs:output('laser.pulse-duration','fs',120)}};
  const receiver={uid:'det',outputs:{
    energy_j:output('optics.time-window-energy','J',1e-9),
    window_mean:output('optics.power','W',0.25),
  }};
  for (const nodes of [[unrelated,receiver],[receiver,unrelated]]) {
    const graph={nodes:[{uid:'det',kind:'study'},{uid:'other',kind:'study'}],edges:[]};
    const run={nodes,chain_id:2,id:4};
    const result=runHighlights(run,graph).receivers[0];
    const exported=chainExportSnapshot({graph,head:2,run},(_,en)=>en).receivers[0];
    for (const row of [result,exported]) {
      assert.equal(row.pulseWidthS,null);
      assert.equal(row.peakPowerW,null);
    }
  }
  receiver.outputs.peak_power_w=output('optics.power','W',12);
  receiver.outputs.duration=output('laser.pulse-duration','ns',10);
  const matched=runHighlights({nodes:[receiver,unrelated]}).receivers[0];
  assert.equal(matched.peakPowerW,12);
  assert.equal(matched.pulseWidthS,1e-8);
});

test('converted summaries respect port scale, wavelength and the receiver-specific peak', () => {
  const out=(quantity,unit,scale,value,nm=532)=>({value,port:{quantity,unit,scale,
    condition_values:{'optics.vacuum-wavelength.nm':nm}}});
  const run={nodes:[{uid:'rx',outputs:{
    signal:out('optics.time-window-energy','mJ',1e-3,2),
    power:out('optics.power','W',1,0.8),
    peak_power_w:out('optics.power','W',1,17),
    average:out('laser.time-averaged-output-power','mW',1e-3,120),
    duration:out('laser.pulse-duration','ns',1e-9,2,1064),
  }}]};
  const row=runHighlights(run).receivers[0];
  assert.equal(row.peakPowerW,17);
  assert.equal(row.averagePowerW,0.12);
  assert.equal(row.energyJ,0.002);
  assert.equal(row.pulseWidthS,null);
});
