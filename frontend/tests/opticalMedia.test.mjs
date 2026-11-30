import test from 'node:test';
import assert from 'node:assert/strict';
import {opticalMedia} from '../src/components/opticalMedia.js';
import {adjustableGap, benchLayout, elementMarkerZ, incidentControl, moveIncidentElement, positionControl} from '../src/components/benchGeometry.js';

test('paint follows segment identity and role, including projects with only a mounted crystal snapshot', () => {
  const elements = ['u1','u2','m','u3','air','neutral'].map(uid=>({uid,kind:'space',length_mm:2}));
  elements[2].medium_role='gain';
  elements[5].n=1.6;
  const context={crystal_groups:[{element_uids:['u1','u2'],spec:{segments:[{role:'undoped'},{role:'gain'}]}}],
    crystal_element_uids:['u1','u2']};
  assert.deepEqual(opticalMedia(elements,context,[{element_index:3,role:'crystal'}]),[
    {region:'cap',crystal:true},{region:'active',crystal:true},{region:'active',crystal:false},
    {region:'medium',crystal:true},{region:'air',crystal:false},{region:'medium',crystal:false},
  ]);
});
test('unknown and zero-length elements cannot acquire facets from a display name', () => {
  const elements=[{name:'YAG',kind:'space',length_mm:5},{kind:'space',length_mm:0,medium_role:'crystal'}];
  assert.deepEqual(opticalMedia(elements,null,null),Array(2).fill({region:'air',crystal:false}));
});

test('locked air remains air and a snapshot-only crystal moves as an optic, including in an incident path', () => {
  const air=(uid,length_mm)=>({uid,name:uid,kind:'space',length_mm,n:1,index_reference:{model:'air'}});
  const part={element_index:0, locked_parameters:['length_mm']};
  const crystal={uid:'mounted',kind:'space',name:'sample',length_mm:8};
  const context={crystal_groups:[{element_uids:['mounted'],spec:{segments:[{role:'undoped'}]}}]};
  const elements=[air('before',20),crystal,air('after',30)];
  const project={system:{mode:'single_pass',elements: [air('shared',10)]},parts:[part], incident_paths:[
    {uid:'arm',target_uid:'shared',through_uid:'shared',elements,parts:[]},
  ],component_context:{path_contexts:{arm:context}}};
  const {routes:[route]}=benchLayout(project);
  assert.equal(adjustableGap(project,0),false);
  assert.deepEqual(opticalMedia(project.system.elements,project.component_context,project.parts)[0],{region:'air',crystal:false});
  assert.deepEqual(opticalMedia(elements,route.arm.component_context)[1],{region:'cap',crystal:true});
  assert.equal(adjustableGap(route.arm,1),false);
  assert.equal(elementMarkerZ(route.arm,route.rows[1]),20);
  const control=incidentControl(route,1);
  assert.equal(control.local.label,'入射面位置');
  const moved=moveIncidentElement(project,control,control.value+3);
  assert.deepEqual(moved.incident_paths[0].elements.map(el=>el.length_mm),[23,8,27]);
});

test('the boundary between two mounted crystal segments cannot open into an invented air gap', () => {
  const elements=[{uid:'air',kind:'space',length_mm:20,n:1},{uid:'front',kind:'space',length_mm:2},
    {uid:'center',kind:'space',length_mm:8},{uid:'air2',kind:'space',length_mm:30,n:1}];
  const project={system:{mode:'single_pass',elements},component_context:{crystal_element_uids:['front','center']},parts:[]};
  assert.equal(adjustableGap(project,1),false);
  assert.equal(positionControl(project,1),null);
  assert.equal(positionControl(project,2),null);
});
