import test from 'node:test';
import assert from 'node:assert/strict';
import {cavityChoices,oscillatorSpec,oscillatorConditions,mergeOscillator,oscillatorType,thermalMethod,editOscillator} from '../src/components/chainOscillator.js';

const cavity=(uid='cavity')=>({uid,kind:'layout',label:'Custom cavity',project:{
  system:{mode:'standing_wave',wavelength_nm:1024,elements:[
    {kind:'mirror',uid:'rear'},{kind:'space',uid:'rod',medium_role:'gain',n:1.7,length_mm:4},
    {kind:'lens',uid:'equivalent',name:'Equivalent lens',focal_mm:110},{kind:'mirror',uid:'output'}]},
  observation_planes:[{uid:'custom',position_reference:'fixed_z',z_mm:2}],
}});
const draft=()=>({title:'Bench',nodes:[cavity(),{uid:'delivery',kind:'layout',project:{system:{mode:'single_pass'}}}],
  edges:[],physical_links:[{from:{node:'cavity',plane_uid:'custom'},to:{node:'delivery',plane_uid:'front'}}]});
function compiled(cw=true){
  const layout={...cavity('temp'),stage_type:oscillatorType,
    stage_output:{node:cw?'src':'hot',port:cw?'waveform':'rows.0.power_waveform',continuous:cw}};
  const nodes=[layout,{uid:'hot',kind:'study',section:'temp',method:thermalMethod,inputs:{gain_uid:'rod',conditions:{operation:cw?'cw':'active_q'}}}];
  const edges=[{from_node:'temp',from_port:'v1/layout',to_node:'hot',to_input:'layout'}];
  if(cw){
    nodes.push({uid:'src',kind:'study',section:'temp',method:'continuous_power_waveform'});
    edges.push({from_node:'temp',from_port:'v1/primary/wavelength',to_node:'src',to_input:'wavelength_nm'},
      {from_node:'hot',from_port:'rows.0.cw_output_w',to_node:'src',to_input:'power_w'});
  }
  return {nodes,edges};
}

test('binding a CW source reuses precisely the imported cavity and ports without adding physical registrations',()=>{
  const graph=draft(),copy=globalThis.structuredClone(graph);
  const [choice]=cavityChoices(graph);
  assert.equal(choice.reason,null);
  assert.equal(choice.lenses[0].uid,'equivalent');
  const {graph:next,thermal}=mergeOscillator(graph,compiled(),choice.node);
  assert.equal(next.nodes.filter(n=>n.kind==='layout').length,2);
  assert.equal(next.nodes[0].project,choice.node.project);
  assert.equal(next.nodes[0].stage_output.node,'src');
  assert.equal(next.nodes[1],graph.nodes[1]);
  assert.equal(next.physical_links,graph.physical_links);
  assert.deepEqual(next.nodes.slice(2).map(n=>n.section),['cavity','cavity']);
  assert.deepEqual(next.edges.map(e=>[e.from_node,e.to_node]),[['cavity',thermal],['cavity','src'],[thermal,'src']]);
  assert.equal(cavityChoices(next)[0].reason,'existing');
  assert.throws(()=>mergeOscillator(next,compiled(),next.nodes[0]));
  assert.deepEqual(graph,copy);
});

test('an independent cavity keeps its own layout and output; binding a pulsed stage retains the original UID',()=>{
  const g=draft(),stage=compiled(false);
  const independent=mergeOscillator(g,stage).graph;
  assert.equal(independent.nodes[0],g.nodes[0]);
  assert.equal(independent.nodes[2].uid,'temp');
  assert.equal(independent.nodes[3].section,'temp');
  assert.equal(independent.edges[0].from_node,'temp');
  assert.equal(independent.physical_links,g.physical_links);
  const reused=mergeOscillator(g,stage,g.nodes[0]).graph;
  assert.equal(reused.nodes[0].stage_output.port,'rows.0.power_waveform');
  assert.equal(reused.nodes.at(-1).section,'cavity');
  assert.equal(reused.edges[0].from_node,'cavity');
});

test('passive Q can reuse a saved cavity, with the actual pulsed thermal output and no active trigger',()=>{
  const graph=draft(), target=graph.nodes[0], gain=target.project.system.elements[1];
  const spec=oscillatorSpec('temp',{target,gain,operation:'passive_q',medium:'Selected card',
    values:{pump_powers_w:'7.2',repetition_rate_hz:'3100'}});
  assert.equal(spec.inputs.repetition_rate_hz,undefined);
  const response=compiled(false);
  response.nodes[0].stage_output.wavelength_nm=spec.wavelength_nm;
  response.nodes[1].inputs.conditions={...spec.inputs,operation:'passive_q',absorber:{}};
  const next=mergeOscillator(graph,response,target,undefined,spec).graph;
  assert.equal(next.nodes.at(-1).inputs.conditions.operation,'passive_q');
  assert.equal(next.nodes[0].stage_output.port,'rows.0.power_waveform');
  assert.equal(next.nodes[0].project,target.project);
  for (const alter of [
    x=>x.nodes[1].inputs.conditions.operation='active_q',
    x=>x.nodes[0].stage_output.continuous=true,
    x=>x.nodes[0].stage_output.port='rows.0.cw_output_w',
    x=>x.edges.pop(),
  ]) {
    const invalid=globalThis.structuredClone(response);
    alter(invalid);
    assert.throws(()=>mergeOscillator(graph,invalid,target,undefined,spec));
  }
});

test('never infer gain from an optical name or silently override a medium card with scalar defaults',()=>{
  const graph=draft(),target=graph.nodes[0],gain=target.project.system.elements[1];
  const data={target,gain,operation:'cw',medium:'Selected card',values:{pump_powers_w:'7.2',repetition_rate_hz:'1000'}};
  const spec=oscillatorSpec('source',data);
  assert.equal(spec.project,target.project);
  assert.equal(spec.gain_uid,'rod');
  assert.deepEqual(spec.inputs,{medium_preset:'Selected card',pump_powers_w:[7.2]});
  assert.throws(()=>oscillatorSpec('source',{...data,medium:''}));
  assert.throws(()=>oscillatorSpec('source',{...data,values:{}}));
  const active=oscillatorSpec('source',{...data,operation:'active_q'});
  assert.equal(active.inputs.repetition_rate_hz,1000);
  assert.equal(active.wavelength_nm,target.project.system.wavelength_nm);
  assert.equal(active.inputs.signal_nm,undefined);
  const separate=oscillatorSpec('newSource',{...data,target:undefined,gain:undefined,values:{pump_powers_w:'42',coolant_k:'295'}});
  assert.equal(separate.wavelength_nm,undefined);
  assert.equal(separate.inputs.coolant_k,295);
  assert.equal(separate.inputs.medium_preset,'Selected card');
  gain.medium_role=undefined;
  gain.name='Gain rod';
  assert.equal(cavityChoices(graph)[0].reason,'gain');
  assert.throws(()=>mergeOscillator(graph,compiled(),target));
});

test('method defaults come from the installed condition schema; invalid compiled edges leave the source untouched',()=>{
  const properties={pump_radius_mm:{default:.23}};
  const definition={inputs:{properties:{conditions:{$ref:'#/$defs/Settings'}},$defs:{Settings:{properties}}}};
  assert.equal(oscillatorConditions(definition),properties);
  const graph=draft(),stage=compiled();
  stage.edges.shift();
  assert.throws(()=>mergeOscillator(graph,stage,graph.nodes[0]));
  assert.equal(graph.nodes.length,2);
});

test('rejects a changed gain even if both gain segments belong to the intended cavity',()=>{
  const graph=draft(),target=graph.nodes[0];
  target.project.system.elements.splice(2,0,{...target.project.system.elements[1],uid:'second'});
  const copy=globalThis.structuredClone(graph);
  const spec={uid:'temp',gain_uid:'second',operation:'cw',inputs:{}};
  assert.throws(()=>mergeOscillator(graph,compiled(),target,undefined,spec));
  const valid=compiled();
  valid.nodes[1].inputs.gain_uid='second';
  assert.equal(mergeOscillator(graph,valid,target,undefined,spec).thermal,'hot');
  assert.deepEqual(graph,copy);
});

test('preserves the draft on changed operation, pump, or a disconnected oscillator port',()=>{
  const graph=draft(),target=graph.nodes[0],copy=globalThis.structuredClone(graph);
  const spec={uid:'temp',gain_uid:'rod',operation:'cw',inputs:{pump_powers_w:[7.5]}};
  const response=compiled();
  response.nodes[1].inputs.conditions.pump_powers_w=[7.5];
  assert.equal(mergeOscillator(graph,response,target,undefined,spec).thermal,'hot');
  for(const alter of [
    x=>x.edges.pop(),
    x=>x.edges[1].from_port='other',
    x=>x.edges[2].from_port='rows.1.cw_output_w',
    x=>x.nodes[1].inputs.conditions.pump_powers_w=[5],
    x=>x.nodes[0].stage_output.port='wrong',
    x=>x.nodes[1].inputs.conditions.operation='active_q',
    x=>x.nodes[2].uid=x.nodes[1].uid,
  ]){
    const invalid=globalThis.structuredClone(response);
    alter(invalid);
    assert.throws(()=>mergeOscillator(graph,invalid,target,undefined,spec));
    assert.deepEqual(graph,copy);
  }
});

test('an empty chain accepts an independent pulsed source, including custom wavelengths and the compiler title',()=>{
  const spec=oscillatorSpec('temp',{medium:'Yb:YAG',operation:'active_q',wavelength_nm:'1029.5',
    values:{pump_nm:'942',pump_powers_w:'37',repetition_rate_hz:'2500'}});
  assert.equal(spec.wavelength_nm,1029.5);
  assert.deepEqual(spec.inputs,{medium_preset:'Yb:YAG',pump_nm:942,pump_powers_w:[37],repetition_rate_hz:2500});
  const response=compiled(false);
  response.title='Full chain';
  response.nodes[0].stage_output.wavelength_nm=1029.5;
  response.nodes[1].inputs.conditions={operation:spec.operation,...spec.inputs};
  const next=mergeOscillator({title:'',nodes:[],edges:[]},response,undefined,undefined,spec).graph;
  assert.equal(next.title,'Full chain');
  assert.equal(next.nodes[0].stage_output.port,'rows.0.power_waveform');
  assert.equal(next.nodes.length,2);
  assert.throws(()=>oscillatorSpec('temp',{medium:'Card',operation:'cw',wavelength_nm:'',values:{pump_powers_w:3}}));
});

function withReceiver(){
  const graph=compiled();
  const [layout,thermal,source]=graph.nodes;
  thermal.uid='base-thermal';source.uid='base-source';
  const id=uid=>({hot:thermal.uid,src:source.uid})[uid]||uid;
  graph.edges=graph.edges.map(e=>({...e,to_node:id(e.to_node),from_node:id(e.from_node)}));
  layout.stage_output={...layout.stage_output,node:source.uid,channel_uid:'fundamental',wavelength_nm:1024};
  graph.nodes.push({kind:'layout',uid:'delivery',stage_output:{node:'receiver',port:'waveform',continuous:true}},
    {kind:'study',uid:'receiver',method:'waveform_receiver_readout',section:'delivery'});
  graph.edges.push({from_node:source.uid,from_port:'waveform',to_node:'receiver',to_input:'waveform',registration:'plane #2'});
  return graph;
}

function changeMode(graph,operation){
  const n=graph.nodes.find(n=>n.uid==='base-thermal');
  return editOscillator(graph,{...n,inputs:{...n.inputs,conditions:{...n.inputs.conditions,operation}}});
}

test('changing thermal operation rewires the waveform and each stage output in one immutable edit',()=>{
  const initial=withReceiver(),snapshot=globalThis.structuredClone(initial);
  const active=changeMode(initial,'active_q');
  assert.deepEqual(initial,snapshot);
  assert.equal(active.nodes.some(n=>n.method==='continuous_power_waveform'),false);
  assert.equal(active.nodes[0].stage_output.port,'rows.0.power_waveform');
  assert.equal(active.nodes.find(n=>n.uid==='delivery').stage_output.continuous,false);
  assert.deepEqual(active.edges.at(-1),{from_node:'base-thermal',from_port:'rows.0.power_waveform',to_node:'receiver',to_input:'waveform',registration:'plane #2'});
  const passive=changeMode(active,'passive_q');
  assert.deepEqual(passive.edges,active.edges);
  const cw=changeMode(passive,'cw');
  assert.equal(cw.nodes.filter(n=>n.method==='continuous_power_waveform').length,1);
  assert.equal(cw.nodes.find(n=>n.uid==='delivery').stage_output.continuous,true);
  assert.deepEqual(cw.nodes[0].stage_output,initial.nodes[0].stage_output);
  assert.deepEqual(cw.edges.find(e=>e.to_node==='receiver'),initial.edges.at(-1));
  assert.equal(cw.edges.find(e=>e.to_input==='power_w').from_port,'rows.0.cw_output_w');
});

test('incompatible or user-authored waveform wiring is never deleted on a mode change',()=>{
  for(const alter of [
    g=>g.nodes[2].inputs={channel_uid:'custom'},
    g=>g.nodes[2].metadata={evidence:'meter calibration'},
    g=>g.edges[2].from_port='rows.1.cw_output_w',
    g=>g.nodes.at(-1).method='cw_traveling_amplifier',
    g=>g.edges.at(-1).to_input='unrelated_input',
  ]){
    const g=withReceiver();
    alter(g);
    const before=globalThis.structuredClone(g);
    assert.throws(()=>changeMode(g,'active_q'),/保留原图/);
    assert.deepEqual(g,before);
  }
});
