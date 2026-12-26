import {propertyValue} from './studyTable.js';
import {chineseStudyText, studyStatus} from './studyTerms.js';

const failed = new Set(['failed','invalid','unstable','nonconverged','not_converged','unsupported','needs_input','unavailable','outside_model','mode_clipped','rate_not_converged','thermal_not_converged']);
const diagnostic = new Set(['pump_w','iterations','residual','status','state','operating_state','converged','publishable','iteration','period']);
const pulse = new Set(['pulse_fwhm_ns','fwhm_ns','pulse_energy_mj','pulse_energy_j','peak_power_w']);
const labels = {available:['可用','Available'],not_applicable:['不适用','Not applicable'],unconverged:['未收敛','Did not converge'],unavailable:['不可用','Unavailable'],missing:['未提供','Missing']};

// Interpret recorded validity flags; never recompute or replace a physical result.
export function resultValueAssessment(value, field, row={}, inputs={}, ui=chineseStudyText) {
  const key=field.split('.').at(-1);
  const state=(kind,reason)=>({state:kind,label:ui(...labels[kind]),reason,value:kind==='available'?value:null,original:value});
  if(diagnostic.has(key))return state('available',ui('计算诊断记录','Calculation diagnostic'));
  if(typeof value==='string' || typeof value==='boolean')return state('available','');
  const operation=inputs.conditions?.operation ?? inputs.operation;
  if(pulse.has(key) && (operation==='cw' || row.operating_state==='lasing'))return state('not_applicable',ui('连续波工况没有调 Q 脉冲指标','Q-switch pulse metrics do not apply in CW operation'));
  if(failed.has(row.status) || row.converged===false) return state('unconverged',ui(row.message || '本工况未通过求解收敛或适用性检查；原值仅为试算记录','This operating point failed convergence or applicability checks. The original value is an unverified trial.'));
  if(row.publishable===false)return state('unavailable',ui('动力学结果未通过发布检查；原值仅为试算记录','The rate-equation result failed validity checks. The original value is an unverified trial.'));
  if(key==='output_m2' && (row.transverse_mode?.status==='basis_not_converged' || row.transverse_mode?.converged===false))return state('unconverged',ui('输出主横模二阶矩未通过基函数加密检查','The output mode second moments failed the basis-refinement check'));
  if(pulse.has(key) && ['no_start','no_resolved_pulse','multiple_pulses','below_threshold'].includes(row.operating_state))
    return state('unavailable',ui('未确认可采用的单脉冲：'+row.operating_state,'No valid single pulse: '+studyStatus(ui,row.operating_state)));
  if(value==null)return state('missing',ui('本条记录未提供此值','This value was not recorded'));
  return state('available','');
}

export function assessedCurveTraces(series, output, inputs={}, ui=chineseStudyText) {
  return series.flatMap(([name,xPath,yPath,mode])=>{
    const x=propertyValue(output,xPath),raw=propertyValue(output,yPath);
    if(!Array.isArray(x)||!Array.isArray(raw)||!x.length||x.length!==raw.length)return [];
    const split=yPath.split('.*.');
    const contexts=split.length===2?propertyValue(output,split[0]):null;
    const assessments=raw.map((value,index)=>resultValueAssessment(value,split.at(-1),Array.isArray(contexts)?contexts[index]:output,inputs,ui));
    return [{name,type:'scatter',mode,x,y:assessments.map(item=>item.value),connectgaps:false,
      customdata:assessments.map(item=>item.label),assessments}];
  });
}

export function hasDistinctAssessmentReason(assessment) {
  return Boolean(
    assessment &&
    assessment.state !== 'available' &&
    assessment.state !== 'missing' &&
    assessment.reason
  );
}

export function extractStudyWarnings(output = {}) {
  const raw = [
    ...(Array.isArray(output?.warnings) ? output.warnings : []),
    ...(Array.isArray(output?.model_warnings) ? output.model_warnings : []),
  ];
  return [...new Set(raw.filter(v => typeof v === 'string' && v.trim()))];
}

export function resultContext(output,tablePath,rowIndex) {
  const rows=propertyValue(output,tablePath);
  return Array.isArray(rows)?rows[rowIndex] || {}:{};
}

const NON_TABULAR_EXT_RE = /\.(png|jpe?g|gif|bmp|webp|tiff?|svg|ico|heic|heif|pgm|ppm|pbm|fits?|npy|npz|pdf|zip|gz|tar|7z|beamweft|mp4|webm|mp3|wav)$/i;
const TABULAR_EXT_RE = /\.(csv|tsv|txt|dat|xlsx?|ods|tab)$/i;

export function isTabularAttachment(file) {
  if (!file || typeof file !== 'object') return false;
  const mime = String(file.mime_type || file.content_type || '').toLowerCase();
  if (mime.startsWith('image/') || mime.startsWith('audio/') || mime.startsWith('video/') ||
      mime === 'application/pdf' || mime === 'application/zip') {
    return false;
  }
  const name = String(file.filename || file.relative_path || '').trim();
  if (NON_TABULAR_EXT_RE.test(name)) return false;
  if (TABULAR_EXT_RE.test(name)) return true;
  if (mime.startsWith('text/') || mime.includes('csv') || mime.includes('spreadsheet') || mime.includes('excel')) {
    return true;
  }
  return false;
}
