import test from 'node:test';
import assert from 'node:assert/strict';
import {benchLayout,freeSpace,moveAlongAxis,positionControl} from '../src/components/benchGeometry.js';
import {benchScene,labControls,moveOnTable} from '../src/components/labScene.js';
import {withTableBounds} from '../src/components/labPath.js';
import {station} from '../src/components/lab3d/benchFrame.js';
import {applyPositionEntry} from '../src/components/positionIntent.js';

const mirror=(uid,aoi_deg=0)=>({kind:'mirror',uid,aoi_deg});
const gap=(uid,length)=>freeSpace(uid,length,uid);
const lens=uid=>({kind:'lens',uid,focal_mm:120});
const cavity=(...elements)=>({system:{mode:'standing_wave',wavelength_nm:1064,elements:[mirror('hr'),...elements,mirror('oc')]}});
const compare=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' ≠ '+b);
const length=l=>Math.hypot(station(l,l.end).x-l.x,station(l,l.end).y-l.y);
function reflected(scene,index,uid){
  const [a,b]=scene.routes3d.primary.slice(index,index+2);
  const n=scene.items.find(i=>i.key==='main:'+uid).normalAngle;
  const dot=Math.cos(a.angle-n);
  compare(Math.cos(a.angle)-2*dot*Math.cos(n),Math.cos(b.angle));
  compare(Math.sin(a.angle)-2*dot*Math.sin(n),Math.sin(b.angle));
  compare(station(a,a.end).x,b.x);
  compare(station(a,a.end).y,b.y);
}

test('a V fold preserves physical arm lengths, obeys reflection, and does not change the optical prescription',()=>{
  const p=cavity(gap('a',500),mirror('f',7),gap('b',410));
  const frozen=globalThis.structuredClone(p);
  const s=benchScene(p);
  const [inbound,outbound]=s.routes3d.primary;
  assert.equal(s.folded,true);
  compare(length(inbound),500);
  compare(length(outbound),410);
  compare(outbound.angle,166*Math.PI/180);
  reflected(s,0,'f');
  const reverse=benchScene(p,null,{preferences:{'main:f':-1}});
  compare(reverse.routes3d.primary[1].angle,-outbound.angle);
  reflected(reverse,0,'f');
  const straight=benchScene(p,null,{preferences:{unfolded:true}});
  assert.deepEqual(straight.routes3d.primary,[{start:0,end:910,x:0,y:0,angle:0}]);
  assert.deepEqual(p,frozen);
  assert.deepEqual(s.items.map(i=>i.z),straight.items.map(i=>i.z));
  assert.ok(s.items.find(i=>i.key==='main:f').locked);
  assert.ok(!straight.items.find(i=>i.key==='main:f').locked);
  const end=s.items.find(i=>i.key==='main:oc');
  const bounds=positionControl(p,4);
  const min=withTableBounds(end,bounds,s).min;
  assert.ok(min>500);
  assert.equal(benchScene(moveAlongAxis(p,bounds,min)).folded,true);
});

test('two or more folds default to alternating handedness and can be reversed separately',()=>{
  const p=cavity(gap('a',400),mirror('m2',12),gap('b',350),mirror('m3',12),gap('c',420));
  const scene=benchScene(p);
  assert.equal(scene.routes3d.primary.length,3);
  compare(scene.routes3d.primary.at(-1).angle,0);
  reflected(scene,0,'m2');
  reflected(scene,1,'m3');
  const reverse=benchScene(p,null,{preferences:{'main:m3':1}});
  compare(reverse.routes3d.primary.at(-1).angle,312*Math.PI/180);
  const many=cavity(...p.system.elements.slice(1,-1),mirror('m4',15),gap('d',200));
  const more=benchScene(many);
  reflected(more,2,'m4');
  compare(more.routes3d.primary.at(-1).angle,150*Math.PI/180);
});

test('no guessed bend for a zero, missing or invalid angle, coincident mirrors or a ring',()=>{
  for(const angle of [0,undefined,null,-5,90,NaN]){
    const p=cavity(gap('a',500),mirror('fold',angle),gap('b',400));
    const s=benchScene(p);
    assert.equal(s.folded,false);
    assert.match(s.foldIssue,/入射角/);
    assert.equal(s.invalidFold,'main:fold');
  }
  const p=cavity(gap('a',200),mirror('a',25),mirror('b',12),gap('b',190));
  assert.match(benchScene(p).foldIssue,/重合/);
  p.system.mode='ring';
  assert.match(benchScene(p).foldIssue,/环腔/);
});

test('a folded pump train enters the selected mirror port and follows the registered shared path',()=>{
  const p=cavity(gap('a',400),mirror('m2',15),gap('b',350),mirror('m3',12),gap('c',420));
  const arm={uid:'pump',target_uid:'m2',through_uid:'c',wavelength_nm:808,
    elements:[gap('launch',130),mirror('f',45),gap('relay',200)],shared_interactions:{m2:'transmit_thin',m3:'reflect'}};
  p.incident_paths=[arm];
  const scene=benchScene(p,{sections:{paths:[{uid:'pump',axes:{tangential:{profile:[[70,.1],[400,.25],[950,.2]]}}}]}});
  assert.equal(scene.beams[0].pathUid,'pump');
  const [first,last,shared,exit]=scene.routes3d.pump;
  compare(length(first),130);
  compare(length(last),200);
  compare(last.angle,shared.angle);
  compare(station(last,last.end).x,400);
  compare(station(last,last.end).y,0);
  compare(exit.angle,scene.routes3d.primary.at(-1).angle);
  assert.ok(scene.items.find(i=>i.key==='arm:pump:f').locked);
  arm.shared_interactions.m2='reflect';
  compare(benchScene(p).routes3d.pump[1].angle,0);
  delete arm.shared_interactions.m2;
  assert.match(benchScene(p).foldIssue,/透射或反射/);
  arm.shared_interactions.m2='transmit_thin';
  arm.shared_interactions.m3='transmit_thin';
  assert.match(benchScene(p).foldIssue,/支路/);
});

test('folded table limits a probe to its present leg and protects attached groups and branches',()=>{
  const p=cavity(gap('a',50),lens('l'),gap('b',50),mirror('fold',20),gap('c',160),lens('f'),gap('d',50));
  p.observation_planes=[{uid:'fixed',position_reference:'fixed_z',z_mm:60}];
  p.assemblies=[{path_uid:'primary',element_uids:['l','b']}];
  p.incident_paths=[{uid:'pump',target_uid:'d',through_uid:'d',elements:[gap('input',100)]}];
  const s=benchScene(p);
  for(const key of ['main:l','main:fold','main:f']){
    const item=s.items.find(i=>i.key===key);
    assert.ok(item.locked);
    assert.equal(withTableBounds(item,{min:0,max:999},s).max,undefined);
  }
  const probe=s.items.find(i=>i.key==='probe:fixed');
  assert.equal(withTableBounds(probe,{min:0,max:310},s).max,100);
});

test('2D, 3D and typed positions leave stations in neighboring air at the same absolute z',()=>{
  const p=cavity(gap('left',50),lens('lens'),gap('right',35));
  p.observation_planes=[{uid:'l',target_uid:'left',depth_mm:21},{uid:'r',target_uid:'right',depth_mm:18},
    {uid:'fix',position_reference:'fixed_z',z_mm:83}];
  const control=positionControl(p,2);
  assert.deepEqual([control.min,control.max],[21,68]);
  const typed=applyPositionEntry(p,{pathUid:'primary',elementUid:'lens',text:'64'});
  const dragged=moveOnTable(p,labControls(p,benchLayout(p)).get('main:lens'),64);
  assert.deepEqual(dragged,typed);
  assert.deepEqual(moveAlongAxis(p,control,64),typed);
  assert.equal(typed.observation_planes[1].depth_mm,4);
  assert.equal(p.observation_planes[1].depth_mm,18);
  assert.deepEqual(benchScene(typed).items.filter(i=>i.kind==='probe').map(i=>i.z),[21,68,83]);
  assert.equal(positionControl(p,4).min,83);
  assert.equal(moveAlongAxis(p,control,69),p);
});
