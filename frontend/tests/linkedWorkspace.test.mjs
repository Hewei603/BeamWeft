import assert from 'node:assert/strict';
import {fileURLToPath, URL} from 'node:url';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

test('workspace linking and large archive batches stay local and bounded', async () => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile:false, envFile:false, server:{middlewareMode:true, watch:null, hmr:false},
    optimizeDeps:{noDiscovery:true, include:[]}, logLevel:'error',
  });
  try {
    const {LanguageProvider} = await vite.ssrLoadModule('/src/LanguageContext.jsx');
    const {WorkspacePanel} = await vite.ssrLoadModule('/src/components/ResearchWorkspace.jsx');
    const {researchWorkspaceApi} = await vite.ssrLoadModule('/src/api/researchWorkspace.js');
    const {default:client} = await vite.ssrLoadModule('/src/api/client.js');
    const render = data => renderToStaticMarkup(React.createElement(LanguageProvider, null,
      React.createElement(WorkspacePanel, {caseId:7, active:true, attachments:[], record:{data}})));
    const before = render({available:true, enabled:false});
    assert.match(before,/使用已有文件夹/);
    assert.match(before,/外部模型/);
    assert.doesNotMatch(before,/断开文件夹/);
    const folder = {available:true, enabled:true, root:'C:/samples', files:[]};
    assert.doesNotMatch(render(folder),/断开文件夹/);
    const lost = render({...folder, linked:true, unavailable:'原目录已被替换'});
    assert.match(lost,/原目录已被替换/);
    assert.match(lost,/C:\/samples/);
    assert.match(lost,/断开文件夹/);
    assert.doesNotMatch(lost,/打开文件夹|复制到工作区|导出元件库快照/);

    const files = Array.from({length:515}, (_,i) => ({path:`测量/${i}.csv`,size:100,status:i%2?'changed':'new'}));
    const linked = {...folder, linked:true, files};
    const first = render(linked);
    assert.equal(first.match(/<li>/g).length,32);
    assert.match(first,/1 \/ 17/);
    assert.match(first,/归档前 256 份变更/);
    assert.match(first,/本批之后还剩 259 份/);
    for (const file of files.slice(0,256)) file.status = 'synced';
    assert.match(render(linked),/本批之后还剩 3 份/);
    for (const file of files.slice(256,512)) file.status = 'synced';
    assert.match(render(linked),/归档筛选内变更 · 3/);
    const many = render({...linked, files:Array.from({length:2048}, (_,id) => ({path:id+'.csv',size:1,status:'new'}))});
    assert.equal(many.match(/<li>/g).length,32);
    assert.match(many,/1 \/ 64/);
    assert.match(many,/本批之后还剩 1792 份/);

    const calls = [];
    client.post = async (...args) => {
      calls.push(args);
      return {data:{selected:false}};
    };
    assert.deepEqual(await researchWorkspaceApi.choose(7),{selected:false});
    await researchWorkspaceApi.disconnect(7);
    assert.deepEqual(calls, [
      ['/api/cases/7/workspace/choose',{}, {timeout:0}],
      ['/api/cases/7/workspace/disconnect',{}],
    ]);
  } finally {
    await vite.close();
  }
});
