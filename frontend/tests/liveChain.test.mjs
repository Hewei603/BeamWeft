import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {affectedNodes,createLiveChainQueue,layoutEditOnly} from '../src/components/liveChain.js';
import {thermalDisplay} from '../src/components/chainOpticalGeometry.js';

test('Cold eigenmodes cannot stand in for missing pumped fields',()=>{
  const graph={nodes:[{uid:'thermal',method:'scan_bound_thermal_cavity'}],
    edges:[{from_node:'cavity',from_port:'v1/layout',to_node:'thermal',to_input:'layout'}]};
  const cavity={uid:'cavity',project:{system:{mode:'standing_wave'}},
    traces:[{path_uid:'primary',field_basis:'cavity-mode'},{path_uid:'pump',field_basis:'solved-field'}]};
  assert.equal(thermalDisplay(graph,cavity,null,true,true),'cold-preview');
  assert.equal(thermalDisplay(graph,cavity,null,true,false),null);
  assert.equal(thermalDisplay(graph,cavity,null,false,true),'cold-only');
  assert.equal(thermalDisplay(graph,cavity,{status:'partial'}),'no-field');
  assert.equal(thermalDisplay({...graph,edges:[]},cavity,{}),null);
  cavity.traces.push({path_uid:'primary',field_basis:'solved-field'});
  assert.equal(thermalDisplay(graph,cavity,{status:'completed'}),null);
});

const graph={
  nodes:[{kind:'layout',uid:'cavity',project:{z:0}},
    {kind:'study',uid:'laser',section:'cavity',inputs:{pump:35}},
    {kind:'layout',uid:'relay',project:{z:160}},
    {kind:'layout',uid:'output',project:{z:600}}],
  edges:[{from_node:'cavity',to_node:'laser'}],
  physical_links:[{from:{node:'cavity'},to:{node:'relay'}},{from:{node:'relay'},to:{node:'output'}}],
};
const relay=z=>({...graph,nodes:graph.nodes.map(n=>n.uid==='relay'?{...n,project:{z}}:n)});

test('A relay move leaves the upstream resonator alone and invalidates the receiver',()=>{
  const moved=relay(171);
  assert.equal(layoutEditOnly(graph,moved),true);
  assert.deepEqual([...affectedNodes(graph,moved)],['relay','output']);
  const cavity=globalThis.structuredClone(graph);
  cavity.nodes[0].project.z=10;
  assert.deepEqual(affectedNodes(graph,cavity),new Set(['cavity','laser','relay','output']));
});

test('Only layout edits can start a new live run with a frozen operating point',()=>{
  assert.equal(layoutEditOnly(graph,relay(160)),false);
  const changed=globalThis.structuredClone(relay(175));
  changed.nodes[1].inputs.pump=20;
  assert.equal(layoutEditOnly(graph,changed),false);
  assert.equal(layoutEditOnly(graph,{...relay(175),edges:[]}),false);
  assert.equal(layoutEditOnly(graph,{...relay(175),physical_links:[]}),false);
});

test('Only the newest position is published and rapid moves never start concurrent solves',async()=>{
  const jobs=[],results=[],references=[];
  const queue=createLiveChainQueue((g,signal)=>new Promise(resolve=>jobs.push({g,resolve,signal})),r=>results.push(r),0,r=>references.push(r));
  queue.request(1);queue.request(2);
  await pause(5);
  queue.request(3);queue.request(4);
  assert.deepEqual(jobs.map(j=>j.g),[2]);
  jobs[0].resolve('outdated');
  await pause(5);
  assert.equal(results.length,0);
  assert.deepEqual(references,[{graph:2,data:'outdated'}]);
  assert.deepEqual(jobs.map(j=>j.g),[2,4]);
  jobs[1].resolve('correct');
  await pause(0);
  assert.deepEqual(results,[{graph:4,data:'correct'}]);
  queue.close();
});

test('Short gestures run only the release position, sustained movement still gets samples',async()=>{
  const seen=[];
  const q=createLiveChainQueue(async g=>g,({graph})=>seen.push(graph),0,null,1500);
  q.request(1,true);
  await pause(5);
  q.request(2,true);
  q.request(3,false);
  await pause(5);
  q.close();
  assert.deepEqual(seen,[3]);
  const held=createLiveChainQueue(async g=>g,({graph})=>seen.push(graph),0,null,0);
  held.request(4,true);
  await pause(5);
  held.close();
  assert.deepEqual(seen,[3,4]);
});

test('Undo, redo and leaving a case cannot replace restored outputs with old errors or results',async()=>{
  const jobs=[],results=[];
  const queue=createLiveChainQueue((g,signal)=>new Promise((resolve,reject)=>jobs.push({resolve,reject,signal})),r=>results.push(r),0);
  queue.request(1);
  await pause(5);
  queue.request(null);
  jobs[0].reject(Error('stale failure'));
  await pause(0);
  queue.request(2);
  await pause(5);
  queue.close();
  assert.equal(jobs[1].signal.aborted,true);
  jobs[1].resolve('left case');
  await pause(0);
  assert.deepEqual(results,[]);
});
