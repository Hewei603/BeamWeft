import assert from 'node:assert/strict';
import test from 'node:test';
import {chainOpticalGeometry} from '../src/components/chainOpticalGeometry.js';
import {chainSources,labKey,labProfiles,labSection,scopedKey,sectionProfiles,sectionTools,sectionView,systemLabKey} from '../src/components/chainLab.js';
import {chainLabScene} from '../src/components/chainLabScene.js';
import {frameScale,station} from '../src/components/lab3d/benchFrame.js';
import {spatialLayout} from '../src/components/lab3d/viewer.js';
import {withTableBounds} from '../src/components/labPath.js';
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

test('2D focus keeps calibrated system coordinates, links and independently editable optics',()=>{
  const graph=setup();
  const whole=chainOpticalGeometry(graph,{A:local,B:local},{segments:[beam]});
  const focused=sectionView(whole,'B');
  assert.deepEqual(focused.sections.map(row=>row.uid),['B']);
  assert.equal(focused.links,whole.links);
  assert.equal(focused.sections[0],whole.sections[1]);
  assert.deepEqual([focused.bounds.x_min_mm,focused.bounds.x_max_mm],[40,140]);
  assert.deepEqual([whole.bounds.x_min_mm,whole.bounds.x_max_mm],[-30,140]);
  assert.equal(sectionView(whole,'missing'),whole);
  assert.equal(sectionView(whole,null),whole);
  assert.equal(labSection(whole,graph,{node:'C'}).uid,focused.focusUid);
});

function overview(graph,{analyses={A:local,B:local},segments=[],run=null,updating=false,preferences}={}){
  const scene=chainOpticalGeometry(graph,analyses,{segments});
  const profiles=scene.sections.map(section=>labProfiles(graph,section,analyses[section.uid],run,updating,Boolean(analyses[section.uid]),true));
  return {data:chainLabScene(profiles,preferences,(_zh,en)=>en),profiles,tools:sectionTools(scene)};
}

test('system view isolates repeated element IDs and edits in registered coordinates without selecting a study',()=>{
  const graph=setup(),before=globalThis.structuredClone(graph);
  const {data,tools}=overview(graph);
  assert.deepEqual([data.min,data.max],[-30,140]);
  assert.equal(data.items.length,new Set(data.items.map(item=>item.key)).size);
  assert.equal(data.items.filter(item=>item.kind==='lens').length,4);
  for(const item of [...data.items,...data.gaps]){
    assert.ok(data.routes3d[item.pathUid]);
    assert.equal(systemLabKey(tools.target(item.key)),item.key);
  }
  const key=scopedKey('B','main:objective'),arm=scopedKey('B','arm:aux:objective');
  assert.equal(data.items.find(item=>item.key===key).z,90);
  assert.deepEqual(tools.bounds(key),{min:70,max:140});
  assert.deepEqual(tools.bounds(arm),{min:40,max:70});
  assert.equal(tools.bounds(scopedKey('B','probe:input')),null);
  assert.equal(tools.target(scopedKey('C','main:objective')),undefined);
  const moved=tools.move(graph,key,108);
  assert.equal(moved.nodes[1].project.system.elements[0].length_mm,38);
  assert.equal(moved.nodes[0],graph.nodes[0]);
  assert.equal(tools.move(moved,key,97),moved);
  assert.equal(tools.move(graph,arm,54).nodes[1].project.incident_paths[0].elements[0].length_mm,14);
  assert.deepEqual(graph,before);
});

test('all placed incident trains share one primary, use distinct paths and keep missing paths absent',()=>{
  const graph=setup(),a=graph.nodes[0].project;
  const [branch]=a.incident_paths;
  a.incident_paths.push({...branch,uid:'other'},{...branch,uid:'broken',target_uid:'unknown'});
  const {data}=overview(graph);
  assert.equal(data.unplaced,true);
  assert.deepEqual(data.channels.filter(c=>c.mode==='incident').map(c=>c.key),[
    scopedKey('A','arm:aux:source'),scopedKey('A','arm:other:source'),scopedKey('B','arm:aux:source')]);
  assert.equal(data.channels.filter(c=>c.mode==='beam').length,2);
  assert.equal(data.routes3d[scopedKey('A','broken')],undefined);
  const first=data.routes3d[scopedKey('A','aux')],second=data.routes3d[scopedKey('A','other')];
  // v2.1: 2D display_lane_hint must never displace coaxial 3D incident paths off-axis.
  assert.equal(first[0].y,0);
  assert.equal(second[0].y,0);
  assert.deepEqual(first.at(-1),second.at(-1));
  assert.equal(data.beams.some(b=>b.pathUid===scopedKey('B','primary')),false);
  assert.equal(data.items.some(i=>i.key===scopedKey('B','source')),false);
});

test('registered samples need no local emitter and retain true T/S scale, discontinuities and one T guide',()=>{
  const graph=setup();
  delete graph.nodes[1].project.system.input_radius_mm;
  const segments=[{...beam,samples:beam.samples.map(s=>({...s,radii_mm:{...s.radii_mm,sagittal:.4}}))}];
  const {data}=overview(graph,{segments});
  const downstream=t=>t.pathUid===scopedKey('B','primary');
  assert.deepEqual(data.beams.filter(downstream).map(b=>b.points),[[[70,.2],[72,.24]],[[82,.11]]]);
  assert.deepEqual(data.widths.filter(downstream).map(b=>b.points),[[[70,.2,.4],[72,.24,.4]],[[82,.11,.4]]]);
  assert.equal(data.items.some(item=>item.key===scopedKey('B','source')),false);
  const scale=frameScale(data.min,data.max,data.routes3d,data.items);
  assert.equal(data.magnification,Math.max(1,6.6/(.9*scale)));
  const view=spatialLayout(data);
  assert.equal(view.scale,scale);
  assert.equal(view.mapTrace(data.widths.find(downstream))[0].at(70).x,
    view.items.find(i=>i.key===scopedKey('A','probe:screen')).x);
});

test('converted wavelengths keep distinct solved samples and do not duplicate the legend or invent a source',()=>{
  const graph=setup();
  for(const node of graph.nodes.slice(0,2))node.project.incident_paths=[];
  Object.assign(graph.nodes[1].project.system.elements[0],{medium_role:'nonlinear',n:1.8});
  const converted={...beam,wavelength_nm:515,channel_uid:'green',samples:[sample(3,.3),sample(10,.4)]};
  const {data,profiles}=overview(graph,{segments:[beam,converted]});
  assert.deepEqual(data.legend.map(c=>c.wavelength),[1030,515]);
  assert.equal(data.channels.length,3);
  assert.equal(data.items.find(item=>item.key===scopedKey('B','main:left')).kind,'crystal');
  assert.equal(data.items.filter(item=>item.kind==='source').length,1);
  assert.deepEqual(data.beams.find(t=>t.key.includes('field:primary:515')).points,[[73,.3],[80,.4]]);
  assert.equal(profiles[1].omitted.size,0);
  for(const other of [{channel_uid:'other'},{time_ns:8}]){
    const ambiguous=overview(graph,{segments:[beam,converted,{...converted,...other}]});
    assert.deepEqual(ambiguous.data.legend.map(c=>c.wavelength),[1030]);
    assert.ok(ambiguous.profiles[1].omitted.has('primary'));
  }
});

test('two coincident interface mirrors remain separately selectable at their true location',()=>{
  const graph=setup();
  graph.nodes[0].project.system.elements.push({uid:'M',kind:'mirror'});
  graph.nodes[1].project.system.elements.unshift({uid:'M',kind:'mirror'});
  const {data,tools}=overview(graph);
  assert.deepEqual(data.sharedStations,[{z:70,labels:['A · M','B · M']}]);
  const mirrors=data.items.filter(i=>i.kind==='mirror');
  assert.deepEqual(mirrors.map(i=>i.z),[70,70]);
  assert.deepEqual(mirrors.map(i=>tools.target(i.key).node),['A','B']);
  graph.physical_links=[];
  assert.deepEqual(overview(graph).data.sharedStations,[]);
});

test('folds move downstream axes and normals together, with independent preferences and vertex protection',()=>{
  const graph=setup();
  for(const node of graph.nodes.slice(0,2)){
    node.project.incident_paths=[];
    node.project.system.elements[1]={uid:'fold',kind:'mirror',aoi_deg:45};
    node.project.system.elements.push({uid:'end',kind:'mirror'});
  }
  const key=scopedKey('B','main:fold');
  const {data}=overview(graph,{preferences:{[key]:-1}});
  const [first,exit]=data.routes3d[scopedKey('A','primary')];
  const [entry,last]=data.routes3d[scopedKey('B','primary')];
  assert.equal(first.angle,0);
  assert.equal(exit.angle,Math.PI/2);
  assert.deepEqual(station(exit,70),{x:entry.x,y:entry.y});
  assert.equal(entry.angle,exit.angle);
  assert.equal(last.angle,0);
  assert.equal(data.normals.get(key),3*Math.PI/4);
  const fold=data.items.find(i=>i.key===key);
  assert.equal(fold.normalAngle,data.normals.get(key));
  assert.equal(withTableBounds(fold,{min:70,max:140},data).min,undefined);
  const end=data.items.find(i=>i.key===scopedKey('A','main:end'));
  assert.ok(withTableBounds(end,{min:0,max:100},data).min>20);
  const flat=overview(graph,{preferences:{unfolded:true}}).data;
  assert.equal(flat.folded,false);
  assert.equal(flat.routes3d[scopedKey('B','primary')][0].x,70);
  assert.deepEqual(flat.items.map(i=>i.z),data.items.map(i=>i.z));
});

test('independent and inconsistent frames keep separate origins and never generate a connecting beam',()=>{
  const graph=setup();
  graph.edges=[{from_node:'A',to_node:'B'}];
  const [link]=graph.physical_links;
  const reverse={from:{node:'B',plane_uid:'screen'},to:{node:'A',plane_uid:'input'}};
  for(const links of [[],[link,reverse]]){
    graph.physical_links=links;
    const {data,tools}=overview(graph);
    const [a,b]=['A','B'].map(node=>data.routes3d[scopedKey(node,'primary')][0]);
    assert.equal(a.x,b.x);
    assert.notEqual(a.y,b.y);
    assert.equal(data.separated,true);
    assert.equal(data.max,70);
    assert.equal(data.items.find(i=>i.key===scopedKey('B','main:objective')).z,20);
    assert.equal(data.beams.filter(row=>row.mode==='beam').length,links.length?0:2);
    if(links.length)assert.equal(tools.bounds(scopedKey('B','main:objective')),null);
  }
});

test('changing a train length while dragging does not cause the next lane to drift',()=>{
  const graph=setup();
  graph.physical_links=[];
  const {data}=overview(graph);
  graph.nodes[0].project.system.elements[2].length_mm+=100;
  const next=overview(graph),path=scopedKey('B','primary');
  const preview=chainLabScene(next.profiles,{},undefined,data.laneOffsets);
  assert.notEqual(next.data.routes3d[path][0].y,data.routes3d[path][0].y);
  assert.deepEqual(preview.routes3d[path],data.routes3d[path]);
});

test('each thermal cavity gates its own cold and hot fields independently of solved incident paths',()=>{
  const graph=setup();
  graph.nodes[0].project.system.mode='standing_wave';
  graph.nodes.push({uid:'hot',kind:'study',method:'scan_bound_thermal_cavity',section:'A'});
  graph.edges=[{from_node:'A',from_port:'v1/layout',to_node:'hot',to_input:'layout'}];
  const pump={...beam,node_uid:'A',path_uid:'aux',wavelength_nm:515,samples:[sample(-30,.04),sample(0,.05)]};
  const hot={...beam,node_uid:'A',basis:'hot-cavity-mode'};
  const missing=overview(graph,{run:{},segments:[pump]});
  assert.equal(missing.profiles[0].mode,'no-field');
  assert.equal(missing.data.beams.some(t=>t.mode==='cavity'),false);
  assert.deepEqual(missing.data.beams.find(t=>t.pathUid===scopedKey('A','aux')).points,[[-30,.04],[0,.05]]);
  const solved=overview(graph,{run:{},segments:[hot]});
  assert.equal(solved.data.channels.find(c=>c.mode==='cavity').modeLabel,'Hot cavity samples');
  assert.equal(solved.data.beams.find(b=>b.mode==='cavity').points[0][1],.2);
  const preview=overview(graph,{updating:true,segments:[hot]});
  assert.equal(preview.profiles[0].mode,'cold-preview');
  assert.equal(preview.data.channels.find(c=>c.mode==='cavity').modeLabel,'Cold cavity');
  assert.equal(preview.data.beams.find(b=>b.mode==='cavity').points[0][1],.9);
});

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
  assert.ok(sectionProfiles(section(['tag-x','tag-y'].map(channel_uid=>({...beam,channel_uid}))),local,true)
    .omitted.has('primary'));
});

test('only a linked polarization projection permits a common envelope across stages',()=>{
  const graph=setup();
  const projection={source:'incoming',angle_deg:32,x_channel:'ordinary',y_channel:'extraordinary'};
  graph.nodes[1].stage_output={node:'C',port:'waveform'};
  graph.nodes[2].method='nonlinear_waveform_cascade';
  graph.nodes.push({uid:'launch',kind:'study',method:'prepare_crystal_drive',section:'A',inputs:{projection}},
    {uid:'first',kind:'study',method:'nonlinear_waveform_cascade',section:'A'});
  graph.edges=['launch','first'].map((from_node,i)=>({from_node,from_port:'waveform',to_node:['first','C'][i],to_input:'waveform'}));
  const a={...beam,channel_uid:projection.x_channel};
  const b={...beam,channel_uid:projection.y_channel,samples:beam.samples.slice(0,2)};
  const draw=segments=>overview(graph,{segments}).profiles[1];
  for(const pair of [[a,b],[b,a]]){
    const profile=draw(pair);
    assert.ok(!profile.omitted.has('primary'));
    assert.deepEqual(profile.analysis.planes.tangential.profile,[[0,.2],[2,.24],[12,.11]]);
    assert.equal(profile.additional.length,0);
  }
  for(const different of [{channel_uid:'unrelated'},{time_ns:9},{basis:'other'}]){
    assert.ok(draw([a,{...b,...different}]).omitted.has('primary'));
  }
  const drive={uid:'drive',kind:'study',method:'prepare_crystal_drive',section:'B',inputs:{seeds:[{uid:'seed'}]}};
  graph.nodes.push(drive);
  graph.edges.push({...graph.edges[1],from_node:drive.uid});
  graph.edges[1].to_node=drive.uid;
  assert.ok(!draw([a,b]).omitted.has('primary'));
  drive.inputs.projection={source:projection.x_channel,x_channel:'u',y_channel:'v',angle_deg:55};
  drive.inputs.seeds[0].uid=projection.x_channel;
  assert.ok(draw([a,b]).omitted.has('primary'));
  graph.edges.pop();
  assert.ok(draw([a,b]).omitted.has('primary'));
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
