import test from 'node:test';
import assert from 'node:assert/strict';
import {reorderOptic} from '../src/components/benchGeometry.js';

const el=(uid,length_mm=0)=>({uid,name:uid,kind:'space',length_mm,n:1});
test('primary optical order is editable without detaching inventory, locks or observation references',()=>{
  const p={system:{elements:[el('a'),el('b'),el('c')]},parts:[{element_index:1,inventory_id:12,locked_parameters:['n']}],
    observation_planes:[{target_uid:'b',depth_mm:0}]};
  const q=reorderOptic(p,1,-1);
  assert.deepEqual(q.system.elements.map(e=>e.uid),['b','a','c']);
  assert.equal(q.parts[0].element_index,0);
  assert.equal(q.parts[0].inventory_id,12);
  assert.deepEqual(q.parts[0].locked_parameters,['n']);
  assert.equal(q.observation_planes,p.observation_planes);
  assert.deepEqual(p.system.elements.map(e=>e.uid),['a','b','c']);
  assert.equal(reorderOptic(q,0,-1),q);
});
test('assemblies move as whole physical objects and private arms never reorder the primary train',()=>{
  const p={system:{elements:[el('host')]},parts:[],incident_paths:[{uid:'pump',elements:[el('a'),el('b'),el('c')],parts:[{element_index:1,inventory_id:4}]}],
    assemblies:[{uid:'pair',name:'pair',path_uid:'pump',element_uids:['b','c']}]};
  const q=reorderOptic(p,2,-1,'pump');
  assert.equal(q.system,p.system);
  assert.deepEqual(q.incident_paths[0].elements.map(e=>e.uid),['b','c','a']);
  assert.equal(q.incident_paths[0].parts[0].element_index,0);
  assert.equal(q.assemblies,p.assemblies);
});
