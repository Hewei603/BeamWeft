import React,{createContext,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {useUiText} from '../LanguageContext';
import {inletEvents,matchingAction,opticalDelta} from './canvasSignal';
import {labKey,systemLabKey} from './chainLab';
import './CanvasActivity.css';

const Feed=createContext({events:[]});
const Scope=createContext({});
export const ActivitySection=createContext(null);
export function useAgentSolve(){
  return Boolean(useContext(Scope).solving);
}

export function AgentFeed({task,stream,external,label,defaultFollow=false,children}) {
  const [now,tick]=useState(()=>Date.now());
  const [follow,setFollow]=useState(defaultFollow);
  const events=useMemo(()=>inletEvents(task,stream,external,now),[task,stream,external,now]);
  const nextExpiry=events.findLast(e=>!e.running)?.at;
  useEffect(()=>{
    if(!nextExpiry)return;
    const timer=setTimeout(()=>tick(Date.now()),Math.max(0,nextExpiry+5600-Date.now()));
    return ()=>clearTimeout(timer);
  },[nextExpiry]);
  return <Feed.Provider value={{events,label,follow,setFollow}}>{children}</Feed.Provider>;
}

const names={
  save_system_chain:['保存整机','Save system'],update_system_chain_layout:['调整光路','Edit optics'],
  save_optical_project:['保存光路','Save layout'],save_optical_variant:['保存试算','Save variant'],
  run_system_chain:['整机求解','System solve'],resume_design:['读取已有解','Reuse result'],
  read_workspace:['查阅工作区','Read workspace'],read_system_chain:['核对整机','Inspect system'],
  read_optical_project:['核对光路','Inspect layout'],review_design:['复核设计','Review design'],
  search_capabilities:['查找计算工具','Find solvers'],inspect_tool:['核对参数','Check parameters'],
};
const states={
  completed:['完成','Done'],ok:['完成','Done'],running:['进行中','Running'],partial:['部分完成','Partial'],
  cancelled:['已停止','Stopped'],failed:['失败','Failed'],stopping:['正在停止','Stopping'],
  blocked:['受阻','Blocked'],needs_input:['缺少输入','Needs input'],unsupported:['不支持','Unsupported'],
};

export function CanvasScope({kind,version,snapshot,dirty,run,children}) {
  const {events,label,follow,setFollow}=useContext(Feed);
  const [seen,setSeen]=useState(()=>({version,snapshot}));
  if(seen.version!==version)setSeen({version,snapshot,parent:seen.version,before:seen.snapshot});
  const {edit,solving,landed}=matchingAction(events,kind,version,dirty,run);
  const changes=useMemo(()=>{
    if(!edit||!snapshot||(edit.parent&&edit.parent!==seen.parent))return [];
    return opticalDelta(kind,edit.parent?seen.before:null,snapshot);
  },[edit?.id,seen,kind,snapshot]);
  const active=events.find(e=>e.running)??events[0];
  const allow=follow&&!dirty;
  return <Scope.Provider value={{active,label,kind,version,dirty,changes,edit,solving,landed,follow:allow,setFollow}}>
    {children}
  </Scope.Provider>;
}

export function ActivityRail(){
  const ui=useUiText();
  const {active,label,kind,version,dirty,changes,edit,follow,setFollow}=useContext(Scope);
  if(!active&&!label)return null;
  const name=active?.source||'Weft Agent';
  const tool=active&&(names[active.tool]?ui(...names[active.tool]):ui(active.title||active.tool,active.tool));
  const state=active&&(states[active.status]?ui(...states[active.status]):active.status);
  const detached=active?.version&&(active.kind!==kind||active.version!==version);
  const caution=active&&!active.running&&!['completed','ok'].includes(active.status);
  const change=changes[0];
  const details=dirty?ui('本地草稿已保留','Local draft kept'):detached?ui('其他版本','Other revision'):
    !caution&&change&&active?.source===edit?.source?[change.delta?change.uid:change.label,change.added?ui('新增','Added'):change.delta,
      changes.length>1?'+'+(changes.length-1):''].filter(Boolean).join('  '):'';
  const text=[tool||label,state,active?.version?'#'+active.version:null].filter(Boolean).join(' · ');
  return <div className="bw-activity-rail" data-live={active?.running||(!active&&!!label)} data-alert={!!caution}>
    <i aria-hidden="true"/><strong>{name}</strong>
    <span role="status" title={text}>{text}</span>
    {details&&<small title={details}>{details}</small>}
    <button type="button" disabled={dirty} aria-pressed={follow}
      title={ui('跟随新版本中改动的元件，手动操作画布即退出','Follow edited optics. Touch the canvas to take over.')}
      onClick={()=>setFollow(!follow)}>
      <b aria-hidden="true">⌖</b>{follow?ui('跟拍中','Following'):ui('跟拍','Follow')}
    </button>
  </div>;
}

// Each mounted view owns its mask. The two sockets are mirrored, but their
// pupils move together across the screen, independently of WebGL and the solver.
function WeftEyes() {
  const aperture=React.useId();
  const lens='M34 16 95 29 365 47 425 80 364 94 135 88 83 68Z';
  return <div className="bw-weft-eyes">
    <svg viewBox="0 0 960 120" preserveAspectRatio="none" fill="none" focusable="false">
      <defs><clipPath id={aperture}><path d={lens}/></clipPath></defs>
      {[false,true].map(right=><g key={String(right)} transform={right?'translate(960 0) scale(-1 1)':undefined}>
        <path d="M8 6h43l48 12 272 18 67 37M63 64l27 24 43 11 222 8M444 57l14 11m-15 3 14 11" stroke="currentColor" strokeOpacity=".63" strokeWidth="2"/>
        <g className="bw-weft-shutter">
          <path d={lens} stroke="currentColor" strokeWidth="2" fill="currentColor" fillOpacity=".2"/>
          <path d="M34 16 95 29 365 47 425 80 358 54 96 36 65 32Z" fill="currentColor"/>
          <g clipPath={'url(#'+aperture+')'}>
            <g transform="translate(235 53)" stroke="currentColor">
              <g className="bw-weft-iris" style={{'--direction':right?-1:1}}>
                <circle r="47" strokeWidth="3" strokeDasharray="28 9"/>
                <circle r="36" strokeWidth="8" fill="currentColor" fillOpacity=".24"/>
                <circle r="22" strokeWidth="2"/>
                <circle r="13" fill="currentColor"/>
                <path d="M-75 0h21m108 0h21" strokeWidth="3"/>
              </g>
            </g>
          </g>
        </g>
      </g>)}
    </svg>
  </div>;
}

// Overlay only. The SVG and WebGL scene remain unmodified for export, and no
// animation changes selection, writes a draft, or draws a synthetic light ray.
export function CanvasActivity({viewer,view,focus}) {
  const {active,label,changes=[],edit,solving,landed,follow,setFollow,dirty,kind,version}=useContext(Scope);
  const section=useContext(ActivitySection);
  const layer=useRef(null),marker=useRef(null),tracked=useRef(null);
  const target=changes.find(item=>!section||item.node===section);
  const key=target?.node&&!section?systemLabKey(target):target&&labKey(target.node,target);
  const visible=!!(active||label||follow);
  useEffect(()=>{
    if(!follow||!layer.current)return;
    const canvas=layer.current.parentElement;
    const takeOver=()=>setFollow(false);
    const events=['pointerdown','wheel','keydown'];
    for(const event of events)canvas.addEventListener(event,takeOver,true);
    return ()=>{for(const event of events)canvas.removeEventListener(event,takeOver,true);};
  },[follow,visible]);
  useEffect(()=>{
    const box=marker.current,host=layer.current?.parentElement;
    if(!host||!box||!target||!key)return;
    const route=edit.id+'-'+key;
    const move=follow&&tracked.current!==route&&host.clientWidth>0;
    if(move)tracked.current=route;
    if(viewer){
      const table=viewer.current;
      table?.trackActivity(key,box,move);
      return ()=>table?.trackActivity(null);
    }
    if(move)focus?.(target);
    const optic=Array.from(host.querySelectorAll('[data-element-uid],[data-plane],[data-source-uid]')).find(el=>{
      const d=el.dataset;
      return d.chainNode===target.node&&(d.pathUid||'primary')===target.path&&
        (target.kind==='element'?d.elementUid:target.kind==='plane'?d.plane:d.sourceUid)===target.uid;
    });
    if(!optic){box.hidden=true;return;}
    const rect=optic.getBoundingClientRect(),parent=host.getBoundingClientRect();
    box.hidden=!rect.width;
    box.style.left=(rect.left+rect.width/2-parent.left)+'px';
    box.style.top=(rect.top+rect.height/2-parent.top)+'px';
    box.style.width=Math.max(38,Math.min(rect.width+12,200))+'px';
    box.style.height=Math.max(48,Math.min(rect.height+10,184))+'px';
  },[target,key,follow,view,viewer,visible]);
  if(!visible)return null;
  const signal=solving||landed||edit;
  const here=!active?.version || (active.kind===kind && active.version===version);
  const working=!dirty && (solving || (here && (active?.running || label)));
  return <div ref={layer} className="bw-activity-layer" aria-hidden="true" data-live={!!working}>
    {(working||signal)&&<WeftEyes/>}
    {(working||signal)&&<div key={working?'live':signal.id} className="bw-activity-sweep" data-solving={!!solving}/>}
    {target&&<div key={edit.id} className="bw-activity-lock" ref={marker} hidden>
      <i/>
      {viewer&&target.delta&&<span>{target.delta}</span>}
    </div>}
  </div>;
}
