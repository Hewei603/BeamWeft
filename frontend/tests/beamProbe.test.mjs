import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {benchLayout} from '../src/components/benchGeometry.js';
import {benchScene,labControls,moveOnTable} from '../src/components/labScene.js';
import {chainOpticalGeometry} from '../src/components/chainOpticalGeometry.js';
import {scopedKey,sectionTools,sectionProfiles} from '../src/components/chainLab.js';
import {chainLabScene} from '../src/components/chainLabScene.js';
import {terminalControl,terminalItems,moveTerminal} from '../src/components/observationMotion.js';
import {nearestProbeZ,peakGridDensity,readProbe} from '../src/components/beamProbe.js';
import {axisHeight} from '../src/components/lab3d/optomechanics.js';
import {spatialLayout} from '../src/components/lab3d/viewer.js';
import {createTableCamera} from '../src/components/lab3d/tableCamera.js';

const air=(uid,length_mm)=>({kind:'space',n:1,uid,length_mm});
const lens=uid=>({uid,kind:'lens',focal_mm:50});
const fixed=(uid,z_mm)=>({uid,position_reference:'fixed_z',z_mm});
const depth=(uid,target_uid,depth_mm)=>({uid,position_reference:'element_depth',target_uid,depth_mm});
function project(elements,observation_planes=[]){
  return {system:{mode:'single_pass',wavelength_nm:575,input_radius_mm:.7,elements},observation_planes};
}
function setup(){
  return {nodes:[
    {kind:'layout',uid:'a',project:project([air('path',150)],[fixed('output',150)])},
    {kind:'layout',uid:'b',project:project([air('free',80)],[fixed('input',0),depth('sample','free',25),fixed('end',80)])}
  ],physical_links:[{from:{node:'a',plane_uid:'output'},to:{node:'b',plane_uid:'input'}}],edges:[]};
}

test('terminal resize is explicit, keeps registered interfaces pinned and preserves upstream layout',()=>{
  const graph=setup(),scene=chainOpticalGeometry(graph),tools=sectionTools(scene);
  assert.equal(tools.bounds(scopedKey('a','tail:path')),null);
  assert.equal(tools.bounds(scopedKey('b','probe:input')),null);
  const key=scopedKey('b','tail:free');
  assert.equal(tools.bounds(key).min,175);
  assert.deepEqual(tools.target(key),{node:'b',path:'primary',kind:'plane',uid:'end'});
  const next=tools.move(graph,key,389);
  assert.equal(next.nodes[0],graph.nodes[0]);
  assert.equal(next.nodes[1].project.system.elements[0].length_mm,239);
  assert.equal(next.nodes[1].project.observation_planes.at(-1).z_mm,239);
  assert.equal(next.nodes[1].project.observation_planes[1].depth_mm,25);
  assert.equal(graph.nodes[1].project.system.elements[0].length_mm,80);
  assert.equal(chainOpticalGeometry(next).links[0].valid,true);
  assert.equal(tools.move(next,key,200),next);
  const snapshot=chainLabScene(scene.sections.map(section=>({section})));
  const stations=terminalItems(snapshot,tools.bounds,zh=>zh);
  assert.equal(stations.length,snapshot.items.length);
  assert.equal(stations.find(i=>i.terminal).key,scopedKey('b','probe:end'));
  assert.equal(stations.find(i=>i.terminal).slideKey,key);
});

test('unbound interior observation moves only its coordinate, local z differs from whole-system z',()=>{
  const graph=setup(),scene=chainOpticalGeometry(graph);
  const tools=sectionTools(scene,scene.sections[1]);
  const next=tools.move(graph,'probe:sample',60);
  assert.equal(next.nodes[1].project.observation_planes[1].depth_mm,60);
  assert.equal(next.nodes[1].project.system,graph.nodes[1].project.system);
  const whole=sectionTools(scene).move(graph,scopedKey('b','probe:sample'),210);
  assert.deepEqual(whole,next);
  graph.edges=[{from_node:'b',from_port:'station-v3/sample/aux/beam',to_node:'budget',to_input:'beam'}];
  const locked=chainOpticalGeometry(graph);
  assert.equal(sectionTools(locked).bounds(scopedKey('b','probe:sample')),null);
});

test('single train extension preserves depth-bound screens and no screen is silently added',()=>{
  const p=project([air('front',10),lens('objective'),air('free',70)],[depth('readout','free',70)]);
  const controls=labControls(p,benchLayout(p));
  const extended=moveOnTable(p,controls.get('tail:free'),340);
  assert.equal(extended.observation_planes[0].depth_mm,330);
  assert.equal(extended.system.elements.at(-1).length_mm,330);
  const blank=project([air('free',60)]);
  const tail=terminalControl(blank);
  assert.equal(moveTerminal(blank,tail,190).observation_planes.length,0);
  assert.equal(terminalControl(project([{...air('free',50),n:1.7}])),null);
  assert.equal(terminalControl(project([air('free',60)],[fixed('a',60),fixed('b',60)])),null);
});

test('the virtual probe reads raw local T/S data, never a guide or old solve, never a bridged gap',()=>{
  const channel={offset:400,start:390,end:415,axes:{tangential:{profile:[[-10,.1],[0,.6],[2,.5],[15,.8]],profile_breaks:[2],
    measurements:[{z_mm:2,power_w:.6,grid_peak_w_per_mm2:.9}]},sagittal:{profile:[[-10,.8],[15,.3]]}}};
  const r=readProbe(channel,395);
  assert.equal(r.t.value,.35);
  assert.equal(r.interpolated,true);
  assert.equal(r.power,undefined);
  assert.equal(readProbe(channel,401).t.kind,'missing');
  assert.equal(readProbe(channel,402).peak,.9);
  assert.equal(readProbe(channel,402,true),null);
  assert.equal(readProbe(channel,416),null);
  channel.axes.tangential.measurements.push({z_mm:2,power_w:.1,grid_peak_w_per_mm2:.5});
  assert.equal(readProbe(channel,402).peak,undefined);
  assert.equal(peakGridDensity({intensity:{density_w_per_mm2:[[0,2],[1,4]]}}).value,4);
  assert.equal(peakGridDensity({intensity:{density_w_per_mm2:[[1,NaN]]}}),null);
});

test('spatial samples keep receiver density, power and time in registered coordinates',()=>{
  const graph=setup(),samples=[0,23,80].map(z_mm=>({z_mm,radii_mm:{tangential:.6,sagittal:.8},
    power_w:3,grid_peak_w_per_mm2:4}));
  const segment={node_uid:'b',path_uid:'primary',channel_uid:'pulse',wavelength_nm:575,time_ns:4,basis:'fft',samples};
  const scene=chainOpticalGeometry(graph,{}, {segments:[segment],unit_power_sources:[],grid_convergence:{passed:true}});
  const profile=scene.sections.map(section=>({section,...sectionProfiles(section,{},true)}));
  const data=chainLabScene(profile);
  const ch=data.channels.find(row=>row.key===scopedKey('b','source'));
  const point=readProbe(ch,173);
  assert.equal(point.peak,4);
  assert.equal(point.time,4);
  assert.equal(point.basis,'second_moment');
  assert.equal(readProbe(ch,175).peak,undefined);
  assert.equal(readProbe(ch,175).interpolated,true);
  const relative=chainOpticalGeometry(graph,{}, {segments:[segment],unit_power_sources:['a'],grid_convergence:{passed:true}});
  const relativeProfiles=relative.sections.map(section=>({section,...sectionProfiles(section,{},true)}));
  const local=chainLabScene(relativeProfiles).channels.find(row=>row.key===ch.key);
  assert.equal(readProbe(local,173).peak,undefined);
  assert.equal(readProbe(local,173).power,undefined);
  assert.equal(readProbe(local,173).t.value,.6);
});

test('pump discovery relies on the gain budget, never a fixed wavelength; close-up keeps the source on screen',()=>{
  const p=project([{...air('amplifier',3),n:1.5,medium_role:'gain'},air('exit',500)]);
  const path={uid:'AUX',wavelength_nm:417,target_uid:'amplifier',elements:[air('in',11),lens('L1'),air('coupling',200)],
    power_budget:{input_w:{low:1},wavelength_nm:417,stages:[{scope:'host',element_uid:'amplifier',law:{mode:'bulk'}}]},
    tangential:{radius_mm:.1,m2:3,wavefront:'waist'}};
  p.incident_paths=[path];
  const data=benchScene(p),ch=data.channels.find(row=>row.pump);
  assert.equal(ch.start,-211);
  assert.equal(ch.firstOptic,-200);
  assert.equal(readProbe(ch,ch.start).t.value,.1);
  assert.equal(readProbe(ch,ch.start+1).t.kind,'missing');
  const layout=spatialLayout(data),view=createTableCamera();
  view.resize(560,350);view.update(layout,data,false);
  const source=layout.items.find(i=>i.key===ch.key);
  view.focusTrain(source.x,source.depth,0,11*layout.scale);
  const marker=new Vector3(source.x,axisHeight,source.depth).project(view.camera);
  assert.ok(Math.abs(marker.x)+Math.abs(marker.y)<1e-6);
  delete path.power_budget;
  assert.equal(benchScene(p).channels.some(row=>row.pump),false);
});

test('marker drag follows folded paths, never interpolating across independent lanes',()=>{
  const projected=[[{x:20,y:0,z:20},{x:70,y:0,z:70}],[{x:70,y:0,z:70},{x:70,y:40,z:150}]];
  assert.equal(nearestProbeZ(projected,34,1,20),34);
  assert.equal(nearestProbeZ(projected,72,30,20),130);
  assert.equal(nearestProbeZ(projected,70,55,20),150);
  assert.equal(nearestProbeZ([],17,99,20),20);
});
