import React,{useMemo,useRef,useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';
import {waveformRows,waveformWindow} from './studyScientificView';
import {studyTableCSV} from './studyPresentation';
import {downloadBlob} from './downloadFile';

const TRACE_COLORS = ['#5eead4', '#d8b98a', '#f472b6', '#7dd3fc', '#a78bfa', '#fb923c'];

function pickTimeScale(spanNs) {
  const span = Math.abs(spanNs);
  if (span > 0 && span < 1e-3) return { factor: 1e6, unit: 'fs' };
  if (span > 0 && span < 1) return { factor: 1e3, unit: 'ps' };
  if (span >= 1e6) return { factor: 1e-6, unit: 'ms' };
  if (span >= 1e3) return { factor: 1e-3, unit: 'µs' };
  return { factor: 1, unit: 'ns' };
}

export default function StudyWaveformPlot({waveform,filename='waveform',label=''}) {
  const ui=useUiText(),plot=useRef(null),[full,setFull]=useState(false),[hidden,setHidden]=useState([]),[error,setError]=useState('');
  const errorText=useErrorText();
  const window=useMemo(()=>waveformWindow(waveform),[waveform]);
  const rawRange = full ? [waveform.time_ns[0], waveform.time_ns.at(-1)] : window.range;
  const scale = useMemo(() => pickTimeScale((rawRange[1] ?? 0) - (rawRange[0] ?? 0)), [rawRange]);
  const scaledTime = useMemo(() => waveform.time_ns.map(t => t * scale.factor), [waveform.time_ns, scale.factor]);
  const dispRange = [rawRange[0] * scale.factor, rawRange[1] * scale.factor];
  const traces=useMemo(()=>waveform.channels.map((c,i)=>({
    x:scaledTime,y:c.power_w,name:c.uid+' · '+Number(c.wavelength_nm.toPrecision(6))+' nm',
    type:'scatter',mode:'lines',line:{color:TRACE_COLORS[i % TRACE_COLORS.length],width:2},
    visible:hidden.includes(c.uid)?'legendonly':true,connectgaps:false,
  })),[waveform,scaledTime,hidden]);
  const exportCSV=()=>{const data=waveformRows(waveform,ui);downloadBlob(filename+'-all-waveform-samples.csv',new Blob([studyTableCSV(data.rows,data.columns,{},ui)],{type:'text/csv;charset=utf-8'}));};
  const layout = useMemo(() => ({
    autosize:true,margin:{l:68,r:20,t:20,b:56},
    xaxis:{title:{text:ui(`时间 / ${scale.unit}`,`Time / ${scale.unit}`)},range:dispRange,autorange:false,gridcolor:'rgba(186,214,224,0.08)',zerolinecolor:'rgba(186,214,224,0.18)'},
    yaxis:{title:{text:ui('功率 / W','Power / W')},autorange:true,gridcolor:'rgba(186,214,224,0.08)',zerolinecolor:'rgba(186,214,224,0.18)'},
    legend:{orientation:'h',y:1.12},paper_bgcolor:'rgba(0,0,0,0)',plot_bgcolor:'#080e14',font:{color:'#d7e6ec',size:12},
    uirevision:`${filename}:${scale.unit}:${full}`,
  }), [ui, scale.unit, dispRange, filename, full]);
  return <section className="study-waveform" aria-label={ui('逐通道冻结波形','Frozen channel waveforms')}>
    <div className="action-row"><strong>{label || ui('逐通道功率波形','Channel power waveforms')}</strong>
      <button type="button" aria-pressed={!full} onClick={()=>setFull(false)} disabled={!window.local}>{ui('脉冲局部','Pulse window')}</button>
      <button type="button" aria-pressed={full} onClick={()=>setFull(true)}>{ui('完整记录周期','Full recorded cycle')}</button></div>
    <small>{ui('显示窗口','Displayed window')} · {dispRange.map(n=>Number(n.toPrecision(5))).join(' → ')} {scale.unit} · {waveform.time_ns.length} {ui('个采样点','samples')}</small>
    <div className="study-channel-options">{waveform.channels.map(c=><label key={c.uid}><input type="checkbox" checked={!hidden.includes(c.uid)} onChange={e=>setHidden(old=>e.target.checked?old.filter(id=>id!==c.uid):[...old,c.uid])}/>{c.uid} · {Number(c.wavelength_nm.toPrecision(6))} nm</label>)}</div>
    <ScientificPlot ref={plot} data={traces} filename={filename} ariaLabel={label || ui('冻结功率波形','Frozen power waveform')} layout={layout}/>
    <div className="action-row">
      <button type="button" className="btn btn-secondary" onClick={exportCSV}>{ui('导出波形 CSV','Export waveform CSV')}</button>
      <button type="button" className="btn btn-secondary" onClick={async()=>{try{await plot.current?.exportImage('svg');setError('');}catch(e){setError(e);}}}>{ui('导出 SVG','Export SVG')}</button>
      <button type="button" className="btn btn-secondary" onClick={async()=>{try{await plot.current?.exportImage('png');setError('');}catch(e){setError(e);}}}>{ui('导出 PNG','Export PNG')}</button>
    </div>
    {error && <p role="alert">{errorText(error)}</p>}
  </section>;
}
