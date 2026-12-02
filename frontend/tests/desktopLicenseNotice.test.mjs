import assert from 'node:assert/strict';
import {fileURLToPath,URL} from 'node:url';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

test('desktop reports an unreadable license separately from a missing one and leaves source sessions alone', async () => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: {middlewareMode:true, watch:null},
    optimizeDeps: {noDiscovery:true, include:[]},
    logLevel: 'error',
  });
  try {
    const {LanguageProvider} = await vite.ssrLoadModule('/src/LanguageContext.jsx');
    const {LicenseNotice} = await vite.ssrLoadModule('/src/components/ProductLicense.jsx');
    const notice = status => renderToStaticMarkup(React.createElement(LanguageProvider, null,
      React.createElement(LicenseNotice, {status, open:() => {}, retry:() => {}})));
    const unavailable = notice({edition:'commercial', reason:'status_unavailable', message:'本地服务未响应'});
    assert.match(unavailable, /本地服务未响应/);
    assert.match(unavailable, /重新读取授权<\/button>/);
    assert.doesNotMatch(unavailable, /激活桌面版/);
    assert.match(notice({edition:'commercial', reason:'missing', active:false}), /激活桌面版<\/button>/);
    assert.equal(notice({edition:'source', active:true}), '');
    assert.equal(notice({edition:'commercial', active:true}), '');
  } finally {
    await vite.close();
  }
});
