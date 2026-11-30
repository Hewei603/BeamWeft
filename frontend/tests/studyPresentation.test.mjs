import test from 'node:test';
import assert from 'node:assert/strict';
import {declaredStudyPlots,opticalParameterTables,resultRowSeverity,studyTableCSV} from '../src/components/studyPresentation.js';

test('each requested pump point is retained and a failed point creates a graph gap',()=>{
  const rows=Array.from({length:9},(_,i)=>({pump:10+5*i,power:i===4?null:i+1,width:20-i}));
  const plots=declaredStudyPlots({plots:{
    '输出':['泵浦 / W','功率 / W',[['输出','rows.*.pump','rows.*.power','lines+markers']]],
    '脉宽':['泵浦 / W','FWHM / ns',[['脉宽','rows.*.pump','rows.*.width','lines']]],
  }},{rows});
  assert.equal(plots.length,2);
  assert.equal(plots[0].data[0].x.length,9);
  assert.equal(plots[0].data[0].y[4],null);
  assert.equal(plots[0].data[0].connectgaps,false);
  assert.equal(plots[1].yTitle,'FWHM / ns');
  assert.equal(resultRowSeverity(['nonconverged',7],{status:'状态',power:'功率'}),'error');
  assert.equal(resultRowSeverity([false],{converged:'收敛'}),'warning');
  assert.equal(resultRowSeverity(['partial'],{status:'状态'}),'warning');
  assert.equal(resultRowSeverity(['unavailable'],{status:'状态'}),'error');
  assert.equal(resultRowSeverity(['below_threshold'],{operating_state:'工作状态'}),'warning');
  assert.equal(resultRowSeverity(['multiple_pulses'],{operating_state:'工作状态'}),'error');
});

test('language switching preserves declared plot identities and samples while translating captions',()=>{
  const en=(_zh,translated)=>translated;
  const rows=[{pump:10,power:0},{pump:15,power:0.125}];
  const definition={plots:{'输出':['泵浦功率 / W','输出功率 / W',[['输出','rows.*.pump','rows.*.power','lines+markers']]]}};
  const zh=declaredStudyPlots(definition,{rows});
  const english=declaredStudyPlots(definition,{rows},{},en);
  assert.equal(zh[0].key,english[0].key);
  assert.equal(english[0].title,'Output');
  assert.equal(english[0].xTitle,'Pump power / W');
  assert.equal(english[0].yTitle,'Output power / W');
  assert.equal(english[0].data[0].name,'Output');
  assert.deepEqual(english[0].data[0].x,[10,15]);
  assert.deepEqual(english[0].data[0].y,[0,0.125]);
  const columns={pump:'泵浦功率 / W',power:'输出功率 / W'};
  const csv=studyTableCSV(rows,columns,{},en);
  assert.ok(csv.startsWith('\uFEFF"Pump power / W","Output power / W"'));
  assert.equal(csv.split('\r\n').slice(1).join('\r\n'),studyTableCSV(rows,columns).split('\r\n').slice(1).join('\r\n'));
});

test('complete table export does not inherit the display row limit or execute text as spreadsheet formulas',()=>{
  const rows=Array.from({length:31},(_,i)=>({x:i,y:i===0?-2:i,note:i===30?'=HYPERLINK("example")':'a,b'}));
  const csv=studyTableCSV(rows,{x:'位置',y:'值',note:'说明'});
  assert.equal(csv.split('\r\n').filter(Boolean).length,32);
  assert.ok(csv.includes('"0","-2","a,b"'));
  assert.ok(csv.includes('"30","30","\'=HYPERLINK(""example"")"'));
});

test('engineering tables use saved successful models, preserve zero, and never display failed tool proposals as saved hardware',()=>{
  const project={system:{wavelength_nm:1064,elements:[{uid:'a',length_mm:0,radius_mm:null}]}};
  const calls=[{id:1,status:'failed',output:{revision_id:1,project}},{id:2,status:'completed',output:{revision_id:2,project}}];
  const tables=opticalParameterTables(calls);
  assert.equal(tables.length,1);
  assert.equal(tables[0].revision,2);
  assert.equal(tables[0].elements[0].length_mm,0);
});
