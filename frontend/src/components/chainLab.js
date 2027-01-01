import {chainOpticalDragControl,moveChainOptic} from './chainOpticalDrag.js';
import {thermalDisplay} from './chainOpticalGeometry.js';

// Use the same selection records as the optical inspector.
export function labSection(scene,graph,selection) {
  const selected=graph.nodes.find(node=>node.uid===selection?.node);
  const uid=selected?.kind==='study'?selected.section:selected?.uid;
  return scene.sections.find(section=>section.uid===uid) || scene.sections[0];
}

// Only narrow the drawing. Keep the graph and registrations untouched so
// dragging a focused element still respects its upstream reference plane.
export function sectionView(scene,uid) {
  if(!uid||scene.sections.length<2)return scene;
  const section=scene.sections.find(item=>item.uid===uid);
  if(!section)return scene;
  return {...scene,sections:[section],focusUid:uid,
    bounds:{...scene.bounds,x_min_mm:section.x0_mm,x_max_mm:section.x1_mm}};
}

export function labKey(uid,selection) {
  if(!selection||selection.node!==uid)return null;
  const path=selection.path||'primary';
  if(selection.kind==='plane')return 'probe:'+selection.uid;
  if(selection.kind==='terminal')return 'tail:'+selection.uid;
  if(selection.kind==='source')return path==='primary'?'source':'arm:'+path+':source';
  if(selection.kind==='element')return (path==='primary'?'main:':'arm:'+path+':')+selection.uid;
  return null;
}

// Element and path IDs are only unique inside their own section.
export const scopedKey=(uid,key)=>JSON.stringify(uid)+':'+key;

export function systemLabKey(selection) {
  const key=labKey(selection?.node,selection);
  return key&&scopedKey(selection.node,key);
}

// With no section filter, use the same registered z as the full 2D view.
// Single-section tables instead use the section's own origin.
export function sectionTools(scene,section) {
  const targets=new Map(),controls=new Map();
  function add(node,path,kind,uid) {
    if(!uid)return;
    const selection={node,path,kind,uid};
    const key=section?labKey(node,selection):systemLabKey(selection);
    // Reject ambiguous IDs rather than routing an edit to another component.
    targets.set(key,targets.has(key)?null:selection);
  }
  for(const {uid,positions,planes,routes} of section?[section]:scene.sections) {
    add(uid,'primary','source','primary');
    for(const row of positions)add(uid,'primary','element',row.element.uid);
    add(uid,'primary','terminal',positions.at(-1)?.element.uid);
    for(const plane of planes)add(uid,'primary','plane',plane.uid);
    for(const route of routes) {
      add(uid,route.path.uid,'source',route.path.uid);
      for(const row of route.rows)add(uid,route.path.uid,'element',row.element.uid);
    }
  }
  function control(key) {
    if(!controls.has(key))controls.set(key,chainOpticalDragControl(scene,targets.get(key)));
    return controls.get(key);
  }
  return {
    target(key){
      const target=targets.get(key);
      if(target?.kind!=='terminal')return target;
      const grip=control(key);
      return grip&&{...target,kind:grip.kind,uid:grip.uid};
    },
    bounds(key) {
      const item=control(key);
      if(!item)return null;
      const offset=section?item.offset:0;
      return {min:item.min-offset,max:item.max-offset};
    },
    move(graph,key,z,newGapUid) {
      const item=control(key);
      return item&&Number.isFinite(z)?moveChainOptic(graph,item,z+(section?item.offset:0),newGapUid):graph;
    },
  };
}

function localAxes(traces,offset) {
  const axes={};
  for(const trace of traces) {
    const plane=axes[trace.axis]??={profile:[],profile_breaks:[],width_basis:trace.width_basis,solution_basis:trace.solution_basis};
    if(trace.measurements?.length){
      (plane.measurements??=[]).push(...trace.measurements);
      plane.time_ns=trace.time_ns;
      plane.relativePower=trace.relativePower;
    }
    for(const segment of trace.segments) {
      if(plane.profile.length)plane.profile_breaks.push(plane.profile.length);
      for(const [z,r] of segment)plane.profile.push([z-offset,r]);
    }
  }
  return axes;
}

// Residual channels can cross several converters. Only follow the waveform
// feeding this section, never a projection on an unrelated branch.
function linkedProjection(graph,section,channels) {
  const out=section.node?.stage_output;
  if(out?.port!=='waveform'||!graph)return null;
  let node=graph.nodes.find(n=>n.uid===out.node&&n.section===section.uid);
  const seen=new Set();
  while(node&&!seen.has(node.uid)){
    seen.add(node.uid);
    if(node.method==='prepare_crystal_drive'){
      const projection=node.inputs?.projection;
      if(node.inputs?.seeds?.some(seed=>channels.has(seed.uid)))return null;
      if(projection&&(channels.has(projection.x_channel)||channels.has(projection.y_channel)))return projection;
    }else if(node.method!=='nonlinear_waveform_cascade')return null;
    const inputs=graph.edges.filter(e=>e.to_node===node.uid&&e.to_input==='waveform');
    if(inputs.length!==1||inputs[0].from_port!=='waveform')return null;
    node=graph.nodes.find(n=>n.uid===inputs[0].from_node);
  }
  return null;
}

// A waveform or a geometric registration is not a transverse field. Never
// use a section's nominal Gaussian in place of its missing upstream samples.
// Preserve each solved segment's boundaries and do not superpose distinct
// channels or pulse times into a single solid envelope.
export function sectionProfiles(section,analysis,allWavelengths=false,graph) {
  const suppressSource=new Set(),omitted=new Set(),sampled=new Set(),additional=[];
  function profile(path,wavelength,local) {
    const upstream=section.deferredFields.some(field=>field.pathUid===path);
    const solved=section.traces.filter(trace=>trace.path_uid===path&&trace.field_basis==='solved-field');
    if(!upstream&&!solved.length)return local;
    suppressSource.add(path);
    const groups=new Map();
    for(const t of solved){
      const nm=t.wavelength_nm;
      if(!Number.isFinite(nm)||nm<=0){omitted.add(path);continue;}
      const main=Number.isFinite(wavelength)&&wavelength>0&&Math.abs(nm-wavelength)<=1e-8*wavelength;
      const key=main?wavelength:nm;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(t);
    }
    // The overview may draw distinct converted wavelengths independently
    // at a common time. A cavity still displays only its own mode.
    const multi=allWavelengths&&(path!=='primary'||section.project.system.mode==='single_pass')&&
      new Set(solved.map(t=>t.time_ns)).size===1;
    let axes={};
    for(const [nm,traces] of groups){
      const byChannel=new Map();
      for(const t of traces){
        const ck=JSON.stringify([t.name,t.time_ns,t.solution_basis]);
        if(!byChannel.has(ck))byChannel.set(ck,[]);
        byChannel.get(ck).push(t);
      }
      // A declared pair shares one envelope at the same time and basis.
      let entries=[...byChannel.values()];
      if(entries.length===2){
        const channels=new Map(entries.map(list=>[list[0].name,list]));
        const projection=path==='primary'&&linkedProjection(graph,section,channels);
        const a=channels.get(projection?.x_channel),b=channels.get(projection?.y_channel);
        if(!a||!b||a===b||a[0].time_ns!==b[0].time_ns||a[0].solution_basis!==b[0].solution_basis){
          omitted.add(path);continue;
        }
        const span=list=>{
          let lo=Infinity,hi=-Infinity;
          for(const tr of list)for(const seg of tr.segments)for(const [z] of seg){
            if(z<lo)lo=z;if(z>hi)hi=z;
          }
          return hi-lo;
        };
        entries=[span(b)>span(a)+1e-6?b:a];
      }else if(entries.length!==1){
        omitted.add(path);continue;
      }
      if(!multi&&nm!==wavelength){omitted.add(path);continue;}
      sampled.add(path);
      const primaryFields=localAxes(entries[0],section.offset_mm);
      if(nm===wavelength)axes=primaryFields;
      else additional.push({pathUid:path,wavelength:nm,axes:primaryFields,label:entries[0][0].name});
    }
    return axes;
  }
  const planes=profile('primary',section.project.system.wavelength_nm,analysis?.planes);
  const paths=section.routes.map(({path})=>{
    const input=analysis?.sections?.paths?.find(item=>item.uid===path.uid);
    return {uid:path.uid,axes:profile(path.uid,path.wavelength_nm,input?.axes)};
  });
  return {suppressSource,omitted,sampled,additional,analysis:suppressSource.size?
    {...analysis,planes,sections:{...analysis?.sections,paths}}:analysis};
}

export function labProfiles(graph,section,analysis,run,updating,localReady,allWavelengths=false) {
  const mode=thermalDisplay(graph,section,run,updating,localReady);
  // Replacing a cavity mode must not change the field of its incoming pump.
  const local=mode?{...section,traces:section.traces.filter(t=>t.path_uid!=='primary'||t.field_basis!=='solved-field')}:section;
  const profiles=sectionProfiles(local,mode==='no-field'?{...analysis,planes:{}}:analysis,allWavelengths,graph);
  return {section,mode,...profiles};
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
