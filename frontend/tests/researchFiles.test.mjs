import assert from 'node:assert/strict';
import test from 'node:test';
import {archivedId, canArchive, workspaceFiles, workspaceReferences} from '../src/components/researchFiles.js';

const files = [
  {path:'数据/A/sample.CSV', status:'new'},
  {path:'数据/B/sample.csv', status:'changed', attachment_id:2},
  {path:'结果/summary.md', status:'synced', attachment_id:3},
  {path:'旧结果/summary.md', status:'new'},
  {path:'元件库/目录.csv', status:'synced', attachment_id:5},
  {path:'元件库/原始.bin', status:'unsupported'},
  {path:'数据/A/image.TIF', status:'too_large'},
];

test('workspace filters match nested folders and Windows-style searches without changing archive paths', () => {
  assert.deepEqual(workspaceFiles(files, 'all', ' 数据\\A  .csv '), [files[0]]);
  assert.deepEqual(workspaceFiles(files, 'reports', 'summary'), [files[2]]);
  assert.deepEqual(workspaceFiles(files, 'inventory', ''), [files[4], files[5]]);
  assert.deepEqual(workspaceFiles(files, 'all', ' '), files);
});

test('bulk archive is limited to visible new or modified files', () => {
  assert.deepEqual(workspaceFiles(files, 'pending', ''), [files[0],files[1],files[3]]);
  assert.deepEqual(workspaceFiles(files, 'all', '数据').filter(canArchive).map(file => file.path),
    ['数据/A/sample.CSV','数据/B/sample.csv']);
  assert.deepEqual(workspaceFiles(files, 'all', 'missing').filter(canArchive), []);
});

test('only confirmed snapshots can be referenced in a draft', () => {
  assert.equal(archivedId(files[1]), null);
  assert.equal(archivedId(files[2]), 3);
  assert.deepEqual(workspaceReferences([...files,files[2],{status:'synced'},{status:'synced',attachment_id:'stale'}]), [3,5]);
});
