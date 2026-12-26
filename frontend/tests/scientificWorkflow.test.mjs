import test from 'node:test';
import assert from 'node:assert/strict';
import {powerWaveform,waveformRows,waveformWindow,scientificFieldGroups,channelChoices} from '../src/components/studyScientificView.js';
import {orderedSelections} from '../src/components/layoutSelections.js';

test('pulse display windows preserve all original samples and constant seeds do not expand the local pulse',()=>{
  const waveform={time_ns:[-100000,-100,-10,0,10,100],channels:[{uid:'signal',wavelength_nm:532,power_w:[0,0,1,100,1,0]},{uid:'seed',wavelength_nm:563,power_w:[1,1,1,1,1,1]}]};
  const before=JSON.parse(JSON.stringify(waveform)),window=waveformWindow(waveform);
  assert.equal(window.local,true);assert.ok(window.range[0]>-100000);assert.ok(window.range[1]<100);
  assert.deepEqual(waveform,before);
  const exported=waveformRows(waveform);
  assert.equal(exported.rows.length,6);assert.equal(exported.rows[0].time_ns,-100000);assert.equal(exported.rows[0].p1,1);
  assert.match(exported.columns.p1,/563.*W/);
  assert.equal(powerWaveform({power_waveform:waveform}),waveform);
  assert.equal(waveformWindow({time_ns:[0,100],channels:[{power_w:[1,1]}]}).local,false);
});

test('CW marks only unused switching fields inactive and keeps numerical defaults intact',()=>{
  const fields={operation:{default:'active_q'},pump_nm:{default:808},q_open_loss:{default:.01},repetition_rate_hz:{default:1e4},max_iterations:{default:20}};
  const before=JSON.parse(JSON.stringify(fields)),cw=scientificFieldGroups(fields,{operation:'cw'},'scan_saved_thermal_cavity');
  assert.deepEqual(cw.inactive.map(([key])=>key),['q_open_loss','repetition_rate_hz']);
  assert.deepEqual(cw.numerical.map(([key])=>key),['max_iterations']);
  assert.equal(scientificFieldGroups(fields,{operation:'"active_q"'},'coupled_laser_scan').inactive.length,0);
  assert.equal(scientificFieldGroups(fields,{operation:'cw'},'plugin_custom').inactive.length,0);
  assert.deepEqual(fields,before);
});

test('channel choices preserve same-wavelength polarization identities and expose only earlier targets',()=>{
  const waveform={channels:[{uid:'o',wavelength_nm:1064},{uid:'e',wavelength_nm:1064}]};
  const stages=[{ports:['o','e','green'],model:{process:'sfg',first_nm:1064,second_nm:1064}},{ports:['green','s'],model:{process:'raman',pump_nm:532,raman_shift_cm1:1048}}];
  const choices=channelChoices(waveform,stages,1);
  assert.deepEqual(choices.map(c=>c.value),['o','e','green']);assert.match(choices[2].label,/532/);
  assert.equal(channelChoices(waveform,stages,0).length,2);
  const dfg={model:{process:'dfg',pump_nm:600,signal_nm:900},ports:['pump','signal']};
  assert.deepEqual(channelChoices(null,[dfg]),[]);
  assert.match(channelChoices(null,[{...dfg,ports:[...dfg.ports,'idler']}])[0].label,/1800 nm/);
});

test('saved gain binding uses named finite-index medium objects, never air spaces or mirrors',()=>{
  const choices=orderedSelections({elements:[{uid:'air',name:'gap',kind:'space',n:1,length_mm:10},{uid:'rod',name:'Nd:YAG rod',kind:'space',n:1.82,length_mm:8,entrance_mm:2},{uid:'m',kind:'mirror',n:1.82,length_mm:0}]} )['gain-uid'].choices;
  assert.deepEqual(choices.map(c=>c.value),['rod']);assert.match(choices[0].label,/Nd:YAG rod.*2 mm.*8 mm.*1.82/);
});
