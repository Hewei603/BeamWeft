import assert from 'node:assert/strict';
import test from 'node:test';
import {chainFieldKind,chainStudyChoices} from '../src/components/chainStudyChoices.js';

test('a linked layout supplies its own element and plane names before the first execution',()=>{
  const layout={uid:'blue',kind:'layout',label:'Cavity',project:{
    system:{elements:[{uid:'end',name:'Output mirror',kind:'mirror'}]},
    observation_planes:[{uid:'spot',name:'Camera'}],incident_paths:[{uid:'pump',name:'Pump'}],
  }};
  const other={...layout,uid:'green',project:{system:{elements:[{uid:'not-selected',name:'Other mirror'}]}}};
  const detector={uid:'measure',kind:'study',inputs:{}};
  const graph={nodes:[layout,other,detector],edges:[{from_node:'blue',from_port:'v1/layout',to_node:'measure',to_input:'layout'}]};
  const {choices}=chainStudyChoices(graph,detector,{},{});
  assert.deepEqual(choices['element-uid'],[{value:'end',label:'Cavity · Output mirror'}]);
  assert.equal(choices['plane-uid'][0].value,'spot');
  assert.equal(choices['path-uid'][1].value,'pump');
  assert.equal(chainFieldKind('output_uid',{}),'element-uid');
});

test('unexecuted stages expose generated waveform channels to their downstream calculation',()=>{
  const source={uid:'source',kind:'study',inputs:{channel_uid:'signal',wavelength_nm:1010}};
  const conversion={uid:'converter',kind:'study',inputs:{ports:['signal','harmonic']}};
  const section={uid:'crystal',kind:'layout',label:'Crystal',project:{system:{elements:[]}},
    stage_output:{node:'converter',port:'waveform',channel_uid:'harmonic',wavelength_nm:505}};
  const detector={uid:'detector',kind:'study',inputs:{}};
  const graph={nodes:[source,conversion,section,detector],edges:[
    {from_node:'source',from_port:'waveform',to_node:'converter',to_input:'waveform'},
    {from_node:'converter',from_port:'waveform',to_node:'detector',to_input:'waveform'}]};
  const ports={input_ports:{waveform:{quantity:'laser.power-waveform'}}};
  const {choices}=chainStudyChoices(graph,detector,{converter:ports,detector:ports},{});
  assert.deepEqual(choices['channel-uid'],[{value:'signal',label:'signal · 1010 nm'},{value:'harmonic',label:'harmonic · 505 nm'}]);
});
