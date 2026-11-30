import {providerLabel} from '../brand';
import React, {useEffect, useRef, useState} from 'react';
import {useErrorText, useUiText} from '../LanguageContext';
import {studyStatus} from './studyTerms';
import {workbenchApi} from '../api/workbench';
import {DeferredDetails, JsonDetails} from './DeferredDetails';
import {downloadJSON} from './downloadFile';
import './SolverReceipt.css';

const knownHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

export function compareReceipts(a,b) {
  if (!knownHash(a?.sha256) || !knownHash(b?.sha256)) return 'unknown';
  if (a.scope==='method_only' || b.scope==='method_only') return 'unknown';
  if (a.sha256 !== b.sha256) return 'different';
  return a.complete === true && b.complete === true ? 'same' : 'unknown';
}

function fields(receipt, ui) {
  if (!receipt) return {};
  const deviceRows = (receipt.devices || []).flatMap(device=>{
    const name = device.method+' · '+providerLabel(device.provider)+' · v'+device.version;
    return [
      [ui('元件模型 · ','Device model · ')+name, device.implementation_sha256 || ui('实现指纹未记录','Implementation fingerprint unavailable')],
      [ui('元件接口 · ','Device interface · ')+name, device.contract_sha256],
    ];
  });
  return {
    [ui('方法','Method')]:receipt.method, [ui('提供方','Provider')]:providerLabel(receipt.provider), [ui('方法版本','Method version')]:receipt.version,
    [ui('软件版本','Application version')]:receipt.application?.version,
    [ui('应用源码指纹','Application source fingerprint')]:receipt.application?.source_sha256, [ui('方法实现指纹','Method implementation fingerprint')]:receipt.implementation_sha256,
    [ui('计算接口指纹','Calculation contract fingerprint')]:receipt.contract_sha256,
    ...Object.fromEntries(Object.entries(receipt.runtime || {}).map(([key,value])=>[
      ({python:'Python',numpy:'NumPy',scipy:'SciPy',platform:ui('操作系统平台','OS platform'),machine:ui('处理器架构','Processor architecture')})[key] || key, value])),
    ...Object.fromEntries(deviceRows),
    [ui('记录完整性','Receipt completeness')]:receipt.scope==='method_only' ? ui('仅核对已安装方法，旧输入所用的元件实现未知','Installed method verified; device implementation for archived input is unknown')
      : receipt.complete ? ui('已记录所列实现','Listed implementations recorded') : ui('部分实现信息缺失','Some implementation details are missing'),
    [ui('记录指纹','Receipt fingerprint')]:receipt.sha256,
  };
}

function ReceiptValue({value}) {
  const ui=useUiText();
  if (value == null) return <span className="solver-unknown">{ui('未记录','Unrecorded')}</span>;
  if (knownHash(value)) return <code title={value}>{value.slice(0,12)}…</code>;
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function ReceiptFields({saved, current, left, right}) {
  const ui=useUiText();
  left ??= ui('保存时','Saved');
  right ??= ui('当前安装','Currently installed');
  const paired = current !== undefined;
  const a = fields(saved,ui), b = fields(current,ui);
  const changed = key=>Boolean(saved && current && a[key]!==b[key]);
  const rows = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(key=>a[key]!=null || b[key]!=null)
    .sort((x,y)=>Number(changed(y))-Number(changed(x)));
  const outcome = paired && compareReceipts(saved,current);
  return <div className="solver-info">
    {!saved && <p>{ui(`${left}缺少求解器记录。`,`${left} solver receipt is missing.`)}</p>}
    {paired && !current && <p>{ui(`${right}没有可核对的方法记录。`,`${right} method receipt is unavailable for comparison.`)}</p>}
    {saved && current && <p>{outcome === 'same' ? ui('两份记录所列的实现和运行环境一致。','Both receipts list the same implementations and runtime environment.') :
      outcome === 'different' ? ui('两份求解器记录有差异。表中标出了变化的项目。','The solver receipts differ. The table highlights changed entries.') :
      ui('现有指纹不足以确认两次的实现和运行环境一致。','The fingerprints do not establish matching implementations and runtime environments.')}</p>}
    {!!rows.length && <table><thead><tr><th scope="col">{ui('项目','Entry')}</th><th scope="col">{left}</th>
      {paired && <th scope="col">{right}</th>}</tr></thead><tbody>{rows.map(key=>
        <tr key={key} data-diff={changed(key) || undefined}>
          <th scope="row">{key}{changed(key) && <small className="solver-changed">{ui('有变化','Changed')}</small>}</th><td><ReceiptValue value={a[key]}/></td>
          {paired && <td><ReceiptValue value={b[key]}/></td>}</tr>)}</tbody></table>}
    {saved && <JsonDetails title={ui(left+'的完整求解器记录','Full solver receipt · '+left)} value={saved}/>}
    {current && <JsonDetails title={ui(right+'的完整求解器记录','Full solver receipt · '+right)} value={current}/>}
  </div>;
}

export function SolverReceipt({saved,current,left,right}) {
  const ui=useUiText();
  return <DeferredDetails className="solver-receipt" title={ui('求解器记录','Solver receipt')}>
    <ReceiptFields saved={saved} current={current} left={left} right={right}/>
  </DeferredDetails>;
}

const quantityNames = {
  system:['主光路','Main optical path'], n:['折射率','Refractive index'], planes:['计算平面','Calculation planes'], tangential:['切向','Tangential'], sagittal:['弧矢','Sagittal'], evaluated_devices:['已求值元件','Evaluated components'],
  matrix:['传输矩阵','Transfer matrix'], matrix_t:['切向矩阵','Tangential matrix'], matrix_s:['弧矢矩阵','Sagittal matrix'], elements:['光路元件','Optical components'],
  downstream_waist_in_air:['出射后空气中的束腰','Waist in air after exit'], radius_mm:['光束半径 (mm)','Beam radius (mm)'], curvature_mm:['波前曲率半径 (mm)','Wavefront radius of curvature (mm)'],
  q_imag_mm:['Im(q) (mm)','Im(q) (mm)'], q_real_mm:['Re(q) (mm)','Re(q) (mm)'], distance_from_output_mm:['距出射面 (mm)','Distance from exit plane (mm)'],
  collimated_focus_from_exit_mm:['平行入射焦点距出射面 (mm)','Collimated-input focus from exit plane (mm)'], collimated_focus_note:['平行入射焦点说明','Collimated-input focus note'],
};

function describePath(path,ui) {
  return path.map((part,i)=>{
    if (typeof part !== 'number') return quantityNames[part] ? ui(...quantityNames[part]) : part;
    if (['matrix_t','matrix_s'].includes(path[i-1]) && part<4) return ['A','B','C','D'][part];
    return String(part);
  }).join(' / ');
}

function outputValue(diff,key,ui) {
  if (!Object.hasOwn(diff,key)) return ui('无此字段','Field absent');
  const value=diff[key];
  if (value===null) return ui('空值','Null');
  if (typeof value==='object') return value.items!=null ? ui(value.items+' 项',value.items+' items') : ui(value.fields+' 个字段',value.fields+' fields');
  if (typeof value==='number') {
    const other = diff[key==='saved' ? 'recomputed' : 'saved'];
    const short = x=>String(Number(x.toPrecision(8)));
    const label = typeof other==='number' && other!==value && short(value)===short(other) ? String(value) : short(value);
    return <span className="solver-number" title={String(value)}>{label}</span>;
  }
  return String(value);
}

function DifferenceTable({changes, heading, saved, current}) {
  const ui=useUiText();
  return <div className="solver-info solver-values"><table>
    <thead><tr><th scope="col">{heading}</th><th scope="col">{saved}</th><th scope="col">{current}</th></tr></thead>
    <tbody>{changes.map(d=><tr key={JSON.stringify(d.path)}>
      <th scope="row" title={d.path.join(' / ')}>{describePath(d.path,ui)}</th>
      <td>{outputValue(d,'saved',ui)}</td><td>{outputValue(d,'recomputed',ui)}</td>
    </tr>)}</tbody></table></div>;
}

export function RecheckResult({result}) {
  const ui=useUiText();
  const counts=result.difference_counts;
  const parsed=result.input_interpretation;
  const status=s=>s ? studyStatus(ui,s) : ui('未记录','Unrecorded');
  return <div className="solver-recheck-result">
    <p role="status"><strong>{result.total_differences ? ui('已存输出与本次复算有差异','The recalculation differs from the saved output') : ui('本次复算与已存输出逐项一致','Recalculated and saved outputs match field by field')}</strong>
      {ui(' · 版本 #',' · Revision #')+result.revision_id}</p>
    <p>{ui(`保存时为「${status(result.saved_status)}」，本次为「${status(result.recomputed_status)}」。已逐值比对 ${result.compared_numbers} 个数值。`,`Saved status: ${status(result.saved_status)}. Recalculated status: ${status(result.recomputed_status)}. Numeric values compared: ${result.compared_numbers}.`)}</p>
    {result.total_differences>0 && <><p>{ui(`数值差异 ${counts.numeric} 项，结构差异 ${counts.structure} 项，其他值差异 ${counts.other} 项。`,`Differences: ${counts.numeric} numeric, ${counts.structure} structural, ${counts.other} other.`)}
      {result.total_differences>result.differences.length && ui('下面列出前 '+result.differences.length+' 项。',' Showing the first '+result.differences.length+' differences.')}</p>
      <DifferenceTable changes={result.differences} heading={ui('输出字段','Output field')} saved={ui('保存时','Saved')} current={ui('本次复算','Recalculated')}/>
      <small>{ui('数值按完整精度比较。导出文件保留所列差异的原始字段和值。','Values are compared at full precision. Export retains original fields and values for the listed differences.')}</small></>}
    {parsed && <DeferredDetails title={ui(`本次如何解释旧输入（${parsed.total_differences} 处）`,`How this run interpreted archived input (${parsed.total_differences} differences)`) }>
      <p>{ui('下表列出原工程和本次实际输入之间的区别，包括当前软件补入的默认值、转换或未采用的字段。','The table compares the original project with the input for this run, including defaults, conversions and omitted fields.')}</p>
      <DifferenceTable changes={parsed.differences} heading={ui('输入字段','Input field')} saved={ui('工程中保存的值','Saved project value')} current={ui('本次解析值','Parsed value')}/>
      {parsed.total_differences>parsed.differences.length && <small>{ui(`列出前 ${parsed.differences.length} 处。`,`Showing the first ${parsed.differences.length} differences.`)}</small>}
    </DeferredDetails>}
    <SolverReceipt saved={result.saved_solver_receipt} current={result.recomputed_solver_receipt} right={ui('本次复算','Recalculated')}/>
    <button type="button" className="btn btn-secondary" onClick={()=>downloadJSON('revision-'+result.revision_id+'-recheck.json',result)}>{ui('导出核对结果','Export comparison')}</button>
  </div>;
}

export function ProjectRecheck({caseId,revision,analysis,edited}) {
  const ui=useUiText(), errorText=useErrorText();
  const [result,setResult]=useState(null), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  const active=useRef(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const run=async()=>{
    active.current?.abort();
    const request=new AbortController();
    active.current=request;
    setBusy(true); setError(''); setResult(null);
    try {
      const value=await workbenchApi.recheckProject(caseId,revision,request.signal);
      if (!request.signal.aborted) setResult(value);
    } catch(cause) { if (!request.signal.aborted) setError(cause.message); }
    finally { if (!request.signal.aborted) setBusy(false); }
  };
  return <DeferredDetails title={ui('求解器与复算','Solver and recalculation')} className="solver-receipt">
    <p>{ui(`复核使用版本 #${revision} 保存的全部工程输入。`,`Recheck uses all project input saved in revision #${revision}.`)}
      {edited && ui('当前画布还有编辑，复核采用保存时的参数。','The canvas has edits. The recheck uses the saved parameters.')}</p>
    {!result && <ReceiptFields saved={analysis?.solver_receipt}/>}
    <button type="button" className="btn btn-secondary" disabled={busy || !analysis} onClick={run}>
      {busy?ui('正在复核已存输出…','Checking saved output…'):ui('用已存输入复核','Recheck with saved input')}</button>
    {!analysis && <p>{ui('该版本缺少可比对的已存输出。','This revision has no saved output to compare.')}</p>}
    {error && <p role="alert">{errorText(error)}</p>}
    {result && <RecheckResult result={result}/>}
  </DeferredDetails>;
}
