import React,{useLayoutEffect,useRef,useState} from 'react';
import {useUiText} from '../LanguageContext';
import {usePointerGesture,svgButton} from './usePointerGesture';
import {portsOf} from './layoutSelections';
import {boundingBox,chainBoxes,chainCamera,chainPathGeometry,chainPlaneX,interLayoutTransfers,zoomChainCamera} from './systemChainModel';

const short=value=>String(value??'').length>22?String(value).slice(0,20)+'…':String(value??'');
const num=value=>Number.isFinite(value)?Number(value.toPrecision(6)):'—';
const statusLabel=(status,ui)=>ui(({completed:'已完成',partial:'部分完成',failed:'失败',blocked:'受阻',needs_input:'需补参数',converged:'已收敛'})[status]||status,
  ({completed:'Completed',partial:'Partial',failed:'Failed',blocked:'Blocked',needs_input:'Needs input',converged:'Converged'})[status]||status);

function OpticSymbol({element}) {
  if(element.kind==='space')return <rect x="-22" y="-11" width="44" height="22" rx="3" className="chain-medium"/>;
  if(element.kind==='mirror')return <><path d="M-8 -20L8 20"/><path d="M-13 -17L3 23" className="chain-hatch"/></>;
  if(['lens','thin_lens','thick_lens','astigmatic_lens'].includes(element.kind))return <ellipse cx="0" cy="0" rx="8" ry="23"/>;
  if(element.kind==='aperture')return <path d="M0 -23V-6M0 6V23M-5 -23H5M-5 23H5"/>;
  return <rect x="-17" y="-18" width="34" height="36" rx="4"/>;
}

function LayoutPicture({node,box,selection,onSelect}) {
  const ui=useUiText(),project=node.project;
  if(!project?.system?.elements)return <text x="20" y="95">{ui('缺少有效光路模型','Valid optical layout required')}</text>;
  const primary=chainPathGeometry(project.system.elements);
  const mainX=uid=>primary.find(row=>row.element.uid===uid)?.startX;
  const paths=[{...project.system,uid:'primary',name:ui('主光路','Main path')},...(project.incident_paths||[])];
  const chosen=(path,kind,uid)=>selection?.node===node.uid && selection.path===path && selection.kind===kind && selection.uid===uid;
  const select=(path,kind,uid)=>onSelect({node:node.uid,path,kind,uid});
  const network=project.network;
  const networkY=110+paths.length*116+(project.observation_planes?.length?70:0);
  return <>
    {paths.map((path,p)=>{
      const y=105+p*116,rows=chainPathGeometry(path.elements||[]),target=mainX(path.target_uid);
      const end=(rows.at(-1)?.endX||78)+32;
      const cavity=p===0 && path.mode!=='single_pass';
      return <g key={path.uid}>
        <text x="20" y={y-34} className="chain-path-label">{short(path.name)} · λ {num(path.wavelength_nm)} nm</text>
        <path d={`M65 ${y}H${end}`} className="chain-physical-link"/>
        <g transform={`translate(60 ${y})`} className={'chain-optic'+(chosen(path.uid,'source',path.uid)?' selected':'')}
          {...svgButton(()=>select(path.uid,'source',path.uid))} aria-label={ui('编辑光源 ','Edit source ')+path.name}>
          <circle r="18"/><path d="M-7 0H8M3 -5L8 0 3 5"/><text x="0" y="37" textAnchor="middle">{cavity?ui('腔模','Cavity mode'):ui('光源','Source')}</text>
          <title>{path.name} · {cavity?ui('谐振腔本征模','Cavity eigenmode'):ui('已定义光源','Defined source')}</title>
        </g>
        {rows.map(row=><g key={row.element.uid||row.index} transform={`translate(${row.x} ${y})`}
          className={'chain-optic'+(chosen(path.uid,'element',row.element.uid)?' selected':'')}
          {...svgButton(()=>select(path.uid,'element',row.element.uid))} aria-label={ui('编辑元件 ','Edit element ')+row.element.name}>
          <rect className="chain-optic-hit" x="-37" y="-27" width="74" height="83" rx="5"/>
          <OpticSymbol element={row.element}/><text x="0" y="37" textAnchor="middle">{short(row.element.name)}</text>
          <text x="0" y="54" textAnchor="middle" className="chain-coordinate">{num(row.start)}{row.end!==row.start?'–'+num(row.end):''} mm</text>
          <title>{row.element.name} · {row.element.kind} · {row.element.uid} · z {row.start}–{row.end} mm</title>
        </g>)}
        {p>0 && <>{target!=null?<path d={`M${end} ${y}H${box.width-25-p*8}V${105+16+p*4}H${target}V105`} className="chain-physical-link chain-branch-link"/>:
          <text x={box.width-20} y={y-10} textAnchor="end" className="chain-warning">{ui('入射目标缺失','Missing injection target')}</text>}</>}
      </g>;
    })}
    {(project.observation_planes||[]).map((plane,index)=>{
      const x=chainPlaneX(primary,plane)??(100+index*115),y=105;
      return <g key={plane.uid} className="chain-plane-label">
        <g className={'chain-plane'+(selection?.node===node.uid && selection.kind==='plane' && selection.uid===plane.uid?' selected':'')}
          {...svgButton(()=>select(plane.path_uid||'primary','plane',plane.uid))} aria-label={ui('编辑观察面 ','Edit observation plane ')+plane.name}>
          <rect x={x-8} y={y-45} width="16" height="15" rx="3" fill="transparent"/>
          <path d={`M${x-4} ${y-36}h8`}/>
          <title>{plane.name}</title>
        </g>
        <path className="chain-plane-guide" d={`M${x} ${y-30}V${y}`}/>
        <text x={30+index*150} y={110+paths.length*116}>{short(plane.name)} · {num(plane.distance_mm??plane.depth_mm??plane.z_mm)} mm</text>
      </g>;
    })}
    {network?.components?.length>0 && <g transform={`translate(0 ${networkY})`}>
      <text x="20" y="-25">{ui('实际端口网络','Physical port network')}</text>
      {(network.links||[]).map((link,i)=>{
        const a=network.components.findIndex(c=>c.uid===link.a.component),b=network.components.findIndex(c=>c.uid===link.b.component);
        if(a<0||b<0)return null;
        return <g key={i}><path d={`M${100+a*150} 25V${65+i*7}H${100+b*150}V25`} className="chain-physical-link"/>
          <title>{link.a.component}/{link.a.port} ↔ {link.b.component}/{link.b.port} · {link.length_mm} mm</title></g>;
      })}
      {network.components.map((component,index)=><g key={component.uid} transform={`translate(${100+index*150} 0)`} className="chain-optic"
        {...svgButton(()=>select('network','network',component.uid))} aria-label={ui('编辑网络元件 ','Edit network component ')+component.name}>
        <rect x="-58" y="-18" width="116" height="42" rx="5"/><text textAnchor="middle" y="-30">{short(component.name||component.uid)}</text>
        <text textAnchor="middle" y="7">{portsOf(component).join(' · ')}</text><title>{JSON.stringify(component.model)}</title>
      </g>)}
      {(network.drives||[]).map((drive,index)=>{
        const at=network.components.findIndex(component=>component.uid===drive.at?.component);
        if(at<0)return null;
        return <g key={index}><circle cx={100+at*150} cy="-56" r="9"/><path d={`M${100+at*150} -47V-18`} className="chain-physical-link"/>
          <title>{ui('端口光源','Port drive')} · {JSON.stringify(drive)}</title></g>;
      })}
    </g>}
  </>;
}

export default function SystemChainCanvas({graph,selection,onSelect,run,calculationOnly=false,onMoveNode}) {
  const ui=useUiText(),svg=useRef(null),section=useRef(null),pointer=usePointerGesture(false);
  const [size,setSize]=useState({width:900,height:530}),[cameraState,updateCamera]=useState(null);
  const [drag,setDrag]=useState(null);
  const [viewChoice,setViewChoice]=useState({mode:'physical',selection:selection?.node}),[fullscreen,setFullscreen]=useState(false),[expanded,setExpanded]=useState(false);
  const selectionIsStudy=graph.nodes.some(node=>node.uid===selection?.node&&node.kind==='study');
  const physicalOnly=!calculationOnly&&graph.nodes.some(node=>node.kind==='layout')&&viewChoice.mode==='physical'&&!(selectionIsStudy&&selection.node!==viewChoice.selection);
  const mode=physicalOnly?'physical':'all',camera=cameraState?.mode===mode?cameraState.camera:null;
  const setCamera=value=>updateCamera(previous=>({mode,camera:typeof value==='function'?value(previous?.mode===mode?previous.camera:null):value}));
  const visibleGraph=physicalOnly?{...graph,nodes:graph.nodes.filter(node=>node.kind==='layout'),
    edges:interLayoutTransfers(graph).map(transfer=>({...transfer,from_port:'data',to_input:transfer.from_node}))}:graph;
  const originalBoxes=chainBoxes(visibleGraph),bounds=boundingBox(originalBoxes);
  const boxes=drag ? originalBoxes.map(box=>box.uid===drag.uid?{...box,...drag.position}:box) : originalBoxes;
  const view=chainCamera(bounds,size,camera),selected=boxes.find(box=>box.uid===selection?.node);
  const runNodes=new Map((run?.nodes||[]).map(node=>[node.uid,node]));
  const planePoint=endpoint=>{
    const node=graph.nodes.find(node=>node.uid===endpoint.node),box=boxes.find(box=>box.uid===endpoint.node);
    const planes=node?.project?.observation_planes||[],plane=planes.find(plane=>plane.uid===endpoint.plane_uid);
    if(!box||!plane)return null;
    const positions=chainPathGeometry(node.project.system.elements);
    const x=chainPlaneX(positions,plane)??(100+planes.indexOf(plane)*115);
    return {x:box.x+x,y:box.y+69,label:[node.label,endpoint.path_uid,plane.name].join(' / ')};
  };
  useLayoutEffect(()=>{
    const element=svg.current;
    const resize=()=>{const {width,height}=element.getBoundingClientRect();if(width&&height)setSize({width,height});};
    const observer=new ResizeObserver(resize);observer.observe(element);resize();return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const changed=()=>setFullscreen(document.fullscreenElement===section.current);
    document.addEventListener('fullscreenchange',changed);return ()=>document.removeEventListener('fullscreenchange',changed);
  },[]);
  useLayoutEffect(()=>{
    if(!expanded)return;
    const leave=event=>{if(event.key==='Escape')setExpanded(false);};
    document.addEventListener('keydown',leave);return ()=>document.removeEventListener('keydown',leave);
  },[expanded]);
  useLayoutEffect(()=>{
    const element=svg.current;
    const wheel=event=>{
      if(pointer.active.current)return;
      event.preventDefault();const rect=element.getBoundingClientRect(),x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height;
      const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?rect.height:1);
      setCamera(current=>{const old=chainCamera(bounds,size,current);return zoomChainCamera(old,Math.exp(-Math.max(-300,Math.min(300,delta))*.003),{x:old.x+x*old.width,y:old.y+y*old.height});});
    };
    element.addEventListener('wheel',wheel,{passive:false});return ()=>element.removeEventListener('wheel',wheel);
  },[bounds,size]);
  const focus=()=>selected && setCamera({x:selected.x+selected.width/2,y:selected.y+selected.height/2,scale:Math.min(size.width/(selected.width+50),size.height/(selected.height+50),2)});
  const pan=event=>{
    if(event.target.closest?.('[role="button"]'))return;
    const start={x:event.clientX,y:event.clientY};
    pointer.beginDrag(event,svg.current,{move:e=>setCamera({x:view.x+view.width/2+(start.x-e.clientX)/view.scale,y:view.y+view.height/2+(start.y-e.clientY)/view.scale,scale:view.scale}),finish(){},cancel(){setCamera(camera);}});
  };
  const navigate=event=>{
    if(event.target!==svg.current)return;
    const directions={ArrowLeft:[-.2,0],ArrowRight:[.2,0],ArrowUp:[0,-.2],ArrowDown:[0,.2]};
    if(directions[event.key]){const [x,y]=directions[event.key];setCamera({x:view.x+view.width*(.5+x),y:view.y+view.height*(.5+y),scale:view.scale});}
    else if(['+','='].includes(event.key))setCamera(zoomChainCamera(view,1.25));
    else if(event.key==='-')setCamera(zoomChainCamera(view,.8));
    else if(event.key==='Home')setCamera(null);else return;event.preventDefault();
  };
  function dragHeader(event,box){
    if(!onMoveNode)return;
    const inverse=svg.current.getScreenCTM()?.inverse();
    if(!inverse)return;
    const point=e=>new DOMPoint(e.clientX,e.clientY).matrixTransform(inverse);
    const start=point(event);let position;
    const accepted=pointer.beginDrag(event,svg.current,{
      press:()=>onSelect({node:box.uid,kind:'stage'}),
      move(e){const current=point(e);position={x:box.x+current.x-start.x,y:box.y+current.y-start.y};setDrag({uid:box.uid,position});},
      finish(){if(position)onMoveNode(box.uid,position);setDrag(null);},
      cancel(){setDrag(null);},
    });
    if(accepted){event.preventDefault();event.stopPropagation();}
  }
  const toggleFullscreen=async()=>{
    if(expanded){setExpanded(false);return;}
    if(fullscreen){await document.exitFullscreen();return;}
    try{await section.current.requestFullscreen();}catch{setExpanded(true);}
  };
  return <section ref={section} className={'system-chain-canvas'+(expanded?' expanded':'')} aria-label={ui('全系统光路画布','Whole-system optical canvas')}>
    <div className="chain-view-tools" role="group" aria-label={ui('全链路视野','System view controls')}>
      {!calculationOnly&&<>
        <button type="button" aria-pressed={physicalOnly} disabled={!graph.nodes.some(node=>node.kind==='layout')} onClick={()=>{setViewChoice({mode:'physical',selection:selection?.node});updateCamera(null);}}>{ui('实体光路','Optical layouts')}</button>
        <button type="button" aria-pressed={!physicalOnly} onClick={()=>{setViewChoice({mode:'all',selection:selection?.node});updateCamera(null);}}>{ui('光路与计算','Layouts and calculations')}</button>
      </>}
      <button type="button" onClick={()=>setCamera(null)}>{ui('查看全图','Fit all')}</button>
      <button type="button" disabled={!selected} onClick={focus}>{ui('适合所选','Fit selected')}</button>
      <button type="button" aria-label={ui('缩小全系统','Zoom out system')} onClick={()=>setCamera(zoomChainCamera(view,.8))}>−</button>
      <output>{Math.round(view.scale*100)}%</output>
      <button type="button" aria-label={ui('放大全系统','Zoom in system')} onClick={()=>setCamera(zoomChainCamera(view,1.25))}>+</button>
      <button type="button" onClick={()=>setCamera({x:view.x+view.width/2,y:view.y+view.height/2,scale:1})}>1:1</button>
      <button type="button" onClick={toggleFullscreen}>{fullscreen||expanded?ui('退出全屏','Exit fullscreen'):ui('全屏画布','Fullscreen canvas')}</button>
      <span>{ui('滚轮围绕指针缩放 · 拖动空白平移','Wheel zooms at pointer · drag background to pan')}</span>
    </div>
    <svg ref={svg} viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`} tabIndex={0} role="group"
      aria-label={ui('可编辑系统布局及类型化连接','Editable system layouts and typed connections')} onPointerDown={pan} onKeyDown={navigate}>
      <defs><marker id="chain-flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="currentColor"/></marker></defs>
      {visibleGraph.edges.map((edge,index)=>{
        const a=boxes.find(box=>box.uid===edge.from_node),b=boxes.find(box=>box.uid===edge.to_node);if(!a||!b)return null;
        const x1=a.x+a.width,y1=a.y+40,x2=b.x,y2=b.y+40;
        return <g key={index} className="chain-typed-edge"><path d={`M${x1} ${y1}C${x1+50} ${y1} ${x2-50} ${y2} ${x2} ${y2}`} markerEnd="url(#chain-flow-arrow)"/>
          <title>{edge.ports?.map(port=>`${port.from_node}.${port.from_port} → ${port.to_node}.${port.to_input}`).join('\n')
            || `${edge.from_port} → ${edge.to_input} · ${edge.registration||ui('未填写对应依据','No registration note')}`}</title>
          <text x={(x1+x2)/2} y={(y1+y2)/2-9} textAnchor="middle">{edge.ports?ui('计算数据','Calculated data'):short(edge.to_input)}</text></g>;
      })}
      {visibleGraph.nodes.map(node=>{
        const box=boxes.find(item=>item.uid===node.uid),execution=runNodes.get(node.uid);
        const statusText = execution ? statusLabel(execution.status, ui) : '';
        const badgeW = statusText ? Math.max(54, statusText.length * 11 + 18) : 0;
        const maxTitleChars = Math.max(12, Math.floor((box.width - badgeW - 44) / 10.5));
        const rawTitle = (node.label || node.uid) + ' · ' + (node.kind === 'layout' ? ui('实体光路', 'Optical layout') : node.method);
        const displayTitle = rawTitle.length > maxTitleChars ? rawTitle.slice(0, maxTitleChars - 1) + '…' : rawTitle;
        const badgeState = execution?.status === 'completed' || execution?.status === 'converged' ? 'completed'
          : execution?.status === 'failed' || execution?.status === 'blocked' ? 'failed' : 'warn';
        return <g key={node.uid} transform={`translate(${box.x} ${box.y})`}>
          <rect className={'chain-stage '+(selection?.node===node.uid?'selected':'')} width={box.width} height={box.height} rx="10"/>
          <g className="chain-stage-header" {...svgButton(()=>onSelect({node:node.uid,kind:'stage'}),Boolean(onMoveNode))}
            onPointerDown={e=>dragHeader(e,box)} aria-label={ui('选择阶段 ','Select stage ')+node.label}>
            <rect width={box.width} height="48" rx="10"/>
            <title>{rawTitle}</title>
            <text x="16" y="29">{displayTitle}</text>
            {execution && <g className={'chain-status-pill ' + badgeState} transform={`translate(${box.width - badgeW - 12} 13)`}>
              <rect width={badgeW} height="22" rx="11"/>
              <text x={badgeW / 2} y="15" textAnchor="middle" className="chain-status">{statusText}</text>
            </g>}
          </g>
          {node.kind==='layout'?<LayoutPicture node={node} box={box} selection={selection} onSelect={onSelect}/>:
            <><text x="16" y="82">{ui('计算阶段','Calculation stage')} · {node.section?ui('关联光路 ','Layout ')+node.section:ui('未标注空间位置','No spatial placement specified')}</text>
              <text x="16" y="110">{Object.keys(node.inputs||{}).length} {ui('个手填输入','manual inputs')} · {graph.edges.filter(edge=>edge.to_node===node.uid).length} {ui('个上游连接','upstream links')}</text></>}
        </g>;
      })}
      {(graph.physical_links||[]).map((link,index)=>{
        const from=planePoint(link.from),to=planePoint(link.to);if(!from||!to)return null;
        const bend=Math.max(from.y,to.y)+70+index*18;
        return <g key={'physical-'+index} className="chain-physical-cross"><path d={`M${from.x} ${from.y}C${from.x} ${bend} ${to.x} ${bend} ${to.x} ${to.y}`}/>
          <circle cx={from.x} cy={from.y} r="5"/><circle cx={to.x} cy={to.y} r="5"/>
          <title>{from.label} → {to.label} · {link.basis}</title>
          <text x={(from.x+to.x)/2} y={bend-15} textAnchor="middle">{ui('实体连接','Physical link')} {index+1}</text></g>;
      })}
      {!graph.nodes.length && <text x="45" y="100">{ui('添加已有光路或空白光路，再添加所需计算阶段。','Add an existing or blank optical layout, then add calculation stages.')}</text>}
    </svg>
    <p className="chain-legend"><span>━━ {ui('实体光路内的传播与端口连接','Physical propagation and port connections')}</span>
      <span>┄┄ {ui('计算量 / 波形传递，不代表已确定空间传播','Typed quantity / waveform transfer; spatial propagation is not implied')}</span></p>
    {physicalOnly&&graph.nodes.some(node=>node.kind==='study')&&<p className="field-note">{ui('计算阶段保留在下方列表；选择计算阶段会显示光路与计算视图。','Calculation stages remain in the list below. Selecting one reveals the layouts and calculations view.')}</p>}
    <p className="field-note">{ui('元件与观察面会随轴向距离移动。邻近元件留出标签空间，精确距离见毫米标注。点击光源、元件或观察面即可编辑。','Components and planes move with axial distance. Nearby components have extra label spacing; millimetre labels show the exact distances. Select a source, component or plane to edit it.')}</p>
  </section>;
}
