import React, {useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {useUiText} from '../LanguageContext';

export function useBenchInspector(conversationOpen = false) {
  const panel=useRef(null), origin=useRef(null);
  const [opened,setOpened]=useState(false);
  const id=useId();
  const [collapsed,setCollapsed]=useState(false);
  const media = useMemo(()=>globalThis.window?.matchMedia?.(conversationOpen ? '(max-width: 1120px)' : '(max-width: 760px)'),[conversationOpen]);
  const narrow = useSyncExternalStore(listener=>{
    media?.addEventListener('change',listener);
    return ()=>media?.removeEventListener('change',listener);
  },()=>Boolean(media?.matches),()=>false);
  const docked = narrow && opened;
  const open=trigger=>{
    if(!narrow){
      setCollapsed(false);
      if(panel.current)panel.current.scrollTop=0;
      return;
    }
    origin.current=trigger || document.activeElement;
    setOpened(true);
    if (window.matchMedia('(max-width: 760px)').matches)
      origin.current?.closest('.bench-content,.network-bench')?.scrollIntoView({block:'start'});
  };
  const close=()=>{
    setOpened(false);
    if(origin.current?.isConnected)origin.current.focus({preventScroll:true});
  };
  useLayoutEffect(()=>{
    if(docked && panel.current){panel.current.scrollTop=0;panel.current.focus({preventScroll:true});}
  },[docked]);
  const toggle=trigger=>{
    if(narrow){if(opened)close();else open(trigger);}
    else setCollapsed(value=>!value);
  };
  const expanded = narrow ? opened : !collapsed;
  return {id,opened:docked,open,close,narrow,toggle,expanded,dismiss:()=>setOpened(false),props:{id,ref:panel,tabIndex:-1,
    'data-docked':docked || undefined,
    'data-inspector-hidden':!expanded || undefined,
    onKeyDown:e=>{if(docked && e.key==='Escape'){e.preventDefault();close();}}}};
}

export function InspectorToggle({inspector, label}) {
  const ui=useUiText();
  return <button type="button" className="bench-open-inspector" aria-expanded={inspector.expanded} aria-controls={inspector.id}
    onClick={event=>inspector.toggle(event.currentTarget)}>{inspector.narrow ? label : (inspector.expanded?ui('收起','Hide '):ui('显示','Show '))+label}</button>;
}

export function InspectorHeading({inspector,title}) {
  const ui=useUiText();
  return inspector.opened && <div className="bench-inspector-bar"><strong>{title}</strong>
    <button type="button" onClick={inspector.close}>{ui('收起属性','Close properties')}</button></div>;
}
