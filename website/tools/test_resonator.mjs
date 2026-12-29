import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cavityMode,traceCavity,sphericalSag,plotEnvelope,stableCells} from '../instrument.js';
import {crystalMode,reductionOffset} from '../crystal-cavity.js';
const wavelength = .001064;
function near(a,b,tol=1e-10) {
  assert.ok(Math.abs(a-b) < tol*Math.max(1,Math.abs(b)), `${a} differs from ${b}`);
}
const multiply = ([a,b,c,d],[e,f,g,h]) => [a*e+b*g,a*f+b*h,c*e+d*g,c*f+d*h];
function matrixAtFirstMirror(l,r1,r2) {
  const p = [1,l,0,1];
  return [[1,0,-2/r1,1],p,[1,0,-2/r2,1],p].reduce(multiply);
}
test('default cavity matches its two incident wavefronts and longitudinal spacing', () => {
  const m=cavityMode(240,150,180);
  assert.equal(m.state,'stable'); near(m.product,.2); near(m.waistZ,96); near(m.rayleigh,72); near(m.fsrMHz,624.5676208333);
  for (const [z,r] of [[0,150],[240,180]]) {
    const dist=Math.abs(z-m.waistZ);
    near(dist + m.rayleigh**2/dist, r);
  }
});

test('rendered mirror vertices stay fixed while both signed spherical profiles respond to radius', () => {
  for (const width of [320,820]) {
    for (const side of [1,-1]) {
      for (const radius of [60,150,500,-60,-150,-500,Infinity]) {
        const r1 = side === 1 ? radius : 260;
        const r2 = side === -1 ? radius : 260;
        const model = cavityMode(95,r1,r2);
        for (const view of model.state === 'stable' ? ['ray','mode'] : ['ray']) {
          const svg = {setAttribute() {}};
          const layout = plotEnvelope(svg, model, view, 'test',width,traceCavity(95,r1,r2));
          const mirror = side === 1 ? 'M1' : 'M2';
          const path = kind => Array.from(svg.innerHTML.match(new RegExp('data-'+kind+'="'+mirror+'" d="([^"]+)"'))[1]
            .matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g), p => [Number(p[1]),Number(p[2])]);
          const section = path('mirror');
          const vertex = side === 1 ? layout.left : layout.right;
          const expectedSag = h => Number.isFinite(radius) ? radius*(1-Math.cos(Math.asin(h/Math.abs(radius)))) : 0;
          near(section[16][0], vertex, 1e-6);
          const pxPerMm = 6 * (section.at(-1)[1]-section[0][1]) / 40;
          section.forEach(([x],i) => near(x-vertex, side*pxPerMm*expectedSag((i-16)*20/16),1e-5));
          const physical = path('physical-mirror');
          near(physical[16][0],vertex,1e-6);
          near(physical[0][0]-vertex,side*(layout.x(1)-layout.x(0))*expectedSag(layout.maximum/1000),1e-5);
          assert.equal(/NaN|undefined/.test(svg.innerHTML),false);
        }
      }
    }
  }
  near(sphericalSag(60,20),3.431457505076198);
  near(sphericalSag(-500,20),-0.400160128128144);
  assert.throws(() => sphericalSag(10,11), RangeError);
});

test('signed stability atlas and external waists agree with independent round-trip matrices', () => {
  const inside = ([l,r],p) => {
    const crosses = p.map(([x,y], i) => {
      const [nx,ny] = p[(i+1)%p.length];
      return (nx-x)*(r-y) - (ny-y)*(l-x);
    });
    return crosses.every(c => c>=-1e-8) || crosses.every(c => c<=1e-8);
  };
  let checked = 0;
  for (const r1 of [-500,-150,-60,60,150,500,Infinity]) for (const face of [-1,0,1]) {
    const cells = stableCells(r1,face);
    const withCrystal = stableCells(r1,face,reductionOffset());
    for (let l=41;l<500;l+=9) for (let magnitude=61;magnitude<500;magnitude+=11) {
      const r2 = face ? face*magnitude : Infinity;
      const state = crystalMode(l,r1,r2).state;
      if (state === 'stable' || state === 'unstable')
        assert.equal(withCrystal.some(p=>inside([l,magnitude],p)),state === 'stable');
      const [a,,c,d]=matrixAtFirstMirror(l,r1,r2);
      if (Math.abs(Math.abs(a+d)-2) < 1e-10) continue;
      const stable = Math.abs(a+d)<2;
      assert.equal(cells.some(p=>inside([l,magnitude],p)),stable,JSON.stringify({l,r1,r2}));
      const model = cavityMode(l,r1,r2);
      assert.equal(model.state,stable ? 'stable' : 'unstable');
      if (stable) {
        near(model.waistZ, -(a-d)/(2*c));
        near(model.rayleigh,Math.sqrt(4-(a+d)**2)/(2*Math.abs(c)));
      }
      checked++;
    }
  }
  assert.ok(checked>40000);
  assert.ok(cavityMode(100,-150,180).waistZ<0);
  assert.ok(cavityMode(100,180,-150).waistZ>100);
  assert.equal(cavityMode(100,Infinity,-150).state,'unstable');
  assert.throws(()=>cavityMode(100,0,150),RangeError);
});
test('independent round-trip fixed point for asymmetric, symmetric and planar configurations', () => {
  let comparisons=0;
  for (let l=40; l<=500; l+=11) for (const r1 of [Infinity,67,102,146,207,243,333,499]) {
    for (let r2=60;r2<=500;r2+=13) {
      const m=cavityMode(l,r1,r2);
      const [a,b,c,d]=matrixAtFirstMirror(l,r1,r2);
      near((a+d)/2,2*m.product-1);
      if (Math.abs(Math.abs(a+d)-2)<1e-10) {
        assert.ok(['boundary','confocal'].includes(m.state)); continue;
      }
      if (Math.abs(a+d)>2) { assert.equal(m.state,'unstable'); continue; }
      assert.equal(m.state,'stable');
      const re=(a-d)/(2*c);
      const im=Math.sqrt(4-(a+d)**2)/(2*Math.abs(c));
      near(-m.waistZ,re); near(m.rayleigh,im);
      for (const z of [0,l/4,l/2,.75*l,l]) {
        near(m.radiusAt(z),Math.sqrt(wavelength/Math.PI*((re+z)**2/im+im)));
        comparisons++;
      }
      near(a*d-b*c,1);
    }
  }
  assert.ok(comparisons>20000);
});
test('marginal, confocal and plano-concave transitions', () => {
  for (const dims of [[150,150,200],[330,150,180],[200,Infinity,200],[150,Infinity,Infinity]]) {
    const m=cavityMode(...dims); assert.equal(m.state,'boundary'); assert.equal(m.radiusAt,undefined);
  }
  const conf=cavityMode(150,150,150); assert.equal(conf.state,'confocal'); near(conf.waistZ,75); near(conf.rayleigh,75);
  const flat=cavityMode(110,Infinity,220); near(flat.waistZ,0); near(flat.rayleigh,110);
  assert.equal(cavityMode(180,100,300).state,'unstable');
  assert.equal(cavityMode(330.001,150,180).state,'unstable');
  assert.equal(cavityMode(329.999,150,180).state,'stable');
  assert.equal(cavityMode(149.999,150,180).state,'stable');
  assert.equal(cavityMode(150.001,150,180).state,'unstable');
  assert.throws(()=>cavityMode(0,150,180),RangeError);
});
test('folded traces reproduce the independent ray vector after every round trip', () => {
  for (const [l,r1,r2] of [[240,150,180],[150,150,150],[180,100,300],[110,Infinity,220]]) {
    const [a,b,c,d]=matrixAtFirstMirror(l,r1,r2);
    let h=.05,theta=0;
    const segments=traceCavity(l,r1,r2);
    assert.equal(segments.length,12);
    for (let i=0;i<segments.length;i+=2) {
      const out=segments[i],back=segments[i+1];
      near(out.z0,0); near(out.z1,l); near(back.z0,l); near(back.z1,0);
      near(out.y0,h); near(out.y1,back.y0);
      [h,theta]=[a*h+b*theta,c*h+d*theta];
      near(h,back.y1);
    }
  }
});
