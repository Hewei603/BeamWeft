import React, {useMemo, useRef, useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';
import {declaredStudyPlots} from './studyPresentation';
import {studySpecText} from './studyTerms';

const TRACE_COLORS = ['#d8b98a', '#5eead4', '#7dd3fc', '#f472b6', '#a78bfa'];

function spectralFrame(data) {
  let peak = 0;
  for (const trace of data) {
    for (const v of trace.y || []) if (Number.isFinite(v) && v > peak) peak = v;
  }
  if (!(peak > 0)) return { peak: 0, xRange: null };
  let minX = Infinity, maxX = -Infinity, fullMin = Infinity, fullMax = -Infinity;
  const threshold = peak * 0.005;
  for (const trace of data) {
    const xs = trace.x || [], ys = trace.y || [];
    for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
      const xv = xs[i], yv = ys[i];
      if (!Number.isFinite(xv)) continue;
      if (xv < fullMin) fullMin = xv;
      if (xv > fullMax) fullMax = xv;
      if (Number.isFinite(yv) && yv >= threshold) {
        if (xv < minX) minX = xv;
        if (xv > maxX) maxX = xv;
      }
    }
  }
  if (!(maxX > minX) || !(fullMax > fullMin)) return { peak, xRange: null };
  const activeSpan = maxX - minX;
  const fullSpan = fullMax - fullMin;
  if (activeSpan >= fullSpan * 0.45) return { peak, xRange: null };
  const pad = Math.max(activeSpan * 1.4, fullSpan * 0.025);
  return { peak, xRange: [Math.max(fullMin, minX - pad), Math.min(fullMax, maxX + pad)] };
}

export default function StudyPlots({definition, output, inputs, filename, onPoint}) {
  const ui=useUiText(),host=useRef(null),[error,setError]=useState('');
  const errorText=useErrorText();
  const plots = useMemo(()=>declaredStudyPlots(definition,output,inputs,ui),[definition,output,inputs,ui]);
  const [selected,setSelected] = useState('');
  const [specMode,setSpecMode] = useState('norm'); // 'norm' | 'db' | 'raw'
  const [fullSpan,setFullSpan] = useState(false);
  const plot = plots.find(item=>item.key===selected) || plots[0];
  if (!plot) return null;
  const excluded=plot.data.flatMap(trace=>trace.assessments || []).filter(item=>item.state!=='available');
  const notes=[...new Set(excluded.map(item=>item.label+' · '+item.reason))];
  const valid=plot.data.some(trace=>trace.y.some(Number.isFinite));
  const isSpectrum = /光谱|spectrum|频移|thz/i.test(`${plot.key} ${plot.title} ${plot.xTitle} ${plot.yTitle}`);
  const frame = isSpectrum ? spectralFrame(plot.data) : { peak: 0, xRange: null };
  const data = plot.data.map((trace, i) => {
    const result = {...trace, line: { color: TRACE_COLORS[i % TRACE_COLORS.length], width: 2, ...(trace.line || {}) }};
    delete result.assessments;
    if (isSpectrum && frame.peak > 0 && specMode !== 'raw') {
      result.y = (trace.y || []).map(v => {
        if (!Number.isFinite(v)) return null;
        if (specMode === 'db') return v <= 0 ? -50 : Math.max(-50, 10 * Math.log10(v / frame.peak));
        return v / frame.peak;
      });
    }
    return result;
  });
  const yTitle = isSpectrum && frame.peak > 0
    ? (specMode === 'norm' ? ui('归一化谱强度','Normalized spectral intensity')
      : specMode === 'db' ? ui('相对谱强度 / dB','Relative spectrum / dB') : plot.yTitle)
    : plot.yTitle;
  const xRange = isSpectrum && !fullSpan && frame.xRange ? frame.xRange : undefined;
  return <section className="study-observables" aria-label={ui('分项物理量曲线','Physical-quantity plots')}>
    <div className="action-row" style={{justifyContent:'space-between',marginBottom:'.4rem'}}>
      {plots.length>1 ? <label style={{margin:0}}>{ui('查看变化趋势','Select trend')}<select value={plot.key} onChange={e=>setSelected(e.target.value)}>
        {plots.map(item=><option key={item.key} value={item.key}>{item.title}</option>)}</select></label> : <h5 style={{margin:0}}>{plot.title}</h5>}
      {isSpectrum && frame.peak > 0 && <div className="action-row" style={{gap:'.3rem'}}>
        <button type="button" aria-pressed={specMode==='norm'} onClick={()=>setSpecMode('norm')}>{ui('归一化','Norm')}</button>
        <button type="button" aria-pressed={specMode==='db'} onClick={()=>setSpecMode('db')}>dB</button>
        <button type="button" aria-pressed={specMode==='raw'} onClick={()=>setSpecMode('raw')}>{ui('原始值','Raw')}</button>
        {frame.xRange && <button type="button" aria-pressed={!fullSpan} onClick={()=>setFullSpan(f=>!f)}>
          {fullSpan ? ui('聚焦谱宽','Focus band') : ui('全频宽','Full span')}
        </button>}
      </div>}
    </div>
    {notes.length>0 && <div className="study-plot-validity" role="status"><strong>{valid?ui('曲线仅连接可用数值，未通过检查的点留空。','Only valid points are joined. Failed checks leave gaps.'):ui('此曲线暂无可绘制的已确认数值。','There are no verified values to plot.')}</strong>
      <ul>{notes.map(note=><li key={note}>{note}</li>)}</ul></div>}
    {onPoint && <small>{ui('点击曲线数据点，打开对应工况详情。','Click a curve point to open its operating-point details.')}</small>}
    {valid && <ScientificPlot ref={host} onPoint={onPoint} data={data} ariaLabel={studySpecText(ui,definition.title)+' · '+plot.title} filename={filename+'-'+plot.title}
      layout={{
        autosize:true,margin:{l:68,r:20,t:20,b:54},
        xaxis:{title:{text:plot.xTitle},...(xRange?{range:xRange}:{}),gridcolor:'rgba(186,214,224,0.08)',zerolinecolor:'rgba(186,214,224,0.18)'},
        yaxis:{title:{text:yTitle},...(isSpectrum && specMode==='db'?{range:[-50,2]}:{}),gridcolor:'rgba(186,214,224,0.08)',zerolinecolor:'rgba(186,214,224,0.18)'},
        legend:{orientation:'h',y:1.12},paper_bgcolor:'rgba(0,0,0,0)',plot_bgcolor:'#080e14',font:{color:'#d7e6ec',size:12},
      }}/>}
    {valid && <div className="action-row" style={{marginTop:'.4rem'}}>
      <button type="button" className="btn btn-secondary" onClick={async()=>{try{await host.current?.exportImage('svg');setError('');}catch(e){setError(e);}}}>{ui('导出 SVG','Export SVG')}</button>
      <button type="button" className="btn btn-secondary" onClick={async()=>{try{await host.current?.exportImage('png');setError('');}catch(e){setError(e);}}}>{ui('导出 PNG','Export PNG')}</button>
    </div>}
    {error && <p role="alert">{errorText(error)}</p>}</section>;
}
