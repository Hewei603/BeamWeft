import assert from 'node:assert/strict';
import {fileURLToPath,URL} from 'node:url';
import {setImmediate} from 'node:timers/promises';
import {after, test} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

const vite=await createServer({
  root:fileURLToPath(new URL('../',import.meta.url)), configFile:false, envFile:false,
  server:{middlewareMode:true,watch:null,hmr:false},
  optimizeDeps:{noDiscovery:true,include:[]},logLevel:'error',
});
after(()=>vite.close());
const {requestChainHistory,externalSuccessor,liveSystemTarget,pendingExternal}=await vite.ssrLoadModule('/src/components/ExperimentWorkbench.jsx');
const {SystemVersionPicker}=await vite.ssrLoadModule('/src/components/SystemChainWorkbench.jsx');
const {AgentFeed,CanvasScope,CanvasActivity}=await vite.ssrLoadModule('/src/components/CanvasActivity.jsx');
const {LanguageProvider}=await vite.ssrLoadModule('/src/LanguageContext.jsx');
const {chainsApi}=await vite.ssrLoadModule('/src/api/chains.js');

const local={id:2,title:'Local'};
const branch=status=>({id:10,title:'Alternative',last_run:{status}});
const render=items=>renderToStaticMarkup(React.createElement(LanguageProvider,null,
  React.createElement(SystemVersionPicker,{items,head:local.id,dirty:true})));

test('live gaze belongs to the current clean version and separate views own separate SVG masks',()=>{
  const external=[{operation_id:1,status:'running',name:'run_system_chain',
    canvas:{kind:'chain',action:'solve',version:2,at_ms:Date.now()}}];
  const markup=props=>renderToStaticMarkup(React.createElement(AgentFeed,{external,label:'Step'},
    React.createElement(CanvasScope,{kind:'chain',version:2,...props},
      React.createElement(CanvasActivity), React.createElement(CanvasActivity))));
  const html=markup({});
  const masks=[...html.matchAll(/<clipPath id="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(new Set(masks).size,2);
  for(const id of masks)assert.equal(html.split('url(#'+id+')').length-1,2);
  assert.equal(html.match(/data-solving="true"/g).length,2);
  for(const props of [{dirty:true},{version:3},{kind:'project'}]){
    assert.doesNotMatch(markup(props),/bw-weft-eyes|bw-activity-sweep|data-live="true"/);
  }
});

test('the full-panel sweep accompanies the gaze between tool calls without implying a solve',()=>{
  const renderLayer=label=>renderToStaticMarkup(React.createElement(AgentFeed,{label},
    React.createElement(CanvasScope,{kind:'chain',version:2},React.createElement(CanvasActivity))));
  assert.match(renderLayer('Reading'),/bw-activity-sweep" data-solving="false"/);
  assert.doesNotMatch(renderLayer(''),/bw-weft-eyes|bw-activity-sweep/);
});

test('a completed rerun and a different saved branch refresh the picker without moving draft #2',async t=>{
  const requests=[];
  t.mock.method(chainsApi,'list',(_caseId,signal)=>new Promise((resolve,reject)=>{
    requests.push({signal,resolve,reject});
  }));
  let history={items:[branch('partial'),local]};
  const update=next=>{history=typeof next==='function'?next(history):next;};
  assert.match(render(history.items),/#10 · Alternative · 部分完成/);
  const cancel=requestChainHistory(1,update);
  cancel();
  const stop=requestChainHistory(1,update);
  assert.equal(requests[0].signal.aborted,true);
  const items=[{id:11,title:'New branch'},branch('completed'),local];
  requests[1].resolve({items});
  await setImmediate();
  requests[0].resolve({items:[branch('partial'),local]});
  await setImmediate();
  const html=render(history.items);
  assert.match(html,/#10 · Alternative · 已完成/);
  assert.match(html,/#11 · New branch/);
  assert.match(html,/<option value="2" selected="">#2 · Local/);
  assert.match(html,/chain-draft-status">未保存/);
  stop();
  const retry=requestChainHistory(1,update);
  requests[2].reject(new Error('offline'));
  await setImmediate();
  assert.deepEqual(history.items,items);
  assert.equal(history.error.message,'offline');
  retry();
});

test('only a clean unpinned canvas follows its direct successor, even in a mixed batch',()=>{
  const view={chainId:2,hasSystem:true,ready:true};
  const rows=[
    {chain_id:10,chain_run_id:18,status:'completed'},
    {chain_id:11,parent_id:10,status:'completed'},
    {chain_id:12,parent_id:2,status:'failed'},
    {chain_id:13,parent_id:2,status:'completed'},
  ];
  assert.equal(externalSuccessor(rows.slice(0,3),view,{}),null);
  assert.equal(externalSuccessor(rows,view,{}),13);
  assert.equal(externalSuccessor(rows,{...view,dirty:true},{}),null);
  assert.equal(externalSuccessor(rows,{...view,ready:false},{}),null);
  assert.equal(externalSuccessor(rows,view,{pinned:2}),null);
  assert.equal(externalSuccessor(rows,view,{editing:true}),null);
  const first=[{chain_id:1,parent_id:null,status:'completed'}];
  assert.equal(externalSuccessor(first,null,{}),1);
  assert.equal(externalSuccessor(first,null,{viewRevision:7}),null);
});

test('MCP followed by an internal edit retires each request without switching back to the prior head',()=>{
  const mcp={id:71,from:68};
  const view=chainId=>({ready:true,dirty:false,chainId,hasSystem:true});
  assert.equal(pendingExternal(mcp,view(68)),mcp);
  assert.equal(pendingExternal(mcp,{...view(68),dirty:true}),null);
  assert.equal(pendingExternal(mcp,view(71)),null);
  const task={id:8,status:'running',model_basis:{kind:'system_chain',chain_id:71}};
  const feed={runId:8,entries:[{kind:'chain',chain:74}]};
  const next=v=>liveSystemTarget(task,feed,[{id:74,parent_id:71}],v,8,false)??pendingExternal(mcp,v)?.id;
  assert.equal(next(view(71)),74);
  assert.equal(next(view(74)),undefined);
  assert.equal(next(view(75)),undefined);
});

test('an in-progress first build can populate an empty canvas without taking over a draft',()=>{
  const task={id:8,status:'running',model_basis:{kind:'empty'},
    steps:[{title:'save_system_chain',tool_call_id:43,tool_status:'completed'}]};
  const feed={runId:8,entries:[{kind:'chain',chain:28},{kind:'chain',chain:32}]};
  const history=[{id:32,parent_id:28,last_run:{id:36,status:'completed'}},{id:28,superseded:true}];
  const blank={ready:true,chainId:null,hasSystem:false,dirty:false};
  const clean={...blank,hasSystem:true,chainId:28};
  assert.equal(liveSystemTarget(task,null,history,blank,8,false),32);
  assert.equal(liveSystemTarget(task,feed,history,clean,8,false),32);
  assert.equal(liveSystemTarget(task,feed,history,{...clean,dirty:true},8,false),null);
  assert.equal(liveSystemTarget(task,feed,history,{...blank,dirty:true},8,false),null);
  assert.equal(liveSystemTarget(task,feed,history,blank,8,true),null);
  assert.equal(liveSystemTarget(task,feed,history,{...clean,chainId:2},8,false),null);
  assert.equal(liveSystemTarget(task,feed,history,clean,7,false),null);
});
