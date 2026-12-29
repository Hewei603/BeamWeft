import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptActivity} from '../src/components/agentRunActivity.js';
import {canvasTag,inletEvents,matchingAction,opticalDelta} from '../src/components/canvasSignal.js';
import {starterProject,insertOptic} from '../src/components/benchGeometry.js';
import {systemLabKey} from '../src/components/chainLab.js';

const save={kind:'chain',action:'edit',at_ms:1000,version:12,parent:9};
const solve={kind:'chain',action:'solve',at_ms:1300,version:12,run:18};
const run={id:18,chain_id:12,status:'completed'};
const mcp={operation_id:4,name:'update_system_chain_layout',status:'completed',canvas:save};
const task={id:6,status:'running',steps:[]};
const stream=acceptActivity(null,6,{type:'tool_start',tool:'run_system_chain',tool_call_id:7,canvas:solve},1);

test('a fast MCP edit survives the next solve without crossing a branch, a draft or a stale run',()=>{
  const events=inletEvents(task,stream,[mcp],1600);
  assert.equal(events[0].source,'Weft Agent');
  const scene=matchingAction(events,'chain',12,false,run);
  assert.equal(scene.edit.source,'MCP');
  assert.equal(scene.solving.id,'w6-7');
  assert.equal(scene.landed,null);
  assert.deepEqual(matchingAction(events,'chain',12,true,run),{});
  assert.equal(matchingAction(events,'project',12,false,run).edit,undefined);
  assert.equal(matchingAction(events,'chain',9,false,run).edit,undefined);
  const done=acceptActivity(stream,6,{type:'tool_complete',tool:'run_system_chain',tool_call_id:7,canvas:solve,status:'completed'},2);
  const settled=inletEvents(task,done,[mcp],1600);
  assert.equal(matchingAction(settled,'chain',12,false,run).landed.run,18);
  for(const altered of [{id:9},{chain_id:42},{status:'partial'}]){
    assert.equal(matchingAction(settled,'chain',12,false,{...run,...altered}).landed,null);
  }
  assert.equal(inletEvents(task,done,[mcp],6900).length,0);
});

test('replayed, disconnected, failed and cancelled signals cannot produce a result animation',()=>{
  assert.equal(inletEvents({id:4,status:'running'},stream,[],1200).length,0);
  assert.equal(inletEvents({...task,stop_pending:true},stream,[],1200).length,0);
  assert.equal(inletEvents({...task,status:'completed'},stream,[],1200).length,0);
  assert.equal(inletEvents({...task,steps:[{tool_call_id:7,tool_status:'failed'}]},stream,[],1200).length,0);
  for (const status of ['failed','partial','cancelled','blocked','needs_input']){
    const events=inletEvents(null,null,[{...mcp,outcome:status},{...mcp,operation_id:5,status,canvas:solve}],1600);
    const scene=matchingAction(events,'chain',12,false,run);
    assert.equal(scene.landed,null);
    assert.equal(scene.edit,undefined);
    assert.equal(scene.solving,null);
  }
  assert.equal(canvasTag({...save,version:'12'}).version,null);
  assert.ok(!JSON.stringify(canvasTag({...save,parameters:'hidden'})).includes('hidden'));
});

test('only a committed lens change with its own section identity supplies a focal delta',()=>{
  const p=insertOptic(starterProject('single_pass'),0,{kind:'lens',name:'focus',focal_mm:80},35);
  const graph={nodes:['a','aa'].map(uid=>({kind:'layout',uid,project:globalThis.structuredClone(p)}))};
  const after=globalThis.structuredClone(graph);
  const lens=after.nodes[1].project.system.elements[1];
  lens.focal_mm=120;
  const changes=opticalDelta('chain',graph,after);
  assert.equal(changes.length,1);
  assert.equal(changes[0].node,'aa');
  assert.equal(changes[0].added,false);
  assert.equal(changes[0].delta,'f 80 → 120 mm');
  assert.equal(systemLabKey(changes[0]),'"aa":main:'+lens.uid);
  assert.deepEqual(opticalDelta('chain',after,globalThis.structuredClone(after)),[]);
  const motion=globalThis.structuredClone(p);
  motion.system.elements[0].length_mm=40;
  assert.equal(opticalDelta('project',p,motion)[0].delta,'z 35 → 40 mm');
  assert.equal(opticalDelta('project',null,p)[0].added,true);
});
