import React,{useRef,useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';
import StudyWaveformPlot from './StudyWaveformPlot';
import {powerWaveform} from './studyScientificView';
import {resultValueAssessment} from './studyResultValidity';
import {studyTableCSV} from './studyPresentation';
import {downloadBlob} from './downloadFile';
import {studyStatus} from './studyTerms';

export default function StudyScanResults({rows,index,onSelect,inputs,filename}) {
  const ui=useUiText(),[view,setView]=useState('waveform'),plot=useRef(null),[error,setError]=useState('');
  const errorText=useErrorText();
  const row=rows[index],waveform=powerWaveform(row),mode=row.transverse_mode?.profile;
  const valid=resultValueAssessment(row.output_w,'output_w',row,inputs).state==='available';
  const modeValid=resultValueAssessment(row.output_m2,'output_m2',row,inputs).state==='available';
  const profile=row.profile;
  const metricLabels={output_w:ui('平均输出 / W','Mean output / W'),pulse_fwhm_ns:'FWHM / ns',pulse_energy_mj:ui('脉冲能量 / mJ','Pulse energy / mJ'),output_m2:'M²',thermal_focal_mm:ui('热焦距 / mm','Thermal focal length / mm'),stability_half_trace:ui('往返半迹','Round-trip half trace')};
  const data=view==='mode' && valid && modeValid && mode?[{x:mode.radius_mm,y:mode.intensity_per_mm2,type:'scatter',mode:'lines',name:'M²='+row.output_m2}]:
    view==='temperature' && valid && profile?[{x:profile.radius_mm,y:profile.temperature_k,type:'scatter',mode:'lines',name:row.pump_w+' W'}]:null;
  const logs=Array.isArray(row.iteration_log)?row.iteration_log:[];
  const cols={iteration:ui('迭代','Iteration'),stage:ui('阶段','Stage'),rate_method:ui('速率方法','Rate method'),heat_w:ui('沉积热 / W','Heat / W'),output_w:ui('输出 / W','Output / W'),relative_residual:ui('相对残差','Relative residual'),final_rate_precision:ui('最终精度','Final precision')};
  return <section className="study-scan-point" aria-label={ui('同一工况详情','Operating-point details')}>
    <label>{ui('查看同一工况','Select operating point')}<select value={index} onChange={e=>onSelect(Number(e.target.value))}>{rows.map((r,i)=><option key={i} value={i}>{r.pump_w} W · {studyStatus(ui,r.status)}{r.operating_state && ' · '+studyStatus(ui,r.operating_state)}</option>)}</select></label>
    <strong>{ui('当前工况','Current point')} · {row.pump_w} W · {studyStatus(ui,row.status)}{row.operating_state && ' · '+studyStatus(ui,row.operating_state)}</strong>
    <dl>{Object.entries(metricLabels).map(([field,label])=>{const a=resultValueAssessment(row[field],field,row,inputs,ui);return <div key={field}><dt>{label}</dt><dd title={a.reason}>{a.state==='available' && Number.isFinite(a.value)?Number(a.value.toPrecision(7)):a.label}</dd></div>;})}</dl>
    <div className="action-row">{[['waveform',ui('脉冲','Pulse')],['mode',ui('输出主横模','Output mode')],['temperature',ui('温度','Temperature')],['iterations',ui('迭代记录','Iteration log')]].map(([key,label])=><button key={key} type="button" aria-pressed={view===key} onClick={()=>setView(key)}>{label}</button>)}</div>
    {view==='waveform' && (valid && waveform?<StudyWaveformPlot key={index} waveform={waveform} filename={filename+'-'+row.pump_w+'W'} label={row.pump_w+' W'}/>:
      <p role="status">{ui('此工况没有可发布的脉冲波形（CW 不适用）；完整诊断仍保留在归档 JSON。','No publishable pulse waveform for this point (not applicable to CW); diagnostics remain in the archived JSON.')}</p>)}
    {['mode','temperature'].includes(view) && (data?<><ScientificPlot ref={plot} data={data} filename={filename+'-'+row.pump_w+'W-'+view}
      ariaLabel={row.pump_w+' W · '+view} layout={{autosize:true,margin:{l:70,r:20,t:20,b:60},xaxis:{title:{text:ui('半径 / mm','Radius / mm')}},yaxis:{title:{text:view==='mode'?ui('归一化强度 / mm⁻²','Normalized intensity / mm⁻²'):ui('温度 / K','Temperature / K')}},paper_bgcolor:'#131d2a',plot_bgcolor:'#131d2a',font:{color:'#d2dfe5'}}}/>
      <button type="button" onClick={async()=>{try{await plot.current?.exportImage('png');setError('');}catch(e){setError(e);}}}>{ui('导出此图 PNG','Export this plot PNG')}</button></>:
      <p role="status">{ui('此工况未归档可用的此项分布，不以其他工况替代。','No valid distribution archived for this point; another point is never substituted.')}</p>)}
    {view==='iterations' && <><p>{ui('以下为冻结的逐步日志，预测与最终精度阶段保持原标记。','Frozen step log; prediction and final-precision stages retain their recorded labels.')}</p><div className="study-scroll"><table><thead><tr>{Object.values(cols).map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{logs.map((entry,i)=><tr key={i}>{Object.keys(cols).map(key=><td key={key}>{String(entry[key] ?? '—')}</td>)}</tr>)}</tbody></table></div>
      <button type="button" disabled={!logs.length} onClick={()=>downloadBlob(filename+'-'+row.pump_w+'W-iterations.csv',new Blob([studyTableCSV(logs,cols,{},ui)],{type:'text/csv;charset=utf-8'}))}>{ui('导出该工况迭代 CSV','Export this point iteration CSV')}</button></>}
    {error && <p role="alert">{errorText(error)}</p>}
  </section>;
}
