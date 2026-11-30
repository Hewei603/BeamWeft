import test from 'node:test';
import assert from 'node:assert/strict';
import {cursorBeamReadings, radiusAtZ, sampleAtZ} from '../src/components/benchCursorSamples.js';

test('reads original solver knots and labels between-knot values as interpolation', () => {
  const profile=[[-15,.15],[-5,.05],[15,.25]];
  assert.deepEqual(sampleAtZ(profile,[], -5),{kind:'sample',value:.05});
  const reading=sampleAtZ(profile,[],0);
  assert.equal(reading.kind,'interpolated');
  assert.ok(Math.abs(reading.value-.1)<1e-14);
  assert.deepEqual(sampleAtZ(profile,[],-16),{kind:'missing'});
  assert.deepEqual(sampleAtZ(profile,[],16),{kind:'missing'});
});

test('reports ambiguous coincident faces and never interpolates across unsolved spans', () => {
  const profile=[[0,.1],[1,.2],[1,.4],[2,.5],[12,.65]];
  assert.deepEqual(sampleAtZ(profile,[4],1),{kind:'multiple'});
  assert.deepEqual(sampleAtZ(profile,[4],1.5),{kind:'interpolated',value:.45});
  assert.deepEqual(sampleAtZ(profile,[4],3),{kind:'missing'});
  assert.deepEqual(sampleAtZ(profile,[4],12),{kind:'sample',value:.65});
  assert.deepEqual(sampleAtZ([[0,.1],[0,.1+Number.EPSILON*.1]],[],0),{kind:'sample',value:.1});
});

test('does not substitute data from another axis or invent readings inside omitted optics', () => {
  const plane={profile:[[0,1],[30,2]], profile_omissions:[{start_mm:0,end_mm:30}]};
  assert.deepEqual(radiusAtZ(plane,20),{kind:'missing'});
  assert.deepEqual(radiusAtZ(plane,30),{kind:'sample',value:2});
  assert.deepEqual(radiusAtZ(undefined,30),{kind:'missing'});
  assert.deepEqual(sampleAtZ([[1,-.04],[2,.04]],[],1.5),{kind:'interpolated',value:0});
});

test('two beams use one registered world coordinate and retain each physical width convention', () => {
  const plane=profile=>({profile});
  const mode=plane([[0,.1],[10,.3]]), branch=plane([[-10,5],[0,1],[10,3]]);
  const path={uid:'pump',name:'外部光源',tangential:{m2:4},sagittal:{m2:1,second_moment_radius:true}};
  const result={planes:{tangential:mode,sagittal:mode},
    sections:{paths:[{uid:'other',axes:{tangential:mode}},{uid:'pump',entrance_z_mm:6,axes:{tangential:branch,sagittal:branch}}]}};
  const [primary,pump]=cursorBeamReadings(result,'ring',path,5);
  assert.equal(primary.uid,'primary');
  assert.deepEqual(primary.radii[0],{kind:'interpolated',value:.2});
  assert.deepEqual(primary.bases,['gaussian','gaussian']);
  assert.equal(pump.uid,'pump');
  assert.deepEqual(pump.radii[0],{kind:'interpolated',value:2});
  assert.deepEqual(pump.bases,['equivalent','second_moment']);
  assert.equal(pump.beforeJoin,true);
  assert.equal(cursorBeamReadings(result,'ring',path,6)[1].beforeJoin,false);
  const upstream=cursorBeamReadings(result,'ring',path,-10);
  assert.deepEqual(upstream[0].radii,[{kind:'missing'},{kind:'missing'}]);
  assert.deepEqual(upstream[1].radii[1],{kind:'sample',value:5});
});

test('a comparison keeps the branch break or unknown axis alongside a valid primary reading', () => {
  const primary={profile:[[0,.3],[1,.3],[2,.3]],width_basis:'second_moment'};
  const arm={profile:[[0,1],[1,2],[1,3],[2,4]],profile_breaks:[3]};
  const result={planes:{tangential:primary,sagittal:primary},sections:{paths:[{uid:'side',axes:{tangential:arm}}]}};
  const path={uid:'side',tangential:{m2:1,fit_origin:{}}};
  const atFace=cursorBeamReadings(result,'single_pass',path,1);
  assert.deepEqual(atFace[0].radii[0],{kind:'sample',value:.3});
  assert.deepEqual(atFace[1].radii,[{kind:'multiple'},{kind:'missing'}]);
  assert.deepEqual(atFace[1].bases,['equivalent','equivalent']);
  assert.deepEqual(cursorBeamReadings(result,'single_pass',path,1.5)[1].radii,[{kind:'missing'},{kind:'missing'}]);
  const single=cursorBeamReadings(result,'single_pass',undefined,1);
  assert.equal(single.length,1);
  assert.deepEqual(single[0].bases,['second_moment','second_moment']);
  assert.deepEqual(cursorBeamReadings(null,'single_pass',path,1)[0].bases,[null,null]);
});
