// The coating port is a property of the path through a physical surface.
// A bare mirror model has no substrate prescription for its transmitted port.
export const mirrorActions = {
  reflect:'反射 · 沿折返光路',
  transmit_thin:'透射 · 零厚度、无屈光力',
};

export function mirrorAction(path, uid) {
  const choices=path.shared_interactions;
  if (choices == null) return '';
  return Object.hasOwn(choices,uid) ? choices[uid] : '';
}

export function actionLabel(path, element, models) {
  if (element.kind !== 'mirror') return models?.[element.kind]?.label || '按元件传递模型';
  const choice=mirrorAction(path,element.uid);
  return choice==='legacy_reflect' ? '历史计算采用反射（待确认）' : mirrorActions[choice] || '待选透射或反射';
}

function mirrorIds(elements,path) {
  if (!path.through_uid) return [];
  const start=elements.findIndex(el=>el.uid===path.target_uid);
  const end=elements.findIndex(el=>el.uid===path.through_uid);
  if (start<0 || end<start) return [];
  return elements.slice(start,end+1).filter(el=>el.uid && el.kind==='mirror').map(el=>el.uid);
}

export function trimSharedActions(path,elements) {
  const choices=Object.entries(path.shared_interactions || {});
  if (!choices.length) return path;
  const mirrors=new Set(mirrorIds(elements,path));
  const kept=choices.filter(([uid])=>mirrors.has(uid));
  return kept.length===choices.length ? path : {...path,shared_interactions:Object.fromEntries(kept)};
}

export function reconcileSharedInteractions(previous,next) {
  if (previous?.system?.elements === next.system.elements || !next.incident_paths?.length) return next;
  let changed=false;
  const paths=next.incident_paths.map(path=>{
    const updated=trimSharedActions(path,next.system.elements);
    if (updated!==path) changed=true;
    return updated;
  });
  return changed ? {...next,incident_paths:paths} : next;
}

export function upstreamFaces(elements,entry) {
  let first=entry;
  while (first>0) {
    const el=elements[first-1];
    if (el.length_mm!==0 && !['lens','mirror'].includes(el.kind)) break;
    first--;
  }
  return elements.slice(first,entry);
}
