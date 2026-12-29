import {chainOpticalDragControl,moveChainOptic} from './chainOpticalDrag.js';

// Use the same selection records as the optical inspector. A coordinate on
// the table is local to this layout even when the 2D ruler is registered.
export function labSection(scene,graph,selection) {
  const selected=graph.nodes.find(node=>node.uid===selection?.node);
  const uid=selected?.kind==='study'?selected.section:selected?.uid;
  return scene.sections.find(section=>section.uid===uid) || scene.sections[0];
}

export function labKey(uid,selection) {
  if(!selection||selection.node!==uid)return null;
  const path=selection.path||'primary';
  if(selection.kind==='plane')return 'probe:'+selection.uid;
  if(selection.kind==='source')return path==='primary'?'source':'arm:'+path+':source';
  if(selection.kind==='element')return (path==='primary'?'main:':'arm:'+path+':')+selection.uid;
  return null;
}

export function sectionTools(scene,section) {
  const targets=new Map(),controls=new Map();
  function add(path,kind,uid) {
    if(!uid)return;
    const selection={node:section.uid,path,kind,uid};
    const key=labKey(section.uid,selection);
    // Reject ambiguous IDs rather than routing an edit to another component.
    targets.set(key,targets.has(key)?null:selection);
  }
  add('primary','source','primary');
  for(const row of section.positions)add('primary','element',row.element.uid);
  for(const plane of section.planes)add('primary','plane',plane.uid);
  for(const route of section.routes) {
    add(route.path.uid,'source',route.path.uid);
    for(const row of route.rows)add(route.path.uid,'element',row.element.uid);
  }
  function control(key) {
    if(!controls.has(key))controls.set(key,chainOpticalDragControl(scene,targets.get(key)));
    return controls.get(key);
  }
  return {
    target:key=>targets.get(key),
    bounds(key) {
      const item=control(key);
      return item?{min:item.min-item.offset,max:item.max-item.offset}:null;
    },
    move(graph,key,z,newGapUid) {
      const item=control(key);
      return item&&Number.isFinite(z)?moveChainOptic(graph,item,z+item.offset,newGapUid):graph;
    },
  };
}

function localAxes(traces,offset) {
  const axes={};
  for(const trace of traces) {
    const plane=axes[trace.axis]??={profile:[],profile_breaks:[],width_basis:trace.width_basis,solution_basis:trace.solution_basis};
    for(const segment of trace.segments) {
      if(plane.profile.length)plane.profile_breaks.push(plane.profile.length);
      for(const [z,r] of segment)plane.profile.push([z-offset,r]);
    }
  }
  return axes;
}

// A waveform or a geometric registration is not a transverse field. Never
// use a section's nominal Gaussian in place of its missing upstream samples.
// Preserve each solved segment's boundaries and do not superpose distinct
// channels or pulse times into a single solid envelope.
export function sectionProfiles(section,analysis) {
  const suppressSource=new Set(),omitted=new Set(),sampled=new Set();
  function profile(path,wavelength,local) {
    const upstream=section.deferredFields.some(field=>field.pathUid===path);
    const solved=section.traces.filter(trace=>trace.path_uid===path&&trace.field_basis==='solved-field');
    if(!upstream&&!solved.length)return local;
    suppressSource.add(path);
    const matching=solved.filter(t=>Number.isFinite(wavelength)&&wavelength>0&&Number.isFinite(t.wavelength_nm)&&
      Math.abs(t.wavelength_nm-wavelength)<=1e-8*wavelength);
    const channels=new Set(matching.map(t=>JSON.stringify([t.name,t.time_ns,t.solution_basis])));
    if(matching.length!==solved.length||channels.size>1)omitted.add(path);
    if(channels.size!==1)return {};
    sampled.add(path);
    return localAxes(matching,section.offset_mm);
  }
  const planes=profile('primary',section.project.system.wavelength_nm,analysis?.planes);
  const paths=section.routes.map(({path})=>{
    const input=analysis?.sections?.paths?.find(item=>item.uid===path.uid);
    return {uid:path.uid,axes:profile(path.uid,path.wavelength_nm,input?.axes)};
  });
  return {suppressSource,omitted,sampled,analysis:suppressSource.size?
    {...analysis,planes,sections:{...analysis?.sections,paths}}:analysis};
}

// Only the frozen consumer receipt proves that a specific port was bound.
// Equal numeric values in adjacent stages are not evidence of a transfer.
export function chainSources(graph,run) {
  const stages=new Map(graph.nodes.map(node=>[node.uid,node]));
  const receipts=new Map((run?.nodes||[]).map(row=>[row.uid,row]));
  const inputs=(graph.edges||[]).map(edge=>{
    const source=receipts.get(edge.from_node),target=receipts.get(edge.to_node);
    const ref=target?.connections?.[edge.to_input];
    const output=Object.hasOwn(source?.outputs||{},edge.from_port)?source.outputs[edge.from_port]:null;
    const layout=stages.get(edge.from_node)?.kind==='layout';
    const id=layout?source?.revision_id:source?.study_run_id;
    const matches=Number.isSafeInteger(id)&&id>0&&output&&target?.study_run_id&&
      ref?.port===edge.from_port&&id===(layout?ref.revision_id:ref.run_id);
    const missing=target?.blocked_by?.some(row=>row.node===edge.from_node&&row.port===edge.from_port&&row.input===edge.to_input);
    const state=!run?'pending':missing?'missing':matches?'bound':'unconfirmed';
    return {edge,source:stages.get(edge.from_node),target:stages.get(edge.to_node),state,id,
      targetId:target?.study_run_id,output:matches&&!missing?output:null,
      pump:state==='bound'&&output.port?.quantity==='laser.pump-operating-points.v1'?source.outputs:null,
      partial:source?.status==='partial'||target?.status==='partial'};
  });
  const assumptions=[];
  for(const node of graph.nodes) {
    const target=receipts.get(node.uid);
    for(const [input,link] of Object.entries(node.connections||{})){
      const ref=target?.connections?.[input];
      const kind=link.revision_id?'revision_id':'run_id',id=link[kind];
      const matches=Number.isSafeInteger(id)&&id>0&&target?.study_run_id&&ref?.[kind]===id&&ref.port===link.port;
      inputs.push({edge:{from_port:link.port,to_input:input,registration:link.registration},
        id,target:node,targetId:target?.study_run_id,archive:kind,partial:target?.status==='partial',
        state:!run?'pending':matches?'bound':'unconfirmed'});
    }
    if(node.metadata?.assumptions)assumptions.push({node,basis:node.metadata.assumptions});
    if(node.method==='scan_bound_thermal_cavity'&&Number.isFinite(node.inputs?.fallback_pump_radius_mm)) {
      assumptions.push({node,radius:node.inputs.fallback_pump_radius_mm,basis:node.inputs.fallback_radius_basis});
    }
  }
  return {inputs,assumptions};
}
