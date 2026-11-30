import assert from 'node:assert/strict';
import test from 'node:test';
import {URLSearchParams} from 'node:url';
import {readStudyLink,studyRecordPath} from '../src/components/studyLink.js';

test('saved calculation links identify one positive case-scoped record and do not change ordinary navigation',()=>{
  assert.deepEqual(readStudyLink(new URLSearchParams('model_revision=3')),{requested:false,id:null,error:''});
  assert.deepEqual(readStudyLink(new URLSearchParams('study=27')),{requested:true,id:27,error:''});
  assert.equal(studyRecordPath('3',27),'/cases/3?study=27');
  assert.equal(studyRecordPath('../3',27),null);
  assert.equal(studyRecordPath(3,0),null);
  for(const query of ['study=','study=-1','study=0','study=1e2','study=1.5','study=1&study=2','study=9007199254740992','study=../27']){
    const read=readStudyLink(new URLSearchParams(query));
    assert.equal(read.id,null);assert.ok(read.error);assert.equal(read.requested,true);
  }
});
