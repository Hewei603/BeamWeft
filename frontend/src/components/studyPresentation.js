import {tableRows} from './studyTable.js';
import {assessedCurveTraces,resultValueAssessment} from './studyResultValidity.js';
import {chineseStudyText,studySpecText} from './studyTerms.js';

export function studyTableCSV(rows, columns, inputs={}, ui=chineseStudyText) {
  function cell(value) {
    let text = value == null ? '' : typeof value==='object' ? JSON.stringify(value) : String(value);
    if (typeof value==='string' && /^[\s]*[=+\-@]/.test(text)) text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  }
  const data=tableRows(rows,columns,Infinity,true),fields=Object.keys(columns);
  const assessed=data.rows.map((row,i)=>row.map((value,j)=>resultValueAssessment(value,fields[j],data.contexts[i],inputs,ui)));
  const annotated=fields.map((_,j)=>assessed.some(row=>!['available','missing'].includes(row[j].state)));
  const original=fields.map((_,j)=>assessed.some(row=>row[j].state!=='available' && row[j].original!=null));
  const headers=Object.values(columns).flatMap((label,j)=>{
    const caption=studySpecText(ui,label);
    return [caption,...(annotated[j]?[caption+ui(' · 有效性',' · Validity'),caption+ui(' · 说明',' · Notes')]:[]),
      ...(original[j]?[caption+ui(' · 原始试算值（不可作已确认结果）',' · Unverified trial value')]:[])];
  });
  const values=assessed.map(row=>row.flatMap((item,j)=>[item.value,...(annotated[j]?[item.label,item.reason]:[]),...(original[j]?[item.original]:[])]));
  return '\uFEFF'+[headers,...values].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}

export function declaredStudyPlots(definition, output, inputs={}, ui=chineseStudyText) {
  return Object.entries(definition.plots || {}).flatMap(([title, spec]) => {
    if (!Array.isArray(spec) || spec.length !== 3 || !Array.isArray(spec[2])) return [];
    const data=assessedCurveTraces(spec[2],output,inputs,ui).map(trace=>({...trace,name:studySpecText(ui,trace.name)}));
    return data.length ? [{key:title,title:studySpecText(ui,title),xTitle:studySpecText(ui,spec[0]),yTitle:studySpecText(ui,spec[1]),data}] : [];
  });
}

export function resultRowSeverity(row, columns) {
  const fields = Object.keys(columns);
  if (fields.some((field,index)=>/(^|\.)(status|state|operating_state)$/.test(field) &&
    ['failed','invalid','unstable','nonconverged','not_converged','unsupported','needs_input','unavailable','outside_model','mode_clipped','rate_not_converged','thermal_not_converged','no_start','no_resolved_pulse','multiple_pulses'].includes(row[index]))) return 'error';
  if (fields.some((field,index)=>/(^|\.)(status|state|operating_state)$/.test(field) && ['partial','below_threshold'].includes(row[index]))) return 'warning';
  if (fields.some((field,index)=>/(^|\.)(converged|stable)$/.test(field) && row[index] === false)) return 'warning';
  return '';
}

export function opticalParameterTables(calls) {
  const revisions = new Map();
  for (const call of calls || []) {
    const output = call.output;
    if (!['completed','partial'].includes(call.status) || !output?.revision_id || !output.project?.system) continue;
    const system = output.project.system;
    revisions.set(output.revision_id, {revision:output.revision_id,callId:call.id,wavelength:system.wavelength_nm,
      mode:system.mode,elements:system.elements || []});
  }
  return [...revisions.values()];
}
