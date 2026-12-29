import assert from 'node:assert/strict';
import test from 'node:test';
import {chainOpticalGeometry} from '../src/components/chainOpticalGeometry.js';
import {chainSources,labKey,labSection,sectionProfiles,sectionTools} from '../src/components/chainLab.js';
import {benchScene} from '../src/components/labScene.js';

const air=(uid,length_mm)=>({uid,kind:'space',length_mm,n:1});
const lens=uid=>({uid,kind:'lens',focal_mm:100});
function layout(uid){
  return {uid,kind:'layout',label:uid,project:{
    system:{mode:'single_pass',wavelength_nm:1030,elements:[air('left',20),lens('objective'),air('right',50)],input_radius_mm:.9},
    observation_planes:[{uid:'input',position_reference:'fixed_z',z_mm:0},{uid:'screen',position_reference:'fixed_z',z_mm:70}],
    incident_paths:[{uid:'aux',elements:[air('a',18),lens('objective'),air('b',12)],target_uid:'left',wavelength_nm:515}],
  }};
}
function setup(){
  return {nodes:[layout('A'),layout('B'),{uid:'C',kind:'study',section:'B'}],
    edges:[],physical_links:[{from:{node:'A',plane_uid:'screen'},to:{node:'B',plane_uid:'input'}}]};
}
const local={planes:{tangential:{profile:[[0,.9],[70,.3]]}},
  sections:{paths:[{uid:'aux',axes:{tangential:{profile:[[-30,.1],[0,.2]]}}}]}};
const sample=(z_mm,r)=>({z_mm,radii_mm:{tangential:r}});
const beam={node_uid:'B',path_uid:'primary',channel_uid:'fundamental',time_ns:4,wavelength_nm:1030,
  samples:[sample(0,.2),sample(2,.24),sample(8,null),sample(12,.11)]};

test('layout, study, probe, and same-named branch optics resolve to the original inspector selections',()=>{
  const graph=setup(),scene=chainOpticalGeometry(graph);
  const section=labSection(scene,graph,{node:'C',kind:'stage'});
  assert.equal(section.uid,'B');
  assert.equal(labSection(scene,graph,{node:'A'}).uid,'A');
  assert.equal(labSection({sections:[]},graph,null),undefined);
  const tools=sectionTools(scene,section);
  for(const key of ['main:objective','arm:aux:objective','arm:aux:source','source','probe:screen']){
    assert.equal(labKey('B',tools.target(key)),key);
    assert.equal(labKey('A',tools.target(key)),null);
  }
  assert.equal(tools.target('unknown'),undefined);
  assert.equal(tools.bounds('probe:screen'),null);
  assert.equal(tools.bounds('main:left'),null);
});

test('dragging a registered section in local z reuses existing limits and immutable edit path',()=>{
  const graph=setup(),scene=chainOpticalGeometry(graph);
  const tools=sectionTools(scene,scene.sections[1]);
  assert.equal(scene.sections[1].offset_mm,70);
  assert.deepEqual(tools.bounds('main:objective'),{min:0,max:70});
  const moved=tools.move(graph,'main:objective',38);
  assert.equal(moved.nodes[1].project.system.elements[0].length_mm,38);
  assert.equal(moved.nodes[1].project.system.elements[2].length_mm,32);
  assert.equal(graph.nodes[1].project.system.elements[0].length_mm,20);
  assert.equal(moved.nodes[0],graph.nodes[0]);
  assert.equal(tools.move(moved,'main:objective',40),moved);
  assert.equal(tools.move(graph,'main:objective',NaN),graph);
  assert.deepEqual(tools.bounds('arm:aux:objective'),{min:-30,max:0});
  const arm=tools.move(graph,'arm:aux:objective',-16);
  assert.equal(arm.nodes[1].project.incident_paths[0].elements[0].length_mm,14);
  assert.equal(arm.nodes[1].project.system,graph.nodes[1].project.system);
});

test('deferred fields suppress source fallback and nominal beam while preserving an unrelated branch',()=>{
  const graph=setup(),scene=chainOpticalGeometry(graph,{B:local});
  const section=scene.sections[1],profiles=sectionProfiles(section,local);
  const lab=benchScene(section.project,profiles.analysis,profiles);
  assert.equal(lab.channels[0].status,'missing');
  assert.equal(lab.channels[1].status,'profile');
  assert.ok(!lab.items.some(item=>item.key==='source'));
  assert.deepEqual(profiles.analysis.planes,{});
  assert.equal(sectionProfiles(scene.sections[0],local).analysis,local);
  assert.equal(local.planes.tangential.profile.length,2);
});

test('spatial samples retain gaps and local coordinates and reject an ambiguous channel',()=>{
  const section=segments=>chainOpticalGeometry(setup(),{B:local},{segments}).sections[1];
  const result=sectionProfiles(section([beam]),local);
  assert.deepEqual(result.analysis.planes.tangential.profile,[[0,.2],[2,.24],[12,.11]]);
  assert.deepEqual(result.analysis.planes.tangential.profile_breaks,[2]);
  const lab=benchScene(layout('B').project,result.analysis,result);
  assert.equal(lab.beams.filter(row=>row.mode==='beam').length,2);
  for(const different of [{channel_uid:'independent'},{time_ns:42}]){
    const ambiguous=sectionProfiles(section([beam,{...beam,...different}]),local);
    assert.ok(ambiguous.omitted.has('primary'));
    assert.deepEqual(ambiguous.analysis.planes,{});
  }
  const mixed=sectionProfiles(section([beam,{...beam,wavelength_nm:515}]),local);
  assert.ok(mixed.omitted.has('primary'));
  assert.deepEqual(mixed.analysis.planes.tangential.profile,result.analysis.planes.tangential.profile);
});

test('a hot cavity profile keeps its solver basis without reusing a cold radius',()=>{
  const graph=setup();
  graph.nodes[1].project.system.mode='standing_wave';
  const section=chainOpticalGeometry(graph,{B:local},{segments:[{...beam,basis:'hot-cavity-mode'}]}).sections[1];
  const result=sectionProfiles(section,local);
  assert.equal(result.analysis.planes.tangential.solution_basis,'hot-cavity-mode');
  assert.equal(result.analysis.planes.tangential.profile[0][1],.2);
});

test('input provenance checks consumer port and source identity, distinguishes assumptions and blocked inputs',()=>{
  const graph={nodes:[layout('A'),{kind:'study',uid:'B'},{kind:'study',uid:'C',method:'scan_bound_thermal_cavity',
    inputs:{fallback_pump_radius_mm:.21,fallback_radius_basis:'estimate'},connections:{loss:{run_id:9,port:'loss'}}}],
    edges:[{from_node:'A',from_port:'v1/layout',to_node:'C',to_input:'layout'},{from_node:'B',from_port:'power',to_node:'C',to_input:'power'}]};
  const consumer={uid:'C',status:'partial',study_run_id:17,connections:{power:{port:'power',run_id:11},layout:{port:'v1/layout',revision_id:10},loss:{port:'loss',run_id:9}}};
  const run={nodes:[{uid:'A',revision_id:10,outputs:{'v1/layout':{port:{}}}},{uid:'B',study_run_id:11,outputs:{power:{value:12}}},consumer]};
  const states=record=>chainSources(graph,record).inputs.map(item=>item.state);
  assert.deepEqual(states(null),['pending','pending','pending']);
  assert.deepEqual(states(run),['bound','bound','bound']);
  assert.equal(chainSources(graph,run).inputs[1].output.value,12);
  assert.equal(chainSources(graph,run).inputs[1].partial,true);
  assert.equal(chainSources(graph,run).assumptions[0].radius,.21);
  consumer.connections.power.run_id=12;
  consumer.connections.loss.port='other';
  consumer.blocked_by=[{node:'A',port:'v1/layout',input:'layout'}];
  assert.deepEqual(states(run),['missing','unconfirmed','unconfirmed']);
  assert.equal(chainSources(graph,run).inputs[1].output,null);
})
