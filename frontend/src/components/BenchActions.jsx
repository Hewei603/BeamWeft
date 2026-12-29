import React, {useRef} from 'react';
import {useUiText} from '../LanguageContext';

const paths={
  undo:'M8 5 3 10l5 5M3 10h10a6 6 0 0 1 6 6v2',
  redo:'m14 5 5 5-5 5m5-5H9a6 6 0 0 0-6 6v2',
  expand:'M3 9V4h5m6 0h5v5m0 5v5h-5m-6 0H3v-5',
  restore:'M8 4v5H3m11-5v5h5m0 5h-5v5m-6 0v-5H3',
  sliders:'M2 6h4m4 0h10M2 16h10m4 0h4M6 4h4v4H6zm6 10h4v4h-4z',
};

function Glyph({name}) {
  return <svg width="17" height="17" aria-hidden="true" viewBox="0 0 22 22" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}

export function BenchIcon({label,icon,...props}){
  return <button type="button" className="btn btn-secondary bench-icon" aria-label={label} title={label} {...props}>
    <Glyph name={icon}/></button>;
}

export function BenchTools({children}){
  const ui=useUiText();
  const details=useRef(null);
  function close(){
    details.current.open=false;
    details.current.querySelector('summary').focus({preventScroll:true});
  }
  return <details className="lab-tools" ref={details}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}
    onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();close();}}}>
    <summary><Glyph name="sliders"/>{ui('设计工具','Design tools')}<span aria-hidden="true">⌄</span></summary>
    <div onClick={e=>{if(e.target.closest('button'))close();}}>{children}</div>
  </details>;
}
