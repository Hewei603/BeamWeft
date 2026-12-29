import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptActivity,activityLabel,runOutcome} from '../src/components/agentRunActivity.js';

const en = (_, english) => english;
const tool = {type:'tool_start', tool:'solve', tool_call_id:31};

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
