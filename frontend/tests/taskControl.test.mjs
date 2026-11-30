import test from 'node:test';
import assert from 'node:assert/strict';
import {correctionDraft,elapsedSeconds,taskState,linkedTaskId} from '../src/components/taskControl.js';

const task={id:12,goal:'扫描真实输入，保留误差',model_basis:{kind:'saved',revision_id:21},request_references:{attachment_ids:[3],context_refs:{element_uids:['lens'],inventory_ids:[4]}},tools:[{id:50,status:'completed'},{id:51,status:'partial'},{id:52,status:'failed'}]};
test('correction retains original goal, immutable basis, attachments and executed evidence',()=>{
  const result=correctionDraft(task,'补充实测值',{inventory_ids:[9],tool_call_ids:[60]},[7]);
  assert.match(result.text,/扫描真实输入/);assert.match(result.text,/补充实测值/);
  assert.equal(result.refs.project_revision_id,21);assert.deepEqual(result.refs.element_uids,['lens']);
  assert.deepEqual(result.refs.attachment_ids,[3,7]);assert.deepEqual(result.refs.tool_call_ids,[50,51,60]);
  assert.deepEqual(result.refs.inventory_ids,[4,9]);
});
test('conflicting revisions and over-limit inputs fail before stopping; input remains unchanged',()=>{
  const original=JSON.stringify(task);
  assert.throws(()=>correctionDraft(task,'更正',{project_revision_id:22},[]),/另一工程版本/);
  assert.throws(()=>correctionDraft(task,'更正',{followCanvas:true},[]),/画布草稿/);
  assert.throws(()=>correctionDraft(task,'更正',{},[1,2,4,5,6,7,8,9]),/超过限制/);
  assert.throws(()=>correctionDraft(task,'字'.repeat(24000),{},[]),/24000/);
  assert.equal(JSON.stringify(task),original);
});
test('an originally empty input remains empty; cancelled live worker is stopping',()=>{
  assert.equal(correctionDraft({...task,model_basis:{kind:'empty'},request_references:{}},'更正',{},[]).refs.startEmpty,true);
  assert.equal(taskState({status:'cancelled',stop_pending:true}),'stopping');
  assert.equal(taskState({status:'cancelled',stop_pending:false}),'cancelled');
});
test('elapsed time uses UTC timestamps and guards invalid values',()=>{
  const now=Date.parse('2026-11-29T12:00:30Z');
  assert.equal(elapsedSeconds('2026-11-29T12:00:00',now),30);
  assert.equal(elapsedSeconds('2026-11-29T13:00:00+01:00',now),30);
  assert.equal(elapsedSeconds('2026-11-29T12:01:00Z',now),0);
  assert.equal(elapsedSeconds('bad',now),null);
});
test('task links accept positive precise identities only',()=>{
  assert.equal(linkedTaskId('27'),27);
  for(const value of [null,'','0','-1','1.5','NaN','999999999999999999999','02'])assert.equal(linkedTaskId(value),null);
});

test('a correction remains bound to the exact whole-system revision',()=>{
  const result=correctionDraft({id:2,goal:'调整整机',model_basis:{kind:'system_chain',chain_id:30},tools:[]},'保持接收面不动',{},[]);
  assert.equal(result.refs.system_chain_id,30);
  assert.equal(result.refs.project_revision_id,null);
  assert.throws(()=>correctionDraft({id:2,goal:'调整整机',model_basis:{kind:'system_chain',chain_id:30},tools:[]},'更正',{project_revision_id:31},[]),/另一工程版本/);
});
