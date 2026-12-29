import React,{useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useUiText} from '../LanguageContext';
import {downloadBlob} from './downloadFile';
import {axialPixel,axisTicks,displayProfile,fitInterval,zoomInterval} from './plotViewport';
import {usePointerGesture} from './usePointerGesture';
import {cavityModeColor,wavelengthColor} from './BeamLight.js';
import {beamProfileFrames,beamProfileRadiusLimit,beamProfileWavelengthGroups,beamProfileWindow,beamRadiusReadings,visibleBeamProfiles} from './chainBeamProfileData.js';
import './ChainBeamProfile.css';

const showNumber=value=>Number(value.toPrecision(5)).toString();
const curveColor=(basis,wavelength)=>basis==='cavity-mode'?cavityModeColor:wavelengthColor(wavelength);

function basisText(trace,ui) {
  if (trace.field_basis==='cavity-mode') return ' · '+ui('腔模预览','Cavity mode preview');
  if (trace.solution_basis==='hot-cavity-mode') return ' · '+ui('当前工况的热腔模','Hot cavity mode at this operating point');
  if (trace.field_basis==='solved-field') return ' · '+ui('实算横向场','Solved transverse field');
  if (trace.field_basis==='specified-source') return ' · '+ui('光源传播','Source propagation');
  return '';
}

function outputLabel(state,ui) {
  return ({
    pending:ui('镜后待复算','Output pending calculation'),
    running:ui('正在计算出光','Calculating output'),
    emitting:ui('已出耦','Output confirmed'),
    dark:ui('无出光','No output'),
    unavailable:ui('出光结果未获得','Output result unavailable'),
  })[state]||'';
}

function curveLabels(groups, waveLabel, ui, x, y, {left,right,top,bottom}) {
  const labels=[];
  const measure=text=>Array.from(text).reduce((sum,char)=>sum+(char.charCodeAt(0)>255?11:6.5),10);
  for (const group of groups) {
    const part=group.segment;
    if (!part) continue;
    const middle=(part.length-1)/2;
    const [z0,r0]=part[Math.floor(middle)], [z1,r1]=part[Math.ceil(middle)];
    const anchorX=x((z0+z1)/2), anchorY=y((r0+r1)/2);
    const wave=waveLabel(group.wavelength);
    const label=group.cavity ? wave+' · '+ui('腔模预览','Cavity mode preview') : wave;
    const shown=measure(label)<=right-left?label:wave;
    const halfWidth=Math.min((right-left)/2,measure(shown)/2);
    const labelX=Math.max(left+halfWidth,Math.min(right-halfWidth,anchorX));
    const candidates=[-9,13,-24,28,-39,43].map(offset=>Math.max(top+12,Math.min(bottom-4,anchorY+offset)));
    const labelY=candidates.find(position=>labels.every(other=>
      Math.abs(position-other.y)>=13||Math.abs(labelX-other.x)>=halfWidth+other.halfWidth));
    if (labelY===undefined) continue;
    labels.push({key:group.key, x:labelX, y:labelY, anchorX, anchorY, halfWidth,
      text:shown, label, color:group.cavity?cavityModeColor:wavelengthColor(group.wavelength)});
  }
  return labels;
}

function downloadRadii(traces) {
  const header = 'section_uid,path_uid,wavelength_nm,axis,radius_basis,z_mm,radius_mm,segment,field_basis,solution_basis';
  const text = value => {
    const raw=String(value??'');
    return '"'+(/^[=+\-@\t\r\n]/u.test(raw) ? "'"+raw : raw).replaceAll('"','""')+'"';
  };
  const rows = traces.flatMap(trace=>trace.segments.flatMap((segment,index)=>segment.map(([z,radius])=>
    [text(trace.sectionUid),text(trace.path_uid),trace.wavelength??'',trace.axis,text(trace.width_basis),
      z,radius,index+1,text(trace.field_basis),text(trace.solution_basis)].join(','))));
  downloadBlob('beamweft-beam-radius.csv',new Blob([[header,...rows].join('\r\n')],{type:'text/csv;charset=utf-8'}));
}

export function logRadiusScale(visible,limit) {
  // Decade-aligned logarithmic window over the visible positive radii (mm).
  let low=Infinity;
  for (const trace of visible) for (const part of trace.segments) for (const [,r] of part) if (r>0 && r<low) low=r;
  if (!Number.isFinite(low) || !limit) return null;
  const hi=Math.log10(limit), lo=Math.min(Math.floor(Math.log10(low)*2)/2, hi-1);
  const ticks=[];
  for (let k=Math.floor(lo);k<=Math.ceil(hi);k++) for (const m of [1,2,5]) {
    const value=m*10**k;
    if (Math.log10(value)>=lo-1e-9 && Math.log10(value)<=hi+1e-9) ticks.push(value);
  }
  return {lo,hi,ticks};
}

export default function ChainBeamProfile({scene,busy=false,headingId,outputStates=[],focusRange=null,fill=false}) {
  const ui = useUiText();
  const id = useId();
  const svg = useRef(null);
  const pointer = usePointerGesture(false);
  const [width,setWidth] = useState(900);
  const [measuredHeight,setMeasuredHeight] = useState(252);
  const [scale,setScale] = useState('linear');
  const [frameUid,setFrameUid] = useState(null);
  const [requested,setRequested] = useState(null);
  const [axis,setAxis] = useState('both');
  const [selectedWave,setSelectedWave] = useState('all');
  const [cursor,setCursor] = useState(null);
  const frames = useMemo(()=>beamProfileFrames(scene),[scene]);
  const frame = frames.find(item=>item.uid===frameUid) || frames[0];
  const groups = useMemo(()=>beamProfileWavelengthGroups(frame?.traces||[]),[frame]);
  const bands = useMemo(()=>new Map(groups.map(group=>[group.wavelengthKey,group.wavelength])),[groups]);
  const wave = bands.has(selectedWave) ? selectedWave : 'all';
  const traces = useMemo(()=>(frame?.traces||[]).filter(trace=>
    (axis==='both'||trace.axis===axis)&&(wave==='all'||trace.wavelengthKey===wave)),[frame,axis,wave]);
  const {bounds,view} = useMemo(()=>frame ? beamProfileWindow(frame,requested) :
    {bounds:{start:0,end:1},view:{start:0,end:1}},[frame,requested]);
  const visible = useMemo(()=>visibleBeamProfiles(traces,view),[traces,view]);
  const yLimit = beamProfileRadiusLimit(visible);
  const logScale = scale==='log' ? logRadiusScale(visible,yLimit) : null;
  const height = fill ? Math.max(170,measuredHeight) : 252, left = 66, right = width-22, top = 27, bottom = height-36;
  const plotWidth = right-left, span = view.end-view.start, extent = bounds.end-bounds.start;
  const full = span >= extent*(1-1e-10);
  const sliderValue = full ? 500 : Math.round(1000*(view.start-bounds.start)/(extent-span));
  const zoomLimit = extent/1000;
  const x = z => axialPixel(z,view,left,right);
  const y = logScale
    ? r => bottom - (Math.log10(Math.max(r,10**logScale.lo))-logScale.lo)/((logScale.hi-logScale.lo)||1)*(bottom-top)
    : r => bottom - r/(yLimit||1)*(bottom-top);
  const zTicks = axisTicks(view,Math.max(2,Math.floor(plotWidth/100)));
  const radiusTicks = logScale ? logScale.ticks.map(value=>({z:value*1000,label:showNumber(value*1000)}))
    : yLimit ? axisTicks({start:0,end:yLimit*1000},Math.max(3,Math.round((bottom-top)/55))).ticks : [];
  const focusOffset = focusRange && frame?.offsets.get(focusRange.sectionUid);
  const focusView = focusOffset!==undefined && focusRange && Number.isFinite(focusRange.start) ? (()=>{
    const start=focusRange.start-focusOffset, end=(Number.isFinite(focusRange.end)?focusRange.end:focusRange.start)-focusOffset;
    const pad=Math.max(10,(end-start)*.6);
    return fitInterval(start-pad,Math.min(extent,end-start+2*pad),bounds);
  })() : null;
  const waveLabel = wavelength => wavelength===null ? ui('波长待确认','Wavelength unknown') : showNumber(wavelength)+' nm';
  const labels=curveLabels(beamProfileWavelengthGroups(visible),waveLabel,ui,x,y,{left,right,top,bottom});
  const outputs=outputStates.flatMap(output=>{
    const offset=frame?.offsets.get(output.sectionUid);
    if (offset===undefined || !Number.isFinite(output.z_mm) || !Number.isFinite(output.wavelength_nm) ||
        wave!=='all' && wave!==String(Number(output.wavelength_nm.toPrecision(9)))) return [];
    const z=output.z_mm-offset;
    return z>=view.start && z<=view.end ? [{...output,z}] : [];
  });
  const outputText=output=>waveLabel(output.wavelength_nm)+' · '+outputLabel(output.state,ui)+
    (output.state==='emitting'&&Number.isFinite(output.averagePowerW) ? ' · '+showNumber(output.averagePowerW)+' W '+ui('平均','average') : '')+
    (output.state==='emitting'&&output.fieldAvailable===false ? ' · '+ui('镜后包络待计算','Output envelope unavailable') : '');
  const readings = cursor?.uid===frame?.uid && cursor?.z>=view.start && cursor?.z<=view.end ?
    beamRadiusReadings(visible,cursor.z) : [];

  useLayoutEffect(()=>{
    const element = svg.current;
    if (!element) return;
    const measure=()=>{
      const rect = element.getBoundingClientRect();
      const measured = Math.round(rect.width);
      if (measured>0) setWidth(Math.max(205,measured));
      if (rect.height>0) setMeasuredHeight(Math.round(rect.height));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return ()=>observer.disconnect();
  },[]);

  useLayoutEffect(()=>{
    const element=svg.current;
    if (!element||!frame) return;
    const browse=event=>{
      const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.shiftKey?event.deltaY:0;
      if (!delta || event.ctrlKey || event.metaKey || pointer.active.current) return;
      event.preventDefault();
      const pixels=delta*(event.deltaMode===1?16:event.deltaMode===2?plotWidth:1);
      setRequested(previous=>{
        const {bounds,view}=beamProfileWindow(frame,previous);
        const width=view.end-view.start, extent=bounds.end-bounds.start;
        const isFull=width>=extent*(1-1e-10);
        const span=isFull?extent/4:width;
        const start=isFull?(bounds.start+bounds.end-span)/2:view.start;
        return {uid:frame.uid,...fitInterval(start+pixels/plotWidth*span,span,bounds)};
      });
      setCursor(null);
    };
    element.addEventListener('wheel',browse,{passive:false});
    return ()=>element.removeEventListener('wheel',browse);
  },[frame,plotWidth,pointer.active]);

  function setView(range) {
    if (frame) setRequested({uid:frame.uid,...range});
  }
  function zoom(factor) {
    setCursor(null);
    setView(zoomInterval(view,bounds,Math.max(factor,zoomLimit/span)));
  }
  function shift(start) {
    setCursor(null);
    setView(fitInterval(start,span,bounds));
  }
  function browse(position) {
    const nextSpan=full?extent/4:span;
    setCursor(null);
    setView(fitInterval(bounds.start+(extent-nextSpan)*position/1000,nextSpan,bounds));
  }
  function cursorZ(event) {
    const rect = svg.current.getBoundingClientRect();
    const at = (event.clientX-rect.left)*width/rect.width;
    return at>=left && at<=right ? view.start+(at-left)/plotWidth*span : null;
  }
  function drag(event) {
    if (full || !frame || cursorZ(event)===null) return;
    const start = event.clientX, rect = svg.current.getBoundingClientRect();
    if (pointer.beginDrag(event,svg.current,{
      move(next){shift(view.start-(next.clientX-start)/rect.width*width/plotWidth*span);},
      finish(){},cancel(){setView(view);},
    })) event.preventDefault();
  }
  function navigate(event) {
    if (event.key==='ArrowLeft') full?browse(300):shift(view.start-span/5);
    else if (event.key==='ArrowRight') full?browse(700):shift(view.start+span/5);
    else if (event.key==='+' || event.key==='=') zoom(.5);
    else if (event.key==='-') zoom(2);
    else if (event.key==='Home') {setRequested(null);setCursor(null);}
    else return;
    event.preventDefault();
  }

  return <section className={'chain-beam-profile'+(fill?' fill':'')} aria-labelledby={headingId||id+'-heading'} aria-busy={busy||undefined}>
    <header className="chain-beam-heading">
      <h3 id={headingId||id+'-heading'}>{scene?.focusUid?ui('区段光束半径','Section beam radius'):
        ui('全链路光束半径','Beam radius along the system')}</h3>
      {frame&&<output className="chain-beam-range" data-z-start={view.start} data-z-end={view.end} data-y-max-um={yLimit===null?undefined:yLimit*1000}>
        z {showNumber(view.start)} – {showNumber(view.end)} mm
        {yLimit!==null&&<span>{ui('纵轴','Y axis')} {logScale?showNumber(10**logScale.lo*1000)+' – ':'0 – '}{showNumber(yLimit*1000)} μm{logScale?' · log':''}</span>}
      </output>}
    </header>
    <div className="chain-beam-toolbar" role="group" aria-label={ui('光束半径图操作','Beam radius chart controls')}>
      <div className="chain-beam-zoom">
        <button type="button" disabled={!frame||full} onClick={()=>{setRequested(null);setCursor(null);}}>{ui('全长','Full length')}</button>
        <button type="button" disabled={!frame||full} onClick={()=>zoom(2)} aria-label={ui('缩小半径图轴向范围倍率','Zoom out along z')}>−</button>
        <button type="button" disabled={!frame||span<=zoomLimit*1.001} onClick={()=>zoom(.5)} aria-label={ui('放大半径图轴向范围','Zoom in along z')}>+</button>
        <button type="button" disabled={!focusView} title={ui('把轴向范围对准画布中选中的元件','Zoom the axial range to the optic selected on the canvas')}
          onClick={()=>{setCursor(null);setView(focusView);}}>◎ {ui('所选元件','Selected optic')}</button>
      </div>
      {frames.length>1&&<label>{ui('光路坐标','Path coordinates')}<select value={frame?.uid||''} onChange={e=>{setFrameUid(e.target.value);setCursor(null);}}>
        {frames.map(item=><option key={item.uid} value={item.uid}>{item.label||ui('未命名光路','Unnamed path')}</option>)}
      </select></label>}
      <label>{ui('波长','Wavelength')}<select value={wave} disabled={!bands.size} onChange={e=>setSelectedWave(e.target.value)}>
        <option value="all">{ui('全部','All')}</option>
        {[...bands].map(([key,wavelength])=><option key={key} value={key}>{waveLabel(wavelength)}</option>)}
      </select></label>
      <label>{ui('截面','Plane')}<select value={axis} onChange={e=>setAxis(e.target.value)}>
        <option value="both">T + S</option><option value="tangential">T</option><option value="sagittal">S</option>
      </select></label>
      <label title={ui('对数纵轴可同时看清毫米级泵浦与百微米级腔模','A logarithmic axis shows millimetre pump beams and sub-millimetre cavity modes together')}>
        {ui('纵轴','Y axis')}<select value={scale} onChange={e=>setScale(e.target.value)}>
          <option value="linear">{ui('线性','Linear')}</option><option value="log">{ui('对数','Log')}</option>
        </select></label>
      <button type="button" className="chain-beam-export" disabled={!traces.length}
        aria-label={ui('导出所选半径曲线 CSV','Export selected radius curves to CSV')} onClick={()=>downloadRadii(traces)}>CSV</button>
    </div>
    {!!outputs.length&&<div className="chain-beam-output-readings" aria-label={ui('出光状态','Laser output status')}>
      {outputs.map(output=><span key={output.key} data-output-state={output.state}>
        {outputText(output)} · z {showNumber(output.z)} mm
      </span>)}
    </div>}
    <div className="chain-beam-figure">
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} role="img" tabIndex={0}
        aria-label={ui('光束半径随轴向位置变化，纵轴自动适配可见曲线','Optical beam radius versus axial position, with a vertical scale fitted to visible curves')}
        aria-describedby={id+'-navigation'} className={full?'':'chain-beam-pannable'}
        onPointerDown={drag} onKeyDown={navigate} onPointerLeave={()=>setCursor(null)}
        onPointerMove={event=>{
          if(pointer.active.current||!frame)return;
          const z = cursorZ(event);
          setCursor(z===null?null:{uid:frame.uid,z});
        }}>
        <title>{ui('光束半径随轴向位置变化','Beam radius versus axial position')}</title>
        <text x={left} y={17}>{ui('半径','Radius')} / μm</text>
        <text x={right} y={height-7} textAnchor="end">{zTicks.offset ? `z − ${showNumber(zTicks.offset)} / mm` : 'z / mm'}</text>
        <path className="chain-beam-axes" d={`M${left} ${top}V${bottom}H${right}`}/>
        {zTicks.ticks.map(tick=><g key={tick.z}>
          <path className="chain-beam-grid" d={`M${x(tick.z)} ${top}V${bottom}`}/>
          <text x={x(tick.z)} y={bottom+17} textAnchor="middle">{tick.label}</text>
        </g>)}
        {radiusTicks.map(tick=><g key={tick.z}>
          <path className="chain-beam-grid" d={`M${left} ${y(tick.z/1000)}H${right}`}/>
          <text x={left-7} y={y(tick.z/1000)+4} textAnchor="end">{tick.label}</text>
        </g>)}
        {outputs.map(output=><path key={output.key} className="chain-beam-output-guide" aria-hidden="true"
          data-output-state={output.state} d={`M${x(output.z)} ${top}V${bottom}`}>
          <title>{outputText(output)} · z {showNumber(output.z)} mm</title>
        </path>)}
        {visible.map(trace=><g key={trace.key} className={'chain-beam-curve '+trace.axis}
          data-wavelength-nm={trace.wavelength??undefined} data-field-basis={trace.field_basis}
          style={{color:curveColor(trace.field_basis,trace.wavelength)}}>
          <title>{waveLabel(trace.wavelength)} · {trace.axis==='tangential'?'T':'S'} · {trace.sectionLabel}
            {basisText(trace,ui)}{trace.width_basis==='second_moment'&&trace.field_basis==='solved-field'&&' · D4σ/2'}</title>
          {trace.segments.map((part,i)=>part.length===1
            ? <circle key={i} cx={x(part[0][0])} cy={y(part[0][1])} r="2.5"/>
            : <path key={i} d={displayProfile(part,(yLimit||1)/(bottom-top)*.25)
              .map(([z,r],j)=>(j?'L':'M')+x(z)+' '+y(r)).join('')}/>)}
        </g>)}
        {labels.map(label=><g key={label.key} className="chain-beam-line-label" aria-hidden="true" style={{color:label.color}}>
          <title>{label.label}</title>
          {(Math.abs(label.x-label.anchorX)>7||Math.abs(label.y-label.anchorY)>14)&&<path
            d={`M${label.anchorX} ${label.anchorY}L${label.x} ${label.y+3}`}/>}
          <text x={label.x} y={label.y} textAnchor="middle">{label.text}</text>
        </g>)}
        {!!readings.length&&<path className="chain-beam-cursor" d={`M${x(cursor.z)} ${top}V${bottom}`}/>}
      </svg>
      {yLimit===null&&<div className="chain-beam-empty" role="status">
        {busy ? ui('正在读取光束曲线…','Loading the calculated curves…') :
          ui('此范围没有可显示的光束半径。','No beam radius is available in this range.')}
      </div>}
      {!!readings.length&&<div className="chain-beam-readout" aria-hidden="true">
        <b>z {showNumber(cursor.z)} mm</b>
        {readings.map(reading=><span key={reading.key} style={{'--beam-profile-wave':curveColor(reading.field_basis,reading.wavelength)}}>
          {waveLabel(reading.wavelength)} {reading.axis==='tangential'?'T':'S'} ·{' '}
          {reading.values.map(sample=>(sample.interpolated?'≈':'')+showNumber(sample.value*1000)).join(' / ')} μm
          {basisText(reading,ui)}
        </span>)}
      </div>}
    </div>
    <label className="chain-beam-slider">
      <span>{ui('沿 z 浏览','Browse along z')}</span>
      <input type="range" min="0" max="1000" step="1" value={sliderValue}
        disabled={!frame} onChange={e=>browse(Number(e.target.value))}
        aria-valuetext={`${showNumber(view.start)} – ${showNumber(view.end)} mm`}/>
    </label>
    <footer className="chain-beam-footer">
      <div className="chain-beam-legend" aria-label={ui('波长图例','Wavelength legend')}>
        {groups.filter(group=>wave==='all'||wave===group.wavelengthKey).map(group=><span key={group.key}
          style={{'--beam-profile-wave':group.cavity?cavityModeColor:wavelengthColor(group.wavelength)}}>
          <i aria-hidden="true"/>{waveLabel(group.wavelength)}{group.cavity&&' · '+ui('腔模预览','Cavity mode preview')}
        </span>)}
        {bands.size>0&&<span>{ui('实线 T · 虚线 S','Solid T · Dashed S')}</span>}
      </div>
      <small id={id+'-navigation'}>{full
        ?ui('拖动滑杆可直接查看局部区间。','Drag the slider to inspect a local interval.')
        :ui('拖动图面或滑杆平移，纵轴随可见曲线调整。','Drag the plot or slider to pan. The vertical scale follows visible curves.')}</small>
    </footer>
  </section>;
}
