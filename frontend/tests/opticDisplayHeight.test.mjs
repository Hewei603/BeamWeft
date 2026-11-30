import assert from 'node:assert/strict';
import {test} from 'node:test';
import {opticDisplayHeight} from '../src/components/opticDisplayHeight.js';
import {engineeringInView,engineeringProfile} from '../src/components/beamProjection.js';
import {profileInView} from '../src/components/plotViewport.js';

test('a mirror clears the beam at its own face and a thick lens clears its interior peak', () => {
  const profiles = new Map([
    ['primary T', [[[0,11],[2,.5],[4,1.5],[6,4],[9,.5]]]],
    ['primary S', [[[2,2],[4,2]]]],
    ['incident', [[[3,2.8],[5,2.8]]]],
  ]);
  const height = opticDisplayHeight(profiles,[],25);
  assert.equal(height(2,2,44),59);    // sagittal profile
  assert.equal(height(3,3,44),80.5);  // overlapping branch
  assert.equal(height(5,8,45),114);   // thick lens includes the knot at z=6
  assert.equal(height(9,9,44),44);
  assert.equal(height(0.5,0.5,48),223.375); // both sides from interpolation at the mirror
});

test('signed off-axis edges, center-only traces and branches use the same view as the plotted beams', () => {
  const tilted = engineeringProfile({
    center_profile:[[0,6],[5,-6],[8,-9]], profile:[[0,1],[5,1.25],[8,1]],
  });
  const chiefOnly = engineeringProfile({center_profile:[[3,9],[4,9.5]]});
  const height = opticDisplayHeight(new Map(),[tilted,chiefOnly],12);
  assert.equal(height(0,0,48),96.6);     // six units offset plus one unit radius
  assert.equal(height(5,5,48),100.05);   // lower edge at -7.25
  assert.equal(height(3.5,3.5,48),125);  // another visible path has a center but no width
  assert.equal(height(2.5,2.5,48),48);   // crossing of the engineering axis
});

test('viewport edges, gaps, single samples and independently known values on two sides of a face', () => {
  const view={start:2,end:10};
  const plane={profile:[[0,7],[4,3],[7,9],[7,.2],[9,.4],[12,4]],profile_breaks:[2,3,5]};
  const runs=profileInView(plane.profile,plane.profile_breaks,view);
  const projected=engineeringInView(engineeringProfile({center_profile:[[0,0],[3,0]],profile:[[0,8],[3,2]]}),view);
  const height=opticDisplayHeight(new Map([[plane,runs]]),[projected],10);
  assert.equal(height(1,1,40),40);
  assert.equal(height(2,2,40),59);  // exact clipped-view boundary
  assert.equal(height(5,6,40),40);  // no interpolation across a solver omission
  assert.equal(height(7,7,40),103.5); // both one-sided values are present at z=7
  assert.equal(height(9,10,40),40);
  assert.equal(opticDisplayHeight(new Map(),[],100)(0,20,45),45);
});
