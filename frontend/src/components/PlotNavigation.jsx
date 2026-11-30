import React, {useRef, useState} from 'react';
import {fitInterval, minimumSpan, revealPosition, zoomInterval} from './plotViewport';
import {useUiText} from '../LanguageContext';

function IntervalFields({view, bounds, onChange}) {
  const ui=useUiText();
  const [start, setStart] = useState(String(view.start));
  const [end, setEnd] = useState(String(view.end));
  const [error, setError] = useState('');
  function apply(event) {
    event.preventDefault();
    const a = Number(start), b = Number(end);
    if (!start.trim() || !end.trim() || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) {
      setError(ui('请输入两个有效坐标，终点须大于起点。','Enter valid coordinates with the end greater than the start.'));
    } else if (a < bounds.start || b > bounds.end) {
      setError(ui('当前光路范围为 '+bounds.start+' 至 '+bounds.end+' mm。','The current path goes from '+bounds.start+' to '+bounds.end+' mm.'));
    } else if (b-a < minimumSpan(bounds)) {
      setError(ui('该间距小于当前坐标能分辨的范围，请扩大区间。','Widen the interval. Its span is below the coordinate resolution.'));
    } else {
      setError('');
      onChange({start:a, end:b});
    }
  }
  return <form onSubmit={apply} noValidate>
    <label>{ui('起点','Start')} / mm<input type="number" step="any" value={start} onChange={e=>{setStart(e.target.value);setError('');}}/></label>
    <label>{ui('终点','End')} / mm<input type="number" step="any" value={end} onChange={e=>{setEnd(e.target.value);setError('');}}/></label>
    <button type="submit">{ui('查看区间','Show interval')}</button>
    {error && <span role="alert">{error}</span>}
  </form>;
}

export default function PlotNavigation({view, bounds, fullView=bounds, focusZ, selectionZ, selectionName, onChange,transverseScale,onTransverseScale,
  cavity, cavityFramed, onFrameCavity, selectedSpan, scaleNote}) {
  const ui=useUiText();
  const details = useRef(null);
  const span = view.end - view.start;
  if (bounds.end - bounds.start <= minimumSpan(bounds)) return null;
  const fit = view.start === bounds.start && view.end === bounds.end;
  const atFullView = view.start === fullView.start && view.end === fullView.end;
  const focusVisible = Number.isFinite(focusZ) && focusZ>=view.start && focusZ<=view.end;
  const selectionOutside = Number.isFinite(selectionZ) && (selectionZ<view.start || selectionZ>view.end);
  const pan = direction => onChange(fitInterval(view.start + direction*span/2, span, bounds));
  return <div className="bench-viewport" role="group" aria-label={ui('光路视野','Optical path viewport')}>
    <div className="bench-view-actions">
      {cavity && <button type="button" aria-pressed={cavityFramed} onClick={onFrameCavity}
        title={ui('显示整个谐振腔，纵轴按当前腔模缩放','Frame the resonator and scale Y to the current cavity mode')}>{ui('查看腔内','Frame cavity')}</button>}
      {transverseScale==='mode' && selectedSpan && <button type="button"
        disabled={view.start===selectedSpan.start && view.end===selectedSpan.end}
        title={ui('查看'+selectedSpan.name+'所占的轴向区间','Show the axial extent of '+selectedSpan.name)} onClick={()=>onChange({start:selectedSpan.start,end:selectedSpan.end})}>{ui('放大所选元件','Frame selection')}</button>}
      <button type="button" aria-label={ui('向上游平移视野','Pan upstream')} title={ui('向上游平移半个视野','Pan upstream by half the current interval')} disabled={view.start<=bounds.start} onClick={()=>pan(-1)}>←</button>
      <button type="button" aria-label={ui('放大轴向视野','Zoom in axially')} title={focusVisible?ui('围绕所选位置放大','Zoom around selection'):ui('围绕当前视野中心放大','Zoom around view center')} disabled={span<=minimumSpan(bounds)} onClick={()=>onChange(zoomInterval(view,bounds,.5,focusZ))}>{ui('放大','Zoom in')}</button>
      <button type="button" aria-label={ui('缩小轴向视野','Zoom out axially')} disabled={fit} onClick={()=>onChange(zoomInterval(view,bounds,2))}>{ui('缩小','Zoom out')}</button>
      <button type="button" aria-label={ui('向下游平移视野','Pan downstream')} title={ui('向下游平移半个视野','Pan downstream by half the current interval')} disabled={view.end>=bounds.end} onClick={()=>pan(1)}>→</button>
      {selectionOutside && <button type="button" aria-label={ui('定位所选位置','Locate selection')}
        title={ui('在相同尺度查看'+selectionName,'Keep the scale and locate '+selectionName)} onClick={()=>onChange(revealPosition(view,bounds,selectionZ))}>{ui('所选位置在视野外 · 定位','Selection out of view · Locate')}</button>}
      <button type="button" disabled={atFullView && !cavityFramed && transverseScale!=='mode'} title={ui('查看全光路及所有可见光束','Show the entire optical path and visible beams')} onClick={()=>onChange(null)}>{ui('全图','Fit all')}</button>
    </div>
    <details ref={details}><summary>{ui('轴向区间','Axial interval')} / mm</summary>
      <IntervalFields key={view.start+' '+view.end} view={view} bounds={bounds} onChange={next=>{
        onChange(next);
        details.current.open=false;
        details.current.querySelector('summary').focus({preventScroll:true});
      }}/>
      <small>{ui('区间边界按相邻的计算采样点插值。','Window boundaries are interpolated between adjacent calculation samples.')}</small>
    </details>
    {(!fit || transverseScale==='mode') && <select value={transverseScale} onChange={e=>onTransverseScale(e.target.value)} aria-label={ui('纵轴范围','Y axis range')}
      title={ui('选择用于确定纵轴范围的数据','Choose data used to set the Y axis range')}>
      <option value="window">{ui('纵轴 · 当前区间','Y axis · visible interval')}</option><option value="full">{ui('纵轴 · 全程尺度','Y axis · full path')}</option>
      {cavity && <option value="mode">{ui('纵轴 · 当前腔模','Y axis · current cavity mode')}</option>}
    </select>}
    {scaleNote && <small className="bench-scale-note" role="status">{scaleNote}</small>}
  </div>;
}
