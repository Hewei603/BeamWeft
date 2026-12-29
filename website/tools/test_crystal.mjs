import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cavityMode, crystalGeometry, crystalMode, DEMO_CRYSTAL, reductionOffset, traceCrystal} from '../crystal-cavity.js';

function near(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `expected ${expected}, got ${actual}`);
}

test('real, reduced, and propagation-time distances distinguish the interfaces and both exterior waists', () => {
  const g = crystalGeometry(240);
  assert.deepEqual([g.front,g.back,g.reducedLength,g.opticalLength,reductionOffset()], [111,129,232,254.4,8]);
  for (const z of [-15,0,111,113,120,129,224,240,318]) near(g.toPhysical(g.toReduced(z)), z);
  near(g.toReduced(120),116);
  near(g.fromOpticalDistance(g.front), g.front);
  near(g.fromOpticalDistance(g.front + g.thickness * g.index), g.back);
  near(g.fromOpticalDistance(g.opticalLength),240);
  for (const value of [NaN,-2,0,18]) assert.throws(() => crystalGeometry(value), RangeError);
  assert.throws(() => crystalGeometry(40,{thickness:-1,index:1.8}), RangeError);
  assert.throws(() => crystalGeometry(40,{thickness:2,index:NaN}), RangeError);
});

// Compose propagation, flat Snell interfaces and reflection in real (y, theta).
const space = d => [1,d,0,1], face = (n1,n2) => [1,0,0,n1/n2], mirror = r => [1,0,-2/r,1];
const multiply = ([a,b,c,d],[e,f,g,h]) => [a*e+b*g,a*f+b*h,c*e+d*g,c*f+d*h];
test('mode, boundary, local spots and longitudinal interval match an explicit multi-interface ABCD cavity', () => {
  const n = DEMO_CRYSTAL.index, d = DEMO_CRYSTAL.thickness, lambda = .001064;
  for (const [length,r1,r2] of [[240,150,180],[118,Infinity,220],[100,-350,180],[300,430,230],[180,100,300],[90,Infinity,Infinity]]) {
    const g = crystalGeometry(length);
    const pass = [space(g.front),face(n,1),space(d),face(1,n),space(g.front)].reduce(multiply);
    const [a,b,c,v] = [mirror(r1),pass,mirror(r2),pass].reduce(multiply);
    const m = crystalMode(length,r1,r2);
    near(2*m.product-1,(a+v)/2);
    near(m.fsrMHz,299792.458/(2*(2*g.front+n*d)));
    if (Math.abs(a+v) >= 2) {
      assert.equal(m.radiusAt,undefined);
      continue;
    }
    assert.equal(m.state,'stable');
    const real = (a-v)/(2*c), imag = Math.sqrt(4-(a+v)**2)/(2*Math.abs(c));
    for (const [z,travel] of [[0,0],[g.front,g.front],[length/2,g.front+d/2/n],[g.back,g.front+d/n],[length,2*g.front+d/n]]) {
      near(m.radiusAt(z),Math.sqrt(lambda/Math.PI*((real+travel)**2 + imag**2)/imag));
    }
    near(m.radiusAt(m.waistZ),m.waist);
  }
  const confocal = crystalMode(158,150,150);
  assert.equal(confocal.state,'confocal');
  near(confocal.waistZ,79);
  assert.equal(crystalMode(158,150,240).state,'boundary');
  const empty = cavityMode(240,150,180);
  for (const crystal of [{thickness:0,index:1.8},{thickness:18,index:1}]) {
    const model = crystalMode(240,150,180,lambda,crystal);
    near(model.radiusAt(113),empty.radiusAt(113));
    near(model.fsrMHz, empty.fsrMHz);
  }
});

test('rays refract continuously and packet crossings respect the slab flight time on forward and reverse trips', () => {
  const length = 240, r1 = 150, r2 = 180, g = crystalGeometry(length);
  const rays = traceCrystal(length,r1,r2,{height:.1,angle:.002,roundTrips:2});
  assert.equal(rays.length,4);
  let angle=.002, height=.1;
  rays.forEach((ray,i) => {
    const [first,inside,last] = ray.segments;
    const forward = i%2===0, sign=forward ? 1 : -1;
    near((first.y1-first.y0)/(first.z1-first.z0),sign*angle);
    near((inside.y1-inside.y0)/(inside.z1-inside.z0),sign*angle/g.index);
    near((last.y1-last.y0)/(last.z1-last.z0),sign*angle);
    near(first.y1,inside.y0); near(inside.y1,last.y0);
    near(ray.at(g.front/g.opticalLength).z,forward ? g.front : g.back);
    const exitTime=(g.front+g.thickness*g.index)/g.opticalLength;
    near(ray.at(exitTime).z,forward ? g.back : g.front);
    near(ray.at(exitTime).y,inside.y1);
    assert.deepEqual(ray.at(1),{z:forward ? length : 0,y:ray.y1});
    height += angle * (2*g.front+g.thickness/g.index);
    near(ray.y1,height);
    angle -= 2*height/(forward ? r2 : r1);
  });
});
