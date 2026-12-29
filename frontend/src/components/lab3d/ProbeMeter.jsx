import React,{useEffect,useRef,useState} from 'react';
import {useUiText} from '../../LanguageContext';
import {nearestProbeZ,probeDistance,readProbe} from '../beamProbe';
import './ProbeMeter.css';

const finite=Number.isFinite;
const number=value=>finite(value)?String(Number(value.toPrecision(6))):'—';

function ProbeReadout({channel,z,stale,ui}) {
  const sample=readProbe(channel,z,stale);
  if(!sample)return <span role="status">{ui('等待当前版本的计算','Waiting for this revision')}</span>;
  const name=basis=>basis==='second_moment'?'D4σ/2':basis==='gaussian'?'1/e²':
    basis==='equivalent'?ui('等效','equiv.'):basis==='clipped'?ui('受限','clipped'):'';
  const common=sample.basis===sample.otherBasis?name(sample.basis):'';
  const axis=(value,basis)=>{
    const reading=value.kind==='multiple'?ui('界面多值','Multiple values'):number(value.value*1000);
    return [common?'':name(basis),reading].filter(Boolean).join(' ');
  };
  const values=finite(sample.t.value)||finite(sample.s.value);
  return <>
    <span>{sample.interpolated?'≈ ':''}{ui('半径','Radius')} {common} · T {axis(sample.t,sample.basis)} / S {axis(sample.s,sample.otherBasis)}{values?' μm':''}</span>
    {!values&&<span>{ui('本截面无唯一采样','No unique sample here')}</span>}
    {finite(sample.power)&&<span>{number(sample.power)} W</span>}
    {finite(sample.peak)&&<span>{ui('网格峰值','Grid peak')} {number(100*sample.peak)} W/cm²</span>}
    {sample.relativePower&&sample.basis==='second_moment'&&<span>{ui('相对光强','Relative intensity')}</span>}
    {finite(sample.time)&&<span>t {number(sample.time)} ns</span>}
  </>;
}

export default function ProbeMeter({scene,viewer,view,selectedKey}) {
  const ui=useUiText();
  const [cursor,setCursor]=useState(null);
  const drag=useRef(null),marker=useRef(null);
  const choices=scene.channels.filter(c=>finite(c.start)&&finite(c.end)&&c.end>=c.start&&(c.status!=='missing'||c.launch));
  const selected=scene.items.find(item=>item.key===selectedKey);
  const channel=choices.find(row=>row.key===cursor?.key);
  const pump=choices.find(row=>row.pump);
  const source=pump||choices.find(row=>row.mode==='incident'&&row.launch)||choices.find(row=>row.launch);
  const z=channel&&probeDistance(channel,cursor.z);
  const move=position=>setCursor({key:channel.key,z:probeDistance(channel,position)});
  useEffect(()=>{
    const table=viewer.current;
    if(!channel||!table)return;
    table.setProbe(channel,z,marker.current);
    return ()=>table.setProbe(null);
  },[channel,z,view,viewer]);
  if(!choices.length)return null;
  function show(row,position) {
    setCursor({key:row.key,z:probeDistance(row,position)});
  }
  function toggle(){
    if(channel)return setCursor(null);
    const row=choices.find(c=>c.key===selectedKey)||choices.find(c=>c.pathUid===selected?.pathUid)||choices[0];
    show(row,selected?.z);
  }
  function focus(row){
    show(row,row.start);
    viewer.current?.focusChannel(row);
  }
  function down(e){
    if(e.button!==0)return;
    const rect=e.currentTarget.parentElement.getBoundingClientRect();
    const grip=e.currentTarget.getBoundingClientRect();
    drag.current={id:e.pointerId,initial:z,x:e.clientX-grip.left-grip.width/2+rect.left,y:e.clientY-grip.top-grip.height/2+rect.top};
    e.currentTarget.setPointerCapture(e.pointerId);
    e.stopPropagation();
  }
  function slide(e){
    const start=drag.current;
    if(start?.id!==e.pointerId)return;
    move(nearestProbeZ(viewer.current?.probeSegments()||[],e.clientX-start.x,e.clientY-start.y,z));
  }
  function cancel(){
    const start=drag.current;
    drag.current=null;
    if(start)move(start.initial);
  }
  const profile=channel?.axes?.tangential?.measurements;
  const step=channel?(channel.end-channel.start)/200:0;
  const adjacent=sign=>profile?.reduce((best,item)=>{
    const value=item.z_mm+(channel.offset||0);
    return sign*(value-z)>1e-9&&(!finite(best)||sign*(value-best)<0)?value:best;
  },undefined);
  const originLabel=pump?ui('定位泵浦','Find pump'):source?.mode==='incident'?ui('定位入射光','Find input'):ui('定位光源','Find source');
  const probeLabel=ui('观察探针','Probe');
  const help=ui('沿光路拖动查看截面，不改工程。≈ 为采样间插值，功率密度只显示实算网格值。','Drag to inspect a section without editing. ≈ marks interpolation. Density requires a solved grid.');
  return <>
    {channel&&<button type="button" ref={marker} className="bw-probe-marker" title={help} aria-label={ui('拖动虚拟观察面','Slide virtual observation plane')}
      onPointerDown={down} onPointerMove={slide} onPointerCancel={cancel}
      onPointerUp={e=>{slide(e);drag.current=null;}} onLostPointerCapture={()=>{drag.current=null;}}
      onKeyDown={e=>{
        if(e.key==='Escape'){e.preventDefault();if(drag.current)cancel();else setCursor(null);}
        else if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();move(z+(e.key==='ArrowRight'?step:-step));}
      }}>
      <span/><i/>
    </button>}
    <div className="bw-probe-meter" data-open={!!channel}>
      <div className="bw-probe-bar">
        <button type="button" onClick={toggle} aria-pressed={!!channel} title={help}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="M10 0v6m0 8v6M0 10h6m8 0h6"/></svg>
          {probeLabel}
        </button>
        {source&&<button type="button" onClick={()=>focus(source)} title={source.label+' · '+number(source.wavelength)+' nm'}>
          <i style={{background:source.color}}/>{originLabel}
        </button>}
        {channel&&<button className="bw-probe-close" type="button" aria-label={ui('关闭观察探针','Close probe')} onClick={()=>setCursor(null)}>×</button>}
      </div>
      {channel&&<>
        <div className="bw-probe-line">
          <select value={channel.key} aria-label={ui('探针光路','Probe path')} onChange={event=>{
            const chosen=choices.find(c=>c.key===event.target.value);
            if(chosen)show(chosen);
          }}>{choices.map(row=><option key={row.key} value={row.key}>{number(row.wavelength)} nm · {row.label}</option>)}</select>
          <output>z {number(z)} mm</output>
        </div>
        <div className="bw-probe-line">
          {!!profile?.length&&<button type="button" title={ui('上一实算截面','Previous solved sample')} disabled={!finite(adjacent(-1))} onClick={()=>move(adjacent(-1))}>‹</button>}
          <input type="range" min={channel.start} max={channel.end} step={step||1} value={z} disabled={!step}
            onChange={e=>move(Number(e.target.value))} aria-label={ui('探针位置 / mm','Probe position / mm')}/>
          {!!profile?.length&&<button type="button" title={ui('下一实算截面','Next solved sample')} disabled={!finite(adjacent(1))} onClick={()=>move(adjacent(1))}>›</button>}
        </div>
        <div className="bw-probe-values" title={help}>
          <ProbeReadout channel={channel} z={z} stale={scene.stale} ui={ui}/>
        </div>
      </>}
    </div>
  </>;
}
