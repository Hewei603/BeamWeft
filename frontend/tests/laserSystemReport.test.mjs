import test from 'node:test';
import assert from 'node:assert/strict';
import {laserSystemReportHTML,supportsLaserSystemReport} from '../src/components/laserSystemReport.js';

function receipt() {return {id:17,definition:{name:'a_plugin_report',title:'冻结整机',provider:'test',version:'1',scope:'轴对称',
  report:{kind:'laser_system',layout:'inputs.layout',conditions:'inputs.conditions',rows:'output.rows'}},
  connections:{layout:{revision_id:11,port:'v1/layout',registration:'同一晶体'}},
  inputs:{layout:{system:{mode:'standing_wave',wavelength_nm:1064,elements:[
    {name:'HR',uid:'rear',kind:'mirror',radius_mm:null,length_mm:0},
    {name:'空气',uid:'air',kind:'space',length_mm:2,n:1},
    {name:'晶体',uid:'rod',kind:'space',length_mm:8,n:1.82},
    {name:'OC',uid:'oc',kind:'mirror',radius_mm:350,length_mm:0},
  ]}},conditions:{operation:'active_q',output_transmission:.3,pump_powers_w:[10,15],basis:'明确假设'}},
  input_summary:[{field:'conditions.output_transmission',label:'输出镜功率透过率'}],
  output:{status:'partial',rows:[{pump_w:10,status:'ok',converged:true,iteration_log:[{iteration:1,relative_residual:.00001,stage:'final_physics_correction'}]},
    {pump_w:15,status:'unstable',message:'失稳'}],thermal_map:{pump_w:10,axis_mm:[-1,0,1],temperature_k:[[null,294,null],[294,300,294],[null,294,null]]},assumptions:['热模型假设']}};}

test('frozen system report includes all points, revision and conditions without replacing a failed representative point',()=>{
  const r=receipt(),before=JSON.stringify(r),html=laserSystemReportHTML(r,{caseId:5});
  assert.equal(supportsLaserSystemReport(r),true);
  for(const s of ['工程修订 #11','输出镜功率透过率','0.3','1.82','350','−1 &lt; 往返半迹 &lt; 1','unstable','final_physics_correction','0.00001'])assert.ok(html.includes(s),s);
  assert.ok(html.includes('最后一个输入工况：15 W'));
  assert.ok(html.includes('所存温度图对应 10 W'));
  assert.ok(html.includes('代表工况未通过检查，试算波形不作为已确认结果绘图'));
  assert.ok(html.includes('实际温度网格'));
  assert.equal(JSON.stringify(r),before);
});

test('an English report translates the engineering shell while retaining authored and archived evidence',()=>{
  const r=receipt(), before=JSON.parse(JSON.stringify(r));
  r.output.rows[0].status='thermal_not_converged';
  r.output.rows[0].converged=false;
  r.output.rows[0].output_w=9.212321;
  const html=laserSystemReportHTML(r,{caseId:5,lang:'en'});
  for(const label of ['<html lang="en">','Main cavity and reference revision','Layout from revision #11','Unverified trial value 9.212321','明确假设','同一晶体','final_physics_correction']) {
    assert.ok(html.includes(label),label);
  }
  assert.equal(r.definition.title,before.definition.title);
  assert.deepEqual(r.inputs,before.inputs);
  assert.deepEqual(r.connections,before.connections);
});

test('report renders actual pulse and mode arrays and handles empty/CW records explicitly',()=>{
  const r=receipt();r.output.rows=[{pump_w:30,operating_state:'single_pulse',pulse_fwhm_ns:2,waveform:{time_ns:[-1000,-4,-2,0,2,4,100],power_w:[0,0,5,10,5,0,0]},
    transverse_mode:{profile:{radius_mm:[0,.1,.2],intensity_per_mm2:[10,5,0]}}}];
  let html=laserSystemReportHTML(r);assert.equal((html.match(/class="curve"/g)||[]).length,2);
  assert.ok(html.includes('峰值附近原始采样'));
  r.inputs.conditions.operation='cw';html=laserSystemReportHTML(r);
  assert.ok(html.includes('连续运转，不存在调 Q 脉冲波形'));
  r.output={};delete r.inputs.layout;delete r.inputs.conditions;
  html=laserSystemReportHTML(r);assert.ok(html.includes('没有可选工况'));assert.ok(html.includes('温度分布：记录未提供可用数据'));
  assert.throws(()=>laserSystemReportHTML({}),/未声明/);
});

test('unresolved and multiple pulses retain the complete cycle and local/full-rod energy scopes',()=>{
  const r=receipt();r.output.rows=[{pump_w:30,operating_state:'multiple_pulses',waveform:{time_ns:[0,1,2,3,4],power_w:[0,10,0,9,0]},
    rate_warnings:['本周期出现多个脉冲'],energy_balance:{unmodeled_absorbed_power_w:2},crystal_energy_balance:{deposited_heat_w:3}}];
  let html=laserSystemReportHTML(r);assert.ok(html.includes('完整周期功率 · 单脉冲未确认'));
  assert.equal(html.includes('峰值附近原始采样'),false);assert.ok(html.includes('本周期出现多个脉冲'));
  assert.ok(html.includes('匹配模体积账本'));assert.ok(html.includes('&quot;unmodeled_absorbed_power_w&quot;: 2'));
  r.output.rows[0].operating_state='no_resolved_pulse';html=laserSystemReportHTML(r);
  assert.ok(html.includes('记录未确认单脉冲'));assert.equal(html.includes('峰值附近原始采样'),false);
});

test('all user values are HTML escaped; exported report executes no scripts or external requests',()=>{
  const r=receipt();const injection='<script>alert(1)</script><img src=x onerror="alert(1)">';
  r.definition.title=injection;r.inputs.layout.system.elements[0].name=injection;r.inputs.conditions.basis=injection;
  r.output.rows[0].message=injection;r.output.assumptions=[injection];
  const html=laserSystemReportHTML(r,{caseId:injection});
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(/<script|<img|<iframe|onclick=|<link /i.test(html),false);
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('style-src \'unsafe-inline\''));
});

test('exported reports use the same result validity as the result table and retain trial evidence',()=>{
  const r=receipt();r.output.rows=[{pump_w:30,status:'thermal_not_converged',converged:false,output_w:9.212321,
    operating_state:'single_pulse',waveform:{time_ns:[0,1,2],power_w:[0,10,0]}}];
  const html=laserSystemReportHTML(r);
  assert.ok(html.includes('原始试算值 9.212321'));
  assert.ok(html.includes('试算波形不作为已确认结果绘图'));
  assert.equal((html.match(/class="curve"/g)||[]).length,0);
});
