import React,{useEffect,useId,useRef,useState} from 'react';
import {useUiText} from '../LanguageContext';

const HEIGHT_KEY='beamweft.chainDock.height', TAB_KEY='beamweft.chainDock.tab', OPEN_KEY='beamweft.chainDock.open';
const read=(key,fallback)=>{try{const value=globalThis.localStorage?.getItem(key);return value==null?fallback:value;}catch{return fallback;}};
const write=(key,value)=>{try{globalThis.localStorage?.setItem(key,String(value));}catch{/* private mode */}};

// Bottom result dock under the optical canvas: beam radius, receiver spots,
// results and settings stay one click away while the canvas keeps its size.
export default function ChainDock({tabs,request}){
  const ui=useUiText(),id=useId(),root=useRef(null);
  const [active,setActive]=useState(()=>read(TAB_KEY,tabs[0]?.key));
  const [open,setOpen]=useState(()=>read(OPEN_KEY,'true')!=='false');
  const [height,setHeight]=useState(()=>Math.max(180,Number(read(HEIGHT_KEY,360))||360));
  const [visited,setVisited]=useState(()=>new Set([read(TAB_KEY,tabs[0]?.key)]));
  const [seenSeq,setSeenSeq]=useState(request?.seq);
  if(request?.key&&request.seq!==seenSeq){
    setSeenSeq(request.seq);
    setActive(request.key);
    setOpen(true);
    if(!visited.has(request.key))setVisited(new Set([...visited,request.key]));
  }
  const current=tabs.some(tab=>tab.key===active)?active:tabs[0]?.key;
  function choose(key){
    setActive(key);write(TAB_KEY,key);setOpen(true);write(OPEN_KEY,true);
    setVisited(previous=>previous.has(key)?previous:new Set([...previous,key]));
  }
  useEffect(()=>{
    if(!request?.key)return;
    write(TAB_KEY,request.key);write(OPEN_KEY,true);
    const frame=requestAnimationFrame(()=>{
      const dock=root.current;
      if(!dock)return;
      if(request.key==='results'){
        const panel=dock.querySelector('.chain-dock-panel:not([hidden])');
        if(panel){
          // A stage ID is project data, so compare directly instead of using
          // it in a selector. Always scope the jump to this dock and run.
          const target=request.receipt&&Array.from(panel.querySelectorAll('[data-chain-receipt]'))
            .find(item=>item.dataset.chainReceipt===request.receipt);
          panel.scrollTop=target?panel.scrollTop+target.getBoundingClientRect().top-panel.getBoundingClientRect().top-8:0;
          target?.focus({preventScroll:true});
        }
      }
      dock.scrollIntoView({block:'nearest',behavior:'smooth'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[request?.seq,request?.key,request?.receipt]);
  function resize(event){
    if(event.button!==0)return;
    event.preventDefault();
    const startY=event.clientY,startHeight=height,target=event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    const limit=Math.max(240,window.innerHeight*.75);
    const move=next=>setHeight(Math.round(Math.min(limit,Math.max(160,startHeight+startY-next.clientY))));
    const end=next=>{target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',end);target.removeEventListener('pointercancel',end);
      write(HEIGHT_KEY,Math.round(Math.min(limit,Math.max(160,startHeight+startY-next.clientY))));};
    target.addEventListener('pointermove',move);target.addEventListener('pointerup',end);target.addEventListener('pointercancel',end);
  }
  function keyResize(event){
    const step=event.shiftKey?80:24;
    const next=event.key==='ArrowUp'?height+step:event.key==='ArrowDown'?height-step:null;
    if(next==null)return;
    event.preventDefault();const value=Math.min(window.innerHeight*.75,Math.max(160,next));setHeight(value);write(HEIGHT_KEY,value);
  }
  return <section ref={root} className={'chain-dock'+(open?' open':' collapsed')} style={{'--chain-dock-height':height+'px'}} aria-label={ui('结果停靠区','Result dock')}>
    {open&&<div className="chain-dock-resize" role="separator" aria-orientation="horizontal" tabIndex={0}
      aria-label={ui('拖动或用 ↑/↓ 调整结果区高度','Drag or use ↑/↓ to resize the result dock')} aria-valuenow={height}
      onPointerDown={resize} onKeyDown={keyResize}/>}
    <header className="chain-dock-tabs" role="tablist" aria-label={ui('结果视图','Result views')}>
      {tabs.map(tab=><button key={tab.key} type="button" role="tab" id={id+'-tab-'+tab.key} aria-controls={id+'-panel-'+tab.key}
        aria-selected={open&&current===tab.key} className={open&&current===tab.key?'active':''}
        onClick={()=>open&&current===tab.key?(setOpen(false),write(OPEN_KEY,false)):choose(tab.key)}>
        {tab.label}{tab.badge!=null&&<span className={'chain-dock-badge '+(tab.tone||'')}>{tab.badge}</span>}
      </button>)}
      <button type="button" className="chain-dock-toggle" aria-expanded={open}
        title={open?ui('收起结果区','Collapse result dock'):ui('展开结果区','Expand result dock')}
        onClick={()=>{setOpen(!open);write(OPEN_KEY,!open);}}>{open?'▾':'▴'}</button>
    </header>
    {tabs.map(tab=>(visited.has(tab.key)||current===tab.key)&&<div key={tab.key} role="tabpanel" id={id+'-panel-'+tab.key}
      aria-labelledby={id+'-tab-'+tab.key} className="chain-dock-panel" hidden={!open||current!==tab.key}>{tab.content}</div>)}
  </section>;
}
