import {adjustableGap,appendOptic,benchLayout,freeSpace,hasEndMirrors,insertOptic,materialSpace,newIncidentPath} from './benchGeometry.js';
import {chainOpticalGeometry,chainReferencePlane} from './chainOpticalGeometry.js';

export function chainPlacementTarget(node,selection){
  if(!node?.project)return null;
  const {project}=node;
  const active=selection?.node===node.uid?selection:null;
  const pathUid=active?.path||'primary';
  const route=pathUid==='primary'?null:benchLayout(project).routes.find(item=>item.path.uid===pathUid);
  const path=route?.path||project.system;
  const train=route?route.arm:project;
  const index=active?.kind==='element'?path.elements.findIndex(item=>item.uid===active.uid):-1;
  const element=path.elements[index];
  const part=train.parts?.find(item=>item.element_index===index);
  const gap=element?.kind==='space'&&!element.clear_aperture&&!materialSpace(element,part,train.component_context)?element:null;
  return {pathUid:route?pathUid:'primary',path,train,route,index,gap,
    mode:gap?'gap':route?'join':hasEndMirrors(path)?'beforeMirror':'append'};
}

const failed=reason=>({reason});
const locationMatches=(a,b)=>b.valid && Math.abs(a.z_mm-b.z_mm)<=1e-8+64*Number.EPSILON*Math.abs(a.z_mm);

// This command adds a separate local launch. It must not replace a primary
// field handed over by another stage or change an existing pump binding.
export function placeChainBranch(node,selection,settings) {
  if(node?.kind!=='layout'||selection?.node!==node.uid||selection.kind!=='element'||
    (selection.path && selection.path!=='primary')||settings.main||
    !node.project.system.elements.some(el=>el.uid && el.uid===selection.uid))return failed('noTarget');
  const {project}=node;
  if(project.incident_paths?.length>=12)return failed('pathLimit');
  const {target_uid,wavelength_nm,power_w,length_mm,source}=settings;
  const path=newIncidentPath(project,target_uid);
  if(!path)return failed('noTarget');
  // Keep the traditional launch at the element face when distance is zero.
  // No loss rows are invented. Referencing the new gap from a power stage
  // would also prevent the user from inserting the first lens into it.
  const branch={...path,...source,wavelength_nm,
    elements:length_mm>0?[freeSpace('自由传播',length_mm)]:[],
    power_budget:{wavelength_nm,input_w:{low:power_w},stages:[]}};
  return {project:{...project,incident_paths:[...(project.incident_paths||[]),branch]},
    selection:{node:node.uid,kind:'source',path:path.uid,uid:path.uid}};
}

function hasSegmentConsumers(graph,node,target){
  const {gap,pathUid}=target;
  const uid=encodeURIComponent(gap.uid),arm=encodeURIComponent(pathUid);
  const scope=target.route?'arm':'host';
  const explicitPort=(graph.edges||[]).some(edge=>{
    if(edge.from_node!==node.uid||typeof edge.from_port!=='string')return false;
    if(edge.from_port===`v1/${arm}/element/${uid}/length`)return true;
    const [version,path,part,element]=edge.from_port.split('/');
    return version==='v1'&&part===scope&&element===uid&&(!target.route||path===arm);
  });
  const budgets=target.route?[target.path.power_budget]:[
    node.project.single_pass_power,...(node.project.incident_paths||[]).map(path=>path.power_budget),
  ];
  return explicitPort||budgets.some(budget=>budget?.stages?.some(stage=>stage.scope===scope&&stage.element_uid===gap.uid));
}

export function placeChainOptic(graph,node,selection,preset,{positionMm}={}){
  const target=chainPlacementTarget(node,selection);
  if(!target||!preset)return failed('noTarget');
  const {project}=node,{route,train,path,index,gap}=target;
  const footprint=preset.length_mm||0;
  const exact=positionMm!=null;
  if(exact&&!Number.isFinite(positionMm))return failed('position');
  if(exact&&!gap)return failed('noGap');
  if(train.system.elements.length>(gap?78:79))return failed('capacity');
  const layout=gap?benchLayout(project):null;
  const originalScene=exact||graph.physical_links?.length?chainOpticalGeometry(graph):null;
  let before,placedPosition;
  if(gap){
    if(!adjustableGap(train,index))return failed('lockedGap');
    if(gap.length_mm<=0||gap.length_mm<footprint)return failed('tooShort');
    if(hasSegmentConsumers(graph,node,target))return failed('usedGap');
    before=(gap.length_mm-footprint)/2;
    if(exact){
      const section=originalScene.sections.find(item=>item.uid===node.uid);
      const branch=section?.routes.find(item=>item.path.uid===target.pathUid);
      const start=route?branch?.rows[index]?.start??branch?.local_rows[index]?.start:section?.positions[index]?.start;
      const tolerance=1e-8+64*Number.EPSILON*Math.abs(positionMm);
      if(!Number.isFinite(start)||positionMm<start-tolerance||positionMm>start+gap.length_mm+tolerance)return failed('position');
      before=Math.max(0,Math.min(gap.length_mm-footprint,positionMm-start));
      placedPosition=start+before;
    }
  }
  const previous=train.parts?train:{...train,parts:[]};
  const edited=gap?insertOptic(previous,index,preset,before):appendOptic(previous,preset);
  const keys=new Set(path.elements.map(item=>item.uid));
  const added=edited.system.elements.find(item=>!keys.has(item.uid)&&
    (!gap||item===edited.system.elements[index+1]));
  if(!added)return failed('noTarget');
  const updated=route?{...project,incident_paths:project.incident_paths.map(item=>item===path?
    {...item,elements:edited.system.elements,parts:edited.parts}:item)}:edited;

  if(gap){
    const oldRoutes=layout.routes.filter(item=>!item.broken);
    const broken=benchLayout(updated).routes.some(item=>item.broken&&oldRoutes.some(old=>old.path.uid===item.path.uid));
    if(broken)return failed('branch');
    if(!route&&preset.kind==='mirror'&&oldRoutes.some(item=>item.shared.some(row=>row.index===index))){
      // Existing through routes require a selected reflected/transmitted port
      // at each shared mirror. A default mirror cannot choose it for them.
      return failed('branch');
    }
    const start=route?null:layout.positions[index].start+before;
    for(const plane of project.observation_planes||[]){
      const endpoint={plane_uid:plane.uid};
      const old=chainReferencePlane(project,endpoint);
      if(!old.valid)continue;
      const next=chainReferencePlane(updated,endpoint);
      if(!locationMatches(old,next))return failed('station');
      // Inserting a thick optic over a saved fixed-z measurement changes the
      // measurement's physical medium even when its coordinate stays fixed.
      if(!route&&plane.position_reference==='fixed_z'&&footprint>0){
        if(old.z_mm>start&&old.z_mm<start+footprint)return failed('station');
      }
    }
  }
  if(graph.physical_links?.length){
    const affected={...graph,nodes:graph.nodes.map(item=>item.uid===node.uid?{...item,project:updated}:item)};
    const next=chainOpticalGeometry(affected);
    if(originalScene.links.some((link,i)=>link.valid&&(!next.links[i]?.valid||
        gap&&(!locationMatches(link.from,next.links[i].from)||!locationMatches(link.to,next.links[i].to))))){
      return failed('registration');
    }
  }
  return {project:updated,selection:{node:node.uid,path:target.pathUid,kind:'element',uid:added.uid},
    ...(exact&&{positionMm:placedPosition})};
}
