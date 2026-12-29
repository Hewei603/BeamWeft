import test from 'node:test';
import assert from 'node:assert/strict';
import {chainAnchorPosition,chainOpticalGeometry,chainOutcouplingStates,chainReferencePlane} from '../src/components/chainOpticalGeometry.js';

const space=(uid,length_mm) => ({uid,name:uid,kind:'space',length_mm,n:1});
const lens=(uid,focal_mm=100) => ({uid,name:uid,kind:'lens',focal_mm});
const mirror=uid => ({uid,name:uid,kind:'mirror',radius_mm:null});
const plane=(uid,target_uid,depth_mm) => ({uid,name:uid,target_uid,depth_mm,position_reference:'element_depth'});
const layout=(uid,elements=[space('free',100)],wavelength_nm=1064,planes=[plane('in','free',0),plane('out','free',100)]) =>
  ({uid,label:uid,kind:'layout',project:{system:{mode:'single_pass',wavelength_nm,elements},parts:[],observation_planes:planes}});
const endpoint=(node,plane_uid,path_uid='primary') => ({node,plane_uid,path_uid});
const link=(from,to) => ({from,to,basis:'Known coincident reference planes from the experiment.'});
const graph=(nodes,physical_links=[],edges=[]) => ({title:'Generic geometry test',nodes,physical_links,edges});

function converter(uid,input,output,model,ports) {
  const section=layout(uid,[space('crystal',2)],input,[plane('in','crystal',0),plane('out','crystal',2)]);
  section.stage_type='frequency_conversion_stage';
  section.stage_output={node:uid+'-study',port:'waveform',channel_uid:ports.at(-1),wavelength_nm:output};
  return [section,{uid:uid+'-study',kind:'study',section:uid,method:'nonlinear_waveform_cascade',
    crystal_field:{element_uid:'crystal'},inputs:{stages:[{ports,model}]}}];
}

test('SHG and SFG register a common axis through generated exits without inventing light',()=>{
  const green=converter('shg',1064,532,{process:'shg',fundamental_nm:1064},['ir','green']);
  const uv=converter('sfg',532,1064/3,{process:'sfg',first_nm:532,second_nm:1064},['green','ir','uv']);
  const receiver=layout('screen',undefined,1064/3);
  const scene=chainOpticalGeometry(graph([...green,...uv,receiver],[
    link(endpoint('shg','out'),endpoint('sfg','in')),link(endpoint('sfg','out'),endpoint('screen','in'))]));
  assert.deepEqual(scene.gaps,[]);
  assert.deepEqual(scene.links.map(l=>l.from.wavelength_nm),[532,1064/3]);
  assert.deepEqual(scene.sections.map(s=>s.offset_mm),[0,2,4]);
  assert.deepEqual(scene.sections.flatMap(s=>s.traces),[]);
  assert.equal(scene.sections[2].deferredFields.length,1);
  assert.equal(green[0].project.system.wavelength_nm,1064);
});

test('conversion metadata cannot register a different port, wavelength, study, or non-exit plane',()=>{
  const [source,study]=converter('shg',1030,515,{process:'shg',fundamental_nm:1030},['in','out']);
  const receiver=layout('screen',undefined,515);
  const valid=(from=endpoint('shg','out'),node=source,calc=study)=>
    chainOpticalGeometry(graph([node,calc,receiver],[link(from,endpoint('screen','in'))])).links[0].valid;
  assert.equal(valid(),true);
  assert.equal(valid(endpoint('shg','in')),false);
  source.project.incident_paths=[{uid:'arm',wavelength_nm:1030,target_uid:'crystal',through_uid:'crystal',elements:[]}];
  assert.equal(valid(endpoint('shg','out','arm')),false);
  for(const change of [{port:'power_waveform'},{channel_uid:'in'},{wavelength_nm:532},{node:'other'}]){
    assert.equal(valid(undefined,{...source,stage_output:{...source.stage_output,...change}}),false);
  }
  for(const change of [{section:'screen'},{method:'prepare_crystal_drive'},{crystal_field:{element_uid:'removed'}}]){
    assert.equal(valid(undefined,source,{...study,...change}),false);
  }
  study.inputs.stages[0].model.fundamental_nm=1064;
  assert.equal(valid(),false);
  receiver.project.system.wavelength_nm=1030;
  assert.equal(valid(),true);
});

test('a mixed exit registers the other residual wavelength only at a verified crystal outlet',()=>{
  const generated=1/(1/750+1/1250);
  const [source,study]=converter('mix',750,generated,{process:'sfg',first_nm:750,second_nm:1250},['a','b','sum']);
  const connect=(wave,plane='out',calc=study,section=source)=>chainOpticalGeometry(graph([section,calc,layout('next',undefined,wave)],
    [link(endpoint('mix',plane),endpoint('next','in'))])).links[0];
  assert.equal(connect(1250).valid,true);
  assert.equal(connect(1250).from.wavelength_nm,1250);
  assert.equal(source.project.system.wavelength_nm,750);
  assert.equal(connect(1250,'in').valid,false);
  assert.equal(connect(1200).valid,false);
  assert.equal(connect(1250,'out',{...study,crystal_field:{element_uid:'missing'}}).valid,false);
  const stale=globalThis.structuredClone(source);
  stale.project.system.elements[0].kind='thick_lens';
  assert.equal(connect(1250,'out',study,stale).valid,false);
  assert.equal(connect(1250,'out',study,{...source,stage_output:{...source.stage_output,wavelength_nm:460}}).valid,false);
  for(const ports of [['a','a','sum'],['a','b','bogus'],['a','','sum'],['a','sum']]){
    const calc={...study,inputs:{stages:[{...study.inputs.stages[0],ports}]}};
    assert.equal(connect(1250,'out',calc).valid,false);
  }
});

test('an OPO only registers its signal when output port, pump and idler agree',()=>{
  const [source,study]=converter('opo',800,2400,{},['pump','signal','idler']);
  const receiver=layout('next',undefined,1200);
  const signal=()=>chainOpticalGeometry(graph([source,study,receiver],
    [link(endpoint('opo','out'),endpoint('next','in'))])).links[0];
  study.method='nanosecond_opo_model';
  study.inputs={pump_nm:800,signal_nm:1200};
  assert.equal(signal().valid,false);
  source.stage_output.port='power_waveform';
  assert.equal(signal().valid,true);
  assert.equal(signal().from.wavelength_nm,1200);
  source.stage_output.channel_uid='other';
  assert.equal(signal().valid,false);
  source.stage_output.channel_uid='idler';
  study.inputs.pump_nm=950;
  assert.equal(signal().valid,false);
});

test('reference-plane registration places every optical element in true mm, including negative-z pump optics',()=>{
  const oscillator=layout('osc',[mirror('rear'),space('rod',10),space('cavity',70),mirror('oc')],1064,
    [plane('front','rod',0),plane('output','cavity',70)]);
  oscillator.project.system.mode='standing_wave';
  oscillator.project.incident_paths=[{uid:'pump',name:'Pump',wavelength_nm:808,target_uid:'rear',through_uid:'rod',
    elements:[space('relay',150),lens('pump_lens'),space('focus',50)]}];
  const external=layout('external',[space('relay',30),space('crystal',8),space('readout',20)],1064,
    [plane('entrance','relay',0),plane('screen','readout',20)]);
  const scene=chainOpticalGeometry(graph([external,oscillator],[link(endpoint('osc','output'),endpoint('external','entrance'))]));
  const osc=scene.sections.find(row=>row.uid==='osc'), ext=scene.sections.find(row=>row.uid==='external');
  assert.equal(osc.offset_mm,0);assert.equal(ext.offset_mm,80);
  assert.equal(osc.lane,ext.lane);assert.equal(scene.components.length,1);
  assert.deepEqual(ext.positions.map(row=>[row.start,row.end]),[[80,110],[110,118],[118,138]]);
  assert.equal(osc.routes[0].sourceZ,-200);assert.equal(osc.routes[0].rows[1].start,-50);
  assert.equal(osc.routes[0].entrance.start,0);assert.equal(osc.routes[0].endZ,10);
  assert.equal(osc.routes[0].display_lane_hint,'inline');
  assert.equal(osc.routes[0].shared[1],osc.positions[1]);
  assert.deepEqual(scene.bounds,{x_min_mm:-200,x_max_mm:138,lane_min:0,lane_max:0});
  assert.equal(scene.links[0].from.z_mm,80);assert.equal(scene.links[0].to.z_mm,80);
  assert.equal(scene.links[0].residual_mm,0);assert.deepEqual(scene.issues,[]);
});

test('all elements, branch elements, and observations survive large imported sections',()=>{
  const elements=Array.from({length:70},(_,i)=>space(`e${i}`,2));
  const node=layout('long',elements,780,Array.from({length:30},(_,i)=>plane(`p${i}`,`e${i}`,1)));
  node.project.incident_paths=[{uid:'probe',target_uid:'e10',through_uid:'e15',wavelength_nm:780,
    elements:Array.from({length:24},(_,i)=>space(`arm${i}`,3))}];
  const scene=chainOpticalGeometry(graph([node])), section=scene.sections[0];
  assert.equal(section.positions.length,70);assert.equal(section.routes[0].rows.length,24);assert.equal(section.planes.length,30);
  assert.equal(section.routes[0].sourceZ,-52);assert.equal(section.routes[0].rows.at(-1).end,20);
  assert.equal(section.x1_mm,140);assert.equal(section.routes[0].display_lane_hint,'branch');
});

test('station positions follow identity and depth while fixed-z positions remain fixed after geometry edits',()=>{
  const node=layout('a',[space('before',30),space('glass',10)],1064,[plane('inside','glass',4),
    {uid:'fixed',position_reference:'fixed_z',z_mm:15}]);
  assert.equal(chainReferencePlane(node.project,{plane_uid:'inside'}).z_mm,34);
  node.project.system.elements[0].length_mm=55;
  assert.equal(chainReferencePlane(node.project,{plane_uid:'inside'}).z_mm,59);
  assert.equal(chainReferencePlane(node.project,{plane_uid:'fixed'}).z_mm,15);
  node.project.observation_planes[0].depth_mm=20;
  assert.equal(chainReferencePlane(node.project,{plane_uid:'inside'}).valid,false);
  assert.equal(chainReferencePlane(node.project,{plane_uid:'absent'}).valid,false);
});

test('a registered zero-thickness output-mirror plane has an exact physical position without claiming field sampling',()=>{
  const a=layout('a',[mirror('rear'),space('cavity',80),mirror('oc')],1064,[plane('exit','oc',0)]);
  const b=layout('b');
  const scene=chainOpticalGeometry(graph([a,b],[link(endpoint('a','exit'),endpoint('b','in'))]));
  assert.equal(scene.links[0].valid,true);assert.equal(scene.sections[1].offset_mm,80);
  assert.deepEqual(scene.sections[0].traces,[]);
  assert.equal(chainReferencePlane(a.project,{plane_uid:'exit'}).z_mm,80);
});

test('data transfer alone leaves separate origins and explicitly unknown physical separation',()=>{
  const a=layout('a'),b=layout('b');
  const nodes=[a,b,{uid:'source',kind:'study',section:'a'},{uid:'receiver',kind:'study',section:'b'}];
  const scene=chainOpticalGeometry(graph(nodes,[],[{from_node:'source',to_node:'receiver',from_port:'waveform',to_input:'waveform'}]));
  assert.deepEqual(scene.sections.map(row=>row.offset_mm),[0,0]);
  assert.notEqual(scene.sections[0].lane,scene.sections[1].lane);
  assert.equal(scene.gaps.length,1);assert.equal(scene.gaps[0].reason,'unregistered_transfer');
  assert.equal(scene.sections[0].registered,false);assert.equal(scene.sections[1].coordinate_status,'local');
  assert.ok(scene.issues.some(row=>row.code==='independent_coordinate_frames'));
  assert.deepEqual(scene.sections.flatMap(row=>row.traces),[]);
});

test('consistent physical cycles terminate and conflicting closures are explicitly provisional',()=>{
  const a=layout('a'),b=layout('b');
  const ab=link(endpoint('a','out'),endpoint('b','in'));
  const ba=link(endpoint('b','in'),endpoint('a','out'));
  const good=chainOpticalGeometry(graph([a,b],[ab,ba]));
  assert.equal(good.components.length,1);assert.equal(good.components[0].consistent,true);
  assert.ok(good.links.every(row=>row.valid&&row.residual_mm===0));
  const bad=chainOpticalGeometry(graph([a,b],[ab,link(endpoint('b','out'),endpoint('a','in'))]));
  assert.equal(bad.components[0].consistent,false);
  assert.ok(bad.sections.every(row=>!row.placement_valid&&!row.registered));
  assert.ok(bad.issues.some(row=>row.code==='conflicting_registration'));
  assert.ok(bad.links.some(row=>!row.valid&&Math.abs(row.residual_mm)===200));
});

test('fanout receiver trains get display lanes without changing their registered axial positions',()=>{
  const a=layout('source'),b=layout('receiver_a'),c=layout('receiver_b');
  const scene=chainOpticalGeometry(graph([a,b,c],[link(endpoint('source','out'),endpoint('receiver_a','in')),
    link(endpoint('source','out'),endpoint('receiver_b','in'))]));
  assert.equal(scene.sections[1].offset_mm,100);assert.equal(scene.sections[2].offset_mm,100);
  assert.notEqual(scene.sections[1].lane,scene.sections[2].lane);
  assert.equal(scene.sections[0].component,scene.sections[2].component);
});

test('saved profiles retain breaks, isolated points, face jumps and all original radii',()=>{
  const a=layout('a'),b=layout('b');
  b.project.incident_paths=[{uid:'probe',target_uid:'free',through_uid:'free',wavelength_nm:650,elements:[space('relay',20)]}];
  const analysis={planes:{tangential:{profile:[[0,.2],[10,.21],[10,.25],[20,.3],[30,.4],[NaN,.4],[50,.5]],profile_breaks:[4],beam_quality_m2:2,width_basis:'D4σ/2'},
    sagittal:{profile:[[0,.15]],profile_breaks:[]}},
    sections:{paths:[{uid:'probe',axes:{tangential:{profile:[[-20,.7],[0,.3],[100,.6]],profile_breaks:[1]}}}]}};
  const scene=chainOpticalGeometry(graph([a,b],[link(endpoint('a','out'),endpoint('b','in'))]),{b:analysis});
  const bScene=scene.sections[1];
  assert.deepEqual(bScene.profiles.tangential,[[[100,.2],[110,.21]],[[110,.25],[120,.3]],[[130,.4]],[[150,.5]]]);
  assert.deepEqual(bScene.profiles.sagittal,[[[100,.15]]]);
  const probe=bScene.traces.find(row=>row.path_uid==='probe');
  assert.equal(probe.wavelength_nm,650);assert.deepEqual(probe.segments,[[[80,.7]],[[100,.3],[200,.6]]]);
  assert.equal(probe.field_basis,'specified-source');
  assert.equal(bScene.traces.find(row=>row.path_uid==='primary').field_basis,'conditional-input');
  assert.equal(bScene.traces[0].beam_quality_m2,2);assert.equal(bScene.traces[0].width_basis,'D4σ/2');
  assert.deepEqual(scene.sections[0].profiles,{tangential:[],sagittal:[]});
});

test('raw analyses with only solved reference points remain points, never inferred continuous envelopes',()=>{
  const scene=chainOpticalGeometry(graph([layout('a')]),{a:{planes:{tangential:{input:{z_mm:0,radius_mm:.1},elements:[{z_mm:100,radius_mm:.2}]}}}});
  assert.deepEqual(scene.sections[0].profiles.tangential,[[[0,.1]],[[100,.2]]]);
});

test('a cavity mode preview and mirror registration do not establish a propagating output',()=>{
  const cavity=layout('cavity',[mirror('rear'),space('gap',80),mirror('oc')],1030,[plane('exit','oc',0)]);
  cavity.project.system.mode='standing_wave';
  const next=layout('next',[space('free',20)],1030,[plane('input','free',0)]);
  const optics=graph([cavity,next,
    {uid:'thermal',kind:'study',method:'scan_bound_thermal_cavity'},
    {uid:'drive',kind:'study',method:'prepare_crystal_drive',section:'next'}],
    [link(endpoint('cavity','exit'),endpoint('next','input'))],[
      {from_node:'cavity',from_port:'v1/layout',to_node:'thermal',to_input:'layout'},
      {from_node:'thermal',from_port:'rows.1.power_waveform',to_node:'drive',to_input:'waveform'},
    ]);
  const analyses={cavity:{planes:{tangential:{profile:[[0,.35],[80,.2]]}}}};
  const draft=chainOpticalGeometry(optics,analyses);
  assert.equal(draft.sections[0].cavityModes[0].field_basis,'cavity-mode');
  assert.deepEqual(draft.sections[1].traces,[]);
  const [outlet]=chainOutcouplingStates(draft,optics,null);
  assert.deepEqual([outlet.wavelength_nm,outlet.z_mm,outlet.state],[1030,80,'pending']);
  assert.equal(chainOutcouplingStates(draft,optics,null,true)[0].state,'running');
  assert.equal(chainOutcouplingStates(draft,optics,{nodes:[]})[0].state,'unavailable');

  const run={nodes:[{uid:'thermal',status:'partial',outputs:{'rows.1.cycle_average_w':{
    value:0,port:{condition_values:{'optics.vacuum-wavelength.nm':1030}},
  }}}]};
  assert.equal(chainOutcouplingStates(draft,optics,run)[0].state,'dark');
  run.nodes[0].outputs['rows.1.cycle_average_w'].value=2;
  assert.equal(chainOutcouplingStates(draft,optics,run)[0].fieldAvailable,false);
  assert.equal(chainOutcouplingStates(draft,optics,run)[0].state,'emitting');
  run.spatial={segments:[
    {node_uid:'cavity',path_uid:'primary',wavelength_nm:1030,basis:'hot-cavity-mode',
      samples:[{z_mm:80,radii_mm:{tangential:.2}}]},
    {node_uid:'next',path_uid:'primary',wavelength_nm:1030,samples:[
      {z_mm:0,power_w:100,radii_mm:{tangential:.2}},
      {z_mm:20,power_w:100,radii_mm:{tangential:.25}},
    ]},
  ]};
  const solved=chainOpticalGeometry(optics,analyses,run.spatial);
  assert.equal(solved.sections[0].cavityModes.length,1);
  assert.equal(solved.sections[0].traces[0].width_basis,'gaussian');
  assert.deepEqual(solved.sections[1].traces[0].segments,[[[80,.2],[100,.25]]]);
  const [output]=chainOutcouplingStates(solved,optics,run);
  assert.deepEqual([output.state,output.fieldAvailable,output.averagePowerW],['emitting',true,2]);
});

test('physical links require matching known wavelength and an incident path that really reaches its plane',()=>{
  const a=layout('a'),b=layout('b');
  a.project.incident_paths=[{uid:'pump',wavelength_nm:808,target_uid:'free',through_uid:'free',elements:[]}];
  const wrongWavelength=chainOpticalGeometry(graph([a,b],[link(endpoint('a','out','pump'),endpoint('b','in'))]));
  assert.equal(wrongWavelength.links[0].valid,false);assert.equal(wrongWavelength.components.length,2);
  a.project.system.elements=[space('free',30),space('beyond',70)];
  a.project.observation_planes=[plane('out','beyond',70)];
  b.project.system.wavelength_nm=808;
  const beyond=chainOpticalGeometry(graph([a,b],[link(endpoint('a','out','pump'),endpoint('b','in'))]));
  assert.equal(beyond.links[0].valid,false);assert.equal(beyond.links[0].from.z_mm,null);
  assert.match(beyond.links[0].from.error,/没有到达/);
});

test('detached incident elements remain present with local coordinates, never placed silently at z=0',()=>{
  const a=layout('a');a.project.incident_paths=[{uid:'detached',target_uid:'missing',through_uid:'missing',
    elements:[space('s',40),lens('f')],wavelength_nm:532}];
  const scene=chainOpticalGeometry(graph([a])), route=scene.sections[0].routes[0];
  assert.equal(route.coordinate_status,'unregistered');assert.equal(route.sourceZ,null);
  assert.equal(route.rows.length,2);assert.equal(route.rows[1].start,null);assert.equal(route.local_rows[1].start,40);
  assert.ok(scene.issues.some(row=>row.code==='broken_incident_path'));
  assert.equal(chainAnchorPosition(scene,{nodeUid:'a',pathUid:'detached',elementUid:'f'}).valid,false);
});

test('marker anchors use stable IDs for private optics, shared crystals and wavelength-specific receiver planes',()=>{
  const a=layout('a');a.project.incident_paths=[{uid:'blue',target_uid:'free',through_uid:'free',wavelength_nm:460,
    elements:[space('relay',20),lens('focus')]}];
  const scene=chainOpticalGeometry(graph([a]));
  assert.equal(chainAnchorPosition(scene,{nodeUid:'a',pathUid:'blue',elementUid:'relay',face:'entrance'}).z_mm,-20);
  assert.equal(chainAnchorPosition(scene,{nodeUid:'a',pathUid:'blue',elementUid:'relay',face:'exit'}).z_mm,0);
  assert.equal(chainAnchorPosition(scene,{nodeUid:'a',pathUid:'blue',elementUid:'free',face:'exit'}).z_mm,100);
  assert.equal(chainAnchorPosition(scene,{nodeUid:'a',pathUid:'blue',planeUid:'out'}).z_mm,100);
  assert.equal(chainAnchorPosition(scene,{nodeUid:'a',pathUid:'missing',planeUid:'out'}).valid,false);
});

test('scene preparation does not mutate graph, saved optical analyses or layout row identities',()=>{
  const g=graph([layout('a'),layout('b')],[link(endpoint('a','out'),endpoint('b','in'))]);
  const analysis={a:{planes:{tangential:{profile:[[0,.2],[100,.3]]}}}};
  const before=globalThis.structuredClone(g),oldAnalysis=globalThis.structuredClone(analysis);
  chainOpticalGeometry(g,analysis);
  assert.deepEqual(g,before);assert.deepEqual(analysis,oldAnalysis);
  const map=new Map(Object.entries(analysis));
  assert.deepEqual(chainOpticalGeometry(g,map),chainOpticalGeometry(g,analysis));
});
