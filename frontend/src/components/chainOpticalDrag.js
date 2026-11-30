import {adjustableGap,benchPositions,incidentControl,moveAlongAxis,moveIncidentElement,positionControl} from './benchGeometry.js';
import {chainAnchorPosition,chainOpticalGeometry} from './chainOpticalGeometry.js';

const clamp = (value,min,max) => Math.max(min,Math.min(max,value));

// The displacement of an existing face per millimetre of optic motion.
function boundaryMotion(index,{before,after,openAt}){
  return Number(before!=null && index>before) - Number(after!=null && index>after) +
    (openAt!=null && index>=openAt ? (before==null ? 1 : -1) : 0);
}

function planeConstraints(section,control){
  let {min,max}=control;
  const {positions,planes}=section;
  const spaceDepths=new Map();
  const movingPlanes=new Set();
  for(const plane of planes){
    if(!plane.valid)continue;
    if(plane.position_reference==='fixed_z'){
      if(boundaryMotion(positions.length,control)>0){
        min=Math.max(min,control.value+plane.local_z_mm-(positions.at(-1)?.local_end_mm??0));
      }
      continue;
    }
    const row=positions.find(item=>item.element.uid===plane.target_uid);
    if(!row)continue;
    if(row.index===control.before){
      min=Math.max(min,control.value+plane.depth_mm-row.element.length_mm);
    }else if(row.index===control.after){
      max=Math.min(max,control.value+plane.depth_mm);
      spaceDepths.set(plane.uid,{target:row.index,depth:plane.depth_mm});
    }else if(boundaryMotion(row.index,control)!==0){
      movingPlanes.add(plane.uid);
    }
  }
  return {min,max,spaceDepths,movingPlanes};
}

/**
 * Full-workbench drag limits and position use the same millimetres as its ruler.
 * The bench's original constraints govern air gaps, mounted optics and arms.
 */
export function chainOpticalDragControl(scene,selection){
  if(selection?.kind!=='element' || !selection.uid)return null;
  const section=scene?.sections.find(item=>item.uid===selection.node);
  if(!section?.placement_valid)return null;
  const {project,offset_mm:offset}=section;
  const path=selection.path||'primary',primary=path==='primary';
  const route=primary?null:section.routes.find(item=>item.path.uid===path);
  if(!primary && (!route||route.broken))return null;
  const rows=primary?benchPositions(project):route.local_rows;
  const row=rows.find(item=>item.element.uid===selection.uid);
  if(!row || adjustableGap(primary?project:route.arm,row.index))return null;
  const control=primary?positionControl(project,row.index,rows):
    incidentControl({...route,rows,sourceZ:route.local_source_z_mm},row.index);
  if(!control)return null;
  const constraints=primary?planeConstraints(section,control):{min:control.min,max:control.max,spaceDepths:new Map()};
  const links=scene.links.filter(link=>link.valid && link.component===section.component);
  // Moving the incoming reference would translate the whole registered frame
  // the other way and leave the selected optic visually pinned.
  if(links.some(link=>link.to.node===section.uid && constraints.movingPlanes?.has(link.to.plane_uid)))return null;
  if(!(constraints.min<constraints.max))return null;
  return {node:section.uid,path,uid:selection.uid,project,control,offset,
    value:control.value+offset,min:constraints.min+offset,max:constraints.max+offset,
    openAt:control.openAt??control.local?.openAt??null,label:control.label,spaceDepths:constraints.spaceDepths,
    links:links.map(link=>link.uid)};
}

export function moveChainOptic(graph,gesture,targetMm,newGapUid){
  if(!gesture||!Number.isFinite(targetMm))return graph;
  const node=graph.nodes.find(item=>item.uid===gesture.node);
  if(node?.project!==gesture.project)return graph;
  const next=clamp(targetMm,gesture.min,gesture.max);
  if(next===gesture.value)return graph;
  const {project,control}=gesture;
  const delta=next-gesture.value;
  const local=clamp(control.value+delta,control.min,control.max);
  const apply=gesture.path==='primary'?moveAlongAxis:moveIncidentElement;
  let updated=apply(project,control,local,newGapUid);
  if(updated===project)return graph;
  if(gesture.spaceDepths.size){
    // Resizing air does not move an observation plane standing in that air.
    // Keep its element attachment and express the same station in the shorter gap.
    const inserted=control.openAt;
    updated={...updated,observation_planes:project.observation_planes.map(plane=>{
      const entry=gesture.spaceDepths.get(plane.uid);
      if(!entry)return plane;
      const index=entry.target+Number(inserted!=null && inserted<=entry.target);
      const length=updated.system.elements[index].length_mm;
      return {...plane,depth_mm:clamp(entry.depth-(local-control.value),0,length)};
    })};
  }
  const candidate={...graph,nodes:graph.nodes.map(item=>item===node?{...item,project:updated}:item)};
  if(gesture.links.length){
    const scene=chainOpticalGeometry(candidate);
    const remaining=new Set(scene.links.filter(link=>link.valid).map(link=>link.uid));
    if(gesture.links.some(uid=>!remaining.has(uid)))return graph;
    const anchor=chainAnchorPosition(scene,{nodeUid:gesture.node,pathUid:gesture.path,elementUid:gesture.uid});
    const tolerance=1e-8+64*Number.EPSILON*Math.abs(next);
    if(!anchor.valid||!anchor.placement_valid||Math.abs(anchor.z_mm-next)>tolerance)return graph;
  }
  return candidate;
}
