import test from 'node:test';
import assert from 'node:assert/strict';
import {createLatestRead} from '../src/components/latestRead.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('later inventory criteria own results and loading even when old search finishes last',async()=>{
  const reader=createLatestRead(),a=deferred(),b=deferred(),events=[];
  const callbacks=name=>({success:value=>events.push([name,value]),failure:error=>events.push([name,error.message]),settled:()=>events.push([name,'settled'])});
  const first=reader.run(()=>a.promise,callbacks('A'));
  const second=reader.run(()=>b.promise,callbacks('B'));
  b.resolve(['B-result']);await second;a.resolve(['A-result']);await first;
  assert.deepEqual(events,[['B',['B-result']],['B','settled']]);
});
test('stale failures and unmounted requests cannot overwrite the current view',async()=>{
  const reader=createLatestRead(),a=deferred(),b=deferred(),events=[];
  const callbacks={success:v=>events.push(v),failure:e=>events.push(e.message),settled:()=>events.push('settled')};
  const first=reader.run(()=>a.promise,callbacks);const second=reader.run(()=>b.promise,callbacks);
  a.reject(Error('old failure'));await first;assert.deepEqual(events,[]);
  reader.cancel();b.resolve('gone');await second;assert.deepEqual(events,[]);
});
test('current failure settles and a retry can replace it',async()=>{
  const reader=createLatestRead(),events=[];
  const callbacks={success:v=>events.push(v),failure:e=>events.push(e.message),settled:()=>events.push('settled')};
  await reader.run(()=>Promise.reject(Error('offline')),callbacks);
  await reader.run(()=>Promise.resolve('recovered'),callbacks);
  assert.deepEqual(events,['offline','settled','recovered','settled']);
});
