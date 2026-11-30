import React from 'react';
import {mirrorAction,mirrorActions} from './sharedInteractions.js';

export default function SharedMirrorChoice({element,path,change,label}) {
  const choice=mirrorAction(path,element.uid);
  function select(value) {
    const choices={...path.shared_interactions,[element.uid]:value};
    if (!value) delete choices[element.uid];
    change({...path,shared_interactions:choices});
  }
  return <label className="shared-mirror-choice" data-element-uid={element.uid}>
    <span>{label}</span>
    <select aria-label={path.name+' 在 '+element.name+' 的传播动作'} value={choice} onChange={e=>select(e.target.value)}>
      {choice==='legacy_reflect' && <option value="legacy_reflect" disabled>历史计算采用反射（待确认）</option>}
      <option value="">选择经过此镜面的方式…</option>
      {Object.entries(mirrorActions).map(([key,name])=><option value={key} key={key}>{name}</option>)}
    </select>
  </label>;
}
