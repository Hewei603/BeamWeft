import React,{useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useUiText} from '../LanguageContext';
import {CanvasActivity} from './CanvasActivity';
import ChainSpatialIssue from './ChainSpatialIssue';
import ReceiverPowerComparison from './ReceiverPowerComparison';
import {spatialDiagnostic} from './chainRunSummary';
import {svgButton,useAxialGesture} from './usePointerGesture';
import {chainOpticalDragControl,moveChainOptic} from './chainOpticalDrag';
import {chainCamera,zoomChainCamera} from './systemChainModel';
import {axisTicks,displayProfile,profileInView} from './plotViewport';
import {MirrorGlyph,LensBody,ApertureGlyph} from './OpticGlyph';
import ThinLensSymbol from './ThinLensSymbol';
import MaterialGlyph from './MaterialGlyph';
import BeamLight,{cavityModeColor,wavelengthColor} from './BeamLight';
import {opticCaption} from './opticPrescription';
import {opticalMedia} from './opticalMedia';
import {absolutePowerAvailable,pumpInput} from './beamProbe';
import {mirrorOrientation} from './opticSurface';
import {chainAnchorPosition} from './chainOpticalGeometry';
import {layoutCallouts,textWidth} from './calloutLayout';
import {pointOpticPlanes,opticHitZone} from './chainHitZones';
import './SystemChainOpticalPlot.css';

const finite=Number.isFinite;
const number=value=>finite(value)?Number(value.toPrecision(5)).toString():'—';
const short=value=>String(value??'').length>29?String(value).slice(0,27)+'…':String(value??'');
const X_OFFSET=118;
const laneHeight=256,beamHeight=56;
const waveText=(nm,ui)=>finite(nm)&&nm>0?number(nm)+' nm':ui('波长待确认','Wavelength unknown');

function outcouplingLabel(output,ui) {
  const wavelength=waveText(output.wavelength_nm,ui);
  const status={
    pending:ui('镜后待复算','Output needs a run'),
    running:ui('正在复算','Calculating'),
    dark:ui('无出光','No emission'),
    unavailable:ui('出光结果未获得','Output unavailable'),
    emitting:output.fieldAvailable?ui('出耦','Output'):ui('出光 · 包络待计算','Emitting · envelope unavailable'),
  }[output.state];
  return wavelength+' · '+status;
}

function opticName(element,ui){
  const name=String(element.name||element.kind||'').trim();
  const aoi=Number(element.aoi_deg);
  if(element.kind==='mirror'){
    const fold=finite(aoi)&&Math.abs(aoi)>=5?`${Math.round(Math.abs(aoi))}° `:'';
    if(/输出|output|\boc\b/i.test(name))return fold+ui('输出镜','OC');
    if(fold)return fold+(/转折|折镜|fold|dichroic|二向色/i.test(name)?ui('折镜','Fold'):ui('反射镜','Mirror'));
    if(/M\d+/i.test(name)&&name.length<=12)return name;
    return element.radius_mm==null?ui('平面镜','Plane mirror'):ui('曲面镜','Curved mirror');
  }
  if(['lens','thin_lens','thick_lens'].includes(element.kind)){
    const fTag=finite(element.focal_mm)&&Math.abs(element.focal_mm)<1e4?` f${Math.round(element.focal_mm)}`:'';
    if(/准直|collimat/i.test(name))return ui('准直镜','Collimator')+fTag;
    if(/聚焦|focus/i.test(name))return ui('聚焦镜','Focus lens')+fTag;
    return ui('透镜','Lens')+fTag;
  }
  if(element.kind==='matrix')return /调\s*Q|Q[ -]?switch/i.test(name)?ui('Q开关','Q-switch'):/偏振|polari/i.test(name)?ui('偏振器','Polarizer'):/滤片|filter/i.test(name)?ui('滤片','Filter'):ui('等效元件','Equivalent optic');
  const lenTag=finite(element.length_mm)&&element.length_mm>0?` ${Number(element.length_mm.toPrecision(3))}mm`:'';
  const rawMat=String(element.material||element.index_reference?.material||'').trim();
  const crystalMatch=(rawMat||name).match(/\b(?:Nd:YAG|Yb:YAG|Nd:YVO4|Cr4?\+?:YAG|YAG|YVO4|KTP|LBO|BBO|KDP|DKDP|LiNbO3|PPLN|YCOB|KGW|KYW|YLF|Ti:Sapphire|Fused\s*Silica|CaF2|MgF2)\b/i);
  if(crystalMatch)return crystalMatch[0]+lenTag;
  const fallback=rawMat.match(/^[A-Z][A-Za-z0-9]*(?::[A-Za-z0-9]+)?/)?.[0]||name.slice(0,14);
  return fallback+lenTag;
}

function LaneLabels({trains,mid,x,onSelect,receivers=[]}){
  const ui=useUiText();
  const items=trains.flatMap(({section,route})=>{
    const project=route?route.arm:section.project,rows=route?route.rows:section.positions,media=opticalMedia(project?.system?.elements||[],project?.component_context,project?.parts);
    return rows.filter((row,i)=>row.element&&finite(row.start)&&(row.element.kind!=='space'||media[row.index??i]?.region!=='air'||row.element.clear_aperture)).map(row=>({key:section.uid+'/'+(route?.path.uid||'primary')+'/'+row.element.uid,at:x((row.start+row.end)/2),label:opticName(row.element,ui),title:opticCaption(row.element,ui)+' · '+number(row.start)+'–'+number(row.end)+' mm',select:{node:section.uid,path:route?.path.uid||'primary',kind:'element',uid:row.element.uid}}));
  }).concat(trains.flatMap(({section,route})=>{
    if(!route||!finite(route.sourceZ)||!pumpInput(section.project,route.path))return [];
    const uid=route.path.uid;
    return [{key:'source:'+section.uid+'/'+uid,at:x(route.sourceZ),
      label:ui('泵浦','Pump')+' · '+waveText(route.path.wavelength_nm,ui),
      title:(route.path.name||uid)+' · z '+number(route.sourceZ)+' mm',
      select:{node:section.uid,path:uid,kind:'source',uid}}];
  }),receivers).sort((a,b)=>a.at-b.at);
  const ends=[-Infinity,-Infinity,-Infinity,-Infinity];
  const labels=items.map(item=>{
    const width=Math.max(46,Math.min(148,textWidth(item.label,{wide:12,narrow:7,pad:12})));
    const preferred = Math.max(item.at, X_OFFSET + 28 + width / 2);
    let lane=ends.findIndex(end=>end+10<=preferred-width/2);
    if(lane<0)lane=ends.indexOf(Math.min(...ends));
    const center=Math.max(preferred,ends[lane]+10+width/2);
    ends[lane]=center+width/2;
    return {...item,width,lane,center};
  });
  return labels.map(item=>{
    const y=mid-98+item.lane*15;
    return <g key={item.key} className="chain-optical-label" {...svgButton(()=>onSelect?.(item.select))} aria-label={ui('选择 ','Select ')+item.title}>
      <title>{item.title}</title><path d={`M${item.at} ${mid-50}L${item.center} ${y+4}`}/><text className="chain-optical-element-name" x={item.center} y={y} textAnchor="middle">{item.label}</text>
    </g>;
  });
}

function preparedLanes(sections) {
  const groups=new Map();
  for(const section of sections){const key=section.lane??section.component??section.uid;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(section);}
  const lanes=[];
  for(const [key,items] of groups){
    const main={key:'main-'+key,sections:items,branch:false,index:lanes.length,inline:[]};lanes.push(main);
    for(const section of items)for(const route of section.routes||[]){
      if(route.display_lane_hint==='inline')main.inline.push({section,route});
      else lanes.push({key:section.uid+'/'+route.path.uid,sections:[section],section,route,branch:true,local:!finite(route.sourceZ),index:lanes.length,parent:main.key});
    }
  }
  return lanes;
}

function traceList(lane) {
  if(lane.local)return [];
  return lane.sections.flatMap(section=>visibleTraces(section).filter(trace=>
    (trace.path_uid||'primary')===(lane.branch?lane.route.path.uid:'primary')||!lane.branch&&lane.inline.some(item=>item.section.uid===section.uid&&item.route.path.uid===trace.path_uid)).map(trace=>({...trace,node:section.uid})));
}

const visibleTraces=section=>(section.traces||[]).filter(trace=>trace.field_basis!=='conditional-input');

const BeamEnvelopes=React.memo(function BeamEnvelopes({traces,xOrigin,xScale,mid,radiusRange,incidentRadiusRange,projection}) {
  const ui=useUiText();
  const x=z=>(z-xOrigin)*xScale+X_OFFSET;
  return traces.filter(trace=>projection==='both'||trace.axis===projection).map((trace,index)=>{
    const isIncident=Boolean(trace.path_uid&&trace.path_uid!=='primary');
    const activeRange=(isIncident&&incidentRadiusRange)?incidentRadiusRange:radiusRange;
    const y=r=>mid-r/activeRange*beamHeight;
    const segments=(trace.segments||[]).filter(part=>part.length);
    const palette=isIncident?'incident':trace.axis==='sagittal'?'sagittal':'primary';
    const tolerance=activeRange/1500;
    const line=segments.filter(part=>part.length>1).map(part=>displayProfile(part,tolerance));
    const boundary=sign=>line.map(part=>'M'+part.map(([z,r])=>x(z)+','+y(sign*r)).join('L')).join('');
    const preview=trace.field_basis==='cavity-mode';
    const color=preview?cavityModeColor:wavelengthColor(trace.wavelength_nm);
    return <g key={trace.node+'/'+trace.path_uid+'/'+trace.axis+'/'+index} className={'chain-optical-trace '+trace.axis+(preview?' cavity-preview':'')} data-envelope-node={trace.node} data-envelope-path={trace.path_uid||'primary'} data-envelope-axis={trace.axis}
      data-envelope-wavelength={trace.wavelength_nm} data-envelope-basis={trace.field_basis}
      style={{'--chain-beam-color':color,opacity:trace.reference ? .35 : undefined}}>
      <title>{waveText(trace.wavelength_nm,ui)} · {trace.axis} · {trace.reference
        ?ui('上次计算参考 · 当前光路复算中','Previous solution · Updating')
        :preview
        ?ui('腔模预览 · 本征模半径','Cavity mode preview · eigenmode radius')
        :trace.solution_basis==='hot-cavity-mode'
        ?ui('当前出光工况的热腔模 · 高斯半径','Hot-cavity mode at the emission operating point · Gaussian radius')
        :trace.field_basis==='solved-field'
        ?ui('实算横向场 · D4σ/2','Solved transverse field · D4σ/2')+(` · t=${number(trace.time_ns)} ns`)
        :ui('指定光源的计算传播','Calculated propagation of a specified source')}</title>
      {!preview&&<BeamLight widths={segments} x={x} y={y} tolerance={tolerance} palette={palette} color={color}/>}
      {[1,-1].map(sign=><path key={sign} d={boundary(sign)}/>)}
      {segments.filter(part=>part.length===1).flatMap((part,i)=>[1,-1].map(sign=><circle key={i+'/'+sign} cx={x(part[0][0])} cy={y(sign*part[0][1])} r="2.5"/>))}
    </g>;
  });
});

function SamplingMarks({section,center,x,selection,onSelect,dragControl,onDrag}) {
  const ui=useUiText();
  const base={node:section.uid,path:'primary'};
  const tail=dragControl({...base,kind:'terminal',uid:section.positions.at(-1)?.element.uid});
  const marks=(section.planes||[]).filter(plane=>finite(plane.z_mm));
  if(tail&&tail.kind==='element')marks.push({uid:tail.uid,z_mm:tail.value,synthetic:true});
  return marks.map(plane=>{
    const target={...base,kind:plane.synthetic?'element':'plane',uid:plane.uid};
    const terminal=tail?.uid===plane.uid&&tail.kind===target.kind;
    const control=terminal?tail:dragControl(target);
    const choose=()=>onSelect?.(target);
    const selected=selection?.node===target.node&&selection?.uid===target.uid&&selection.kind===target.kind;
    const label=terminal?ui('拖动传播终点，调整末段长度','Drag end to resize free space'):
      control?ui('拖动观察面，不截断光束','Drag sampling plane without clipping the beam'):ui('查看观察面','Inspect observation plane');
    const title=[plane.name,label,'z '+number(plane.z_mm)+' mm'].filter(Boolean).join(' · ');
    return <g key={target.kind+':'+target.uid} className={'chain-optical-plane'+(selected?' selected':'')+(control?' movable':'')}
      data-chain-node={section.uid} data-plane={target.uid}
      {...svgButton(choose,Boolean(control))} aria-label={title}
      onPointerDown={control?event=>onDrag(event,control,choose):undefined}>
      <path pointerEvents="none" d={`M${x(plane.z_mm)} ${center-63}V${center+63}`}/>
      <g transform={`translate(${x(plane.z_mm)} ${center+68})`}>
        {terminal?<path d="M-6 -5L0 0L-6 5M1 -5L7 0L1 5" strokeWidth="2" fill="none"/>:<circle r="4"/>}
        <rect x="-10" y="-10" width="20" height="22" fill="transparent" stroke="none"/>
      </g>
      <title>{title}</title>
    </g>;
  });
}

function OpticalTrain({section,route,planes,mid,x,selection,onSelect,radiusRange,projection,dragControl,onDrag,onPlace,registeredInput=false}) {
  const ui=useUiText(),branch=Boolean(route),path=branch?route.path.uid:'primary';
  const rows=branch?route.rows:section.positions;
  const project=branch?route.arm:section.project;
  const media=opticalMedia(project?.system?.elements||rows.map(row=>row.element),project?.component_context,project?.parts);
  const choose=(kind,uid)=>onSelect?.({node:section.uid,path,kind,uid});
  const active=(kind,uid)=>selection?.node===section.uid&&selection.kind===kind&&selection.uid===uid&&(selection.path||'primary')===path;
  const source=branch?route.sourceZ:section.offset_mm;
  const deferredField=section.deferredFields?.some(item=>item.pathUid===path);
  // Use samples at the exact input plane. A registered join, cavity mode
  // or unknown branch must not look like a local emitter.
  const faces=[];
  if(!registeredInput&&!deferredField&&radiusRange&&finite(source)){
    for(const trace of section.traces){
      if(trace.path_uid!==path||trace.field_basis!=='specified-source'||(projection!=='both'&&trace.axis!==projection))continue;
      const [z,radius]=trace.segments[0]?.[0]||[];
      if(!finite(z)||Math.abs(z-source)>1e-8||!finite(radius)||radius<=0)continue;
      faces.push({axis:trace.axis,radius,extent:Math.min(beamHeight,radius/radiusRange*beamHeight),color:wavelengthColor(trace.wavelength_nm)});
    }
  }
  const referenceInput=!faces.length;
  const extent=faces.reduce((max,face)=>Math.max(max,face.extent),10);
  const inputLabel=deferredField?ui('空间场接口 · 尚无上游横向场','Field interface · upstream transverse field unavailable'):
    referenceInput?ui('输入参考面','Input reference plane'):
      ui('给定截面 · 上游未建模','Specified input · upstream not modeled')+' · '+faces.map(face=>
        (face.axis==='tangential'?'T ':'S ')+number(face.radius*1000)+' µm').join(' / ');
  return <>
    {finite(source)&&<g className={'chain-optical-source'+(referenceInput?' reference':'')+(active('source',path)?' selected':'')}
      data-chain-node={section.uid} data-path-uid={path} data-source-uid={path}
      transform={`translate(${x(source)} ${referenceInput?mid-70:mid})`}
      {...svgButton(()=>choose('source',path))} aria-label={(deferredField?ui('查看空间场接口 ','Inspect field interface '):ui('查看光源与输入面 ','Inspect source and input plane '))+(branch?route.path.name:section.label)}>
      {referenceInput?<><circle r="3"/><rect x="-6" y="-6" width="12" height="12" fill="transparent" stroke="none"/></>
        :<>{faces.map((face,i)=>i>0&&Math.abs(face.extent-faces[0].extent)<.2?null:
          <path key={face.axis} className="chain-source-face" data-radius-mm={face.radius} data-axis={face.axis}
            d={`M5 ${-face.extent}H0V${face.extent}H5`} fill="none" stroke={face.color}
            strokeDasharray={face.axis==='sagittal'?'4 3':undefined}/>)}
          <path d="M-18 -4L-9 0L-18 4Z"/>
          <rect x="-21" y={-extent} width="24" height={2*extent} fill="transparent" stroke="none"/></>}
      <title>{inputLabel} · {number(source)} mm</title>
    </g>}
    {onPlace&&!branch&&!rows.length&&<g className="chain-optical-drop-zone" {...svgButton(()=>onPlace({node:section.uid,path,kind:'source',uid:path}))}
      aria-label={ui('放置第一个元件','Place the first optic')}>
      <rect x={x(source)-12} y={mid-21} width="147" height="42" rx="5"/>
      <text x={x(source)+10} y={mid+4}>{ui('点击放置第一个元件','Click to place the first optic')}</text>
    </g>}
    {rows.map((row,i)=>{
      const {element,start,end}=row;if(!element||!finite(start)||!finite(end))return null;
      const medium=media[row.index??i]||{region:'air'},air=element.kind==='space'&&medium.region==='air'&&!element.clear_aperture;
      const chosen=active('element',element.uid),a=x(start),b=x(end),h=medium.region==='air'?45:55;
      const hit=opticHitZone(planes,start,end,a,b);
      const activate=()=>choose('element',element.uid);
      const movable=!air&&dragControl({node:section.uid,path,kind:'element',uid:element.uid});
      const place=(event)=>{
        const inverse=event?.detail&&event.currentTarget.ownerSVGElement?.getScreenCTM()?.inverse();
        const point=inverse?new DOMPoint(event.clientX,event.clientY).matrixTransform(inverse).x:(a+b)/2;
        onPlace({node:section.uid,path,kind:'element',uid:element.uid},start+(end-start)*(point-a)/(b-a));
      };
      const isDispersionAir = air && /展宽|压缩|光栅|棱镜|色散|stretch|compress|grating|prism|chirp/i.test(`${section.label || ''} ${element.name || ''}`);
      return <g key={element.uid||i} className={'chain-optical-element'+(chosen?' selected':'')+(air?' air-gap':'')+(movable?' movable':'')}
        pointerEvents={!air&&hit.contact?'none':undefined}
        data-chain-node={section.uid} data-path-uid={path} data-element-uid={element.uid} data-start-mm={start} data-end-mm={end}
        {...svgButton(activate,Boolean(movable))} onPointerDown={movable?event=>onDrag(event,movable,activate):undefined}
        aria-label={ui('编辑 ','Edit ')+section.label+' / '+opticCaption(element,ui)} aria-pressed={chosen}>
        <title>{opticCaption(element,ui)} · {number(start)}–{number(end)} mm{movable?ui(' · 拖动调整位置',' · Drag to move'):radiusRange?ui(' · 器件外形为示意',' · Schematic outline'):''}</title>
        {air?<>
          {isDispersionAir && (b - a >= 18) && <g className="chain-optical-grating" pointerEvents="none">
            <rect x={a + 2} y={mid - 42} width={Math.max(14, b - a - 4)} height="84" rx="4" fill="rgba(216,185,138,0.06)" stroke="rgba(216,185,138,0.34)" strokeDasharray="3 3"/>
            <path d={`M${a + (b - a) * 0.28 - 4} ${mid - 26}L${a + (b - a) * 0.28 + 4} ${mid + 26} M${a + (b - a) * 0.72 - 4} ${mid - 26}L${a + (b - a) * 0.72 + 4} ${mid + 26}`} stroke="#d8b98a" strokeWidth="2.2"/>
            <path d={`M${a + (b - a) * 0.28 - 8} ${mid - 16}l4 2 M${a + (b - a) * 0.28 - 6} ${mid}l4 2 M${a + (b - a) * 0.28 - 4} ${mid + 16}l4 2 M${a + (b - a) * 0.72 + 4} ${mid - 16}l4 -2 M${a + (b - a) * 0.72 + 6} ${mid}l4 -2 M${a + (b - a) * 0.72 + 8} ${mid + 16}l4 -2`} stroke="#d8b98a" strokeWidth="1.2" opacity="0.75"/>
            <text x={(a + b) / 2} y={mid - 48} textAnchor="middle" fill="#e6cfa5" fontSize="10" fontWeight="600">{short(section.label || element.name).slice(0, 12)}</text>
          </g>}
          <path className="chain-optical-distance" d={`M${a} ${mid+72}v7m0 -3H${b}m0 -4v7`}/>
          {b-a>55&&<text className="chain-optical-gap-label" x={(a+b)/2} y={mid+68} textAnchor="middle">{number(end-start)} mm</text>}
          <rect className="chain-optical-hit" x={a} y={mid+58} width={Math.max(14,b-a)} height="27"/>
          {onPlace&&b>a&&<rect className="chain-optical-drop-zone" role="button" tabIndex="0"
            onClick={event=>{event.stopPropagation();place(event);}} onKeyDown={event=>{
              if(event.key!=='Enter'&&event.key!==' ')return;event.preventDefault();event.stopPropagation();place();
            }}
            aria-label={ui('放置到 ','Place in ')+element.name} x={a} y={mid-25} width={b-a} height="50" rx="3"/>}
        </>:<>
          {element.kind==='thick_lens'?<LensBody x1={a} x2={b} y={mid} halfHeight={h} element={element} className="bench-glass-body" selected={chosen}/>:
            medium.region!=='air'?<MaterialGlyph x1={a} x2={b} y={mid} halfHeight={h} medium={medium} selected={chosen}/>:
              end>start&&element.kind!=='space'?<rect className="chain-optical-equivalent" x={a} y={mid-h} width={b-a} height={2*h}/>:null}
          {element.kind==='mirror'?<MirrorGlyph x={a} y={mid} halfHeight={h} element={element} orientation={mirrorOrientation(project?.system?.mode,row.index??i)} className="bench-glyph bench-mirror" backing/>:
            ['lens','thin_lens','astigmatic_lens'].includes(element.kind)?<ThinLensSymbol x={a} y={mid} halfHeight={h} focal={element.focal_mm??element.focal_t_mm} className="bench-glyph"/>:
              element.clear_aperture&&medium.region==='air'?<ApertureGlyph x={a} y={mid} halfHeight={h} aperture={element.clear_aperture} axis="tangential" className="bench-glyph"/>:
                end===start?<path className="bench-glyph" d={`M${a} ${mid-h}V${mid+h}`}/>:null}
          <rect className="chain-optical-hit" pointerEvents="fill" x={hit.x} y={mid-h-4} width={hit.width} height={2*h+8}/>
          {chosen&&<text className="chain-optical-selected-position" x={(a+b)/2} y={mid+98} textAnchor="middle">z {number(start)} mm</text>}
        </>}
      </g>;
    })}
  </>;
}

// Geometry and all beam samples arrive from exact-version calculated evidence. This
// component performs presentation transforms only; it never solves a beam.
export default function SystemChainOpticalPlot({scene,wavelengths,spatial,run,selection,onSelect,onDragSelect,graph,beginMove,editingDisabled,onPlace,onCancelPlacement,
  busy=false,onShowReceivers,onShowSystem,outputStates=[],showCavityModes,onShowCavityModes,nudgeable=false}) {
  const ui=useUiText(),svg=useRef(null),shell=useRef(null),clip=useId();
  const pointer=useAxialGesture(false,graph,beginMove);
  const [size,setSize]=useState({width:1000,height:570}),[cameraState,setCameraState]=useState(null),[projection,setProjection]=useState('both');
  const [sharedScale,setSharedScale]=useState(false);
  const [fullscreen,setFullscreen]=useState(false),[expanded,setExpanded]=useState(false),[viewError,setViewError]=useState('');
  const [dragFrame,setDragFrame]=useState(null);
  const sections=scene?.sections||[];
  const lanes=useMemo(()=>preparedLanes(sections),[sections]);
  const zMin=dragFrame?.min??(finite(scene?.bounds?.x_min_mm)?scene.bounds.x_min_mm:0);
  const zMax=dragFrame?.max??(finite(scene?.bounds?.x_max_mm)?scene.bounds.x_max_mm:100);
  const xScale=900/Math.max(100,zMax-zMin),x=z=>(z-zMin)*xScale+X_OFFSET,mid=lane=>124+lane.index*laneHeight;
  const frameKey=(scene?.focusUid||'')+':'+lanes.map(lane=>lane.key).join('|'),camera=cameraState?.key===frameKey?cameraState.camera:null;
  function fitSystem(){setCameraState(null);onShowSystem?.();}
  const setCamera=value=>setCameraState(previous=>({key:frameKey,camera:typeof value==='function'?value(previous?.key===frameKey?previous.camera:null):value}));
  // Extra space above and below the drawing keeps the floating toolbar and legend off the optics.
  const topInset=size.width>=900?68:92;
  const bounds={x:0,y:-topInset,width:Math.max(1060,x(zMax)+84),height:Math.max(320,lanes.length*laneHeight+58)+topInset+54};
  const view=chainCamera(bounds,size,camera);
  const visibleZ={start:(view.x-X_OFFSET)/xScale+zMin,end:(view.x+view.width-X_OFFSET)/xScale+zMin};
  const rangeForTraces=list=>{
    const vals=list.flatMap(trace=>(trace.segments||[]).flatMap(part=>profileInView(part,[],visibleZ).flatMap(segment=>segment.map(point=>point[1]).filter(value=>finite(value)&&value>=0))));
    const widest=vals.reduce((max,value)=>Math.max(max,value),0);
    return widest>0?widest*1.2:1;
  };
  const globalRadiusRange=rangeForTraces(sections.flatMap(section=>visibleTraces(section)));
  const laneScaleFor=traces=>{
    const primaryTraces=traces.filter(t=>!t.path_uid||t.path_uid==='primary');
    const incidentTraces=traces.filter(t=>t.path_uid&&t.path_uid!=='primary');
    const hasMixed=primaryTraces.length>0&&incidentTraces.length>0;
    const pRange=hasMixed?rangeForTraces(primaryTraces):0;
    const iRange=hasMixed?rangeForTraces(incidentTraces):0;
    const dualEligible=hasMixed&&iRange>pRange*2.2;
    if(!sharedScale&&dualEligible)return {primary:pRange,incident:iRange,dual:true,dualEligible:true};
    const r=sharedScale?globalRadiusRange:rangeForTraces(traces);
    return {primary:r,incident:r,dual:false,dualEligible};
  };
  const anyDualScale=lanes.some(lane=>laneScaleFor(traceList(lane)).dualEligible);
  const laneFor=(node,path='primary')=>lanes.find(lane=>lane.branch?lane.section.uid===node&&lane.route.path.uid===path:
    path==='primary'&&lane.sections.some(section=>section.uid===node)||lane.inline.some(item=>item.section.uid===node&&item.route.path.uid===path));
  const rowsFor=(section,lane,path='primary')=>lane.branch?lane.route.rows:path==='primary'?section.positions:section.routes.find(route=>route.path.uid===path)?.rows||[];
  const resolve=at=>{
    const anchor=at&&scene?chainAnchorPosition(scene,at):null;if(!anchor?.valid)return null;
    const section=sections.find(item=>item.uid===at.nodeUid),route=section?.routes.find(item=>item.path.uid===at.pathUid);
    const shared=route?.entrance&&anchor.z_mm>=route.entrance.start;
    const lane=laneFor(at.nodeUid,shared?'primary':at.pathUid||'primary');
    return lane?{x:x(anchor.z_mm),y:mid(lane),z:anchor.z_mm}:null;
  };
  const chosenSection=sections.find(section=>section.uid===selection?.node);
  const dragControl=target=>editingDisabled||onPlace?null:chainOpticalDragControl(scene,target);
  const dragOptic=(event,control,choose)=>{
    let moving=false;
    if(pointer.beginAxis(event,svg.current,control,1/xScale,moveChainOptic,{
      onPress:choose,
      onMove(){
        if(moving)return;
        moving=true;
        setDragFrame({min:zMin,max:zMax});
        onDragSelect?.({node:control.node,path:control.path,kind:control.kind||'element',uid:control.uid});
      },
      onEnd(){setDragFrame(null);},
    }))event.stopPropagation();
  };
  const focus=(target,following=false)=>{
    const chosenSection=sections.find(section=>section.uid===target?.node);
    const chosenLane=laneFor(target?.node,target?.path||'primary');
    if(!chosenSection||!chosenLane)return;
    const rows=chosenLane.local?chosenLane.route.local_rows:rowsFor(chosenSection,chosenLane,target?.path||'primary'),row=rows.find(item=>item.element.uid===target?.uid);
    const plane=chosenSection.planes?.find(item=>item.uid===target?.uid);
    const first=row?.start??plane?.z_mm??chosenSection.x0_mm,last=row?.end??plane?.z_mm??chosenSection.x1_mm;
    const focusX=chosenLane.local?z=>X_OFFSET+z*900/Math.max(100,chosenLane.route.local_rows.at(-1)?.end||0):x;
    const width=Math.max(200,focusX(last)-focusX(first)+120),height=laneHeight+(following?62:0);
    setCamera({x:(focusX(first)+focusX(last))/2,y:mid(chosenLane),scale:Math.min(size.width/width,size.height/height,3)});
  };
  useLayoutEffect(()=>{
    const element=svg.current,resize=()=>{const rect=element.getBoundingClientRect();if(rect.width&&rect.height)setSize(previous=>previous.width===rect.width&&previous.height===rect.height?previous:{width:rect.width,height:rect.height});};
    const observer=new ResizeObserver(resize);observer.observe(element);resize();return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const element=svg.current,wheel=event=>{
      if(pointer.active.current||(!fullscreen&&!expanded&&!event.ctrlKey&&!event.metaKey))return;
      event.preventDefault();const rect=element.getBoundingClientRect();
      const px=(event.clientX-rect.left)/rect.width,py=(event.clientY-rect.top)/rect.height,delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?rect.height:1);
      setCamera(previous=>{const old=chainCamera(bounds,size,previous);return zoomChainCamera(old,Math.exp(-Math.max(-300,Math.min(300,delta))*.003),{x:old.x+px*old.width,y:old.y+py*old.height});});
    };element.addEventListener('wheel',wheel,{passive:false});return ()=>element.removeEventListener('wheel',wheel);
  },[bounds,size,frameKey,fullscreen,expanded]);
  useLayoutEffect(()=>{const changed=()=>setFullscreen(document.fullscreenElement===shell.current);document.addEventListener('fullscreenchange',changed);return ()=>document.removeEventListener('fullscreenchange',changed);},[]);
  useLayoutEffect(()=>{if(!expanded)return;const leave=event=>{if(event.key==='Escape')setExpanded(false);};document.addEventListener('keydown',leave);return ()=>document.removeEventListener('keydown',leave);},[expanded]);
  const pan=event=>{
    if(event.pointerType==='touch'&&!fullscreen&&!expanded)return;
    if(event.target.closest?.('[role="button"]'))return;const start={x:event.clientX,y:event.clientY};
    pointer.beginDrag(event,svg.current,{move:next=>setCamera({x:view.x+view.width/2+(start.x-next.clientX)/view.scale,y:view.y+view.height/2+(start.y-next.clientY)/view.scale,scale:view.scale}),finish(){},cancel(){setCamera(camera);}});
  };
  const navigate=event=>{
    if(event.key==='Escape'&&onPlace){event.preventDefault();event.stopPropagation();onCancelPlacement();return;}
    if(event.target!==svg.current)return;
    // With a movable optic selected, ←/→ nudge it (handled by the workbench); ↑/↓ still pan.
    if(nudgeable&&(event.key==='ArrowLeft'||event.key==='ArrowRight'))return;
    const direction={ArrowLeft:[-.2,0],ArrowRight:[.2,0],ArrowUp:[0,-.2],ArrowDown:[0,.2]}[event.key];
    if(direction)setCamera({x:view.x+view.width*(.5+direction[0]),y:view.y+view.height*(.5+direction[1]),scale:view.scale});
    else if(['+','='].includes(event.key))setCamera(zoomChainCamera(view,1.25));else if(event.key==='-')setCamera(zoomChainCamera(view,.8));else if(event.key==='Home')fitSystem();else return;event.preventDefault();
  };
  const tickStart=Math.max(zMin,(view.x-X_OFFSET)/xScale+zMin),tickEnd=Math.min(zMax,(view.x+view.width-X_OFFSET)/xScale+zMin);
  const ticks=tickEnd>=tickStart?axisTicks({start:tickStart,end:tickEnd},Math.max(3,Math.round(size.width/150))).ticks:[];
  const notes=[...(scene?.issues||[]),...(scene?.gaps||[])];
  const linkedInputs=new Set((scene?.links||[]).filter(link=>link.valid).map(link=>link.to.node+'/'+(link.to.path_uid||'primary')));
  const markerGroups=new Map();
  for(const marker of wavelengths?.markers||[]){const at=resolve(marker.at);if(!at)continue;const key=JSON.stringify([at.x,at.y,marker.wavelengthNm]);
    if(!markerGroups.has(key))markerGroups.set(key,{at,wavelengthNm:marker.wavelengthNm,markers:[]});markerGroups.get(key).markers.push(marker);}
  const wavelengthLabels=new Map();
  for(const group of markerGroups.values()){
    const rank=Math.max(...group.markers.map(marker=>marker.role==='output'?3:marker.role==='receiver'?2:1));
    if(!wavelengthLabels.has(group.wavelengthNm)||wavelengthLabels.get(group.wavelengthNm).rank<rank)wavelengthLabels.set(group.wavelengthNm,{...group,rank});
  }
  const previewLabels=new Map();
  for(const section of sections)for(const trace of visibleTraces(section)){
    const wavelengthNm=trace.wavelength_nm;
    if(!finite(wavelengthNm)||wavelengthNm<=0)continue;
    const segment=trace.segments?.[0],lane=laneFor(section.uid,trace.path_uid||'primary');
    if(!segment?.length || !lane)continue;
    if(trace.field_basis==='cavity-mode'){
      const key=section.uid+'/'+wavelengthNm;
      previewLabels.set(key,{key,at:{x:x((segment[0][0]+segment.at(-1)[0])/2),y:mid(lane)},wavelengthNm,
        text:waveText(wavelengthNm,ui)+' · '+ui('腔模预览','Cavity mode preview'),color:cavityModeColor});
    }else if(!wavelengthLabels.has(wavelengthNm)){
      wavelengthLabels.set(wavelengthNm,{at:{x:x(segment[0][0]),y:mid(lane)},wavelengthNm,markers:[],rank:0});
    }
  }
  const outputLabels=outputStates.flatMap(output=>{
    const lane=laneFor(output.sectionUid);
    if(!lane)return [];
    return [{key:'outlet-'+output.key,at:{x:x(output.z_mm),y:mid(lane)},wavelengthNm:output.wavelength_nm,
      text:outcouplingLabel(output,ui),color:output.state==='emitting'?wavelengthColor(output.wavelength_nm):cavityModeColor,output}];
  });
  const calloutItems=[...wavelengthLabels.values()].map(label=>({...label,key:'wave-'+label.wavelengthNm,
    text:waveText(label.wavelengthNm,ui),color:wavelengthColor(label.wavelengthNm)}))
    .concat([...previewLabels.values()],outputLabels).map(label=>({...label,anchor:label.at.x,width:textWidth(label.text)}));
  const displayWavelengths=[...new Set(calloutItems.map(label=>label.at.y))].flatMap(laneY=>layoutCallouts(
    calloutItems.filter(label=>label.at.y===laneY),
    {left:Math.max(20,view.x+12),right:Math.min(bounds.width-20,view.x+view.width-12),gap:14,rows:3}))
    .map(label=>({...label,labelX:label.x,labelY:label.at.y+116+label.row*16}));
  const toggleFullscreen=async()=>{
    if(expanded){setExpanded(false);return;}try{setViewError('');if(fullscreen)await document.exitFullscreen();else await shell.current.requestFullscreen();}catch{setExpanded(true);}
  };
  const hint=onPlace?ui('点击高亮光路放置 · Esc 取消','Click the highlighted path to place · Esc cancels'):
    fullscreen||expanded?ui('拖元件移动 · 滚轮缩放 · 拖空白平移 · ←/→ 微调所选元件','Drag optics · scroll to zoom · drag background to pan · ←/→ nudge selection'):
    ui('拖元件移动 · Ctrl/⌘ + 滚轮缩放 · 拖空白平移 · ←/→ 微调所选元件','Drag optics · Ctrl/⌘ + wheel to zoom · drag background to pan · ←/→ nudge selection');
  return <section ref={shell} className={'chain-optical-plot'+(expanded?' expanded':'')+(busy?' refreshing':'')} aria-label={ui('整机光学剖面','Integrated optical profile')}>
    <div className="chain-optical-frame">
    <CanvasActivity view={view} focus={target=>focus(target,true)}/>
    <div className="chain-optical-toolbar chain-optical-hud" role="group" aria-label={ui('整机光学视野','Integrated optical view controls')}>
      <button type="button" title={ui('适配整机 (Home)','Fit whole system (Home)')} onClick={fitSystem}><span aria-hidden="true">⤢</span> {ui('整机','Fit')}</button>
      <button type="button" title={ui('定位所选光学对象','Focus selected optic')} disabled={!chosenSection} onClick={()=>focus(selection)}><span aria-hidden="true">◎</span> {ui('定位','Focus')}</button>
      <span className="chain-optical-zoom">
        <button type="button" aria-label={ui('缩小光学剖面','Zoom out optical profile')} title={ui('缩小 (−)','Zoom out (−)')} onClick={()=>setCamera(zoomChainCamera(view,.8))}>−</button><output>{Math.round(view.scale*100)}%</output>
        <button type="button" aria-label={ui('放大光学剖面','Zoom in optical profile')} title={ui('放大 (+)','Zoom in (+)')} onClick={()=>setCamera(zoomChainCamera(view,1.25))}>+</button>
        <button type="button" title={ui('实际比例','Actual size')} onClick={()=>setCamera({x:view.x+view.width/2,y:view.y+view.height/2,scale:1})}>1:1</button>
      </span>
      <label title={ui('切向 / 弧矢包络','Tangential / sagittal envelope')}>{ui('包络','Envelope')}<select value={projection} onChange={event=>setProjection(event.target.value)}><option value="both">T + S</option><option value="tangential">T</option><option value="sagittal">S</option></select></label>
      {sections.some(section=>section.project.system.mode!=='single_pass')&&<label className="chain-optical-mode-toggle">
        <input type="checkbox" checked={showCavityModes} onChange={event=>onShowCavityModes(event.target.checked)}/>
        {ui('腔模预览','Cavity mode preview')}
      </label>}
      {(lanes.length>1||anyDualScale||sharedScale)&&<label className="chain-optical-mode-toggle" title={ui('默认主光束与宽泵浦独立纵轴缩放，避免泵浦锥压扁主激光包络','Default scales narrow main beams independently from wide pump cones')}>
        <input type="checkbox" checked={sharedScale} onChange={event=>setSharedScale(event.target.checked)}/>
        {ui('同比例纵轴','Shared Y scale')}
      </label>}
      <button type="button" className="chain-optical-fullscreen" title={fullscreen||expanded?ui('退出全屏 (Esc)','Exit fullscreen (Esc)'):ui('全屏光路','Fullscreen optics')} onClick={toggleFullscreen}>
        <span aria-hidden="true">{fullscreen||expanded?'⤡':'⛶'}</span> {fullscreen||expanded?ui('退出全屏','Exit fullscreen'):ui('全屏','Fullscreen')}</button>
    </div>
    {viewError&&<p role="status">{viewError}</p>}
    <svg ref={svg} className={dragFrame?'moving-optic':undefined} viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`} role="group" tabIndex={0} aria-label={ui('连续光轴、元件轮廓与已计算光束包络','Continuous optical axes, optic profiles and calculated beam envelopes')} onPointerDown={pan} onKeyDown={navigate}>
      <defs><clipPath id={clip}><rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height}/></clipPath></defs>
      <g clipPath={`url(#${clip})`}>
        {lanes.map(lane=>{
          const center=mid(lane),traces=traceList(lane),first=lane.branch?lane.route.sourceZ:Math.min(...lane.sections.map(section=>section.x0_mm));
          const last=lane.branch?lane.route.endZ:Math.max(...lane.sections.map(section=>section.x1_mm));
          const scaleInfo=laneScaleFor(traces);
          const laneRadiusRange=scaleInfo.primary;
          const incidentRadiusRange=scaleInfo.incident;
          const localLength=lane.local?lane.route.local_rows.at(-1)?.end||0:0;
          const independentLane = !lane.branch && (scene?.components?.length || 0) > 1;
          const laneZMin = lane.local ? 0 : independentLane && finite(first) ? first : zMin;
          const laneZMax = lane.local ? Math.max(100, localLength) : independentLane && finite(last) ? Math.max(last, (finite(first) ? first : 0) + 5) : zMax;
          const laneX = lane.local ? z => X_OFFSET + z * 900 / Math.max(100, localLength) : x;
          const laneTicks = lane.local
            ? axisTicks({start:0,end:Math.max(100,localLength)},6).ticks
            : independentLane
              ? axisTicks({start:laneZMin,end:laneZMax}, Math.max(2, Math.min(6, Math.round((x(laneZMax) - x(laneZMin)) / 110) + 1))).ticks
              : ticks;
          const localRoute=lane.local?{...lane.route,rows:lane.route.local_rows,sourceZ:0,endZ:localLength}:lane.route;
          const title=lane.branch?lane.route.path.name:lane.sections.map(section=>section.label).join(' → ');
          const trains=lane.sections.map(section=>({section,route:lane.branch?localRoute:null})).concat(lane.branch?[]:lane.inline);
          const planes=pointOpticPlanes(trains);
          const wholePath=!lane.branch&&lane.sections.length>1&&lane.sections.every(section=>section.registered);
          return <g key={lane.key} data-optical-lane={lane.key} className={lane.branch?'chain-optical-lane branch':'chain-optical-lane'}>
            <text className="chain-optical-lane-title" x="18" y={center-106}>{wholePath?ui('整机光路','Full optical path'):short(title)}{lane.local?' · '+ui('支路局部坐标，接入位置待确认','Local branch coordinates; join unknown'):lane.branch?' · '+ui('入射支路','incident branch'):''}{independentLane?' · '+ui('独立参考系','Independent reference frame'):''}<title>{title}</title></text>
            <text className="chain-optical-scale-label" x="18" y={center-84}>{traces.length?ui(scaleInfo.dual?'主光半径 / μm':'光束半径 / μm',scaleInfo.dual?'Main radius / μm':'Beam radius / μm')+(lanes.length>1&&!sharedScale?ui(' · 独立纵轴',' · independent Y'):''):busy?ui('正在计算光束包络…','Calculating beam envelopes…'):ui('尚无匹配的包络计算','No matching envelope calculation')}</text>
            {scaleInfo.dual&&<text className="chain-optical-tick" x="18" y={center+80} style={{fill:'#e39bbb'}}>{ui(`泵浦 ±${number(incidentRadiusRange*1000)} μm`,`Pump ±${number(incidentRadiusRange*1000)} μm`)}</text>}
            {laneTicks.map(tick=><g key={tick.z}><path className="chain-optical-grid" d={`M${laneX(tick.z)} ${center-62}V${center+56}`}/><text className="chain-optical-tick" x={laneX(tick.z)} y={center+94} textAnchor="middle">{tick.label}</text></g>)}
            {[-1,0,1].map(sign=><g key={sign}><path className={sign?'chain-optical-grid':'chain-optical-axis'} d={`M${laneX(laneZMin)} ${center-sign*beamHeight}H${laneX(laneZMax)}`}/>
              <text className="chain-optical-tick" x="92" y={center-sign*beamHeight+4} textAnchor="end">{traces.length?number(sign*laneRadiusRange*1000):sign?'—':'0'}</text></g>)}
            <text className="chain-optical-axis-label" x={lane.local?X_OFFSET+900:laneX(laneZMax)+26} y={center+(lane.local?112:94)} textAnchor={lane.local?'end':'start'}>{lane.local?'z local / mm':'z / mm'}</text>
            {finite(first)&&finite(last)&&<path className="chain-optical-axis-extent" d={`M${x(first)} ${center}H${x(last)}`}/>}
            {lane.sections.map(section=><OpticalTrain planes={planes} key={section.uid} section={section} route={lane.branch?localRoute:null} mid={center} x={laneX} selection={selection} onSelect={onSelect}
              projection={projection} radiusRange={traces.length?laneRadiusRange:null} dragControl={dragControl} onDrag={dragOptic} onPlace={onPlace} registeredInput={linkedInputs.has(section.uid+'/'+(localRoute?.path.uid||'primary'))}/>)}
            {!lane.branch&&lane.inline.map(({section,route})=><OpticalTrain planes={planes} key={section.uid+'/'+route.path.uid} section={section} route={route} mid={center} x={x} selection={selection} onSelect={onSelect}
              projection={projection} radiusRange={traces.length?incidentRadiusRange:null} dragControl={dragControl} onDrag={dragOptic} onPlace={onPlace} registeredInput={linkedInputs.has(section.uid+'/'+route.path.uid)}/>)}
            {traces.length>0&&<BeamEnvelopes traces={traces} xOrigin={zMin} xScale={xScale} mid={center} radiusRange={laneRadiusRange} incidentRadiusRange={incidentRadiusRange} projection={projection}/>}
            <LaneLabels mid={center} x={laneX} onSelect={onSelect} trains={trains}
              receivers={(wavelengths?.markers||[]).filter(marker=>marker.role==='receiver'&&marker.at?.planeUid&&laneFor(marker.at.nodeUid,marker.at.pathUid||'primary')===lane).map(marker=>{const at=resolve(marker.at);return at&&{key:'receiver-'+marker.key,at:at.x,label:ui('接收面','Receiver'),title:marker.channelUid+' · '+marker.wavelengthNm+' nm',select:{node:marker.at.nodeUid,path:marker.at.pathUid||'primary',kind:'plane',uid:marker.at.planeUid}};}).filter(Boolean)}/>
            {!lane.branch&&lane.sections.map(section=><SamplingMarks key={section.uid} section={section} center={center} x={x}
              selection={selection} onSelect={onSelect} dragControl={dragControl} onDrag={dragOptic}/> )}
            {lane.branch&&finite(lane.route.entrance?.start)&&<path className="chain-optical-branch-join" d={`M${x(lane.route.entrance.start)} ${center}C${x(lane.route.entrance.start)+25} ${center-60},${x(lane.route.entrance.start)+25} ${mid(lanes.find(item=>item.key===lane.parent))+60},${x(lane.route.entrance.start)} ${mid(lanes.find(item=>item.key===lane.parent))}`}><title>{ui('接入共用元件；支路纵向分轨仅用于排版','Joins the shared optic; vertical branch separation is presentational')}</title></path>}
          </g>;
        })}
        {(scene?.links||[]).filter(link=>link.valid).map(link=>{
          const a=resolve({nodeUid:link.from.node,pathUid:link.from.path_uid,planeUid:link.from.plane_uid}),b=resolve({nodeUid:link.to.node,pathUid:link.to.path_uid,planeUid:link.to.plane_uid});if(!a||!b)return null;
          return <g key={link.uid} className="chain-optical-registration"><path d={Math.abs(a.y-b.y)<1?`M${a.x-4} ${a.y-8}V${a.y+8}M${b.x+4} ${b.y-8}V${b.y+8}`:`M${a.x} ${a.y}C${a.x+30} ${a.y},${b.x+30} ${b.y},${b.x} ${b.y}`}/><title>{ui('已登记实体连接','Registered physical connection')} · {link.basis}</title></g>;
        })}
        {(wavelengths?.guides||[]).map((guide,index)=>{const a=resolve(guide.from),b=resolve(guide.to);if(!a||!b)return null;const dy=24+(index%3)*10;return <g key={guide.key} className="chain-optical-wave-transfer" style={{'--chain-wavelength-color':wavelengthColor(guide.wavelengthNm)}}><path d={`M${a.x} ${a.y+dy}C${a.x+25} ${a.y+dy+16},${b.x-25} ${b.y+dy+16},${b.x} ${b.y+dy}`}/><title>{guide.channelUid} · {guide.wavelengthNm} nm · {ui('已保存波形传递；不代表空间包络','Saved waveform transfer; this is not a spatial beam envelope')}</title></g>;})}
        {[...markerGroups.values()].filter(group=>group.markers.some(marker=>marker.role==='output'||marker.role==='receiver')).map(group=>
          <g key={group.markers[0].key} className="chain-optical-wavelength" data-waveform-wavelength={group.wavelengthNm}
            data-waveform-role={group.markers.some(marker=>marker.role==='output')?'output':'receiver'}
            style={{'--chain-wavelength-color':wavelengthColor(group.wavelengthNm)}}>
            <circle cx={group.at.x} cy={group.at.y} r="4"/><title>{group.wavelengthNm} nm · {ui('已求解波形','Computed waveform')} · {group.markers.map(marker=>'#'+marker.studyRunId).join(', ')}</title>
          </g>)}
        {displayWavelengths.map(({key,at,labelX,labelY,wavelengthNm,markers,text,color,output})=><g key={key} className="chain-optical-wavelength"
          data-wavelength-label={wavelengthNm} data-outcoupling-state={output?.state} style={{'--chain-wavelength-color':color}}>
          {(!output||output.state==='emitting')&&<circle cx={at.x} cy={at.y} r="3"/>}
          <path d={`M${at.x} ${at.y+100}L${labelX} ${labelY-12}`}/>
          <text x={labelX} y={labelY} textAnchor="middle">{text}</text>
          <title>{text}{markers?.length?' · '+ui('归档波形','Archived waveform')+' · '+markers.map(marker=>marker.channelUid+' #'+marker.studyRunId).join(', '):''}
            {finite(output?.averagePowerW)?' · '+ui('平均功率','Average power')+' '+number(output.averagePowerW)+' W':''}</title>
        </g>)}
        {!sections.length&&<text x="70" y="130" className="chain-optical-empty">{ui('添加实体光路，或打开包含光路的系统版本。','Add an optical layout or open a system revision containing one.')}</text>}
      </g>
    </svg>
    <div className="chain-optical-legend chain-optical-hud bottom" aria-label={ui('图例','Legend')}>
      <span>━ T {ui('切向','tangential')}</span><span>┄ S {ui('弧矢','sagittal')}</span><span>┄ {ui('波形传递','waveform transfer')}</span>
      {showCavityModes&&sections.some(section=>section.cavityModes?.length>0)&&<span className="chain-optical-cavity-key">━ {ui('腔模预览','Cavity mode preview')}</span>}
      <span className="chain-optical-info" title={ui('包络来自指定光源传播、腔模或已求解的横向场。彩点和虚线标记已计算的波长通道；颜色表示波长，不代表功率。','Envelopes show propagated sources, cavity modes, or solved transverse fields. Colored markers and dashed links identify computed wavelength channels; color encodes wavelength, not power.')}>ⓘ</span>
      <span className="chain-optical-hint">{hint}</span>
    </div>
    {busy&&<span className="chain-optical-loading" role="status">{ui('正在更新光束包络…','Updating beam envelopes…')}</span>}
    </div>
    {sections.some(section=>section.deferredFields?.length>0)&&<p className="chain-optical-note">{ui('部分接口尚无上游横向场，因此没有绘制对应的光束包络。','Some interfaces have no upstream transverse field, so their beam envelopes are unavailable.')}</p>}
    {spatial&&<details className="chain-optical-issues">
      <summary>{ui('横向场复算','Transverse-field calculation')} · {spatial.status==='completed'?ui('已完成','Completed'):
        spatial.status==='partial'?ui('部分完成','Partial'):ui('受阻','Blocked')}</summary>
      <p>{ui('在上游激光脉冲峰值时刻求解。横向场半径使用 D4σ/2。','Evaluated at the upstream laser pulse peak. Transverse radii are D4σ/2.')}</p>
      {(spatial.receivers||[]).map(row=>{
        const section=sections.find(item=>item.uid===row.node_uid);
        const plane=section?.planes.find(item=>item.uid===row.field?.plane?.plane_uid);
        return <div key={row.uid} data-spatial-receiver={row.uid}>
          <p><strong>{plane?.name||section?.label||row.node_uid}</strong> · {number(row.wavelength_nm)} nm ·
            {' '}T {number(row.field?.radii_mm?.tangential)} / S {number(row.field?.radii_mm?.sagittal)} mm ·
            {' '}{absolutePowerAvailable(spatial)?number(row.field?.power_w)+' W':ui('相对光强','Relative intensity')} · t = {number(row.time_ns)} ns
            {absolutePowerAvailable(spatial)&&finite(row.field?.grid_peak_w_per_mm2)&&' · '+ui('网格峰值 ','Grid peak ')+number(row.field.grid_peak_w_per_mm2*100)+' W/cm²'}</p>
          <ReceiverPowerComparison row={row}/>
        </div>;
      })}
      {!fullscreen&&!expanded&&(spatial.field_record_id||run?.preview)&&spatial.receivers?.length>0&&<button type="button" className="chain-return" onClick={onShowReceivers}>
        {ui('查看接收面光斑','Go to receiver spot')}</button>}
      {spatial.grid_convergence?.passed&&<p>{ui('网格加密核验通过，光斑与功率的最大相对变化','Grid refinement passed, maximum relative change in radius and power')}
        {' '}{number(100*spatial.grid_convergence.max_relative_change)}%</p>}
      {(spatial.issues||[]).map((item,index)=>{
        const issue=spatialDiagnostic(item,run,graph);
        if(item.message===`阶段 ${item.uid} 尚无可用计算结果。`)
          issue.message=ui('本阶段未产生可传播的光场。可在仿真结果中查看缺失的输入。','This stage produced no field to propagate. Check the run summary for missing inputs.');
        return <ChainSpatialIssue key={item.uid+'-'+index} issue={issue}/>;
      })}
    </details>}
    {notes.length>0&&<details className="chain-optical-issues"><summary>{ui('空间登记与证据提示','Spatial registration and evidence notes')} · {notes.length}</summary>{notes.map((issue,index)=><p key={index}>{typeof issue==='string'?issue:ui(issue.message||JSON.stringify(issue),issue.message_en||issue.message||JSON.stringify(issue))}</p>)}</details>}
  </section>;
}
