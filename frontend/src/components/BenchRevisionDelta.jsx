import React,{useState} from 'react';
import {useUiText} from '../LanguageContext';
import {revisionOptics} from './labScene';

// Compare only the saved models actually seen in this tab. Replayed stream
// entries, unsaved form input and the provider's prose are not model edits.
export default function BenchRevisionDelta({current,dirty,onSelect}){
  const ui=useUiText();
  const revision=current?.revision_id;
  const [last,setLast]=useState(()=>({revision,project:current?.project}));
  if(last.revision!==revision){
    setLast({revision,project:current?.project,from:last.revision,
      changes:revision?revisionOptics(last.project,current.project):[]});
    return null;
  }
  if(dirty || !last.changes?.length)return null;
  const labels={
    added:ui('新增','Added'),removed:ui('移除','Removed'),changed:ui('参数更新','Edited'),
  };
  return <div className="lab-revision">
    <span role="status">{last.from?'#'+last.from+' → ':''}#{revision} · {ui('器件变化','Optical edits')} {last.changes.length}</span>
    <div>{last.changes.map(({item,type,prior})=>{
      const description=type==='moved'?
        Number(prior.z.toPrecision(6))+' → '+Number(item.z.toPrecision(6))+' mm':labels[type];
      const title=item.label+' · '+description;
      return type==='removed'?<del key={item.key}>{title}</del>:
        <button key={item.key} type="button" title={title} onClick={()=>onSelect(item.key,item)}>{title}</button>;
    })}</div>
    <button type="button" aria-label={ui('收起版本变化','Dismiss changes')} onClick={()=>setLast({...last,changes:[]})}>×</button>
  </div>;
}
