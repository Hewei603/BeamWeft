import test from 'node:test';
import assert from 'node:assert/strict';
import {conversionInput,conversionSpec,stageAreaHint} from '../src/components/chainConversion.js';

const graph={nodes:[
  {kind:'layout',stage_output:{node:'mix',channel_uid:'green',wavelength_nm:515}},
  {kind:'study',uid:'mix',method:'nonlinear_waveform_cascade',inputs:{
    stages:[{model:{process:'shg',fundamental_nm:1030},ports:['infrared','green']}]}}
]};
const input=conversionInput(graph);

test('conversion area uses its local radius or explicit area, preserving solver precision',()=>{
  assert.equal(stageAreaHint(''), '0.282743');
  assert.equal(stageAreaHint('.4'), '0.502655');
  assert.deepEqual(conversionSpec(input,{operation:'shg',input_radius_mm:'0.4',effective_area_mm2:''}),
    {operation:'shg',input_radius_mm:.4});
  assert.deepEqual(conversionSpec(input,{operation:'shg',input_radius_mm:'0.4',effective_area_mm2:'0.31'}),
    {operation:'shg',input_radius_mm:.4,crystal:{effective_area_mm2:.31}});
  for(const invalid of [-1,0,'NaN','1e290','1e-250'])
    assert.throws(()=>conversionSpec(input,{operation:'shg',input_radius_mm:invalid}));
});

test('quick add keeps normal inference while explicit doubling bypasses residual mixing',()=>{
  assert.deepEqual(input.residual,{channel:'infrared',wavelength:1030});
  assert.deepEqual(conversionSpec(input,{operation:'auto',length_mm:'',material:''}),{});
  assert.deepEqual(conversionSpec(input,{operation:'shg',channel_uid:'violet',length_mm:'0.7',material:'bbo',
    temperature_c:'0',second_nm:'1030',second_channel:'infrared',power_w:9,inject:true}),
    {operation:'shg',channel_uid:'violet',crystal:{material:'bbo',temperature_c:0,length_mm:0.7}});
  assert.throws(()=>conversionSpec(input,{operation:'shg',length_mm:0}));
});

test('residual and independent continuous mixing channels are distinct',()=>{
  const mix={operation:'sfg',second_nm:1030,second_channel:'infrared'};
  assert.deepEqual(conversionSpec(input,mix),mix);
  assert.throws(()=>conversionSpec(input,{...mix,second_channel:'green'}));
  assert.throws(()=>conversionSpec(input,{...mix,inject:true}));
  const idler={operation:'dfg',second_nm:1200,second_channel:'newSignal'};
  assert.deepEqual(conversionSpec(input,{...idler,inject:true,power_w:'0.021'}),{...idler,
    seeds:[{uid:'newSignal',wavelength_nm:1200,power_w:0.021}]});
  assert.throws(()=>conversionSpec(input,{...idler,second_nm:400}));
  assert.deepEqual(conversionSpec(input,{operation:'opo',second_nm:1200,inject:true,power_w:4}),
    {operation:'opo',second_nm:1200});
});

test('a residual can be selected as the first beam and the main output as the second',()=>{
  assert.deepEqual(input.channels,[{channel:'green',wavelength:515},{channel:'infrared',wavelength:1030}]);
  const manual={operation:'sfg',first_channel:'infrared',second_channel:'green',channel_uid:'sum'};
  assert.deepEqual(conversionSpec(input,manual),{...manual,wavelength_nm:1030,second_nm:515});
  assert.deepEqual(conversionSpec(input,{...manual,operation:'auto',channel_uid:''}),{});
  assert.deepEqual(conversionSpec(input,{...manual,operation:'shg',channel_uid:''}),{operation:'shg'});
  assert.throws(()=>conversionSpec(input,{...manual,first_channel:'stale'}),/第一通道/);
  assert.throws(()=>conversionSpec(input,{...manual,second_nm:500}),/第二波长/);
  assert.throws(()=>conversionSpec(input,{...manual,second_channel:'infrared'}),/同一通道/);
  assert.throws(()=>conversionSpec(input,{...manual,inject:true,power_w:1}),/种子名称/);
});

test('two equal-wavelength projection outputs remain distinct while the original beam is gone',()=>{
  const projected=conversionInput({nodes:[
    {kind:'layout',stage_output:{node:'laser',channel_uid:'initial',wavelength_nm:780}},
    {kind:'study',uid:'drive',method:'prepare_crystal_drive',inputs:{projection:{source:'initial',x_channel:'h',y_channel:'v'}}},
    {kind:'layout',stage_output:{node:'stage',port:'waveform',channel_uid:'double',wavelength_nm:390}},
    {kind:'study',uid:'stage',method:'nonlinear_waveform_cascade',inputs:{
      stages:[{ports:['h','v','double'],model:{process:'sfg',first_nm:780,second_nm:780}}]}},
  ]});
  assert.deepEqual(projected.channels,[{channel:'double',wavelength:390},{channel:'h',wavelength:780},{channel:'v',wavelength:780}]);
  assert.deepEqual(conversionSpec(projected,{operation:'sfg',first_channel:'v',second_channel:'h'}),
    {operation:'sfg',first_channel:'v',wavelength_nm:780,second_channel:'h',second_nm:780});
  assert.throws(()=>conversionSpec(projected,{operation:'sfg',first_channel:'initial',second_channel:'h'}),/第一通道/);
  assert.throws(()=>conversionSpec(projected,{operation:'dfg',first_channel:'h',second_channel:'h'}),/同一通道/);
  assert.deepEqual(conversionSpec(projected,{operation:'auto'}),{});
});

test('DFG and OPA validate the signal against the selected beam, including OPO residuals',()=>{
  const opo=conversionInput({nodes:[
    {kind:'layout',stage_output:{node:'osc',port:'power_waveform',channel_uid:'idler',wavelength_nm:2400}},
    {kind:'study',uid:'osc',method:'nanosecond_opo_model',inputs:{pump_nm:800,signal_nm:1200}},
  ]});
  for(const operation of ['dfg','opa']){
    const key={operation,first_channel:'pump',second_channel:'signal'};
    assert.deepEqual(conversionSpec(opo,key),{...key,wavelength_nm:800,second_nm:1200});
    assert.throws(()=>conversionSpec(opo,{...key,first_channel:'signal',second_channel:'pump'}),/信号波长/);
    assert.throws(()=>conversionSpec(opo,{...key,first_channel:'pump',second_channel:'pump'}),/同一通道/);
  }
});

test('only the final published waveform contributes channels, including valid cascaded stage ports',()=>{
  const cascade={nodes:[
    {kind:'layout',stage_output:{node:'crystal',port:'waveform',channel_uid:'difference',wavelength_nm:1500}},
    {kind:'study',uid:'crystal',method:'nonlinear_waveform_cascade',inputs:{stages:[
      {ports:['p','s'],model:{process:'raman',pump_nm:500,raman_shift_cm1:1000}},
      {ports:['bad','bad'],model:{process:'shg',fundamental_nm:890}},
      {ports:['other','missing'],model:{process:'shg'}},
      {ports:['x','y','difference'],model:{process:'dfg',pump_nm:600,signal_nm:1000}},
    ]}},
  ]};
  assert.deepEqual(conversionInput(cascade).channels,[
    {channel:'difference',wavelength:1500},{channel:'p',wavelength:500},{channel:'s',wavelength:1e7/19000},
    {channel:'x',wavelength:600},{channel:'y',wavelength:1000},
  ]);
  const stale=globalThis.structuredClone(cascade);
  stale.nodes[0].stage_output.wavelength_nm=1560;
  assert.deepEqual(conversionInput(stale).channels,[{channel:'difference',wavelength:1560}]);
  cascade.nodes.push({kind:'layout',stage_output:{node:'detector',port:'waveform',channel_uid:'x',wavelength_nm:600}},
    {kind:'study',uid:'detector',method:'waveform_receiver_readout',inputs:{publish_waveform:true}});
  assert.deepEqual(conversionInput(cascade).channels,[{channel:'x',wavelength:600}]);
});

test('unbound conversion stages accept a new wavelength without inventing a source',()=>{
  const empty=conversionInput({nodes:[]});
  assert.deepEqual(conversionSpec(empty,{operation:'4hg',wavelength_nm:'1560'}),{operation:'4hg',wavelength_nm:1560});
  assert.deepEqual(conversionSpec(input,{operation:'thg',wavelength_nm:'1560'}),{operation:'thg'});
});

test('Raman coefficients require user basis and separate seed injection is optional',()=>{
  const r={operation:'raman',material:'sample',gain_m_per_w:'1.2e-11',raman_shift_cm1:'900',
    dephasing_time_ps:'3',n_pump:'1.6',n_stokes:'1.59',basis:'sample calibration'};
  const s=conversionSpec(input,r);
  assert.equal(s.crystal.material,'sample');
  assert.equal(s.seeds,undefined);
  assert.equal(s.crystal.gain_m_per_w,1.2e-11);
  assert.throws(()=>conversionSpec(input,{...r,basis:''}));
  assert.throws(()=>conversionSpec(input,{...r,raman_shift_cm1:'30000'}));
  assert.deepEqual(conversionSpec(input,{...r,power_w:0.001}).seeds,
    [{uid:'stokes',power_w:0.001,wavelength_nm:1e7/(1e7/515-900)}]);
});
