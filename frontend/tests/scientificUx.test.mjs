import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessedCurveTraces,
  extractStudyWarnings,
  hasDistinctAssessmentReason,
  resultValueAssessment,
} from '../src/components/studyResultValidity.js';
import {buildCapabilitySearchRequest} from '../src/components/capabilitySearchRequest.js';
import {studyTableCSV} from '../src/components/studyPresentation.js';
import {compatiblePorts,describedStudyOutputs} from '../src/components/studyConnections.js';
import {inputBindingSummary} from '../src/components/studyBindings.js';
import {cascadeLedgerRows} from '../src/components/cascadePresentation.js';

test('a revision selected for browsing never becomes a physical input binding',()=>{
  const definition={inputs:{properties:{layout:{title:'工程光路'},pump_w:{title:'泵浦 / W'}}},input_ports:{layout:{quantity:'optics.ordered-layout.v1'}}};
  assert.deepEqual(inputBindingSummary(definition,{},45),{entries:[],independent:true,catalogOnly:true});
  const partial=inputBindingSummary(definition,{pump_w:{run_id:12,port:'power'}},45);
  assert.equal(partial.independent,false);assert.equal(partial.catalogOnly,true);assert.equal(partial.entries[0].layout,false);
  const bound=inputBindingSummary(definition,{layout:{revision_id:45,port:'v1/layout'}},45);
  assert.equal(bound.catalogOnly,false);assert.equal(bound.entries[0].layout,true);
});

test('unconverged thermal trial values are excluded from curves and accepted CSV cells, but remain auditable',()=>{
  const rows=[{pump_w:30,output_w:9.212321115861801,status:'thermal_not_converged',converged:false,residual:1}];
  const trace=assessedCurveTraces([['power','rows.*.pump_w','rows.*.output_w','lines+markers']],{rows})[0];
  assert.deepEqual(trace.x,[30]);assert.deepEqual(trace.y,[null]);assert.equal(trace.assessments[0].original,rows[0].output_w);
  const csv=studyTableCSV(rows,{pump_w:'泵浦 / W',output_w:'功率 / W',residual:'残差'});
  assert.match(csv,/未收敛/);assert.match(csv,/原始试算值（不可作已确认结果）/);
  assert.match(csv,/"30","","未收敛"/);
  assert.match(csv,/9.212321115861801/);assert.equal(rows[0].output_w,9.212321115861801);
});

test('a failed transverse mode does not invalidate converged power, and differs from an inapplicable CW pulse',()=>{
  const row={status:'ok',converged:true,publishable:true,operating_state:'lasing',output_w:13.685258922696312,output_m2:null,transverse_mode:{status:'basis_not_converged'}};
  assert.equal(resultValueAssessment(row.output_w,'output_w',row).state,'available');
  assert.equal(resultValueAssessment(null,'output_m2',row).state,'unconverged');
  assert.equal(resultValueAssessment(null,'pulse_fwhm_ns',row).state,'not_applicable');
  assert.equal(resultValueAssessment(null,'unknown_measurement',row).state,'missing');
  const csv=studyTableCSV([row],{output_w:'功率',output_m2:'M²',pulse_fwhm_ns:'脉宽'});
  assert.match(csv,/13.685258922696312/);assert.match(csv,/未收敛/);assert.match(csv,/不适用/);
});

test('rejected operating states preserve diagnostics, not ordinary result points',()=>{
  for(const status of ['outside_model','mode_clipped','rate_not_converged','thermal_not_converged']) {
    const row={status,output_w:3,iterations:2};
    assert.notEqual(resultValueAssessment(3,'output_w',row).state,'available');
    assert.equal(resultValueAssessment(2,'iterations',row).value,2);
  }
});

const port=wavelength=>({quantity:'optics.power',shape:'scalar',unit:'W',scale:1,label:'指定频率光功率',condition_values:{wavelength},conditions:{wavelength:{label:'真空波长 / nm'}}});
test('power sources expose physical role, wavelength and frozen value and collapse only verified aliases',()=>{
  const record={id:42,name:'single_pass_raman',title:'拉曼',available_outputs:{converted_power_w:port(563.4),pump_output_w:port(532),stokes_output_w:port(563.4)},output_readings:{converted_power_w:19.8942,stokes_output_w:19.8942,pump_output_w:9980}};
  const choices=compatiblePorts(port(532),[record]);
  assert.equal(choices.length,2);assert.match(choices[0].label,/残余泵浦.*532.*9980 W/);assert.match(choices[1].label,/Stokes.*含种子.*563.4.*19.8942 W/);
  assert.equal(describedStudyOutputs({...record,output_readings:{...record.output_readings,converted_power_w:20}}).length,3);
  assert.equal(describedStudyOutputs({...record,name:'another_method'}).length,3);
});

test('crystal heat selection carries material identity',()=>{
  const record={id:40,title:'级联',available_outputs:{'stages.2.mean_deposited_heat_w':{quantity:'thermal.deposited-power',shape:'scalar',unit:'W',scale:1,label:'晶体级 3'}},output_readings:{'stages.2.mean_deposited_heat_w':.13945},output_context:{'stages.2.mean_deposited_heat_w':'Ba(NO3)2'}};
  assert.match(describedStudyOutputs(record)[0].label,/Ba\(NO3\)2.*0.13945 W/);
});

test('seeded cascade ledger separates target gross output, net generation and residual inputs without integrating again',()=>{
  const output={channels:[{uid:'stokes',energy_j:.0003361745323704412}],stages:[{stage:1,process:'raman',material:'Ba(NO3)2',ports:['green','stokes'],input_energy_j:.00047059432739801925,output_energy_j:.0004566492592378741,absorbed_energy_j:0,net_generated_energy_j:.00023617453237044118,total_heat_j:.000013945068160141984,mean_deposited_heat_w:.13945068160141982}]};
  const [row]=cascadeLedgerRows(output);
  assert.ok(Math.abs(row.target_input_energy_uj-100)<1e-10);
  assert.ok(Math.abs(row.target_output_energy_uj-336.1745323704412)<1e-10);
  assert.ok(Math.abs(row.residual_energy_uj-120.4747268674329)<1e-10);
  assert.ok(Math.abs(row.net_generated_energy_uj-236.1745323704412)<1e-10);
  assert.equal(cascadeLedgerRows({...output,stages:[{...output.stages[0],absorbed_energy_j:.00001}]})[0].target_input_energy_uj,null);
});

test('extractStudyWarnings and hasDistinctAssessmentReason keep warnings prominent and suppress duplicate missing text', () => {
  const warning = '物理参数警告：晶体内泵浦 1/e² 半径 (300 mm) 大于晶体棒外半径 (1.5 mm)，请核对单位。';
  assert.deepEqual(
    extractStudyWarnings({ warnings: [warning, ''], model_warnings: [warning, '近轴边界提示'] }),
    [warning, '近轴边界提示']
  );

  const missing = resultValueAssessment(null, 'unknown_measurement', {});
  assert.equal(missing.state, 'missing');
  assert.equal(missing.label, '未提供');
  assert.equal(hasDistinctAssessmentReason(missing), false);

  const cwPulse = resultValueAssessment(null, 'pulse_fwhm_ns', { operating_state: 'lasing' });
  assert.equal(cwPulse.state, 'not_applicable');
  assert.equal(hasDistinctAssessmentReason(cwPulse), true);
});

test('buildCapabilitySearchRequest searches both whole-file readers and table-column studies when attachmentId is provided', () => {
  const csvSearch = buildCapabilitySearchRequest({
    query: '',
    onSelect: true,
    originals: false,
    attachmentId: 42,
  });
  assert.deepEqual(csvSearch, {
    query: '',
    limit: 200,
    kind: 'study',
    original_files: false,
    attachment_id: 42,
  });

  // Even if legacy originals=true was passed alongside attachmentId, wholeFileOnly defaults to false
  const legacyCaller = buildCapabilitySearchRequest({
    query: '',
    onSelect: true,
    originals: true,
    attachmentId: 42,
  });
  assert.equal(legacyCaller.original_files, false);
  assert.equal(legacyCaller.attachment_id, 42);
});
