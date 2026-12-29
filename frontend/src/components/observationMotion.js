import {adjustableGap,benchPositions,moveAlongAxis,observationControl,positionControl} from './benchGeometry.js';

// A terminal gesture is a deliberate edit of the last free-space interval.
// Only a unique plane exactly on that boundary can travel with the end. All
// other absolute/depth constraints continue to limit retraction as usual.
export function terminalControl(project,positions=benchPositions(project)) {
  const last=positions.at(-1);
  if(project.system.mode!=='single_pass'||!last?.element.uid||last.end<=last.start||
    !adjustableGap(project,last.index))return null;
  const planes=project.observation_planes||[];
  const endPlanes=planes.filter(plane=>{
    const row=observationControl(plane,positions);
    return row&&Math.abs(row.value-last.end)<=1e-9;
  });
  if(endPlanes.length>1)return null;
  const terminal=endPlanes[0];
  if(terminal&&terminal.position_reference!=='fixed_z'&&terminal.target_uid!==last.element.uid)return null;
  const others=terminal?{...project,observation_planes:planes.filter(p=>p!==terminal)}:project;
  const control=positionControl(others,last.index,positions);
  // Avoid collapsing two distinct interfaces into a single ambiguous plane.
  const min=Math.max(control.min,last.start+Math.min(last.element.length_mm,1e-6));
  return {...control,min,terminalUid:terminal?.uid,gapUid:last.element.uid,label:'调整传播终点'};
}

export function moveTerminal(project,control,position) {
  const next=moveAlongAxis(project,control,position);
  if(next===project||!control.terminalUid)return next;
  return {...next,observation_planes:project.observation_planes.map(plane=>{
    if(plane.uid!==control.terminalUid)return plane;
    return plane.position_reference==='fixed_z'?{...plane,z_mm:position}:
      {...plane,depth_mm:next.system.elements.at(-1).length_mm};
  })};
}

// Moving an interface can silently translate other registered stages. Reserve
// those changes, and changes to physical sampling assumptions, for the editor.
export function stationProtected(scene,section,uid) {
  return section.boundStations?.has(uid)||scene.links?.some(link=>
    [link.from,link.to].some(p=>p?.node===section.uid&&p.plane_uid===uid));
}

export function terminalItems(data,getBounds,ui) {
  const items=[...data.items];
  for(const gap of data.gaps) {
    if(!gap.terminalKey)continue;
    const bounds=getBounds(gap.terminalKey);
    if(!bounds||!(bounds.max>bounds.min))continue;
    const index=items.findIndex(i=>i.kind==='probe'&&i.pathUid===gap.pathUid&&Math.abs(i.z-gap.end)<=1e-9);
    const original=items[index];
    const marker={...(original||gap),kind:'probe',terminal:true,z:gap.end,end:undefined,
      slideKey:gap.terminalKey,label:[original?.label,ui('拖动传播终点','Drag propagation end')].filter(Boolean).join(' · ')};
    if(original)items[index]=marker;
    else items.push(marker);
  }
  return items;
}
