import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {fileURLToPath, URL} from 'node:url';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {StaticRouter} from 'react-router-dom/server.js';
import {createServer} from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false, envFile: false, server: {middlewareMode: true, watch: null, hmr: false},
  optimizeDeps: {noDiscovery: true, include: []}, logLevel: 'error',
});
after(() => vite.close());
const {LanguageProvider} = await vite.ssrLoadModule('/src/LanguageContext.jsx');
const {default: AgentWorkspace} = await vite.ssrLoadModule('/src/pages/AgentWorkspace.jsx');
const {caseWorkspaceUrl, withoutOpeningRevision} = await vite.ssrLoadModule('/src/api/cases.js');
const {workbenchApi} = await vite.ssrLoadModule('/src/api/workbench.js');
const {default: client} = await vite.ssrLoadModule('/src/api/client.js');

test('an /agent bookmark opens the searchable project picker without a second chat', () => {
  const html = renderToStaticMarkup(React.createElement(StaticRouter, {location: '/agent?q=YAG'},
    React.createElement(LanguageProvider, null, React.createElement(AgentWorkspace))));
  assert.match(html, /href="\/cases\/new#agent"/);
  assert.match(html, /type="search"[^>]*value="YAG"/);
  assert.doesNotMatch(html, /<textarea|旧版对话记录|Previous chat history/);
});

test('opening a saved model keeps the agent link until its composer loads', () => {
  const link = caseWorkspaceUrl({id: 7, opening_revision_id: 5}) + '#agent';
  assert.equal(link, '/cases/7?model_revision=5#agent');
  const location = new URL(link, 'http://localhost');
  assert.deepEqual(withoutOpeningRevision(location), {pathname: '/cases/7', search: '', hash: '#agent'});
  location.searchParams.set('study', '3');
  assert.equal(withoutOpeningRevision(location).search, 'study=3');
});

test('the agent keeps its model, files, steering and stop requests on one project', async t => {
  const post = t.mock.method(client, 'post', async () => ({data: {task_id: 25}}));
  const refs = {project_revision_id: 36};
  const {task_id: run} = await workbenchApi.run(7, 'Inspect the resonator', [4], refs, {tool_access: {mode: 'inspect'}});
  await workbenchApi.steer(7, run, 'Include the pump', 'note-1');
  await workbenchApi.stop(7, run);
  assert.deepEqual(post.mock.calls.map(call => call.arguments), [
    ['/api/cases/7/workbench/runs', {
      message: 'Inspect the resonator', attachment_ids: [4], context_refs: refs, tool_access: {mode: 'inspect'},
    }],
    ['/api/cases/7/workbench/runs/25/steer', {message: 'Include the pump', client_id: 'note-1'}],
    ['/api/cases/7/workbench/runs/25/stop'],
  ]);
});
