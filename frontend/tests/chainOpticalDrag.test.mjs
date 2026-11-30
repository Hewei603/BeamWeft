import test from 'node:test';
import assert from 'node:assert/strict';
import {chainOpticalGeometry} from '../src/components/chainOpticalGeometry.js';
import {chainOpticalDragControl,moveChainOptic} from '../src/components/chainOpticalDrag.js';

const gap=(uid,length_mm)=>({uid,name:uid,kind:'space',n:1,length_mm});
const crystal=(uid,length_mm)=>({uid,name:uid,kind:'space',n:1.7,length_mm});
const lens=uid=>({uid,name:uid,kind:'lens',length_mm:0,focal_mm:40});
const mirror=uid=>({uid,name:uid,kind:'mirror',length_mm:0});
const plane=(uid,target_uid,depth_mm)=>({uid,name:uid,position_reference:'element_depth',target_uid,depth_mm});
const fixedPlane=(uid,z_mm)=>({uid,name:uid,position_reference:'fixed_z',z_mm});
const node=(uid,elements,observation_planes=[],extra={})=>({uid,kind:'layout',label:uid,project:{
  system:{mode:'single_pass',elements,wavelength_nm:1064},parts:[],observation_planes,...extra,
}});
const endpoint=(node,plane_uid,path_uid='primary')=>({node,plane_uid,path_uid});
const link=(from,to)=>({from,to,basis:'Registered physical planes.'});
const graph=(nodes,physical_links=[])=>({nodes,physical_links,edges:[]});
const control=(g,uid,name,path='primary')=>chainOpticalDragControl(chainOpticalGeometry(g),{node:uid,path,uid:name,kind:'element'});
const section=(g,uid)=>chainOpticalGeometry(g).sections.find(row=>row.uid===uid);
const starts=(g,uid)=>section(g,uid).positions.map(row=>row.start);
const element=(g,uid,name)=>section(g,uid).positions.find(row=>row.element.uid===name);
const station=(g,uid,name)=>section(g,uid).planes.find(row=>row.uid===name);

test('dragging an optic changes only its axial position and balances the two air gaps',()=>{
  const host=node('host',[gap('a',14),crystal('c',9),gap('b',15),lens('output')]);
  const stage={uid:'study',kind:'study',inputs:{one:1}};
  const g=graph([host,stage]),before=globalThis.structuredClone(g);
  const d=control(g,'host','c');
  assert.deepEqual([d.value,d.min,d.max],[14,0,29]);
  assert.equal(control(g,'host','a'),null);
  const moved=moveChainOptic(g,d,20);
  assert.deepEqual(starts(moved,'host'),[0,20,29,38]);
  assert.equal(element(moved,'host','c').element,host.project.system.elements[1]);
  assert.equal(element(moved,'host','c').end-element(moved,'host','c').start,9);
  assert.equal(moved.nodes[1],stage);
  assert.deepEqual(g,before);
  assert.equal(moveChainOptic(g,d,d.value),g);
  assert.equal(moveChainOptic(g,d,NaN),g);
  assert.equal(moveChainOptic(moved,d,23),moved);
});

test('a receiver plane keeps its position while the filter moves within the available gaps',()=>{
  const host=node('host',[gap('a',18),lens('filter'),gap('b',12)],[plane('input','a',0),plane('receiver','b',12)]);
  const g=graph([host]);
  const d=control(g,'host','filter');
  const moved=moveChainOptic(g,d,23);
  assert.equal(element(moved,'host','filter').start,23);
  assert.equal(station(moved,'host','receiver').z_mm,30);
  assert.equal(station(moved,'host','receiver').depth_mm,7);
  assert.equal(station(moved,'host','input').z_mm,0);
});

test('interior observation stations bound the usable motion on both sides',()=>{
  const host=node('host',[gap('a',10),lens('filter'),gap('b',10)],[plane('before','a',4),plane('after','b',3)]);
  const g=graph([host]);
  const d=control(g,'host','filter');
  assert.deepEqual([d.min,d.max],[4,13]);
  const left=moveChainOptic(g,d,-400),right=moveChainOptic(g,d,400);
  assert.equal(element(left,'host','filter').start,4);
  assert.equal(element(right,'host','filter').start,13);
  assert.equal(station(left,'host','after').z_mm,13);
  assert.equal(station(right,'host','after').z_mm,13);
  assert.equal(station(right,'host','before').z_mm,4);
});

test('opening air at a contact retains the recorded receiver position and uses the drag identity',()=>{
  const host=node('host',[lens('entrance'),gap('out',8)],[plane('receiving','out',8)],{parts:[{element_index:0,role:'lens'}]});
  const g=graph([host]);
  const d=control(g,'host','entrance');
  assert.equal(d.openAt,0);
  const moved=moveChainOptic(g,d,3,'new_air');
  assert.deepEqual(starts(moved,'host'),[0,3,3]);
  assert.equal(element(moved,'host','new_air').end,3);
  assert.equal(station(moved,'host','receiving').z_mm,8);
  assert.equal(moved.nodes[0].project.parts[0].element_index,1);
});

test('a registered handoff stays on its plane as the upstream crystal moves both ways',()=>{
  const a=node('a',[gap('free',80)],[plane('out','free',80)]);
  const b=node('b',[gap('pre',40),crystal('lbo',10),gap('post',1)],[plane('in','pre',0),plane('out','post',1)]);
  const c=node('c',[gap('air',15),lens('uv'),gap('detector',12)],[plane('in','air',0)]);
  const g=graph([a,b,c],[link(endpoint('a','out'),endpoint('b','in')),link(endpoint('b','out'),endpoint('c','in'))]);
  const d=control(g,'b','lbo');
  assert.deepEqual([d.value,d.min,d.max],[120,80,121]);
  for(const position of [116,121]){
    const moved=moveChainOptic(g,d,position);
    const scene=chainOpticalGeometry(moved);
    assert.equal(element(moved,'b','lbo').start,position);
    assert.equal(station(moved,'b','out').z_mm,131);
    assert.equal(element(moved,'c','uv').start,146);
    assert.ok(scene.links.every(item=>item.valid));
  }
});

test('an incoming reference directly on an optic locks its registered axial position',()=>{
  const a=node('a',[gap('free',80)],[plane('out','free',80)]);
  const b=node('b',[gap('pre',5),lens('input'),gap('post',10)],[plane('entrance','input',0)]);
  const g=graph([a,b],[link(endpoint('a','out'),endpoint('b','entrance'))]);
  assert.equal(element(g,'b','input').start,80);
  assert.equal(control(g,'b','input'),null);
});

test('a terminal mirror can move while a fixed observation limits how far the system can shorten',()=>{
  const host=node('host',[mirror('rear'),gap('arm',20),mirror('oc')],[fixedPlane('existing_station',18)]);
  host.project.system.mode='standing_wave';
  const g=graph([host]);
  assert.equal(control(g,'host','rear'),null);
  const d=control(g,'host','oc');
  assert.equal(d.min,18);
  const moved=moveChainOptic(g,d,2);
  assert.equal(element(moved,'host','oc').start,18);
  assert.equal(station(moved,'host','existing_station').valid,true);
});

test('negative z incident motion keeps both the arm source and its shared entry fixed',()=>{
  const host=node('host',[mirror('rear'),crystal('rod',10),gap('rest',20)],[],{incident_paths:[
    {uid:'pump',wavelength_nm:808,target_uid:'rear',through_uid:'rod',
      elements:[gap('relay',150),lens('focus'),gap('free',50)]},
  ]});
  const g=graph([host]);
  const d=control(g,'host','focus','pump');
  assert.deepEqual([d.value,d.min,d.max],[-50,-200,0]);
  const moved=moveChainOptic(g,d,-45);
  const route=section(moved,'host').routes[0];
  assert.deepEqual(route.rows.map(row=>row.start),[-200,-45,-45]);
  assert.equal(route.sourceZ,-200);
  assert.equal(route.entrance.start,0);
  assert.equal(control(g,'host','rod','pump'),null);
});

test('assembly motion retains internal spacing and moves all existing members together',()=>{
  const host=node('host',[gap('before',12),lens('first'),crystal('member',8),gap('after',10)],[],{
    assemblies:[{uid:'body',name:'Rigid body',path_uid:'primary',element_uids:['first','member']}],
  });
  const g=graph([host]);
  const moved=moveChainOptic(g,control(g,'host','member'),15);
  assert.equal(element(moved,'host','first').start,15);
  assert.equal(element(moved,'host','member').start,15);
  assert.equal(element(moved,'host','member').end,23);
  assert.equal(element(moved,'host','after').end,30);
  assert.deepEqual(moved.nodes[0].project.assemblies,host.project.assemblies);
});
