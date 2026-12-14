// Presentation geometry only: no optical solver or inferred physical connections.
import {benchPositions} from './benchGeometry.js';
import {equalValues} from './projectDraft.js';

const pixelsPerMm=.8;
export function chainPathGeometry(elements) {
  const rows=benchPositions({system:{elements}});
  return rows.map(row=>{
    const startX=150+row.index*90+row.start*pixelsPerMm;
    const endX=startX+(row.end-row.start)*pixelsPerMm;
    return {...row,startX,endX,x:(startX+endX)/2};
  });
}

export function chainPlaneX(rows,plane) {
  const fixed=plane.position_reference==='fixed_z';
  const choose=fixed&&plane.boundary_side==='downstream'?'findLast':'find';
  const row=rows[choose](item=>fixed?plane.z_mm>=item.start&&plane.z_mm<=item.end:item.element.uid===plane.target_uid);
  if(!row)return null;
  const depth=fixed?plane.z_mm-row.start:plane.depth_mm??0;
  return row.startX+depth*pixelsPerMm;
}
export function chainIssues(graph) {
  const errors=[],uids=new Set(),targets=new Set();
  if(!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges))return ['invalid_graph'];
  for(const node of graph.nodes){
    if(!node.uid || uids.has(node.uid))errors.push('duplicate_node');
    uids.add(node.uid);
  }
  const links=new Map(graph.nodes.map(node=>[node.uid,[]]));
  for(const edge of graph.edges){
    if(!uids.has(edge.from_node)||!uids.has(edge.to_node)||!edge.from_port||!edge.to_input){errors.push('invalid_edge');continue;}
    const key=JSON.stringify([edge.to_node,edge.to_input]);
    if(targets.has(key))errors.push('duplicate_input');
    targets.add(key);links.get(edge.from_node).push(edge.to_node);
  }
  const visiting=new Set(),done=new Set();
  function visit(uid){
    if(visiting.has(uid)){errors.push('cycle');return;}
    if(done.has(uid))return;
    visiting.add(uid);for(const next of links.get(uid)||[])visit(next);
    visiting.delete(uid);done.add(uid);
  }
  for(const uid of uids)visit(uid);
  return [...new Set(errors)];
}

export function withoutChainNode(graph,uid) {
  return {...graph,nodes:graph.nodes.filter(node=>node.uid!==uid).map(node=>node.section===uid?{...node,section:null}:node),
    edges:graph.edges.filter(edge=>edge.from_node!==uid && edge.to_node!==uid),
    ...(graph.physical_links && {physical_links:graph.physical_links.filter(link=>link.from.node!==uid&&link.to.node!==uid)})};
}

export function replaceChainEdge(graph,edge) {
  return {...graph,edges:[...graph.edges.filter(old=>old.to_node!==edge.to_node || old.to_input!==edge.to_input),edge]};
}

export function interLayoutTransfers(graph) {
  const sections=new Map(graph.nodes.map(node=>[node.uid,node.kind==='layout'?node.uid:node.section]));
  const physical=new Set((graph.physical_links||[]).map(link=>JSON.stringify([link.from.node,link.to.node])));
  const transfers=new Map();
  for(const edge of graph.edges){
    const from_node=sections.get(edge.from_node),to_node=sections.get(edge.to_node);
    const key=JSON.stringify([from_node,to_node]);
    if(!from_node||!to_node||from_node===to_node||physical.has(key))continue;
    if(!transfers.has(key))transfers.set(key,{from_node,to_node,ports:[]});
    transfers.get(key).ports.push(edge);
  }
  return [...transfers.values()];
}

function boxesCollide(a, b, pad = 12) {
  return a.x < b.x + b.width + pad && a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad && a.y + a.height + pad > b.y;
}

export function chainBoxes(graph) {
  const depth=new Map(graph.nodes.map(node=>[node.uid,0]));
  const ordering=graph.nodes.every(node=>node.kind==='layout')
    ? [...graph.edges,...(graph.physical_links||[]).filter(link=>link.from.node!==link.to.node).map(link=>({
      from_node:link.from.node,to_node:link.to.node,from_port:link.from.plane_uid,to_input:link.to.plane_uid,
    }))] : graph.edges;
  if(!chainIssues({...graph,edges:ordering}).includes('cycle'))for(let i=0;i<graph.nodes.length;i++)for(const edge of ordering){
    if(depth.has(edge.from_node)&&depth.has(edge.to_node))depth.set(edge.to_node,Math.max(depth.get(edge.to_node),depth.get(edge.from_node)+1));
  }
  const sizes=new Map(graph.nodes.map(node=>{
    const project=node.project, paths=[project?.system,...(project?.incident_paths||[])];
    const width=node.kind==='layout'?Math.max(640,80+(project?.observation_planes?.length||0)*150,
      ...paths.map(path=>(chainPathGeometry(path?.elements||[]).at(-1)?.endX||110)+120),
      160+(project?.network?.components?.length||0)*150):360;
    const height=node.kind==='layout'?110+paths.length*116+(project?.observation_planes?.length?70:0)+
      (project?.network?.components?.length?Math.max(180,110+(project.network.links?.length||0)*7):0):152;
    return [node.uid,{width,height}];
  }));
  const cols=[];
  for(const node of graph.nodes){const d=depth.get(node.uid)||0;cols[d]=Math.max(cols[d]||0,sizes.get(node.uid).width);}
  const left=cols.map((_,i)=>cols.slice(0,i).reduce((sum,width)=>sum+(width||360)+100,30)),rowEnds=new Map();
  const initial = graph.nodes.map(node=>{
    const col=depth.get(node.uid)||0,size=sizes.get(node.uid),y=rowEnds.get(col)||30;
    rowEnds.set(col,y+size.height+70);
    return {uid:node.uid,...size,x:Number.isFinite(node.position?.x)?node.position.x:left[col],y:Number.isFinite(node.position?.y)?node.position.y:y};
  });
  // If explicit backend/saved coordinates cause cards to overlap (e.g. tight default templates),
  // compute a clean stratified non-overlapping swimlane layout: layouts on top, studies below.
  let hasOverlap = false;
  for (let i = 0; i < initial.length && !hasOverlap; i++) {
    for (let j = i + 1; j < initial.length; j++) {
      if (boxesCollide(initial[i], initial[j], 8)) { hasOverlap = true; break; }
    }
  }
  if (!hasOverlap) return initial;

  const layouts = graph.nodes.filter(n => n.kind === 'layout');
  const studies = graph.nodes.filter(n => n.kind !== 'layout');
  const pos = new Map();
  let curX = 32, maxLayoutBottom = 32;
  for (const node of layouts) {
    const size = sizes.get(node.uid);
    pos.set(node.uid, { uid: node.uid, ...size, x: curX, y: 32 });
    curX += size.width + 88;
    maxLayoutBottom = Math.max(maxLayoutBottom, 32 + size.height);
  }
  const studyTop = layouts.length ? maxLayoutBottom + 84 : 32;
  const colY = new Map();
  let orphanX = 32;
  for (const node of studies) {
    const size = sizes.get(node.uid);
    const parent = node.section && pos.get(node.section);
    const colKey = parent ? node.section : '__orphan__';
    const baseX = parent ? parent.x : orphanX;
    const nextY = colY.get(colKey) ?? studyTop;
    pos.set(node.uid, { uid: node.uid, ...size, x: baseX, y: nextY });
    colY.set(colKey, nextY + size.height + 44);
    if (!parent) orphanX += size.width + 64;
  }
  return graph.nodes.map(node => pos.get(node.uid));
}

export function boundingBox(boxes) {
  if(!boxes.length)return {x:0,y:0,width:800,height:420};
  const x=Math.min(...boxes.map(box=>box.x))-25,y=Math.min(...boxes.map(box=>box.y))-25;
  return {x,y,width:Math.max(...boxes.map(box=>box.x+box.width))-x+25,height:Math.max(...boxes.map(box=>box.y+box.height))-y+25};
}

export function chainCamera(bounds,size,camera) {
  const fit=Math.min(size.width/bounds.width,size.height/bounds.height,4);
  const scale=Math.max(Math.min(fit,.05),Math.min(5,camera?.scale??fit));
  const width=size.width/scale,height=size.height/scale;
  const clamp=(center,span,at,extent)=>Math.max(at-span*.35,Math.min(at+extent+span*.35,center));
  const x=clamp(camera?.x??bounds.x+bounds.width/2,width,bounds.x,bounds.width);
  const y=clamp(camera?.y??bounds.y+bounds.height/2,height,bounds.y,bounds.height);
  return {x:x-width/2,y:y-height/2,width,height,scale,fit};
}

export function zoomChainCamera(view,factor,point={x:view.x+view.width/2,y:view.y+view.height/2}) {
  const scale=Math.max(Math.min(view.fit,.05),Math.min(5,view.scale*factor));
  return {scale,x:point.x+(view.x+view.width/2-point.x)*view.scale/scale,
    y:point.y+(view.y+view.height/2-point.y)*view.scale/scale};
}

const objectRecord=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const optionalRecords=(value,check=objectRecord)=>value==null||Array.isArray(value)&&value.every(check);
export function layoutRecord(project) {
  return Boolean(objectRecord(project)&&Array.isArray(project.system?.elements)&&project.system.elements.every(objectRecord)
    && optionalRecords(project.incident_paths,path=>objectRecord(path)&&Array.isArray(path.elements)&&path.elements.every(objectRecord))
    && optionalRecords(project.observation_planes)&&optionalRecords(project.parts)
    && (!project.network||objectRecord(project.network)&&Array.isArray(project.network.components)
      && project.network.components.every(component=>objectRecord(component)&&objectRecord(component.model))
      && optionalRecords(project.network.links,link=>objectRecord(link)&&objectRecord(link.a)&&objectRecord(link.b))
      && optionalRecords(project.network.drives,drive=>objectRecord(drive)&&objectRecord(drive.at))));
}
export function graphRecord(value) {
  return Boolean(value && Array.isArray(value.nodes) && Array.isArray(value.edges) && typeof value.title==='string'
    && value.edges.every(objectRecord)
    && optionalRecords(value.physical_links,link=>objectRecord(link)&&objectRecord(link.from)&&objectRecord(link.to))
    && value.nodes.every(node=>node && typeof node.uid==='string' && typeof node.label==='string' &&
      (node.kind==='study'?typeof node.method==='string' && (node.inputs===undefined||node.inputs && typeof node.inputs==='object' && !Array.isArray(node.inputs)):
        node.kind==='layout' && layoutRecord(node.project))));
}

export function chooseChainOpening(recovered, requestedId, history) {
  const cached = graphRecord(recovered?.graph);
  const dirty = cached && (Object.values(recovered.pendingFields || {}).some(Boolean) ||
    (recovered.baseline ? !equalValues(recovered.graph, recovered.baseline) :
      Boolean(recovered.graph.title || recovered.graph.nodes.length)));
  if (dirty) {
    const head = recovered.head ?? null;
    const pendingId = requestedId != null && requestedId !== head ? requestedId : null;
    return {restore: true, dirty: true, pendingId, readId: pendingId == null ? head : null};
  }

  const current = requestedId ?? history?.find(item => !item.superseded)?.id;
  if (current != null) return {restore: false, dirty: false, pendingId: null, readId: current};
  return {restore: cached, dirty: false, pendingId: null, readId: cached ? recovered.head ?? null : null};
}
