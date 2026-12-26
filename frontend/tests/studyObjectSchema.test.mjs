import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';
import {newInputRecord,objectInputSchema,objectInputValue,studyDefaultValue,usesMediumPreset} from '../src/components/studyObjectSchema.js';

test('editing a medium in a nested design never promotes the whole template to manual overrides',()=>{
  const template={medium_preset:null,lifetime_us:230,pump_nm:885,cavity_length_mm:150};
  const design={type:'object',default:template,properties:{
    medium_preset:{anyOf:[{type:'string'},{type:'null'}]},lifetime_us:{type:'number',default:230},
    pump_nm:{type:'number',default:808},cavity_length_mm:{type:'number',default:80},
  }};
  const config=objectInputSchema(design,{});
  const row=objectInputValue(config,JSON.stringify(studyDefaultValue(design))).value;
  const edited={...row,medium_preset:'Yb:YAG'};
  assert.deepEqual(edited,{medium_preset:'Yb:YAG'});
  assert.equal(config.properties.cavity_length_mm.default,150);
  assert.equal(config.properties.pump_nm.default,885);
  assert.equal(usesMediumPreset('pump_nm',edited.medium_preset),true);
  assert.equal(usesMediumPreset('lifetime_us',edited.medium_preset),true);
  assert.equal(usesMediumPreset('cavity_length_mm',edited.medium_preset),false);
  assert.equal(usesMediumPreset('lifetime_us',''),false);
  assert.equal(studyDefaultValue(design.properties.pump_nm),808);
  assert.deepEqual(studyDefaultValue({default:{custom:5}}),{custom:5});
  assert.equal(design.default.lifetime_us,230);
});

const attrs={type:'object',additionalProperties:false,properties:{
  sample:{type:'string'}, weight:{anyOf:[{type:'number'},{type:'null'}],default:null},
  quality:{type:'string',enum:['A','B']}, flag:{type:'boolean',default:false}, tag:{type:'string',const:'lab'}},
  required:['sample','tag']};
const schema={$defs:{Sample:attrs}};
const optional={anyOf:[{$ref:'#/$defs/Sample'},{type:'null'}]};

test('one uniform object schema describes optional records and ordered arrays with native scalar types',()=>{
  const entry=objectInputSchema(optional,schema);
  assert.ok(entry.nullable && entry.properties.weight.nullable && entry.properties.sample.required);
  const array=objectInputSchema({type:'array',items:{$ref:'#/$defs/Sample'},minItems:1,maxItems:4},schema);
  assert.equal(array.list,true); assert.equal(array.min,1); assert.equal(array.max,4);
  assert.deepEqual(newInputRecord(entry.properties),{tag:'lab'});
  assert.deepEqual(objectInputValue(array,'[{"sample":"a","weight":0,"quality":"B","flag":false}]').value,
    [{sample:'a',weight:0,quality:'B',flag:false}]);
  assert.deepEqual(objectInputValue(entry,'{"sample":"","weight":null}').value,{sample:'',weight:null});
  assert.equal(objectInputValue(entry,'null').value,null);
});

test('unsupported schemas and historical or invalid input stay in the original JSON editor',()=>{
  for(const field of [{type:'object',additionalProperties:{type:'number'}},
    {type:'object',properties:{variable:{oneOf:[{type:'string'},{type:'number'}]}}},
    {type:'array',items:{$ref:'#/$defs/Absent'}}, {...attrs,'x-beamweft-input':'original-file'}]) {
    assert.equal(objectInputSchema(field,schema),null);
  }
  const descriptor=objectInputSchema(optional,schema);
  for (const raw of ['{','[]','{"previous_solver_field":12}','{"weight":"0.3"}','{"quality":"C"}','{"tag":"foreign"}']) {
    assert.ok(objectInputValue(descriptor,raw).error);
  }
  assert.equal(objectInputValue(descriptor,'').value,undefined);
});

test('nested declared records and tagged nonlinear stages round-trip without losing coefficients or ports',()=>{
  const root=JSON.parse(readFileSync(new URL('./nonlinearCascade.schema.json',import.meta.url),'utf8'));
  const config=objectInputSchema(root.properties.stages,root);
  assert.ok(config?.list);
  const union=config.properties.model.union;
  assert.equal(union.discriminator,'process');
  assert.deepEqual(union.variants.map(v=>v.value),['shg','sfg','dfg','raman']);
  assert.equal(config.properties.ports.arrayFields[0].type,'string');
  const shg=union.variants[0].config;
  assert.equal(shg.properties.valid_temperature_c.tuple,true);
  assert.equal(shg.properties.valid_temperature_c.arrayFields.length,2);
  assert.equal(shg.properties.walkoff_xy_mrad.arrayFields[0].tuple,true);
  assert.equal(shg.properties.d_eff_pm_per_v.title,'带符号有效非线性系数 d_eff / (pm/V)');
  const stages=[{model:{process:'shg',material:'KTP',d_eff_pm_per_v:2.1,valid_temperature_c:[20,30],parameter_basis:'conditional'},ports:['fundamental','green']},
    {model:{process:'sfg',first_nm:1064,second_nm:532},ports:['fundamental','green','uv']},
    {model:{process:'dfg',pump_nm:532,signal_nm:810,walkoff_xy_mrad:[[1,0],[0,-1],[0,0]],valid_temperature_c:null,
      temperature_evidence:{evaluated_c:45,calibration_range_c:null,guard_range_c:[-50,300],warnings:[]}},ports:['green','signal','idler']},
    {model:{process:'raman',gain_m_per_w:1e-11,raman_shift_cm1:900},ports:['fundamental','stokes']}];
  assert.deepEqual(objectInputValue(config,JSON.stringify(stages)).value,stages);
  for(const model of [{process:'plugin_custom',unrecognized:1},{process:'shg',legacy_coefficient:2}])
    assert.ok(objectInputValue(config,JSON.stringify([{model,ports:['a','b']}])).error);
  const nested=objectInputSchema({type:'object',properties:{map:{type:'object',properties:{key:{type:'string'}}}}},{});
  assert.deepEqual(objectInputValue(nested,'{"map":{"key":"retained"}}').value,{map:{key:'retained'}});
});

test('ambiguous unions, recursive schemas and long numerical waveforms keep JSON fallback',()=>{
  const ambiguous={type:'object',properties:{model:{discriminator:{propertyName:'kind'},oneOf:[{type:'object',properties:{value:{type:'number'}}}]}}};
  assert.equal(objectInputSchema(ambiguous,{}),null);
  const recursive={$defs:{Node:{type:'object',properties:{child:{$ref:'#/$defs/Node'}}}}};
  assert.equal(objectInputSchema({$ref:'#/$defs/Node'},recursive),null);
  const config=objectInputSchema({type:'object',properties:{samples:{type:'array',items:{type:'number'}}}},{});
  assert.ok(objectInputValue(config,JSON.stringify({samples:Array(65).fill(1)})).error);
});

test('an ordered list of calibrated originals can use the picker while preserving frozen references',()=>{
  const root={$defs:{File:{type:'object','x-beamweft-input':'original-file'},Layer:{type:'object',properties:{
    image:{$ref:'#/$defs/File'},gain:{type:'number'},reference:{anyOf:[{$ref:'#/$defs/File'},{type:'null'}]},
  },required:['image']}}};
  const descriptor=objectInputSchema({type:'array',items:{$ref:'#/$defs/Layer'}},root);
  assert.equal(descriptor.properties.image['x-beamweft-input'],'original-file');
  assert(descriptor.properties.image.required);
  const sample=[{image:{attachment_id:3,sha256:'a'.repeat(64)},gain:0,reference:null},{image:{attachment_id:4},gain:-1}];
  assert.deepEqual(objectInputValue(descriptor,JSON.stringify(sample)).value,sample);
  for(const image of [{attachment_id:0},{attachment_id:1,from_plugin:'retain me'},'original.npy'])
    assert.match(objectInputValue(descriptor,JSON.stringify([{image}])).error,/JSON/);
});
