import test from 'node:test';
import assert from 'node:assert/strict';
import {chainPlacementTarget,placeChainBranch,placeChainOptic} from '../src/components/chainOpticalPlacement.js';
import {chainOpticalInputRoles} from '../src/components/chainOpticalInputs.js';
import {chainOpticalGeometry} from '../src/components/chainOpticalGeometry.js';
import {benchLayout} from '../src/components/benchGeometry.js';

const gap=(uid,length_mm)=>({uid,name:uid,kind:'space',length_mm,n:1});
const plane=(uid,target_uid,depth_mm)=>({uid,name:uid,target_uid,depth_mm});
const lens={name:'Lens',kind:'lens',focal_mm:50};
const body={name:'Lens body',kind:'thick_lens',length_mm:6,n:1.5};
const mirror={name:'Fold mirror',kind:'mirror',radius_mm:null};
const layout=(uid,elements,options={})=>({uid,label:uid,kind:'layout',project:{
  system:{mode:'single_pass',wavelength_nm:1064,elements},parts:[],...options,
}});
const choose=(node,uid,path='primary')=>({node:node.uid,uid,path,kind:'element'});
const graph=(nodes,additional={})=>({nodes,edges:[],physical_links:[],...additional});

const launch={
  target_uid:'L',wavelength_nm:915,power_w:6.25,length_mm:0,main:false,
  source:{tangential:{radius_mm:.24,m2:1.9,wavefront:'waist'},sagittal:{radius_mm:.35,m2:3,wavefront:'waist'}},
};

test('a configured chain branch leaves the upstream field and existing pump branch untouched',()=>{
  const prior={uid:'pump',target_uid:'L',through_uid:'L',elements:[],wavelength_nm:780};
  const node=layout('stage',[{...lens,uid:'L'}],{incident_paths:[prior]});
  const selected=choose(node,'L');
  const result=placeChainBranch(node,selected,launch);
  assert.equal(node.project.incident_paths.length,1);
  assert.equal(result.project.system,node.project.system);
  assert.equal(result.project.incident_paths[0],prior);
  const arm=result.project.incident_paths[1];
  assert.equal(arm.uid,result.selection.uid);
  assert.equal(arm.uid,result.selection.path);
  assert.equal(result.selection.kind,'source');
  assert.equal(arm.target_uid,'L');
  assert.equal(arm.through_uid,'L');
  assert.deepEqual(arm.elements,[]);
  assert.deepEqual(arm.tangential,launch.source.tangential);
  assert.deepEqual(arm.sagittal,launch.source.sagittal);
  assert.equal(arm.wavelength_nm,915);
  assert.deepEqual(arm.power_budget,{wavelength_nm:915,input_w:{low:6.25},stages:[]});
  const roles=chainOpticalInputRoles(graph([{...node,project:result.project}],{physical_links:[
    {to:{node:node.uid,path_uid:'primary'}},{to:{node:node.uid,path_uid:'pump'}},
  ]})).get(node.uid);
  assert.ok(roles.has('primary')&&roles.has('pump'));
  assert.equal(roles.has(arm.uid),false);
});

test('a branch launch with a gap leaves room for lenses and keeps the selected mirror port unresolved',()=>{
  const node=layout('stage',[{...lens,uid:'L'},{...mirror,uid:'M'}]);
  const placed=placeChainBranch(node,choose(node,'L'),{...launch,target_uid:'M',length_mm:120});
  const arm=placed.project.incident_paths[0];
  assert.equal(arm.target_uid,'M');
  assert.deepEqual(arm.shared_interactions,{});
  assert.equal(arm.elements[0].length_mm,120);
  const next={...node,project:placed.project};
  const inserted=placeChainOptic(graph([next]),next,choose(node,arm.elements[0].uid,arm.uid),lens);
  assert.deepEqual(inserted.project.incident_paths[0].elements.map(item=>item.kind),['space','lens','space']);
});

test('branch placement refuses stale, nested, full and primary-replacement requests',()=>{
  const node=layout('stage',[{...lens,uid:'L'}]);
  const selected=choose(node,'L');
  assert.equal(placeChainBranch(node,selected,{...launch,main:true}).reason,'noTarget');
  assert.equal(placeChainBranch(node,selected,{...launch,target_uid:'removed'}).reason,'noTarget');
  assert.equal(placeChainBranch(node,{...selected,path:'pump'},launch).reason,'noTarget');
  assert.equal(placeChainBranch(node,{...selected,node:'other'},launch).reason,'noTarget');
  const full={...node,project:{...node.project,incident_paths:Array.from({length:12},(_,i)=>({uid:String(i)}))}};
  assert.equal(placeChainBranch(full,selected,launch).reason,'pathLimit');
});

test('midpoint placement uses existing air while the beamline and both station planes retain their lengths',()=>{
  const upstream=layout('entrance',[gap('upstream',50)],{observation_planes:[plane('exit','upstream',50)]});
  const target=layout('target',[gap('relay',30),{...mirror,uid:'existing'}],{observation_planes:[plane('in','relay',0),plane('camera','relay',24)]});
  const physical_links=[{from:{node:'entrance',path_uid:'primary',plane_uid:'exit'},to:{node:'target',path_uid:'primary',plane_uid:'in'}}];
  const g=graph([upstream,target],{physical_links});
  const placed=placeChainOptic(g,target,choose(target,'relay'),body);
  assert.ok(placed.project);
  assert.equal(placed.selection.uid,placed.project.system.elements[1].uid);
  const scene=chainOpticalGeometry({...g,nodes:[upstream,{...target,project:placed.project}]});
  assert.equal(scene.links[0].valid,true);
  assert.deepEqual(scene.sections[1].positions.map(p=>[p.start,p.end]),[[50,62],[62,68],[68,80],[80,80]]);
  assert.deepEqual(scene.sections[1].planes.map(p=>p.z_mm),[50,74]);
  assert.equal(placed.project.observation_planes[1].target_uid,placed.project.system.elements[2].uid);
  assert.equal(target.project.system.elements.length,2);
});

test('existing detector occupying a thick element footprint is protected',()=>{
  for(const station of [plane('center','relay',10),{uid:'center',name:'center',position_reference:'fixed_z',z_mm:10}]){
    const n=layout('target',[gap('relay',20)],{observation_planes:[station]});
    assert.deepEqual(placeChainOptic(graph([n]),n,choose(n,'relay'),body),{reason:'station'});
  }
});

test('a used or constrained air gap reports the impediment instead of placing elsewhere',()=>{
  const n=layout('target',[gap('relay',10)]);
  const calculation=graph([n],{edges:[{from_node:'target',from_port:'v1/primary/element/relay/length'}]});
  assert.deepEqual(placeChainOptic(calculation,n,choose(n,'relay'),lens),{reason:'usedGap'});
  const budget={wavelength_nm:1064,stages:[{scope:'host',element_uid:'relay',law:{mode:'net'}}]};
  const powered=layout('target',[gap('relay',10)],{single_pass_power:budget});
  assert.deepEqual(placeChainOptic(graph([powered]),powered,choose(powered,'relay'),lens),{reason:'usedGap'});
  const constrained=layout('target',[gap('relay',10)],{parts:[{element_index:0,locked_parameters:['length_mm']}]});
  assert.deepEqual(placeChainOptic(graph([constrained]),constrained,choose(constrained,'relay'),lens),{reason:'lockedGap'});
  const short=layout('target',[gap('relay',2)]);
  assert.deepEqual(placeChainOptic(graph([short]),short,choose(short,'relay'),body),{reason:'tooShort'});
});

test('a private branch has its own placement target and retains its source and shared entrance',()=>{
  const host=layout('target',[gap('host',45)],{incident_paths:[
    {uid:'pump',target_uid:'host',through_uid:'host',wavelength_nm:808,elements:[gap('pumpGap',40)]},
  ]});
  const p=placeChainOptic(graph([host]),host,choose(host,'pumpGap','pump'),lens);
  assert.equal(p.selection.path,'pump');
  assert.equal(p.project.system,host.project.system);
  const branch=benchLayout(p.project).routes[0];
  assert.equal(branch.sourceZ,-40);
  assert.equal(branch.entrance.start,0);
  assert.deepEqual(branch.rows.map(row=>row.start),[0,20,20]);
  assert.equal(branch.rows[1].element.uid,p.selection.uid);
});

test('a mirror placement never chooses a port for a registered shared beam',()=>{
  const host=layout('target',[gap('host',45)],{incident_paths:[
    {uid:'pump',target_uid:'host',through_uid:'host',wavelength_nm:808,elements:[gap('pumpGap',40)]},
  ]});
  assert.deepEqual(placeChainOptic(graph([host]),host,choose(host,'host'),mirror),{reason:'branch'});
});

test('an empty path can accept the first optic and a cavity appends before its end mirror',()=>{
  const empty=layout('empty',[]);
  const first=placeChainOptic(graph([empty]),empty,null,lens);
  assert.equal(first.selection.uid,first.project.system.elements[0].uid);
  const cavity=layout('cavity',[{...mirror,uid:'rear'},gap('relay',140),{...mirror,uid:'end'}]);
  cavity.project.system.mode='standing_wave';
  const target=chainPlacementTarget(cavity,null);
  assert.equal(target.mode,'beforeMirror');
  const next=placeChainOptic(graph([cavity]),cavity,null,lens);
  assert.deepEqual(next.project.system.elements.map(item=>item.uid),['rear','relay',next.selection.uid,'end']);
});

test('an exact ruler click in a downstream gap is honored away from its midpoint',()=>{
  const upstream=layout('entrance',[gap('upstream',50)],{observation_planes:[plane('exit','upstream',50)]});
  const target=layout('target',[gap('relay',30),{...mirror,uid:'existing'}],
    {observation_planes:[plane('in','relay',0),plane('camera','relay',24)]});
  const physical_links=[{from:{node:'entrance',path_uid:'primary',plane_uid:'exit'},to:{node:'target',path_uid:'primary',plane_uid:'in'}}];
  const g=graph([upstream,target],{physical_links});
  const placed=placeChainOptic(g,target,choose(target,'relay'),body,{positionMm:55});
  assert.equal(placed.positionMm,55);
  const scene=chainOpticalGeometry({...g,nodes:[upstream,{...target,project:placed.project}]});
  assert.deepEqual(scene.sections[1].positions.map(p=>[p.start,p.end]),[[50,55],[55,61],[61,80],[80,80]]);
  assert.deepEqual(scene.sections[1].planes.map(p=>p.z_mm),[50,74]);
  assert.equal(scene.links[0].valid,true);
  assert.deepEqual(placeChainOptic(g,target,choose(target,'relay'),body,{positionMm:81}),{reason:'position'});
  assert.deepEqual(placeChainOptic(g,target,choose(target,'existing'),body,{positionMm:80}),{reason:'noGap'});
});

test('a finite body fits inside the selected gap even when the pointer is close to its exit face',()=>{
  const host=layout('host',[gap('air',20)],{observation_planes:[plane('exit','air',20)]});
  const p=placeChainOptic(graph([host]),host,choose(host,'air'),body,{positionMm:19});
  assert.equal(p.positionMm,14);
  assert.deepEqual(p.project.system.elements.map(element=>element.length_mm),[14,6,0]);
  assert.equal(p.project.observation_planes[0].depth_mm,0);
});

test('exact insertion on a negative-z incident ruler uses the displayed axial origin',()=>{
  const host=layout('target',[gap('host',45)],{incident_paths:[
    {uid:'pump',target_uid:'host',through_uid:'host',wavelength_nm:808,elements:[gap('pumpGap',40)]},
  ]});
  const edited=placeChainOptic(graph([host]),host,choose(host,'pumpGap','pump'),lens,{positionMm:-27.5});
  assert.equal(edited.positionMm,-27.5);
  assert.equal(benchLayout(edited.project).routes[0].rows[1].start,12.5);
});

test('an observation on the destination face survives decimal air-gap arithmetic',()=>{
  const host=layout('host',[gap('air',1)],{observation_planes:[plane('exit','air',0.3)]});
  const slim={...body,length_mm:0.1};
  const p=placeChainOptic(graph([host]),host,choose(host,'air'),slim,{positionMm:0.2});
  assert.equal(p.positionMm,0.2);
  assert.equal(p.project.observation_planes[0].target_uid,p.project.system.elements[2].uid);
  assert.equal(p.project.observation_planes[0].depth_mm,0);
});
