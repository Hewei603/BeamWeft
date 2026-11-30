import React,{useMemo,useRef,useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';
import {waveformRows,waveformWindow} from './studyScientificView';
import {studyTableCSV} from './studyPresentation';
import {downloadBlob} from './downloadFile';

export default function StudyWaveformPlot({waveform,filename='waveform',label=''}) {
  const ui=useUiText(),plot=useRef(null),[full,setFull]=useState(false),[hidden,setHidden]=useState([]),[error,setError]=useState('');
  const errorText=useErrorText();
  const window=useMemo(()=>waveformWindow(waveform),[waveform]);
  const traces=useMemo(()=>waveform.channels.map(c=>({x:waveform.time_ns,y:c.power_w,name:c.uid+' · '+Number(c.wavelength_nm.toPrecision(8))+' nm',
    type:'scatter',mode:'lines',visible:hidden.includes(c.uid)?'legendonly':true,connectgaps:false})),[waveform,hidden]);
  const exportCSV=()=>{const data=waveformRows(waveform,ui);downloadBlob(filename+'-all-waveform-samples.csv',new Blob([studyTableCSV(data.rows,data.columns,{},ui)],{type:'text/csv;charset=utf-8'}));};
  return <section className="study-waveform" aria-label={ui('逐通道冻结波形','Frozen channel waveforms')}>
    <div className="action-row"><strong>{label || ui('逐通道功率波形','Channel power waveforms')}</strong>
      <button type="button" aria-pressed={!full} onClick={()=>setFull(false)} disabled={!window.local}>{ui('脉冲局部','Pulse window')}</button>
      <button type="button" aria-pressed={full} onClick={()=>setFull(true)}>{ui('完整记录周期','Full recorded cycle')}</button></div>
    <small>{ui('显示窗口','Displayed window')} · {(full?[waveform.time_ns[0],waveform.time_ns.at(-1)]:window.range).map(n=>Number(n.toPrecision(8))).join(' → ')} ns · {waveform.time_ns.length} {ui('个原始采样点；局部视图不删改数据，出射功率含已有种子。','original samples; zoom never removes data. Output includes existing seeds.')}</small>
    <div className="study-channel-options">{waveform.channels.map(c=><label key={c.uid}><input type="checkbox" checked={!hidden.includes(c.uid)} onChange={e=>setHidden(old=>e.target.checked?old.filter(id=>id!==c.uid):[...old,c.uid])}/>{c.uid} · {Number(c.wavelength_nm.toPrecision(8))} nm</label>)}</div>
    <ScientificPlot ref={plot} data={traces} filename={filename} ariaLabel={label || ui('冻结功率波形','Frozen power waveform')}
      layout={{autosize:true,margin:{l:70,r:20,t:20,b:60},xaxis:{title:{text:ui('时间 / ns','Time / ns')},range:full?[waveform.time_ns[0],waveform.time_ns.at(-1)]:window.range},yaxis:{title:{text:ui('功率 / W','Power / W')}},legend:{orientation:'h'},paper_bgcolor:'#131d2a',plot_bgcolor:'#131d2a',font:{color:'#d2dfe5'}}}/>
    <div className="action-row"><button type="button" onClick={exportCSV}>{ui('导出全周期全部通道 CSV','Export all cycle samples / channels CSV')}</button>
      <button type="button" onClick={async()=>{try{await plot.current?.exportImage('png');setError('');}catch(e){setError(e);}}}>{ui('导出当前波形 PNG','Export current waveform PNG')}</button></div>
    {error && <p role="alert">{errorText(error)}</p>}
  </section>;
}
