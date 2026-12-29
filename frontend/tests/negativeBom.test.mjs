import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildOpticalBomRows, buildChainBomRows, exportBomCsv} from '../src/components/exportEngine.js';

test('BOM exports signed numbers as numbers and protects textual labels in both workspaces', async t => {
  let downloaded;
  t.mock.method(globalThis.URL, 'createObjectURL', blob => { downloaded = blob; return 'blob:test'; });
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const original = globalThis.document;
  globalThis.document = {createElement:()=>({click(){}})};
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  const project = {
    title:'-stage',
    system:{mode:'single_pass', elements:[
      {uid:'m', kind:'mirror', name:'-mirror', radius_mm:-327.625},
      {uid:'l', kind:'lens', name:'-lens', focal_mm:-67.5},
    ]},
  };
  const graph = {nodes:[{kind:'layout', label:project.title, project}]};
  for (const rows of [buildOpticalBomRows(project), buildChainBomRows(graph)]) {
    for (const lang of ['en','zh']) {
      exportBomCsv(rows, 'test', lang);
      const [, mirror, lens] = (await downloaded.text()).split('\r\n').map(row => row.split(','));
      assert.equal(mirror[0], "'-stage");
      assert.equal(lens[2], "'-lens");
      assert.equal(Number(mirror[6]), -327.625);
      assert.equal(Number(lens[7]), -67.5);
    }
  }
});
