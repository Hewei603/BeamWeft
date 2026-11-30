import React, {useMemo, useRef, useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';
import {declaredStudyPlots} from './studyPresentation';
import {studySpecText} from './studyTerms';

export default function StudyPlots({definition, output, inputs, filename, onPoint}) {
  const ui=useUiText(),host=useRef(null),[error,setError]=useState('');
  const errorText=useErrorText();
  const plots = useMemo(()=>declaredStudyPlots(definition,output,inputs,ui),[definition,output,inputs,ui]);
  const [selected,setSelected] = useState('');
  const plot = plots.find(item=>item.key===selected) || plots[0];
  if (!plot) return null;
  const excluded=plot.data.flatMap(trace=>trace.assessments || []).filter(item=>item.state!=='available');
  const notes=[...new Set(excluded.map(item=>item.label+' · '+item.reason))];
  const valid=plot.data.some(trace=>trace.y.some(Number.isFinite));
  const data=plot.data.map(trace=>{const result={...trace};delete result.assessments;return result;});
  return <section className="study-observables" aria-label={ui('分项物理量曲线','Physical-quantity plots')}>
    {plots.length>1 ? <label>{ui('查看变化趋势','Select trend')}<select value={plot.key} onChange={e=>setSelected(e.target.value)}>
      {plots.map(item=><option key={item.key} value={item.key}>{item.title}</option>)}</select></label> : <h5>{plot.title}</h5>}
    {notes.length>0 && <div className="study-plot-validity" role="status"><strong>{valid?ui('曲线仅连接可用数值，未通过检查的点留空。','Only valid points are joined. Failed checks leave gaps.'):ui('此曲线暂无可绘制的已确认数值。','There are no verified values to plot.')}</strong>
      <ul>{notes.map(note=><li key={note}>{note}</li>)}</ul></div>}
    {onPoint && <small>{ui('点击曲线数据点，打开对应工况详情。','Click a curve point to open its operating-point details.')}</small>}
    {valid && <ScientificPlot ref={host} onPoint={onPoint} data={data} ariaLabel={studySpecText(ui,definition.title)+' · '+plot.title} filename={filename+'-'+plot.title}
      layout={{autosize:true,margin:{l:72,r:22,t:24,b:58},xaxis:{title:{text:plot.xTitle}},yaxis:{title:{text:plot.yTitle}},
        legend:{orientation:'h'},paper_bgcolor:'#131d2a',plot_bgcolor:'#131d2a',font:{color:'#d2dfe5'}}}/>}
    {valid && <button type="button" onClick={async()=>{try{await host.current?.exportImage('png');setError('');}catch(e){setError(e);}}}>{ui('导出当前趋势 PNG','Export current trend PNG')}</button>}
    {error && <p role="alert">{errorText(error)}</p>}</section>;
}
