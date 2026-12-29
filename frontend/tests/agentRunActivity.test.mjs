import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptActivity,activityLabel,designLog,lastChainChange,lastMilestone,milestoneChainId,resultChainId,runOutcome,stageLabel,executionTimeline,activityHighlights,steerState} from '../src/components/agentRunActivity.js';

const en = (_, english) => english;
const tool = {type:'tool_start', tool:'solve', tool_call_id:31};

test('grouped reads retain their identities after reconnect without duplicating live calls',()=>{
  const batch=[31,32,33].map(id=>({tool_call_id:id,title:'read',tool_status:'completed'}));
  const task={id:3,steps:[{step_index:1,purpose:'Last check',tool_call_id:33,batch}]};
  const rows=executionTimeline(task,acceptActivity(null,3,tool,1));
  assert.deepEqual(rows.map(row=>row.call),[31,32,33]);
  assert.deepEqual(rows.map(row=>row.purpose),[undefined,undefined,'Last check']);
  assert.ok(rows.every(row=>row.status==='completed' && row.stepIndex===1));
});

test('saved chains and solver receipts refresh compact tasks before the answer arrives',()=>{
  const task={id:8,status:'running',tools:[],steps:[]};
  for(const [title,call,status] of [['save_system_chain',41,'completed'],['run_system_chain',42,'partial'],
    ['update_system_chain_layout',43,'completed'],['run_system_chain',44,'completed']]){
    const prior=lastChainChange(task);
    const step={title,tool_call_id:call,tool_status:'running'};
    task.steps.push(step);
    assert.equal(lastChainChange(task),prior);
    step.tool_status=status;
    assert.equal(lastChainChange(task),call);
  }
  task.steps.push({title:'read_system_chain',tool_call_id:45,tool_status:'completed'});
  assert.equal(lastChainChange(task),44);
});

test('a compact chat milestone opens the clicked revision, never another solve or a run ID',async()=>{
  const step={title:'run_system_chain',tool_call_id:44};
  const task={id:8,status:'running',steps:[step],tools:[]};
  const full={...task,tools:[
    {name:step.title,id:42,output:{chain_id:28,id:30}},
    {name:step.title,id:44,output:{chain_view:{chain_id:32},id:36}},
    {name:step.title,id:46,output:{chain_id:37,id:38}},
  ]};
  assert.equal(await milestoneChainId(task,step,async id=>{assert.equal(id,8);return full;}),32);
  assert.equal(await milestoneChainId(full,{...step,tool_call_id:42},assert.fail),28);
  assert.equal(await milestoneChainId(task,step,async()=>({...full,id:7})),null);
  assert.equal(await milestoneChainId(task,step,async()=>({...task,tools:[{name:step.title,id:44,output:{id:36}}]})),null);
  assert.equal(await milestoneChainId(task,{...step,title:'review_design'},assert.fail),null);
});

test('preserve purposes and comparison links when long runs replay a short tail',()=>{
  const steps=Array.from({length:32},(_,i)=>({
    tool_call_id:i+1,step_index:i+1,title:['compare_designs','review_design'][i] || 'read_tool_result',
    tool_status:'completed',purpose:'Read '+(i+1),summary:'completed',
  }));
  steps.push({title:'Agent',status:'running',purpose:'placeholder'});
  const task={id:3,steps};
  const stream=acceptActivity(acceptActivity(null,3,tool,17),3,{...tool,tool_call_id:33},18);
  const rows=executionTimeline(task,stream);
  assert.equal(rows.length,33);
  assert.deepEqual(rows.slice(-3).map(row=>row.purpose),['Read 31','Read 32',undefined]);
  assert.equal(rows.at(-3).status,'completed');
  assert.equal(executionTimeline({...task,id:4},stream).length,32);
  assert.deepEqual(activityHighlights(rows).map(row=>row.call),[1,2]);
  assert.deepEqual(activityHighlights(rows,3),[]);
  assert.deepEqual(activityHighlights([...rows,{tool:'save_system_chain',status:'completed'}]),[]);
});

test('an update retires prior verdicts and only confirmed deliveries are marked delivered',()=>{
  const calls=['design_plan','compare_designs','review_design'].map((name,index)=>({
    name,id:index+1,step_index:index+1,output:{summary:'prior work'},
  }));
  assert.deepEqual(designLog(calls,4).map(row=>row.historic),[true,true,true]);
  const steps=calls.map(call=>({title:call.name,step_index:call.step_index,summary:call.output.summary}));
  assert.equal(lastMilestone({steps,latest_steering_step:4}),null);
  assert.equal(lastMilestone({steps,latest_steering_step:3}).title,'review_design');
  const note={metadata:{steering:'queued'}};
  assert.equal(steerState(note,{status:'running'},en),'Queued');
  assert.equal(steerState(note,{status:'cancelled'},en),'Delivery unconfirmed');
  assert.equal(steerState({metadata:{steering:'delivered'}},{status:'completed'},en),'Delivered');
  assert.equal(steerState({},null,en),null);
});

test('replaying a bounded progress stream does not duplicate steps or resurrect a finished tool', () => {
  const start=acceptActivity(null,5,tool,'72');
  const complete=acceptActivity(start,5,{...tool,type:'tool_complete',status:'partial'},'73');
  const replay=acceptActivity(complete,5,tool,'72');
  assert.equal(complete,replay);
  assert.deepEqual(replay.entries,[{kind:'tool',call:31,tool:'solve',status:'partial'}]);
  const next=acceptActivity(replay,6,{type:'round',round:1},'1');
  assert.deepEqual(next.entries,[]);
  assert.equal(activityLabel({id:6},next,en),'Round 1');
  assert.equal(activityLabel({id:6},replay,en),'Reading project');
});

test('store only identifiers and activity, bound memory and distinguish optical and system saves', () => {
  let state=null;
  for(let i=1;i<=35;i++)state=acceptActivity(state,1,{...tool,tool_call_id:i,arguments:'not retained'},i);
  assert.equal(state.entries.length,12);
  assert.equal(JSON.stringify(state).includes('not retained'),false);
  const invalid=acceptActivity(state,1,{type:'revision',revision_id:null,chain_id:null},36);
  assert.deepEqual(invalid.entries,state.entries);
  const single=acceptActivity(invalid,1,{type:'revision',revision_id:12},37);
  const chain=acceptActivity(single,1,{type:'revision',chain_id:16},38);
  assert.equal(activityLabel({id:1},single,en),'Layout saved #12');
  assert.equal(activityLabel({id:1},chain,en),'System saved #16');
  assert.equal(activityLabel({id:1,stop_pending:true},chain,en),'Stopping');
});

test('stored task completion never upgrades a partial calculation or an interruption', () => {
  const task={status:'completed',result:{status:'partial'}};
  assert.equal(runOutcome(task),'partial');
  assert.equal(runOutcome({...task,status:'failed'}),'failed');
  assert.equal(runOutcome({...task,status:'cancelled',stop_pending:true}),'stopping');
  assert.equal(runOutcome({...task,execution_owner_state:'unverified'}),'unverified');
  assert.equal(runOutcome({status:'running'}),'running');
});

test('repeated tool names keep their own status, call and summary across reconnects', () => {
  const task = {steps:[
    {title:'run_system_chain',tool_call_id:44,status:'completed',tool_status:'failed',summary:'blocked'},
    {title:'run_system_chain',tool_call_id:49,status:'completed',tool_status:'completed',summary:'valid'},
    {title:'finish',status:'completed'},
  ]};
  const stream = {entries:[44,49].map(call => ({kind:'tool',call,tool:'run_system_chain',status:'running'}))};
  for (const source of [stream, null]) {
    assert.deepEqual(executionTimeline(task,source).map(row => [row.call,row.status,row.summary]),
      [[44,'failed','blocked'],[49,'completed','valid']]);
  }
});

test('keep a selected earlier run and retire previous comparisons after a saved change', () => {
  const calls = [
    {name:'design_plan',output:{objective:'Spot size'}},
    {name:'run_system_chain',output:{id:2,chain_view:{chain_id:1}}},
    {name:'run_system_chain',output:{id:4,chain_view:{chain_id:3}}},
    {name:'compare_designs',output:{best_call_id:2,rows:[]}},
    {name:'review_design',output:{verdict:'accepted',summary:'Accepted'}},
  ];
  assert.equal(resultChainId(calls,{chain_id:1}),1);
  assert.equal(resultChainId(calls),3);
  assert.deepEqual(designLog(calls).map(row => row.historic),[false,false,false]);
  const steps = calls.map(call => ({title:call.name,summary:call.output.summary}));
  assert.equal(lastMilestone({steps}).summary,'Accepted');
  steps.push({title:'save_system_chain',tool_status:'completed'});
  assert.equal(lastMilestone({steps}),null);
  calls.push({name:'save_system_chain',output:{id:5,chain_view:{chain_id:5}}});
  assert.equal(resultChainId(calls),5);
  assert.deepEqual(designLog(calls).map(row => row.historic),[false,true,true]);
});

test('show the latest solver evidence, including unfinished measurements, until the next design change', () => {
  const summary = '整机 #37 · 节点 4/4 · 网格尚未收敛，未发布光斑';
  const task = {steps:[
    {title:'review_design',tool_call_id:10,summary:'Earlier review accepted'},
    {title:'run_system_chain',tool_call_id:11,tool_status:'partial',summary},
    {title:'read_tool_result',tool_call_id:12},
  ]};
  const latest = lastMilestone(task);
  assert.equal(latest.tool_call_id,11);
  assert.equal(latest.summary,summary);
  assert.equal(stageLabel(latest.title,en),'System solve');
  task.steps.push({title:'update_system_chain_layout',tool_call_id:13,tool_status:'completed'});
  assert.equal(lastMilestone(task),null);
});

test('resumed results remain distinguishable from a new solve and supersede stale review badges', () => {
  const summary = '整机 #31 · 节点 3/3 完成';
  const task = {steps:[
    {title:'review_design',tool_call_id:21,summary:'Accepted'},
    {title:'resume_design',tool_call_id:22,tool_status:'completed',summary:'completed'},
  ],tools:[
    {name:'review_design',id:21,output:{summary:'Accepted'}},
    {name:'resume_design',id:22,output:{chain_id:31,id:46,summary:'复用已存求解 · '+summary}},
  ]};
  assert.equal(lastMilestone(task).summary,summary);
  assert.equal(stageLabel(lastMilestone(task).title,zh=>zh),'复用已存求解');
  assert.equal(designLog(task.tools)[0].historic,true);
  const stream = {entries:[{kind:'tool',call:22,tool:'resume_design',status:'completed'}]};
  for(const feed of [stream, null])assert.equal(executionTimeline(task,feed).at(-1).summary,summary);
  task.steps.push({title:'run_system_chain',tool_call_id:23,summary:'partial'});
  assert.equal(lastMilestone(task),null);
  task.steps.push({title:'compare_designs',tool_call_id:24,summary:'Compared'});
  assert.equal(lastMilestone(task).tool_call_id,24);
});
