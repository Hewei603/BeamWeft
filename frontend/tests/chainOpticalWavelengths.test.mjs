import test from 'node:test';
import assert from 'node:assert/strict';
import {chainOpticalWavelengths, chainWavelengthRecordIds} from '../src/components/chainOpticalWavelengths.js';

const pulse = (uid,wavelength_nm) => ({uid,wavelength_nm,power_w:[0,1,0]});
const waveform = (...channels) => ({channels});
const node = (uid,method) => ({uid,kind:'study',method,section:'layout'});
const link = (from_node,from_port,to_node,to_input) => ({from_node,from_port,to_node,to_input});
const modelMethod = 'crystal_directional_conversion';
const pulseMethod = 'resolved_crystal_pulse';
const receiverMethod = 'waveform_receiver_readout';

function fixture() {
  const ir = pulse('ir',1064);
  const irOther = pulse('ir_e',1064);
  const green = pulse('green',532);
  const uv = pulse('uv',1064/3);
  const graph = {
    nodes:[
      {uid:'layout',kind:'layout',project:{system:{wavelength_nm:1064,elements:[
        {uid:'xtal-1',length_mm:10},{uid:'gap',length_mm:30},{uid:'xtal-2',length_mm:7},
      ]}}},
      {uid:'sensor',kind:'layout',project:{system:{wavelength_nm:uv.wavelength_nm},observation_planes:[{uid:'sensor-plane'}]}},
      node('angles-1',modelMethod),node('angles-2',modelMethod),
      node('pulse-1',pulseMethod),node('pulse-2',pulseMethod),node('receiver',receiverMethod),
    ],
    edges:[
      link('layout','v1/primary/element/xtal-1/length','angles-1','length_mm'),
      link('layout','v1/primary/element/xtal-2/length','angles-2','length_mm'),
      link('angles-1','resolved_model','pulse-1','resolved_model'),
      link('angles-2','resolved_model','pulse-2','resolved_model'),
      link('pulse-1','waveform','pulse-2','waveform'),
      link('pulse-2','waveform','receiver','waveform'),
      link('sensor','v1/layout','receiver','layout'),
    ],
  };
  const run = {nodes:[
    {uid:'layout',revision_id:100,status:'completed'},
    {uid:'sensor',revision_id:101,status:'completed'},
    ...graph.nodes.slice(2).map(({uid},i)=>({uid,study_run_id:i+1,status:'completed'})),
  ]};
  const studies = [
    {id:1,definition:{name:modelMethod},output:{status:'completed'},
      connections:{length_mm:{revision_id:100,port:'v1/primary/element/xtal-1/length'}}},
    {id:2,definition:{name:modelMethod},output:{status:'completed'},
      connections:{length_mm:{revision_id:100,port:'v1/primary/element/xtal-2/length'}}},
    {id:3,definition:{name:pulseMethod},inputs:{waveform:waveform(ir,irOther)},
      output:{status:'completed',converged:true,stages:[{ports:['ir','ir_e','green']}],waveform:waveform(ir,irOther,green)},
      connections:{resolved_model:{run_id:1,port:'resolved_model'}}},
    {id:4,definition:{name:pulseMethod},inputs:{waveform:waveform(ir,irOther,green)},
      output:{status:'completed',converged:true,stages:[{ports:['ir','green','uv']}],waveform:waveform(ir,irOther,green,uv)},
      connections:{resolved_model:{run_id:2,port:'resolved_model'},waveform:{run_id:3,port:'waveform'}}},
    {id:5,definition:{name:receiverMethod},inputs:{waveform:waveform(ir,irOther,green,uv)},
      output:{status:'completed',channel_uid:'uv',wavelength_nm:uv.wavelength_nm,energy_j:.0000245,
        location:{path_uid:'primary',plane_uid:'sensor-plane',wavelength_nm:uv.wavelength_nm}},
      connections:{layout:{revision_id:101,port:'v1/layout'},waveform:{run_id:4,port:'waveform'}}},
  ];
  return {graph,run,studies};
}

test('guides use archived identities and exact wavelength from consecutive bound conversion stages',()=>{
  const {graph,run,studies}=fixture();
  assert.deepEqual(chainWavelengthRecordIds(graph,run),[1,2,3,4,5]);
  const {markers,guides}=chainOpticalWavelengths(graph,run,studies);
  assert.deepEqual(guides.map(({channelUid,wavelengthNm})=>[channelUid,wavelengthNm]),[['ir',1064],['green',532]]);
  const green=guides[1];
  assert.deepEqual(green.from,{nodeUid:'layout',pathUid:'primary',elementUid:'xtal-1',face:'exit'});
  assert.deepEqual(green.to,{nodeUid:'layout',pathUid:'primary',elementUid:'xtal-2',face:'entrance'});
  assert.equal(green.evidence,'archived-waveform');
  assert.ok(!Object.hasOwn(green,'radiusMm'));
  assert.deepEqual(markers.filter(marker=>marker.role==='output').map(marker=>marker.wavelengthNm),[532,1064/3]);
  assert.deepEqual(markers.find(marker=>marker.role==='receiver')?.at,{nodeUid:'sensor',pathUid:'primary',planeUid:'sensor-plane'});
});

test('waveform evidence, phase channel identity, revision, convergence and forward order are required',()=>{
  const cases = [
    (_,studies) => { studies[3].connections.waveform.run_id=999; },
    (graph) => { graph.nodes[0].project.system.elements.reverse(); },
    (_,studies) => { studies[1].connections.length_mm.revision_id=999; },
    (_,studies) => { studies[3].output.converged=false; },
  ];
  for(const alter of cases) {
    const {graph,run,studies}=fixture();
    alter(graph,studies);
    assert.deepEqual(chainOpticalWavelengths(graph,run,studies).guides,[]);
  }
  const {graph,run,studies}=fixture();
  studies[3].output.stages[0].ports[1]='green_e';
  studies[3].inputs.waveform.channels[2]=pulse('green_e',532);
  assert.deepEqual(chainOpticalWavelengths(graph,run,studies).guides.map(guide=>guide.channelUid),['ir']);
});

test('zero-power seed channels and unavailable receiver positions do not become wave evidence',()=>{
  const {graph,run,studies}=fixture();
  studies[2].output.waveform.channels[2].power_w=[0,0,0];
  studies[4].output.location.plane_uid='missing';
  const {markers,guides}=chainOpticalWavelengths(graph,run,studies);
  assert.ok(!guides.some(guide=>guide.wavelengthNm===532));
  assert.ok(!markers.some(marker=>marker.role==='output' && marker.wavelengthNm===532));
  assert.ok(!markers.some(marker=>marker.role==='receiver'));
  assert.deepEqual(chainOpticalWavelengths(graph,run,[]),{markers:[],guides:[]});
});
