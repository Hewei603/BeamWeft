import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OrthographicCamera,Vector3} from 'three';
import {slideAxis,slideOffset,spatialLayout,tableGesture} from '../src/components/lab3d/viewer.js';
import {tableSlide} from '../src/components/lab3d/tableSlide.js';
import {ProjectHistory} from '../src/components/projectHistory.js';
import {benchLayout,freeSpace} from '../src/components/benchGeometry.js';
import {labControls,moveOnTable} from '../src/components/labScene.js';
import {splitTrace} from '../src/components/lab3d/benchFrame.js';
import {axisHeight,buildBeams,buildHardware,disposeTree} from '../src/components/lab3d/optomechanics.js';

function slideExample(){
  const base={system:{mode:'single_pass',elements:[
    {uid:'lens',kind:'lens',focal_mm:75},freeSpace('end',120),
  ]}};
  const history=new ProjectHistory();
  history.reset(base);
  const binding=labControls(base,benchLayout(base)).get('main:lens');
  let frame;
  const clock={
    requestAnimationFrame(fn){assert.ok(!frame);frame=fn;return 0;},
    cancelAnimationFrame(){frame=null;},
  };
  const token=history.begin(base,'Move lens');
  const slide=tableSlide(base,0,{
    update:next=>history.move(token,next),
    finish:()=>history.finishGesture(token),
    cancel:()=>history.cancelGesture(token),
  },(z,id)=>moveOnTable(base,binding,z,id),clock);
  return {base,history,slide,tick(){const pending=frame;frame=null;pending?.();}};
}

test('3D live slides publish the latest position per frame and flush on release with one undo',()=>{
  const {base,history,slide,tick}=slideExample();
  slide.move(9);
  slide.move(14);
  assert.equal(history.project,base);
  tick();
  const firstGap=history.project.system.elements[0];
  assert.equal(firstGap.length_mm,14);
  slide.move(26);
  tick();
  assert.equal(history.project.system.elements[0].uid,firstGap.uid);
  slide.move(33);
  slide.finish();
  tick();
  assert.equal(history.project.system.elements[0].length_mm,33);
  assert.equal(history.project.system.elements[2].length_mm,87);
  assert.equal(history.past.length,1);
  history.step('undo');
  assert.equal(history.project,base);
});

test('cancelling a live preview or dragging back to its origin restores the exact source',()=>{
  for(const cancel of [true,false]){
    const {base,history,slide,tick}=slideExample();
    slide.move(12);
    tick();
    assert.notEqual(history.project,base);
    slide.move(35);
    if(cancel)slide.cancel();
    else{slide.move(0);slide.finish();}
    tick();
    assert.equal(history.project,base);
    assert.equal(history.gesture,null);
    assert.equal(history.past.length,0);
  }
});

test('3D mapping uses one axial transform for negative source locations and finite lengths',()=>{
  const data={min:-70,max:50,items:[
    {key:'source',kind:'source',z:-70},
    {key:'rod',kind:'crystal',z:0,end:10,min:-15,max:29},
    {key:'probe',kind:'probe',z:50},
  ]};
  const {axis,items,scale}=spatialLayout(data);
  assert.equal(items[0].x,axis(-70));
  assert.equal(items[1].x,axis(5));
  assert.equal(items[1].length,scale*10);
  assert.equal(items[1].min,-15);
  assert.equal(items[1].z,0);
  assert.equal(items[2].x,axis(50));
  assert.equal(spatialLayout({min:0,max:0,items:[]}).axis(0),0);
  assert.equal(data.items[1].x,undefined);
});

test('the GPU mesh never bridges a plane-only value, missing interval or adjoining channel',()=>{
  const traces=[[[0,2]],[[1,2],[2,1],[3,.2]],[[6,1],[7,1]],[[10,3]]]
    .map(points=>({points,color:'#ff3366'}));
  const scene=buildBeams(traces,x=>x,false);
  const {index,attributes:{position}}=scene.children[0].geometry;
  const seen=new Set();
  for(let i=0;i<index.count;i+=3){
    const xs=Array.from(index.array.subarray(i,i+3),v=>position.getX(v));
    assert.ok(xs.every(Number.isFinite));
    const first=Math.min(...xs),last=Math.max(...xs);
    if(first!==last)seen.add(first+'-'+last);
  }
  assert.deepEqual([...seen],['1-2','2-3','6-7']);
  disposeTree(scene);
  assert.equal(buildBeams([],z=>z,true).children.length,0);
});

test('physical mesh uses the axial mm scale for both radii without a minimum width or peak normalization',()=>{
  const points=[[-116,.32,.16],[0,.19749,.09],[80,.0001,.00002]];
  for(const max of [80,1960]){
    const {axis,scale}=spatialLayout({min:-116,max,items:[]});
    const group=buildBeams([{points,color:'#ff3366'}, {points:[[23,12,20]],color:'#88bb99'}],axis,false,scale);
    const pos=group.children[0].geometry.attributes.position;
    assert.equal(group.position.y,axisHeight);
    for(const [z,t,s] of points){
      let rt=0,rs=0;
      for(let i=0;i<pos.count;i++)if(Math.abs(pos.getX(i)-axis(z))<1e-5){
        rt=Math.max(rt,Math.abs(pos.getZ(i)));
        rs=Math.max(rs,Math.abs(pos.getY(i)));
      }
      assert.ok(Math.abs(rt/scale/t-1)<1e-6);
      assert.ok(Math.abs(rs/scale/s-1)<1e-6);
    }
    disposeTree(group);
  }
});

test('3D sliding is local and reversible, including dense arrays of optomechanical components',()=>{
  const kinds=['source','probe','lens','aperture','grating','mirror','plate','crystal','generic'];
  const input=Array.from({length:90},(_,i)=>({kind:kinds[i%kinds.length],key:'k'+i,z:i}));
  const {items}=spatialLayout({min:0,max:90,items:input});
  const {root,shift}=buildHardware(items,false);
  const batches=root.children.filter(child=>child.isInstancedMesh);
  assert.ok(batches.length>0&&batches.length<16);
  const before=batches.map(mesh=>mesh.instanceMatrix.array.slice());
  shift('k2',17);
  let shifted=0, stationary=0, disposed=0;
  for(const [i,mesh] of batches.entries()){
    const matrices=mesh.instanceMatrix.array;
    for(let k=12;k<matrices.length;k+=16){
      assert.ok(Number.isFinite(matrices[k]));
      const delta=matrices[k]-before[i][k];
      if(Math.abs(delta-17)<1e-4)shifted++;
      else{assert.equal(delta,0);stationary++;}
    }
    mesh.addEventListener('dispose',()=>disposed++);
  }
  assert.ok(shifted>3&&stationary>shifted);
  shift('k2',0);
  batches.forEach((mesh,i)=>assert.deepEqual(mesh.instanceMatrix.array,before[i]));
  disposeTree(root);
  assert.equal(disposed,batches.length);
});

test('extending the last arm or sliding beside a lens keeps the table origin and neighbouring mounts fixed',()=>{
  const path=(length,z)=>({min:0,max:length,routes3d:{primary:[{start:0,end:length,x:0,y:0,angle:0}]},items:[
    {key:'hr',z:0,kind:'mirror'},
    {key:'l1',z:50,kind:'lens'},
    {key:'l2',z,kind:'lens'},
    {key:'oc',z:length,kind:'mirror'},
  ]});
  const first=spatialLayout(path(100,75));
  const close=spatialLayout(path(100,51),first);
  const long=spatialLayout(path(127,51),close);
  for(const view of [close,long]){
    assert.equal(view.frame,first.frame);
    for(const i of [0,1]){
      assert.deepEqual(view.items[i].pose,first.items[i].pose);
      assert.equal(view.items[i].stretch,first.items[i].stretch);
    }
  }
  assert.equal(close.items[3].x,first.items[3].x);
  assert.equal(long.items[3].x-first.items[3].x,27*first.scale);
  assert.deepEqual(long.board,first.board);
  const extended=spatialLayout(path(50+first.board.width/first.scale,51),long);
  assert.equal(extended.frame,first.frame);
  assert.deepEqual(extended.items[0].pose,first.items[0].pose);
  assert.ok(extended.board.width>first.board.width);
  assert.equal((extended.board.width-first.board.width)%24,0);
  assert.ok(extended.board.width/2>extended.items[3].x);
  assert.ok(first.board.depth>=20*240);
});

const foldedPath=[
  {start:0,end:100,x:0,y:0,angle:0},
  {start:100,end:180,x:100,y:0,angle:Math.PI/2},
  {start:180,end:280,x:100,y:80,angle:0},
];

test('the mesh follows reflected arms, splitting both radii at folds without a diagonal shortcut',()=>{
  const trace={color:'#ff5566',points:[[0,1,2],[280,3.8,7.6]]};
  const view=spatialLayout({min:0,max:280,routes3d:{primary:foldedPath},items:[]});
  const parts=view.mapTrace(trace);
  assert.deepEqual(parts.map(p=>p.points.map(([z])=>z)),[[0,100],[100,180],[180,280]]);
  assert.deepEqual(parts[0].points[1],[100,2,4]);
  assert.deepEqual(parts[0].at(100),parts[1].at(100));
  assert.deepEqual(parts[1].at(180),parts[2].at(180));
  assert.equal(parts[0].at(0).y,parts[0].at(100).y);
  assert.ok(Math.abs(parts[1].at(165).x-parts[1].at(124).x)<1e-10);
  assert.equal(splitTrace([[100,1,2]],foldedPath).length,1);
  assert.equal(splitTrace([[100,1,2],[165,1,2]],foldedPath).length,1);
  const group=buildBeams([trace],view.axis,false,view.scale,false,view.mapTrace);
  const {attributes:{position,tangentXZ},index}=group.children[0].geometry;
  const bends=parts[1].at(100);
  let across=0,height=0;
  for(let i=0;i<position.count;i++)if(tangentXZ.getY(i)>.99&&Math.abs(position.getZ(i)-bends.y)<1e-5){
    across=Math.max(across,Math.abs(position.getX(i)-bends.x));
    height=Math.max(height,Math.abs(position.getY(i)));
  }
  assert.ok(Math.abs(across/view.scale-2)<1e-6);
  assert.ok(Math.abs(height/view.scale-4)<1e-6);
  for(let i=0;i<index.count;i+=3){
    const directions=new Set(Array.from(index.array.subarray(i,i+3),k=>tangentXZ.getX(k)));
    assert.equal(directions.size,1);
  }
  disposeTree(group);
});

test('folded mounts, hit tests and drag axes use their local orientation and static objects never orbit',()=>{
  const view=spatialLayout({min:0,max:280,routes3d:{primary:foldedPath},items:[
    {key:'mirror',kind:'mirror',z:100,normalAngle:-Math.PI/4,locked:true},
    {key:'lens',kind:'lens',z:135,min:100,max:180},
    {key:'oc',kind:'mirror',z:280},
  ]});
  const [mirror,lens,oc]=view.items;
  const normal=new Vector3(1,0,0).transformDirection(mirror.pose);
  const outgoing=new Vector3(1,0,0).reflect(normal);
  assert.ok(outgoing.distanceTo(lens.along)<1e-10);
  assert.ok(lens.hit.containsPoint(new Vector3(lens.x,axisHeight,lens.depth).applyMatrix4(lens.inverse)));
  const camera=new OrthographicCamera();
  camera.updateMatrixWorld();
  assert.equal(slideAxis(lens,camera,3),null);
  assert.equal(tableGesture(lens,null,false),'select');
  assert.equal(tableGesture(oc,null,false),'select');
  assert.equal(tableGesture(mirror,null,false),'select');
  assert.equal(tableGesture(null,null,false),'orbit');
  assert.equal(tableGesture(mirror,null,true),'pan');
  camera.rotation.x=-Math.PI/2;
  camera.updateMatrixWorld();
  const axis=slideAxis(lens,camera,3);
  assert.ok(Math.abs(axis.x)<1e-8);
  assert.ok(Math.abs(axis.y-3)<1e-8);
  assert.equal(tableGesture(lens,axis,false),'slide');
  const {root,shift}=buildHardware(view.items,true);
  const batches=root.children.filter(mesh=>mesh.isInstancedMesh);
  const before=batches.map(mesh=>mesh.instanceMatrix.array.slice());
  shift('lens',15);
  let moved=0;
  for(const [i,mesh] of batches.entries()){
    const array=mesh.instanceMatrix.array;
    for(let k=0;k<array.length;k++){
      const change=Math.abs(array[k]-before[i][k]);
      if(change<1e-5)continue;
      assert.equal(k%16,14);
      assert.ok(Math.abs(change-15)<1e-5);
      moved++;
    }
  }
  assert.ok(moved>5);
  disposeTree(root);
});

test('a solved frame arriving mid-slide does not double the motion or rebuild fixed mounts',()=>{
  const proposal=z=>({min:0,max:280,routes3d:{primary:foldedPath},items:[
    {key:'mirror',kind:'mirror',z:100,normalAngle:-Math.PI/4,locked:true},
    {key:'lens',kind:'lens',z,min:100,max:180},
  ]});
  const initial=spatialLayout(proposal(125));
  const latest=spatialLayout(proposal(135),initial);
  const gesture={item:initial.items[1],value:140};
  const hardware=buildHardware(initial.items,false,initial.board);
  const positions=()=>hardware.root.children.filter(m=>m.isInstancedMesh).map(m=>m.instanceMatrix.array.slice());
  const original=positions();
  hardware.shift('lens',slideOffset(initial,gesture));
  const before=positions();
  assert.notDeepEqual(before,original);
  assert.equal(hardware.reposition(latest.items,latest.board),true);
  hardware.shift('lens',slideOffset(latest,gesture));
  positions().forEach((a,i)=>assert.ok(a.every((v,j)=>Math.abs(v-before[i][j])<1e-5)));
  assert.equal(hardware.reposition(initial.items,initial.board),true);
  assert.deepEqual(positions(),original);
  assert.equal(hardware.reposition([],initial.board),false);
  disposeTree(hardware.root);
});
