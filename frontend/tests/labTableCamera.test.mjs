import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {createTableCamera} from '../src/components/lab3d/tableCamera.js';
import {spatialLayout} from '../src/components/lab3d/viewer.js';
import {axisHeight,boardSize,buildHardware,disposeTree,gridPitch} from '../src/components/lab3d/optomechanics.js';
import {frameScale} from '../src/components/lab3d/benchFrame.js';

const straight=(length=100)=>({
  min:0,max:length,routes3d:{primary:[{start:0,end:length,x:0,y:0,angle:0}]},
  items:[
    {key:'hr',kind:'mirror',z:0},
    {key:'gain',kind:'crystal',z:40,end:55},
    {key:'oc',kind:'mirror',z:length},
  ],
});
const folded={
  min:-130,max:380,routes3d:{
    '["stage-1","primary"]':[
      {start:0,end:100,x:0,y:0,angle:0},
      {start:100,end:180,x:100,y:0,angle:Math.PI/2},
      {start:180,end:380,x:100,y:80,angle:-Math.PI/4},
    ],
    '["stage-1","pump"]':[{start:-130,end:0,x:-130,y:0,angle:0}],
    '["stage-2","primary"]':[{start:0,end:300,x:320,y:-70,angle:.15}],
  },
  items:[
    {pathUid:'["stage-1","pump"]',key:'launch',kind:'source',z:-130,emitter:true},
    {pathUid:'["stage-1","primary"]',key:'bend',kind:'mirror',normalAngle:-Math.PI/4,z:100},
    {pathUid:'["stage-1","primary"]',key:'lens',kind:'lens',z:150},
    {pathUid:'["stage-2","primary"]',key:'other-lens',kind:'lens',z:150},
    {pathUid:'["stage-2","primary"]',key:'end',kind:'probe',z:300},
  ],
  widths:[{pathUid:'["stage-1","primary"]',points:[[0,.5,1],[100,.6,1],[380,.7,2]]}],
  showGuide:true,magnification:12,
  beams:[{pathUid:'["stage-1","primary"]',points:[[0,.5],[100,.6],[380,.7]]}],
};
const screen=(p,view)=>p.clone().project(view.camera);
function visible(p,view,w,h){
  const v=screen(p,view);
  assert.ok(Math.abs(v.x)<=.93&&Math.abs(v.y)<=1-2*Math.min(h*.22,60)/h+1e-8&&Math.abs(v.z)<1,
    'point '+p.toArray()+' clipped at '+v.toArray()+' in '+w+'×'+h);
}
function visiblePath(layout,view,w,h){
  for(const {x,y} of layout.endpoints)visible(new Vector3(x,axisHeight,y),view,w,h);
  for(const item of layout.items){
    for(const box of [item.hit,item.knobs].filter(Boolean)){
      for(const {x} of [box.min,box.max])for(const {y} of [box.min,box.max])for(const {z} of [box.min,box.max]){
        visible(new Vector3(x,y,z).applyMatrix4(item.pose),view,w,h);
      }
    }
  }
}

test('twentyfold expansion on each axis keeps the same grid pitch with three slab meshes',()=>{
  assert.ok(boardSize.width>=384*20&&boardSize.depth>=240*20);
  assert.equal(gridPitch,12);
  const {root}=buildHardware([],false);
  assert.equal(root.children.length,3);
  const grid=root.children.find(node=>node.material.isShaderMaterial).material.uniforms.grid.value;
  assert.equal(grid.x,boardSize.width/gridPitch);
  assert.equal(grid.y,boardSize.depth/gridPitch);
  disposeTree(root);
});

test('path fit ignores unused tabletop and projects all four edges of the full table on request',()=>{
  for(const scene of [straight(),folded]){
    const layout=spatialLayout(scene);
    if(scene===folded){
      assert.equal(layout.items[2].stretch,1);
      assert.equal(layout.items[3].stretch,1);
    }
    const view=createTableCamera();
    view.update(layout,scene);
    for(const [w,h] of [[1333,504],[320,310],[220,310],[960,340],[780,920]]){
      view.resize(w,h);
      for(const name of ['fit','side','top','board']){
        view.fit(name);
        visiblePath(layout,view,w,h);
        if(name==='board'){
          for(const x of [-.5,.5])for(const z of [-.5,.5])for(const y of [-8.2,0]){
            visible(new Vector3(x*layout.board.width,y,z*layout.board.depth),view,w,h);
          }
        }
        if(name==='fit'&&scene!==folded){
          const [a,b]=layout.endpoints.map(p=>screen(new Vector3(p.x,axisHeight,p.y),view));
          assert.ok((b.x-a.x)*w/2>Math.min(.64*w,1.3*h));
        }
      }
    }
  }
});

test('fitting includes radii of large elliptical beams with endpoints well beyond mount dimensions',()=>{
  const scene=straight();
  scene.widths=[{points:[[0,70,5],[40,.5,.2],[100,1,90]]}];
  const layout=spatialLayout(scene),view=createTableCamera();
  view.resize(480,340);
  view.update(layout,scene);
  for(const name of ['fit','top','side']){
    view.fit(name);
    for(const [z,t,s] of scene.widths[0].points){
      for(let a=0;a<2*Math.PI;a+=.1){
        visible(new Vector3(layout.axis(z),axisHeight+s*layout.scale*Math.sin(a),t*layout.scale*Math.cos(a)),view,480,340);
      }
    }
  }
});

test('the camera reports the actual preset across section switches and clears it after manual changes',()=>{
  const active=[],view=createTableCamera(name=>active.push(name));
  const all=spatialLayout(folded);
  view.resize(1024,480);
  view.update(all,folded);
  view.fit('board');
  const overview=view.px;
  view.update(spatialLayout(folded,all),folded);
  assert.equal(view.px,overview);
  const scene=straight(),one=spatialLayout(scene,all);
  view.update(one,scene);
  assert.ok(view.px>overview*15);
  visiblePath(one,view,1024,480);
  assert.deepEqual(active,['fit','board','fit']);
  view.orbit(.1,.1);
  view.magnify(1.2);
  view.fit('top');
  view.pan(20,14);
  view.fit('side');
  view.resize(640,520);
  assert.deepEqual(active.slice(3),[null,'top',null,'side']);
});

test('zoom is anchored to the pointer and remains usable near the far corners after an orbit',()=>{
  const scene=straight(),layout=spatialLayout(scene),view=createTableCamera();
  view.resize(1024,520);
  view.update(layout,scene);
  const start=view.px;
  view.fit('board');
  assert.ok(view.px<start/15);
  for(const sign of [1,-1]){
    view.fit('board');
    const far=new Vector3(sign*layout.board.width*.47,0,sign*layout.board.depth*.46);
    const before=screen(far,view);
    view.magnify(40,before.x*512,-before.y*260);
    const after=screen(far,view);
    assert.ok(Math.hypot(after.x-before.x,after.y-before.y)<1e-9);
    view.pan(-after.x*512,after.y*260);
    assert.ok(Math.hypot(screen(far,view).x,screen(far,view).y)<1e-9);
    view.orbit(1,.25);
    const v=screen(far,view);
    assert.ok(Math.abs(v.x)<.2&&Math.abs(v.y)<.2&&Math.abs(v.z)<1);
    view.magnify(.0001);
    assert.ok(view.px<start/15);
  }
  view.fit();
  assert.equal(view.px,start);
  visiblePath(layout,view,1024,520);
});

test('a long live slide leaves neighbouring mounts and the camera fixed until the next fit',()=>{
  const scene=straight(),layout=spatialLayout(scene),view=createTableCamera();
  view.resize(860,420);
  view.update(layout,scene);
  const before=layout.items.slice(0,2).map(i=>screen(new Vector3(i.x,axisHeight,i.depth),view));
  view.hold();
  const next=straight(3000),extended=spatialLayout(next,layout);
  for(const dragging of [true,false]){
    view.update(extended,next,dragging);
    before.forEach((original,index)=>{
      const i=extended.items[index];
      const p=screen(new Vector3(i.x,axisHeight,i.depth),view);
      assert.ok(Math.hypot(p.x-original.x,p.y-original.y)<1e-9);
    });
  }
  view.fit();
  visiblePath(extended,view,860,420);
  view.fit('board');
  visiblePath(extended,view,860,420);
});

test('dense paths allocate room for mounts and retain one common radius and length scale',()=>{
  const scene=straight(20000);
  scene.items=Array.from({length:120},(_,i)=>({key:'mount-'+i,kind:'lens',z:i*scene.max/119}));
  const layout=spatialLayout(scene),view=createTableCamera();
  assert.ok(layout.items[1].x-layout.items[0].x>18);
  assert.equal(layout.scale,frameScale(scene.min,scene.max,scene.routes3d,scene.items));
  view.resize(560,410);
  view.update(layout,scene);
  visiblePath(layout,view,560,410);
  view.resize(280,460);
  visiblePath(layout,view,280,460);
});
