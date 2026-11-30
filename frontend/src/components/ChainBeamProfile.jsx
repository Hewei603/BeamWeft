import React,{useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useUiText} from '../LanguageContext';
import {downloadBlob} from './downloadFile';
import {axialPixel,axisTicks,displayProfile,fitInterval,zoomInterval} from './plotViewport';
import {usePointerGesture} from './usePointerGesture';
import {beamProfileFrames,beamProfileRadiusLimit,beamProfileWindow,beamRadiusReadings,visibleBeamProfiles} from './chainBeamProfileData.js';
import './ChainBeamProfile.css';

const showNumber=value=>Number(value.toPrecision(5)).toString();
const baseColor=nm=>nm===null?'#c4d3db':nm<=420?'#bca2ff':nm>=480&&nm<=580?'#85e6a5':
  nm>=700&&nm<900?'#f1b77e':nm>=900&&nm<1100?'#76dcd2':nm>=1100?'#eab2da':'#99c0ff';
const alternateColors=['#ffe08a','#9ed1ff','#ffa4a4','#c7d789','#bc9dc9'];

function wavelengthLegend(traces) {
  const wavebands = [...new Map(traces.map(trace=>[trace.wavelengthKey,trace.wavelength]))]
    .sort((a,b)=>(a[1]??Infinity)-(b[1]??Infinity));
  const used = new Set();
  return new Map(wavebands.map(([key,wavelength],i)=>{
    const preferred = baseColor(wavelength);
    const color = used.has(preferred) ? alternateColors.find(entry=>!used.has(entry)) ||
      `hsl(${Math.round(i*137.5)%360}deg 79% 74%)` : preferred;
    used.add(color);
    return [key,{wavelength,color}];
  }));
}

function downloadRadii(traces) {
  const header = 'section_uid,path_uid,wavelength_nm,axis,radius_basis,z_mm,radius_mm,segment';
  const text = value => {
    const raw=String(value??'');
    return '"'+(/^[=+\-@\t\r\n]/u.test(raw) ? "'"+raw : raw).replaceAll('"','""')+'"';
  };
  const rows = traces.flatMap(trace=>trace.segments.flatMap((segment,index)=>segment.map(([z,radius])=>
    [text(trace.sectionUid),text(trace.path_uid),trace.wavelength??'',trace.axis,text(trace.width_basis),
      z,radius,index+1].join(','))));
  downloadBlob('beamweft-beam-radius.csv',new Blob([[header,...rows].join('\r\n')],{type:'text/csv;charset=utf-8'}));
}

export default function ChainBeamProfile({scene,busy=false,headingId}) {
  const ui = useUiText();
  const id = useId();
  const svg = useRef(null);
  const pointer = usePointerGesture(false);
  const [width,setWidth] = useState(900);
  const [frameUid,setFrameUid] = useState(null);
  const [requested,setRequested] = useState(null);
  const [axis,setAxis] = useState('both');
  const [selectedWave,setSelectedWave] = useState('all');
  const [cursor,setCursor] = useState(null);
  const frames = useMemo(()=>beamProfileFrames(scene),[scene]);
  const frame = frames.find(item=>item.uid===frameUid) || frames[0];
  const bands = useMemo(()=>wavelengthLegend(frame?.traces||[]),[frame]);
  const wave = bands.has(selectedWave) ? selectedWave : 'all';
  const traces = useMemo(()=>(frame?.traces||[]).filter(trace=>
    (axis==='both'||trace.axis===axis)&&(wave==='all'||trace.wavelengthKey===wave)),[frame,axis,wave]);
  const {bounds,view} = useMemo(()=>frame ? beamProfileWindow(frame,requested) :
    {bounds:{start:0,end:1},view:{start:0,end:1}},[frame,requested]);
  const visible = useMemo(()=>visibleBeamProfiles(traces,view),[traces,view]);
  const yLimit = beamProfileRadiusLimit(visible);
  const height = 252, left = 66, right = width-22, top = 27, bottom = height-36;
  const plotWidth = right-left, span = view.end-view.start, extent = bounds.end-bounds.start;
  const full = span >= extent*(1-1e-10);
  const sliderValue = full ? 500 : Math.round(1000*(view.start-bounds.start)/(extent-span));
  const zoomLimit = extent/1000;
  const x = z => axialPixel(z,view,left,right);
  const y = r => bottom - r/(yLimit||1)*(bottom-top);
  const zTicks = axisTicks(view,Math.max(2,Math.floor(plotWidth/100)));
  const radiusTicks = yLimit ? axisTicks({start:0,end:yLimit*1000},4).ticks : [];
  const waveLabel = wavelength => wavelength===null ? ui('波长待确认','Wavelength unknown') : showNumber(wavelength)+' nm';
  const readings = cursor?.uid===frame?.uid && cursor?.z>=view.start && cursor?.z<=view.end ?
    beamRadiusReadings(visible,cursor.z) : [];

  useLayoutEffect(()=>{
    const element = svg.current;
    if (!element) return;
    const measure=()=>{
      const measured = Math.round(element.getBoundingClientRect().width);
      if (measured>0) setWidth(Math.max(205,measured));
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

  return <section className="chain-beam-profile" aria-labelledby={headingId||id+'-heading'} aria-busy={busy||undefined}>
    <header className="chain-beam-heading">
      <h3 id={headingId||id+'-heading'}>{ui('全链路光束半径','Beam radius along the system')}</h3>
      {frame&&<output className="chain-beam-range" data-z-start={view.start} data-z-end={view.end} data-y-max-um={yLimit===null?undefined:yLimit*1000}>
        z {showNumber(view.start)} – {showNumber(view.end)} mm
        {yLimit!==null&&<span>{ui('纵轴','Y axis')} 0 – {showNumber(yLimit*1000)} μm</span>}
      </output>}
    </header>
    <div className="chain-beam-toolbar" role="group" aria-label={ui('光束半径图操作','Beam radius chart controls')}>
      <div className="chain-beam-zoom">
        <button type="button" disabled={!frame||full} onClick={()=>{setRequested(null);setCursor(null);}}>{ui('全长','Full length')}</button>
        <button type="button" disabled={!frame||full} onClick={()=>zoom(2)} aria-label={ui('缩小半径图轴向范围倍率','Zoom out along z')}>−</button>
        <button type="button" disabled={!frame||span<=zoomLimit*1.001} onClick={()=>zoom(.5)} aria-label={ui('放大半径图轴向范围','Zoom in along z')}>+</button>
      </div>
      {frames.length>1&&<label>{ui('光路坐标','Path coordinates')}<select value={frame?.uid||''} onChange={e=>{setFrameUid(e.target.value);setCursor(null);}}>
        {frames.map(item=><option key={item.uid} value={item.uid}>{item.label||ui('未命名光路','Unnamed path')}</option>)}
      </select></label>}
      <label>{ui('波长','Wavelength')}<select value={wave} disabled={!bands.size} onChange={e=>setSelectedWave(e.target.value)}>
        <option value="all">{ui('全部','All')}</option>
        {[...bands].map(([key,band])=><option key={key} value={key}>{waveLabel(band.wavelength)}</option>)}
      </select></label>
      <label>{ui('截面','Plane')}<select value={axis} onChange={e=>setAxis(e.target.value)}>
        <option value="both">T + S</option><option value="tangential">T</option><option value="sagittal">S</option>
      </select></label>
      <button type="button" className="chain-beam-export" disabled={!traces.length}
        aria-label={ui('导出所选半径曲线 CSV','Export selected radius curves to CSV')} onClick={()=>downloadRadii(traces)}>CSV</button>
    </div>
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
        {visible.map(trace=><g key={trace.key} className={'chain-beam-curve '+trace.axis}
          data-wavelength-nm={trace.wavelength??undefined} style={{color:bands.get(trace.wavelengthKey)?.color}}>
          <title>{waveLabel(trace.wavelength)} · {trace.axis==='tangential'?'T':'S'} · {trace.sectionLabel}
            {trace.field_basis==='solved-field'&&' · D4σ/2'}</title>
          {trace.segments.map((part,i)=>part.length===1
            ? <circle key={i} cx={x(part[0][0])} cy={y(part[0][1])} r="2.5"/>
            : <path key={i} d={displayProfile(part,(yLimit||1)/(bottom-top)*.25)
              .map(([z,r],j)=>(j?'L':'M')+x(z)+' '+y(r)).join('')}/>)}
        </g>)}
        {!!readings.length&&<path className="chain-beam-cursor" d={`M${x(cursor.z)} ${top}V${bottom}`}/>}
      </svg>
      {yLimit===null&&<div className="chain-beam-empty" role="status">
        {busy ? ui('正在读取光束曲线…','Loading the calculated curves…') :
          ui('此范围没有可显示的光束半径。','No beam radius is available in this range.')}
      </div>}
      {!!readings.length&&<div className="chain-beam-readout" aria-hidden="true">
        <b>z {showNumber(cursor.z)} mm</b>
        {readings.map(reading=><span key={reading.wavelengthKey+'/'+reading.axis} style={{color:bands.get(reading.wavelengthKey)?.color}}>
          {waveLabel(reading.wavelength)} {reading.axis==='tangential'?'T':'S'} ·{' '}
          {reading.values.map(sample=>(sample.interpolated?'≈':'')+showNumber(sample.value*1000)).join(' / ')} μm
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
        {[...bands].filter(([key])=>wave==='all'||wave===key).map(([key,band])=><span key={key} style={{'--beam-profile-wave':band.color}}>
          <i aria-hidden="true"/>{waveLabel(band.wavelength)}
        </span>)}
        {bands.size>0&&<span>{ui('实线 T · 虚线 S','Solid T · Dashed S')}</span>}
      </div>
      <small id={id+'-navigation'}>{full
        ?ui('拖动滑杆可直接查看局部区间。','Drag the slider to inspect a local interval.')
        :ui('拖动图面或滑杆平移，纵轴随可见曲线调整。','Drag the plot or slider to pan. The vertical scale follows visible curves.')}</small>
    </footer>
  </section>;
}
