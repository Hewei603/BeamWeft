import test from 'node:test';
import assert from 'node:assert/strict';
import {chainRunNotice,executionView,missingWaveform,nodeExecution,runHighlights,sectionReuse,spatialDiagnostic,spatialLimitation,waveformSamplingLimits} from '../src/components/chainRunSummary.js';

const graph={nodes:[{uid:'resonator',label:'振荡源'},{uid:'target',label:'接收面'}]};
test('fresh execution counters cannot replace immutable optical values or another run',()=>{
  const ui=zh=>zh;
  const saved={id:3,chain_id:4,nodes:[{uid:'A',output:5,execution:'computed'}]};
  const reply={...saved,solve_mode:'incremental',section_grids:{A:{reused:2,computed:0},B:{reused:1,computed:1}},
    nodes:[{uid:'A',output:123,execution:'reused'}]};
  const current=executionView(saved,reply);
  assert.equal(current.nodes[0].output,5);
  assert.equal(current.nodes[0].execution,'reused');
  assert.equal(saved.nodes[0].execution,'computed');
  assert.equal(executionView(saved,{...reply,id:12}),saved);
  assert.equal(executionView(saved,{...reply,chain_id:5}),saved);
  assert.equal(sectionReuse(saved,ui),'');
  assert.equal(sectionReuse(current,ui),'光场复用 1/2 段');
  assert.equal(sectionReuse({...current,solve_mode:'full'},ui),'全量复算');
  assert.match(nodeExecution(current,current.nodes[0],ui),/复用记录.*计算 0 · 复用 2/);
});
test('a waveform sample limit is not a missing source and repeated counts are reported once',()=>{
  const text='List should have at most 4097 items after validation, not 7178';
  const message='waveform.time_ns · '+text+'\nwaveform.channels.0.power_w · '+text;
  assert.deepEqual(waveformSamplingLimits(message),[{limit:4097,actual:7178}]);
  assert.equal(missingWaveform(message),false);
  assert.equal(missingWaveform('waveform · Field required'),true);
  assert.equal(missingWaveform('waveform.channels · Field required'),false);
  assert.deepEqual(waveformSamplingLimits('other.time_ns · '+text),[]);
  assert.deepEqual(waveformSamplingLimits('waveform.time_ns · Field required'),[]);
});
const run={
  id:27,status:'partial',
  nodes:[
    {uid:'resonator',status:'completed',study_run_id:15},
    {uid:'target',status:'completed',study_run_id:16,connections:{waveform:{run_id:15,port:'power_waveform'}},
      outputs:{energy_j:{value:0,port:{quantity:'optics.time-window-energy',unit:'J'}}}},
  ],
};

test('zero window energy preserves the recorded waveform reference but does not imply a field failure',()=>{
  const {issues,receivers}=runHighlights(run,graph);
  assert.equal(issues.length,0);
  assert.equal(receivers[0].energyJ,0);
  assert.equal(receivers[0].waveformId,15);
  assert.equal(spatialLimitation(run,graph),null);
  assert.equal(spatialLimitation({...run,spatial:{status:'completed',receivers:[]}},graph),null);
  const old={...run,nodes:[{...run.nodes[1],connections:{}}]};
  assert.equal(runHighlights(old,graph).receivers[0].waveformId,null);
});

test('an independent blocked snapshot explains a partial run with completed stages',()=>{
  const record={...run,spatial:{status:'blocked',receivers:[],
    issues:[{uid:'resonator',message:'没有可传递的上游光场。'}]}};
  const field=spatialLimitation(record,graph);
  assert.equal(field.status,'blocked');
  assert.equal(field.empty,true);
  assert.deepEqual(field.issues,[{uid:'resonator',label:'振荡源',message:'没有可传递的上游光场。'}]);
  assert.equal(runHighlights(record,graph).issues.length,0);
  assert.equal(chainRunNotice(record).notice[0],'全链路部分完成 #27 · 横向场复算受阻');
  assert.equal(chainRunNotice(record).tone,'partial');
});

test('missing stage and snapshot diagnostics stay distinct, including old receipts and grid refinement',()=>{
  const stage={...run.nodes[0],status:'partial',message:'工况尚未收敛。'};
  const record={...run,nodes:[stage],spatial:{status:'partial',grid_convergence:{passed:false},
    issues:[{uid:'sampling',message:'横向网格复算未通过。'}]}};
  const [issue]=runHighlights(record,graph).issues;
  assert.equal(issue.message,stage.message);
  assert.equal(issue.nodeUid,stage.uid);
  assert.equal(issue.studyRunId,15);
  const field=spatialLimitation(record,graph);
  assert.equal(field.issues[0].label,null);
  assert.equal(field.gridFailed,true);
  assert.equal(field.empty,false);
  assert.equal(chainRunNotice({...run,status:'blocked'}).notice[0],'全链路计算受阻 #27');
});

test('a bare spatial key is explained only by a missing published port in the affected section',()=>{
  const missing={node:'hot',port:'rows.0.power_waveform',input:'waveform'};
  const issue={uid:'layout',message:"'power_waveform'"};
  const plan={nodes:[{uid:'layout',label:'源',stage_output:missing},{uid:'hot',label:'热腔',section:'layout'}]};
  const stage={uid:'hot',study_run_id:12,outputs:{}};
  const limiting={uid:'amplifier',status:'blocked',blocked_by:[missing]};
  const record={nodes:[stage,limiting],spatial:{status:'blocked',issues:[issue]}};
  const data=spatialLimitation(record,plan).issues[0];
  assert.equal(data.message,issue.message);
  assert.deepEqual(data.missing,{label:'热腔',port:missing.port,key:'power_waveform',studyRunId:12});
  const handWired={nodes:[{uid:'layout'},plan.nodes[1]]};
  assert.deepEqual(spatialDiagnostic(issue,record,handWired).missing,data.missing);
  assert.deepEqual(spatialDiagnostic(issue,{nodes:[stage]},plan).missing,data.missing);
  for(const [entry,receipt,graph] of [
    [issue,{nodes:[stage]},handWired],
    [issue,{nodes:[{...stage,outputs:{[missing.port]:{port:{}}}},limiting]},plan],
    [issue,record,{nodes:[{uid:'layout'},{uid:'hot',section:'elsewhere'}]}],
    [{...issue,message:"'unrelated'"},record,plan],
    [issue,{nodes:[stage,{...limiting,blocked_by:[missing,{...missing,port:'rows.2.power_waveform'}]}]},plan],
  ])assert.equal(spatialDiagnostic(entry,receipt,graph).missing,undefined);
});

test('reports the current execution receipt separately from a stored calculation with the same ID',()=>{
  const saved={id:12,status:'completed',nodes:[{execution:'computed'},{execution:'computed'}]};
  const cold=chainRunNotice(saved,saved);
  const reused=chainRunNotice(saved,{...saved,nodes:[{execution:'reused'},{execution:'reused'}]});
  assert.doesNotMatch(cold.notice[1],/reused/i);
  assert.match(reused.notice[1],/2 reused/i);
  assert.match(reused.notice[0],/复用 2/);
  assert.equal(reused.tone,'completed');
  assert.match(chainRunNotice(saved,{...saved,nodes:[{execution:'computed'},{execution:'reused'}]}).notice[1],/1 reused/i);
});
