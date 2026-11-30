import assert from 'node:assert/strict';
import test from 'node:test';
import {lensBodyPath, mirrorOrientation, pupilProjection, surfacePath} from '../src/components/opticSurface.js';

const vertices = path => path.match(/[-+\deE.]+ [-+\deE.]+/g).map(p=>p.split(' ').map(Number));
const nearly = (a,b) => assert.ok(Math.abs(a-b)<1e-8, `${a} ≠ ${b}`);
const mirror = (r,orientation=1) => vertices(surfacePath({x:0,y:0,halfHeight:48,radiusMm:r,orientation}));

test('sphere sag matches independent circle geometry and each vertex stays on axis', () => {
  for (const r of [50, 80, 150, 180, 200, 2000]) {
    const points = mirror(r);
    const pxPerMm = 48/25;
    for (const [px, py] of points) {
      const physicalY = py / pxPerMm;
      nearly(px, (r - Math.sqrt(r*r - physicalY*physicalY)) * pxPerMm);
    }
    assert.deepEqual(points[Math.floor(points.length/2)], [0,0]);
    for (const orientation of [-1,1]) {
      const concave = mirror(r,orientation), convex = mirror(-r,orientation);
      nearly(convex[0][0], -concave[0][0]);
    }
  }
  let previous = Infinity;
  for (const r of [.01, .05, .1, 1, 10, 25, 49, 50, 51, 100, 1000, 1e6, 1e14]) {
    const sag = mirror(r)[0][0];
    assert.ok(sag>0 && sag<previous);
    previous=sag;
  }
  assert.ok(mirror(null).every(([x])=>x===0));
  assert.equal(surfacePath({x:0,y:0,halfHeight:48,radiusMm:0}), '');
  assert.equal(mirrorOrientation('standing_wave',0), 1);
  for (const [mode,index] of [['standing_wave',1],['standing_wave',4],['single_pass',0],['ring',0]]) {
    assert.equal(mirrorOrientation(mode,index), -1);
  }
});

test('lens faces respond independently without moving vertices or crossing on thin displays', () => {
  const body = (a,b,width) => vertices(lensBodyPath({x1:0,x2:width,y:0,halfHeight:45,frontRadiusMm:a,backRadiusMm:b}));
  for (const width of [.01, 2, 35, 200]) {
    const lens = body(60,-40,width), changed = body(200,-40,width);
    const backChanged = body(60,70,width);
    assert.deepEqual(lens.slice(25),changed.slice(25));
    assert.deepEqual(lens.slice(0,25),backChanged.slice(0,25));
    assert.notEqual(lens[0][0],changed[0][0]);
    assert.deepEqual(lens[12],[0,0]);
    assert.deepEqual(lens[37],[width,0]);
    for(let i=0;i<25;i++) assert.ok(lens[i][0]<lens[49-i][0]);
    const meniscus = body(60,60,width);
    for(let i=0;i<25;i++) nearly(meniscus[49-i][0]-meniscus[i][0],width);
  }
  assert.ok(body(null,150,12).slice(0,3).every(([x])=>x===0));
});

test('decentered and rotated clear openings project on the selected axis', () => {
  const pupil = {shape:'ellipse',width_mm:4,height_mm:2,center_t_mm:3,center_s_mm:-2,angle_deg:90};
  assert.deepEqual(pupilProjection(pupil,'tangential'),{min:2,max:4});
  assert.deepEqual(pupilProjection(pupil,'sagittal'),{min:-4,max:0});
  const rotated = {...pupil,angle_deg:45};
  nearly(pupilProjection(rotated).max,3+Math.sqrt(2.5));
  nearly(pupilProjection({...rotated,shape:'rectangle'}).max,3+3/Math.sqrt(2));
  assert.equal(pupilProjection({shape:'ellipse'}),null);
});
