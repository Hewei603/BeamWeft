import assert from 'node:assert/strict';
import test from 'node:test';
import {bindSharedRange,newIncidentPath} from '../src/components/benchGeometry.js';
import {actionLabel,mirrorAction,reconcileSharedInteractions,upstreamFaces} from '../src/components/sharedInteractions.js';
import {withIncidentWavelength} from '../src/components/sharedMedium.js';

const elements=[
  {uid:'input',kind:'mirror'}, {uid:'relay',kind:'lens'}, {uid:'plate',kind:'space',length_mm:4},
  {uid:'fold',kind:'mirror'}, {uid:'tail',kind:'space',length_mm:2},
];
const project={system:{elements},incident_paths:[]};

test('new branch leaves both entry and internal mirrors undecided while lenses keep their own model',()=>{
  const path=bindSharedRange(newIncidentPath(project,'input'),elements,'input','tail');
  assert.equal(mirrorAction(path,'input'),'');
  assert.equal(mirrorAction(path,'fold'),'');
  assert.equal(actionLabel(path,elements[1],{lens:{label:'薄透镜'}}),'薄透镜');
  assert.deepEqual(upstreamFaces(elements,2).map(el=>el.uid),['input','relay']);
  assert.deepEqual(upstreamFaces(elements,3),[]);
});

test('moving entry and replacing a downstream mirror retain actions only on the remaining optics',()=>{
  const path={...newIncidentPath(project,'input'),through_uid:'tail',shared_interactions:{input:'transmit_thin',fold:'reflect'}};
  const next=bindSharedRange(path,elements,'plate','tail');
  assert.deepEqual(next.shared_interactions,{fold:'reflect'});
  assert.equal(mirrorAction(bindSharedRange(next,elements,'input','tail'),'input'),'');
  const old={...project,incident_paths:[path]};
  const moved={...old,system:{elements:elements.map(el=>el.uid==='fold'?{...el,uid:'new-fold'}:el)}};
  const resolved=reconcileSharedInteractions(old,moved);
  assert.deepEqual(resolved.incident_paths[0].shared_interactions,{input:'transmit_thin'});
  assert.deepEqual(path.shared_interactions,{input:'transmit_thin',fold:'reflect'});
});

test('only archived reflection has legacy provenance; explicit geometric choices survive wavelength changes',()=>{
  const old={target_uid:'input',through_uid:'tail',shared_interactions:{input:'legacy_reflect',fold:'transmit_thin'},wavelength_nm:808};
  assert.equal(mirrorAction({},'input'),'');
  assert.match(actionLabel(old,elements[0]),/历史.*反射/);
  assert.deepEqual(withIncidentWavelength(old,810).shared_interactions,{fold:'transmit_thin'});
  assert.equal(mirrorAction(old,'input'),'legacy_reflect');
});
