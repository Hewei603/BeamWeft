import React from 'react';
import {objectRange,reorderOptic} from './benchGeometry';
import {useUiText} from '../LanguageContext';

export default function ElementOrder({project,index,pathUid='primary',disabled,onEdit}) {
  const ui=useUiText();
  const path=pathUid==='primary'?project.system:project.incident_paths?.find(item=>item.uid===pathUid);
  if (!path?.elements[index]) return null;
  const train=pathUid==='primary'?project:{pathUid,system:path,assemblies:project.assemblies};
  const range=objectRange(train,index);
  const subject=range.group?.name || path.elements[index].name || ui('元件','component');
  return <div className="element-order" aria-label={ui(subject+'的光路顺序','Path order for '+subject)}>
    <span>{range.group?ui('整件顺序','Assembly order'):ui('光路顺序','Path order')}</span>
    <button type="button" disabled={disabled || range.first<=0} aria-label={ui('将'+subject+'沿光路前移','Move '+subject+' upstream')}
      onClick={()=>onEdit(reorderOptic(project,index,-1,pathUid))}>{ui('← 前移','← Upstream')}</button>
    <button type="button" disabled={disabled || range.last>=path.elements.length-1} aria-label={ui('将'+subject+'沿光路后移','Move '+subject+' downstream')}
      onClick={()=>onEdit(reorderOptic(project,index,1,pathUid))}>{ui('后移 →','Downstream →')}</button>
  </div>;
}
