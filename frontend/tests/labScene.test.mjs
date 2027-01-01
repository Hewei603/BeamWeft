import {test} from 'node:test';
import assert from 'node:assert/strict';
import {benchLayout, emptyProject, freeSpace, starterProject, insertOptic, placeOnBench} from '../src/components/benchGeometry.js';
import {benchScene,foldIncidence,labControls,labSegments,moveOnTable,placementZ,revisionOptics} from '../src/components/labScene.js';
import {placeSource} from '../src/components/sourcePlacement.js';

test('a modeled source has an emitter at the reference plane, measured inputs retain their reference plane',()=>{
  const {project}=placeSource(emptyProject(),{wavelength_nm:645, power_w:.06,length_mm:60,
    source:{tangential:{radius_mm:.4,m2:1,wavefront:'waist'}}});
  const source=()=>benchScene(project).items.find(item=>item.kind==='source');
  assert.equal(source().emitter,true);
  assert.equal(source().z,0);
  project.single_pass_power.input_w.basis='measured';
  assert.equal(source().emitter,false);
  assert.equal(source().z,0);
});

test('passive mounts stay dark and slide separately even with a depth-bound probe',()=>{
  const one=placeOnBench(emptyProject(),{name:'front',kind:'lens',focal_mm:68});
  const two=placeOnBench(one.project,{name:'cell',kind:'space',length_mm:12,n:1.47});
  const three=placeOnBench(two.project,{name:'back',kind:'lens',focal_mm:-30});
  const project={...three.project,observation_planes:[{uid:'section',target_uid:two.uid,depth_mm:5}]};
  const scene=benchScene(project);
  assert.equal(scene.beams.length,0);
  assert.equal(scene.items.some(i=>i.kind==='source'),false);
  assert.equal(scene.items.find(i=>i.key==='main:'+two.uid).locked,false);
  const controls=labControls(project,benchLayout(project));
  for(const uid of [one.uid,two.uid,three.uid])assert.ok(controls.get('main:'+uid));
  const binding=controls.get('main:'+two.uid);
  const after=benchScene(moveOnTable(project,binding,binding.control.value+15));
  for(const item of scene.items){
    const delta=['main:'+two.uid,'probe:section'].includes(item.key)?15:0;
    assert.equal(after.items.find(i=>i.key===item.key).z,item.z+delta);
  }
});

test('touching crystal segments share a mount and move together only in the same assembly',()=>{
  const project=emptyProject();
  const crystal=(uid,length_mm)=>({kind:'space',uid,length_mm,medium_role:'gain',n:1.7});
  project.system.elements=[freeSpace('before',10),crystal('left',4),crystal('right',5),freeSpace('after',10)];
  const rods=p=>benchScene(p).items.filter(i=>i.kind==='crystal');
  const shift=()=>{
    const key=labControls(project,benchLayout(project)).get('main:left');
    return moveOnTable(project,key,key.control.value-1);
  };
  assert.deepEqual(rods(project).map(i=>i.key),['main:left','main:right']);
  assert.deepEqual(rods(shift()).map(i=>i.z),[9,14]);
  project.assemblies=[{uid:'pair',path_uid:'primary',name:'Pair',element_uids:['left','right']}];
  const moved=rods(shift());
  assert.equal(moved.length,1);
  assert.deepEqual([moved[0].z,moved[0].end,moved[0].segments.length],[9,18,2]);
  project.system.elements.splice(2,0,{uid:'middle',kind:'lens',focal_mm:100});
  project.assemblies[0].element_uids.splice(1,0,'middle');
  assert.deepEqual(benchScene(project).items.map(i=>i.key),['main:left','main:middle','main:right']);
});

test('a measured radius without a wavefront is one cross section, not a propagation',()=>{
  const p=starterProject('single_pass');
  p.system.source={tangential:{radius_mm:.22,wavefront:'unknown'}};
  const s=benchScene(p,null);
  assert.deepEqual(s.beams[0].points,[[0,.22]]);
  assert.equal(s.channels[0].status,'spot');
  assert.equal(s.gaps[0].end,100);
  assert.equal(s.items.filter(i=>i.kind==='source').length,1);
  const deferred=benchScene(p,null,{suppressSource:new Set(['primary'])});
  assert.equal(deferred.items.length,0);
  assert.equal(deferred.beams.length,0);
});

test('no extrapolation across same-plane jumps, omitted interiors or invalid radii',()=>{
  const plane={profile:[[0,.2],[5,.1],[5,.16],[7,.12],[9,.12],[10,null],[12,.3],[16,.5]],profile_breaks:[4]};
  const traces=labSegments(plane,0,14);
  assert.deepEqual(traces.map(row=>row.map(([z])=>z)),[[0,5],[5,7],[9],[12,14]]);
  assert.equal(traces.at(-1).at(-1)[1],.4);
});

test('real layer pairs T/S by axial distance, preserving different sampling, jumps and omissions',()=>{
  const p=starterProject('single_pass');
  const tangential={profile:[[0,.32],[5,.12],[5,.22],[10,.42]]};
  const sagittal={profile:[[0,.4],[2,.2],[6,.4],[9,.35],[10,.3]],profile_omissions:[{start_mm:6,end_mm:9}]};
  const scene=benchScene(p,{planes:{tangential,sagittal}});
  const [left,right,last]=scene.widths.map(b=>b.points);
  assert.deepEqual(left.map(p=>p[0]),[0,2,5]);
  assert.equal(left.at(-1)[1],.12);
  assert.ok(Math.abs(left.at(-1)[2]-.35)<1e-10);
  assert.equal(right[0][1],.22);
  assert.deepEqual(right.map(p=>p[0]),[5,6]);
  assert.deepEqual(last.map(p=>p[0]),[9,10]);
  assert.ok(scene.magnification>1);
  const one=benchScene(p,{planes:{tangential}});
  assert.equal(one.widths.length,0);
  assert.equal(one.beams.length,2);
  assert.equal(one.channels[0].paired,false);
});

test('a cold cavity with two incident paths draws only the selected arm and uses absolute arm coordinates',()=>{
  const p=starterProject('standing_wave');
  p.incident_paths=['a','b'].map(uid=>({uid,target_uid:p.system.elements[0].uid,through_uid:p.system.elements[1].uid,
    elements:[freeSpace('in',10),{kind:'lens',uid:'L'},freeSpace('out',20)],wavelength_nm:808,tangential:{radius_mm:.32}}));
  const data={planes:{tangential:{profile:[[0,.25],[100,.5]]}},sections:{paths:[
    {uid:'b',axes:{tangential:{profile:[[-30,.32],[0,.25],[40,.21]]}}}]}};
  const s=benchScene(p,data,{pathUid:'b'});
  assert.equal(s.min,-30);
  assert.equal(s.beams[0].mode,'cavity');
  assert.equal(s.items.some(item=>item.key==='source'),false);
  assert.equal(s.items.filter(item=>item.kind==='source').length,1);
  assert.equal(s.items.find(item=>item.key==='arm:b:L').z,-20);
  assert.equal(s.beams[1].points[0][0],-30);
  const moved=moveOnTable(p,labControls(p,benchLayout(p)).get('arm:b:L'),-18);
  assert.equal(moved.incident_paths[1].elements[0].length_mm,12);
  assert.equal(moved.incident_paths[0].elements[0].length_mm,10);
  assert.equal(benchLayout(moved).routes[1].sourceZ,-30);
  assert.equal(revisionOptics(p,moved)[0].type,'moved');
});

test('placing, moving and comparing a lens shares the ordered model, including the same probe',()=>{
  const source=starterProject('single_pass');
  source.observation_planes=[{uid:'station',position_reference:'fixed_z',z_mm:72}];
  const p=insertOptic(source,0,{kind:'lens',name:'L',focal_mm:35},30);
  const s=benchScene(p,null);
  assert.equal(s.items.find(i=>i.kind==='probe').z,72);
  const lens=s.items.find(i=>i.kind==='lens');
  const controls=labControls(p,benchLayout(p));
  assert.equal(moveOnTable(p,controls.get(lens.key),Infinity),p);
  assert.equal(moveOnTable(p,controls.get(lens.key),101),p);
  const moved=moveOnTable(p,controls.get(lens.key),45);
  assert.equal(benchScene(moved,null).items.find(i=>i.kind==='lens').z,45);
  assert.equal(benchScene(moved,null).max,100);
  assert.equal(benchLayout(p).positions[1].start,30);
  assert.equal(revisionOptics(source,p)[0].type,'added');
  assert.equal(revisionOptics(p,source)[0].type,'removed');
  assert.deepEqual(revisionOptics(p,globalThis.structuredClone(p)),[]);
  const focus=globalThis.structuredClone(p);
  focus.system.elements[1].focal_mm=40;
  assert.equal(revisionOptics(p,focus)[0].type,'changed');
  assert.deepEqual(revisionOptics(p,moved).map(c=>[c.prior.z,c.item.z]),[[30,45]]);
  const probe=moveOnTable(p,controls.get('probe:station'),80);
  assert.equal(probe.observation_planes[0].z_mm,80);
});

test('placement accepts only decimal positions in a physical interval, blank selects midpoint',()=>{
  assert.equal(placementZ('',20,90),55);
  assert.equal(placementZ('2.35e1',20,90),23.5);
  assert.equal(placementZ('0',0,90),0);
  assert.equal(placementZ('',20,10),null);
  for(const text of ['0x20','  ','NaN','-4','1e999','300','14mm'])assert.equal(placementZ(text,0,100),null);
});

test('3D fold insertion requires an explicit positive incidence strictly below 85 degrees',()=>{
  for(const value of ['', ' ', '0', '-0', '-1', '85', '89', '0x10', 'NaN', '25°'])assert.equal(foldIncidence(value),null);
  assert.equal(foldIncidence('15'),15);
  assert.equal(foldIncidence('84.99'),84.99);
});
