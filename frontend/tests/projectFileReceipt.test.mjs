import test from 'node:test';
import assert from 'node:assert/strict';
import {projectFileUrl} from '../src/components/projectFileReceipt.js';
test('a restored file points to its own local case and selected frozen revision',()=>{
  assert.equal(projectFileUrl('http://127.0.0.1:8901/cases/12?model_revision=35'),'http://127.0.0.1:8901/cases/12?model_revision=35');
  assert.equal(projectFileUrl('http://[::1]:8901/cases/12'),'http://[::1]:8901/cases/12');
});
test('untrusted and malformed restoration destinations cannot become open links',()=>{
  for(const value of ['javascript:alert(1)','https://remote.example/cases/1','http://user:pass@localhost/cases/1','http://localhost/cases/0','http://localhost/cases/1?redirect=somewhere','http://localhost/cases/1#token','http://localhost/cases/1?model_revision=NaN'])assert.throws(()=>projectFileUrl(value));
});
