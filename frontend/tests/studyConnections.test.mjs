import assert from 'node:assert/strict';
import test from 'node:test';
import {compatiblePorts,exclusiveFields,sourceKey} from '../src/components/studyConnections.js';

test('linked waveform options translate archived row metadata and preserve source identity',()=>{
  const waveform={quantity:'laser.power-waveform',unit:'W',scale:1,shape:'state'};
  const records=[
    {id:68,title:'关联晶体参数的脉冲单程转换',available_outputs:{waveform:{...waveform,label:'多频功率波形'}}},
    {id:63,title:'已保存谐振腔的光热闭环扫描',available_outputs:{'rows.1.power_waveform':{...waveform,label:'输出时域波形 · 第 2 行 · 泵浦 W 20.0'}}},
  ];
  const saved=JSON.stringify(records);
  const en=(_zh,translated)=>translated;
  const zh=compatiblePorts(waveform,records);
  const english=compatiblePorts(waveform,records,en);
  assert.match(english[0].label,/^#68 .* · Multi-frequency power waveform$/);
  assert.match(english[1].label,/^#63 .* · Output power waveform · Row 2 · Pump \/ W 20\.0$/);
  assert.ok(english.every(entry=>!/\p{Script=Han}/u.test(entry.label)));
  assert.deepEqual(english.map(sourceKey),zh.map(sourceKey));
  assert.equal(JSON.stringify(records),saved);
});

const properties={measured:{},simulated:{}};
const plain=key=>({required:[key]});
const nonNull=key=>({required:[key],properties:{[key]:{not:{type:'null'}}}});

test('alternative inputs are derived from a method contract, including nullable fields',()=>{
  for(const option of [plain,nonNull]){
    const oneOf=['measured','simulated'].map(option);
    assert.deepEqual(exclusiveFields({properties,oneOf}),['measured','simulated']);
  }
});

test('compound or constrained alternatives retain all editable fields',()=>{
  for(const second of [plain('unknown'),plain('measured'),{required:['measured','simulated']},
    {...plain('simulated'),properties:{simulated:{minimum:1}}},{...plain('simulated'),additionalProperties:false}]) {
    assert.deepEqual(exclusiveFields({properties,oneOf:[plain('measured'),second]}),[]);
  }
});
