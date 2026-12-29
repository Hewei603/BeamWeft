import {benchLayout} from './benchGeometry.js';
import {profileSegments} from './opticalProfile.js';
import {differentAtSameZ} from './plotViewport.js';
import {chainOpticalInputRoles} from './chainOpticalInputs.js';

// All longitudinal coordinates are unfolded millimetres. A lane is only a
// drawing row: neither a transverse position nor a propagation distance.
const axes = ['tangential', 'sagittal'];
const finite = Number.isFinite;
const samePosition = (a,b) => Math.abs(a-b) <= 1e-8+64*Number.EPSILON*Math.max(Math.abs(a),Math.abs(b));
const sameWavelength = (a,b) => Math.abs(a-b) <= 1e-8*Math.max(Math.abs(a),Math.abs(b));
const issue = (code,message,context={},message_en=message) => ({code,message,message_en,...context});
const invalid = error => ({valid:false,z_mm:null,error});

function referencePlane(project, endpoint, geometry) {
  const plane = project.observation_planes?.find(row => row.uid === endpoint?.plane_uid);
  if (!plane) return invalid('观察面不存在。');
  const fixed=plane.position_reference === 'fixed_z';
  const row=fixed ? null : geometry.positions.find(item => item.element.uid === plane.target_uid);
  const coordinate=fixed ? plane.z_mm : plane.depth_mm;
  const min=row?.start ?? 0, max=row?.end ?? geometry.positions.at(-1)?.end ?? 0;
  const z_mm=fixed ? coordinate : min+coordinate;
  if ((!fixed && !row) || !finite(coordinate) || z_mm < min || z_mm > max)
    return invalid('观察面不在已定义的光路范围内。');
  const path_uid = endpoint.path_uid || 'primary';
  const route = path_uid === 'primary' ? null : geometry.routes.find(row => row.path.uid === path_uid);
  if (path_uid !== 'primary' && !route) return invalid('所选入射光路不存在。');
  if (route && (route.broken || !finite(route.sourceZ) || z_mm < route.entrance.start || z_mm > route.endZ ||
    (!fixed && !route.shared.some(row => row.element.uid === plane.target_uid))))
    return invalid('所选光路没有到达这一观察面。');
  // A declared optic surface has a real position even if the observation
  // solver only samples homogeneous spaces. Placement is not a field solve.
  return {valid:true,z_mm,path_uid,plane,
    wavelength_nm:route ? route.path.wavelength_nm ?? null : project.system.wavelength_nm ?? null};
}

// Reference planes are resolved anew from element identities and lengths, so
// an element-depth station follows a geometry edit while fixed-z does not.
export function chainReferencePlane(project, endpoint) {
  if (!Array.isArray(project?.system?.elements)) return invalid('光路几何不存在。');
  return referencePlane(project,endpoint,benchLayout(project));
}

// The primary wavelength describes the input of a conversion stage. At its
// exit the declared generated channel can share that axis with the residual
// input. This validates a geometric handoff only, never a field or its power.
function matchesGeneratedExit(nodes,layout,geometry,from,to) {
  const out=layout.stage_output;
  if(layout.stage_type!=='frequency_conversion_stage'||layout.project.system.mode!=='single_pass'||
    from.path_uid!=='primary'||!samePosition(from.z_mm,geometry.positions.at(-1)?.end)||
    !out?.channel_uid||!finite(out.wavelength_nm)||!sameWavelength(out.wavelength_nm,to.wavelength_nm))return false;
  const study=nodes.find(n=>n.uid===out.node);
  if(study?.kind!=='study'||study.section!==layout.uid||
    !geometry.positions.some(row=>row.element.uid&&row.element.uid===study.crystal_field?.element_uid))return false;
  let incident,generated;
  if(study.method==='nonlinear_waveform_cascade'&&out.port==='waveform') {
    const stages=study.inputs?.stages;
    if(!Array.isArray(stages)||stages.length!==1)return false;
    const {ports,model}=stages[0]||{};
    if(!model||!Array.isArray(ports)||ports.some(p=>typeof p!=='string'||!p)||ports.at(-1)!==out.channel_uid||
      ports.length!==(['sfg','dfg'].includes(model.process)?3:2)||new Set(ports).size!==ports.length)return false;
    if(model.process==='shg'){
      incident=model.fundamental_nm;
      generated=incident/2;
    }else if(model.process==='sfg'&&finite(model.second_nm)&&model.second_nm>0){
      incident=model.first_nm;
      generated=1/(1/incident+1/model.second_nm);
    }else if(model.process==='dfg'&&finite(model.signal_nm)&&model.signal_nm>model.pump_nm){
      incident=model.pump_nm;
      generated=1/(1/incident-1/model.signal_nm);
    }else if(model.process==='raman'&&finite(model.raman_shift_cm1)&&model.raman_shift_cm1>0){
      incident=model.pump_nm;
      generated=1e7/(1e7/incident-model.raman_shift_cm1);
    }
  }else if(study.method==='nanosecond_opo_model'&&out.port==='power_waveform'&&out.channel_uid==='idler'){
    incident=study.inputs?.pump_nm;
    const signal=study.inputs?.signal_nm;
    if(finite(signal)&&signal>incident)generated=1/(1/incident-1/signal);
  }
  return finite(incident)&&sameWavelength(incident,from.wavelength_nm)&&
    finite(generated)&&generated>0&&sameWavelength(generated,out.wavelength_nm);
}

function savedSegments(plane, offset) {
  if (!plane) return [];
  if (!Array.isArray(plane.profile)) return profileSegments(plane).flatMap(segment =>
    savedSegments({profile:segment.map(point => [point.z_mm,point.radius_mm])},offset));
  const result = [], breaks = new Set(plane.profile_breaks || []);
  let segment;
  for (const [index,point] of plane.profile.entries()) {
    if (!Array.isArray(point) || !finite(point[0]) || !finite(point[1]) || point[1] < 0) {
      segment = null;
      continue;
    }
    const [z,r] = point, prior = segment?.at(-1);
    if (!segment || breaks.has(index) || prior && differentAtSameZ(z+offset,r,prior[0],prior[1])) {
      segment = [];
      result.push(segment);
    }
    segment.push([z+offset,r]);
  }
  return result;
}

function tracesFor(project, analysis, offset, deferredFields) {
  const paths = [{uid:'primary',name:project.system.mode === 'single_pass' ? '主光束' : '腔模',
    wavelength_nm:project.system.wavelength_nm,axes:analysis?.planes},
  ...(project.incident_paths || []).map(path => ({...path,axes:analysis?.sections?.paths?.find(row => row.uid === path.uid)?.axes}))];
  return paths.flatMap(path => axes.flatMap(axis => {
    const plane = path.axes?.[axis], segments = savedSegments(plane,offset);
    if (!segments.length) return [];
    return [{path_uid:path.uid,name:path.name,axis,wavelength_nm:path.wavelength_nm ?? null,segments,
      field_basis:deferredFields.some(field => field.pathUid===path.uid)?'conditional-input':
        path.uid==='primary'&&project.system.mode!=='single_pass'?'cavity-mode':'specified-source',
      beam_quality_m2:plane.beam_quality_m2 ?? null,width_basis:plane.width_basis ?? null,
      stable:plane.stable ?? null,marginal:plane.marginal ?? null}];
  }));
}

function solvedTracesFor(spatial, sectionUid, offset) {
  if (!spatial) return [];
  return (spatial.segments || []).filter(segment => segment.node_uid === sectionUid).flatMap(segment =>
    axes.flatMap(axis => {
      const samples = segment.samples || [], groups = [];
      let current = null;
      for (const reading of samples) {
        const z = reading.z_mm, width = reading.radii_mm?.[axis];
        if (!finite(z) || !finite(width) || width <= 0) {
          current = null;
          continue;
        }
        if (!current || (current.length && differentAtSameZ(z+offset,width,...current.at(-1)))) {
          current = [];
          groups.push(current);
        }
        current.push([z+offset,width]);
      }
      return groups.length ? [{path_uid:segment.path_uid, name:segment.channel_uid, axis,
        wavelength_nm:segment.wavelength_nm, segments:groups, field_basis:'solved-field',
        solution_basis:segment.basis, width_basis:segment.basis==='hot-cavity-mode'?'gaussian':'second_moment',
        time_ns:segment.time_ns}] : [];
    }));
}

function shiftedRow(row,offset) {
  return {...row,local_start_mm:row.start,local_end_mm:row.end,
    start:finite(offset) ? row.start+offset : null,end:finite(offset) ? row.end+offset : null};
}

function intervalOf(section) {
  let min = section.offset_mm, max = section.offset_mm;
  const include = value => {if (finite(value)) {min=Math.min(min,value);max=Math.max(max,value);}};
  for (const row of section.positions) {include(row.start);include(row.end);}
  for (const route of section.routes) {
    include(route.sourceZ);include(route.endZ);
    for (const row of route.rows) {include(row.start);include(row.end);}
  }
  for (const plane of section.planes) include(plane.z_mm);
  for (const trace of section.traces) for (const segment of trace.segments) for (const [z] of segment) include(z);
  return {x0_mm:min,x1_mm:max};
}

const overlaps = (a0,a1,b0,b1) => Math.min(a1,b1)-Math.max(a0,b0) > 1e-8;

/** Prepare a read-only scene from the graph and exact-version optical analyses.
 * A physical link registers its two reference planes at the same axial z.
 * Data edges alone never imply a spatial registration or a beam envelope.
 */
export function chainOpticalGeometry(graph, analysesByNode={}, spatial=null) {
  const issues = [], nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const inputRoles=chainOpticalInputRoles(graph);
  const layouts = nodes.filter(node => node.kind === 'layout');
  const validLayouts = layouts.filter(node => {
    if (Array.isArray(node.project?.system?.elements)) return true;
    issues.push(issue('invalid_layout','区段没有可读取的光路几何。',{node_uid:node.uid},'This section has no readable optical geometry.'));
    return false;
  });
  const byUid = new Map(validLayouts.map(node => [node.uid,node]));
  const geometry = new Map(validLayouts.map(node => [node.uid,benchLayout(node.project)]));
  const adjacency = new Map(validLayouts.map(node => [node.uid,[]]));
  const incoming = new Set(), gaps = [];
  const links = (graph?.physical_links || []).map((link,index) => {
    const uid = link.uid || `physical-${index}`;
    const resolve = endpoint => {
      const node = byUid.get(endpoint?.node);
      return node ? {...referencePlane(node.project,endpoint,geometry.get(node.uid)),node:node.uid,plane_uid:endpoint.plane_uid} : invalid('区段不存在。');
    };
    const from = resolve(link.from), to = resolve(link.to);
    const known=from.valid&&to.valid&&finite(from.wavelength_nm)&&finite(to.wavelength_nm)&&
      from.wavelength_nm>0&&to.wavelength_nm>0;
    if(known&&!sameWavelength(from.wavelength_nm,to.wavelength_nm)&&
      matchesGeneratedExit(nodes,byUid.get(from.node),geometry.get(from.node),from,to)){
      from.wavelength_nm=byUid.get(from.node).stage_output.wavelength_nm;
    }
    const compatible = known&&sameWavelength(from.wavelength_nm,to.wavelength_nm);
    if (!compatible) {
      const reason = !from.valid ? from.error : !to.valid ? to.error : '配准两端需要已知且相同的波长。';
      issues.push(issue('invalid_registration',reason,{link_uid:uid},'The reference planes or their wavelength registration are invalid.'));
      gaps.push({uid,from_node:link.from?.node,to_node:link.to?.node,reason:'invalid_registration',message:reason});
      return {uid,from:{...link.from,...from},to:{...link.to,...to},basis:link.basis,valid:false,residual_mm:null};
    }
    const delta = from.z_mm-to.z_mm;
    adjacency.get(from.node).push({uid:to.node,delta,link_uid:uid});
    adjacency.get(to.node).push({uid:from.node,delta:-delta,link_uid:uid});
    incoming.add(to.node);
    return {uid,from:{...link.from,...from,local_z_mm:from.z_mm},to:{...link.to,...to,local_z_mm:to.z_mm},basis:link.basis,valid:true,residual_mm:0};
  });
  const offsets = new Map(), membership = new Map(), components = [];
  const roots = [...validLayouts.filter(node => !incoming.has(node.uid)),...validLayouts.filter(node => incoming.has(node.uid))];
  for (const root of roots) {
    if (offsets.has(root.uid)) continue;
    const component = {uid:`frame-${components.length}`,root_uid:root.uid,node_uids:[],consistent:true,registered:false};
    offsets.set(root.uid,0);
    const pending = [root.uid];
    for (let index=0;index<pending.length;index++) {
      const uid = pending[index];
      membership.set(uid,component.uid);
      component.node_uids.push(uid);
      for (const next of adjacency.get(uid)) {
        const offset = offsets.get(uid)+next.delta;
        if (!offsets.has(next.uid)) {offsets.set(next.uid,offset);pending.push(next.uid);}
        else if (!samePosition(offsets.get(next.uid),offset)) component.consistent=false;
      }
    }
    component.registered=component.node_uids.length>1 && component.consistent;
    components.push(component);
  }
  for (const link of links.filter(row => row.valid)) {
    link.component=membership.get(link.from.node);
    link.from.z_mm=link.from.local_z_mm+offsets.get(link.from.node);
    link.to.z_mm=link.to.local_z_mm+offsets.get(link.to.node);
    link.residual_mm=link.to.z_mm-link.from.z_mm;
    if (!samePosition(link.from.z_mm,link.to.z_mm)) {
      link.valid=false;
      issues.push(issue('conflicting_registration','参考面配准构成矛盾闭环；这一坐标系的相对位置待核对。',
        {link_uid:link.uid,residual_mm:link.residual_mm},'Reference-plane registrations conflict; relative placement in this frame is provisional.'));
      gaps.push({uid:link.uid,from_node:link.from.node,to_node:link.to.node,reason:'invalid_registration',
        message:'配准闭环不一致，相对位置待核对。'});
    }
  }
  const sections = validLayouts.map(node => {
    const project=node.project, local=geometry.get(node.uid), offset=offsets.get(node.uid);
    const component=components.find(row => row.uid === membership.get(node.uid));
    const analysis=analysesByNode instanceof Map ? analysesByNode.get(node.uid) : analysesByNode[node.uid];
    const positions=local.positions.map(row => shiftedRow(row,offset));
    const routes=local.routes.map(route => {
      if (route.broken) issues.push(issue('broken_incident_path','入射支路未完整连接到主光路。',
        {node_uid:node.uid,path_uid:route.path.uid},'An incident path is not fully connected to its host optics.'));
      const sourceZ=finite(route.sourceZ) ? route.sourceZ+offset : null;
      return {...route,local_rows:route.rows,local_source_z_mm:route.sourceZ,sourceZ,
        endZ:finite(route.endZ) ? route.endZ+offset : null,
        entrance:route.entrance ? positions[route.entrance.index] : null,
        shared:route.shared.map(row => positions[row.index]),
        rows:route.rows.map(row => shiftedRow(row,sourceZ)),coordinate_status:sourceZ === null ? 'unregistered' : 'registered'};
    });
    const planes=(project.observation_planes || []).map(plane => {
      const reference=referencePlane(project,{plane_uid:plane.uid},local);
      const local_z_mm=reference.valid ? reference.z_mm : null;
      const path_uids=['primary',...routes.map(route => route.path.uid)].filter(path_uid =>
        referencePlane(project,{plane_uid:plane.uid,path_uid},local).valid);
      if (!reference.valid) issues.push(issue('invalid_plane',reference.error,{node_uid:node.uid,plane_uid:plane.uid},'An observation plane is outside the defined geometry.'));
      return {...plane,valid:reference.valid,local_z_mm,z_mm:local_z_mm === null ? null : local_z_mm+offset,path_uids};
    });
    const deferredFields=[...(inputRoles.get(node.uid)||[])].filter(([pathUid])=>pathUid!=='primary'||project.system.mode==='single_pass')
      .map(([pathUid,roles])=>({pathUid,roles:[...roles]}));
    const solved=solvedTracesFor(spatial,node.uid,offset);
    const hasHotMode=project.system.mode!=='single_pass'&&solved.some(trace=>trace.path_uid==='primary');
    const preview=tracesFor(project,analysis,offset,deferredFields);
    const cavityModes=preview.filter(trace=>trace.field_basis==='cavity-mode');
    const traces=[...preview.filter(trace=>!hasHotMode||trace.field_basis!=='cavity-mode'),...solved];
    const unsolved=deferredFields.filter(field=>!solved.some(trace=>trace.path_uid===field.pathUid));
    const section={uid:node.uid,label:node.label,node,project,offset_mm:offset,component:component.uid,
      registered:component.registered,placement_valid:component.consistent,
      coordinate_status:!component.consistent ? 'conflicting_registration' : component.registered ? 'registered' : 'local',
      positions,routes,planes,traces,cavityModes,deferredFields:unsolved,profiles:Object.fromEntries(axes.map(axis => [axis,traces.find(trace => trace.path_uid === 'primary' && trace.axis === axis)?.segments || []])),
      has_analysis:Boolean(analysis)};
    if (project.network?.components?.length) issues.push(issue('network_without_axial_registration',
      '网络器件没有登记到此轴向光路；网络连接保留在区段工程中。',{node_uid:node.uid},'Network components have no registration to this axial train and remain in the section model.'));
    return {...section,...intervalOf(section)};
  });
  // Greedy interval coloring only separates overlapping trains visually. It
  // preserves their registered z positions and does not invent a branch angle.
  let nextLane=0;
  for (const component of components) {
    const group=sections.filter(section => section.component === component.uid), lanes=[];
    const sorted=[...group].sort((a,b) => a.offset_mm-b.offset_mm);
    for (const section of sorted) {
      const a=section.positions[0]?.start ?? section.offset_mm, b=section.positions.at(-1)?.end ?? a;
      let lane=lanes.findIndex(intervals => intervals.every(([c,d]) => !overlaps(a,b,c,d)));
      if (lane<0) {lane=lanes.length;lanes.push([]);}
      lanes[lane].push([a,b]);section.lane=nextLane+lane;
    }
    component.lanes=lanes.map((_,i) => nextLane+i);
    nextLane+=Math.max(1,lanes.length);
  }
  for (const section of sections) for (const route of section.routes) {
    const primaryCollision=sections.some(other => other.component === section.component && other.lane === section.lane &&
      finite(route.sourceZ) && route.entrance && overlaps(route.sourceZ,route.entrance.start,
        other.positions[0]?.start ?? other.offset_mm,other.positions.at(-1)?.end ?? other.offset_mm));
    const otherArmCollision=section.routes.some(other => other !== route && finite(route.sourceZ) && finite(other.sourceZ) &&
      route.entrance && other.entrance && overlaps(route.sourceZ,route.entrance.start,other.sourceZ,other.entrance.start));
    route.display_lane_hint=!route.broken && !primaryCollision && !otherArmCollision ? 'inline' : 'branch';
  }
  const sectionOf=new Map(nodes.map(node => [node.uid,node.kind === 'layout' ? node.uid : node.section]));
  const missing=new Set();
  for (const edge of graph?.edges || []) {
    const from_node=sectionOf.get(edge.from_node),to_node=sectionOf.get(edge.to_node);
    if (!byUid.has(from_node) || !byUid.has(to_node) || from_node === to_node || membership.get(from_node) === membership.get(to_node)) continue;
    const key=JSON.stringify([from_node,to_node]);
    if (missing.has(key)) continue;
    missing.add(key);
    gaps.push({uid:`unregistered-${gaps.length}`,from_node,to_node,reason:'unregistered_transfer',
      message:'计算数据已连接；两个光路区段的空间参考面尚未配准。'});
  }
  if (components.length>1) issues.push(issue('independent_coordinate_frames','部分光路采用独立坐标原点；区段间距尚未确定。',
    {components:components.map(row => row.uid)},'Some optical sections have independent origins; their separation is unknown.'));
  const bounds={x_min_mm:0,x_max_mm:0,lane_min:0,lane_max:Math.max(0,nextLane-1)};
  for (const section of sections) {bounds.x_min_mm=Math.min(bounds.x_min_mm,section.x0_mm);bounds.x_max_mm=Math.max(bounds.x_max_mm,section.x1_mm);}
  return {sections,links,gaps,components,issues,bounds};
}

const thermalOutputMethods = new Set(['scan_bound_thermal_cavity','scan_saved_thermal_cavity']);

// A cold eigenmode can be stable even when the pumped system has no
// solution. Keep that diagnostic in 2D without implying 3D laser output.
export function thermalDisplay(graph,section,run,updating,localReady) {
  if(section.project.system.mode==='single_pass')return null;
  const thermal=graph.edges.some(edge=>edge.from_node===section.uid&&edge.from_port==='v1/layout'&&
    edge.to_input==='layout'&&graph.nodes.some(node=>node.uid===edge.to_node&&thermalOutputMethods.has(node.method)));
  if(!thermal)return null;
  if(updating&&localReady)return 'cold-preview';
  if(!run&&!updating&&localReady)return 'cold-only';
  if(run&&!section.traces.some(t=>t.path_uid==='primary'&&t.field_basis==='solved-field'))return 'no-field';
  return null;
}

function registeredOutputPower(graph, run, link) {
  const nodes = new Map(graph.nodes.map(node=>[node.uid,node]));
  const thermalStages = new Set(graph.edges.filter(edge=>edge.from_node===link.from.node && edge.from_port==='v1/layout' &&
    edge.to_input==='layout' && thermalOutputMethods.has(nodes.get(edge.to_node)?.method)).map(edge=>edge.to_node));
  const drives = graph.edges.filter(edge=>edge.to_input==='waveform' && thermalStages.has(edge.from_node) &&
    nodes.get(edge.to_node)?.method==='prepare_crystal_drive' && nodes.get(edge.to_node)?.section===link.to.node);
  if(drives.length!==1)return null;
  const drive=drives[0], row=/^rows\.(\d+)\.power_waveform$/u.exec(drive.from_port)?.[1];
  const step=run.nodes?.find(node=>node.uid===drive.from_node);
  if(row==null || !['completed','partial'].includes(step?.status))return null;
  const port=step.outputs?.[`rows.${row}.cycle_average_w`];
  const wavelength=port?.port?.condition_values?.['optics.vacuum-wavelength.nm'];
  return finite(wavelength) && sameWavelength(wavelength,link.from.wavelength_nm) &&
    finite(port.value) && port.value>=0 ? port.value : null;
}

/** A registered mirror exit is a location. Power and a propagated envelope need run evidence. */
export function chainOutcouplingStates(scene, graph, run, running=false) {
  const bySection=new Map(scene.sections.map(section=>[section.uid,section]));
  const outlets=new Map();
  for(const link of scene.links) {
    if(!link.valid || link.from.path_uid!=='primary')continue;
    const cavity=bySection.get(link.from.node), downstream=bySection.get(link.to.node);
    const mirror=cavity?.positions.at(-1);
    if(cavity?.project.system.mode!=='standing_wave' || !cavity.placement_valid || !downstream?.placement_valid ||
      mirror?.element.kind!=='mirror' || !samePosition(link.from.z_mm,mirror.end))continue;
    const fieldAvailable=run?.spatial?.segments?.some(segment=>segment.node_uid===link.to.node &&
      segment.path_uid===link.to.path_uid && sameWavelength(segment.wavelength_nm,link.from.wavelength_nm) &&
      segment.samples?.some(sample=>samePosition(sample.z_mm,link.to.local_z_mm) && finite(sample.power_w) &&
        sample.power_w>0 && axes.some(axis=>finite(sample.radii_mm?.[axis]) && sample.radii_mm[axis]>0)))??false;
    const averagePowerW=run?registeredOutputPower(graph,run,link):null;
    const state=running?'running':!run?'pending':fieldAvailable||averagePowerW>0?'emitting':
      averagePowerW===0?'dark':'unavailable';
    const key=cavity.uid;
    const previous=outlets.get(key);
    if(!previous || state==='emitting'&&!previous.fieldAvailable || previous.state==='unavailable'&&state==='dark'){
      outlets.set(key,{key,sectionUid:key,wavelength_nm:link.from.wavelength_nm,z_mm:link.from.z_mm,
        state,fieldAvailable,averagePowerW});
    }
  }
  return [...outlets.values()];
}

// Shared by archived wavelength markers and receivers; never use array index
// as an element identity or equate a study's data port with a physical plane.
export function chainAnchorPosition(scene, anchor) {
  const section=scene.sections.find(row => row.uid === anchor.nodeUid);
  if (!section) return invalid('光路区段不存在。');
  const path_uid=anchor.pathUid || 'primary';
  let z_mm;
  if (anchor.planeUid) {
    const reference=chainReferencePlane(section.project,{path_uid,plane_uid:anchor.planeUid});
    if (!reference.valid) return reference;
    z_mm=reference.z_mm+section.offset_mm;
  } else {
    const route=path_uid === 'primary' ? null : section.routes.find(row => row.path.uid === path_uid);
    if (path_uid !== 'primary' && !route) return invalid('入射光路不存在。');
    const rows=route ? [...route.rows,...route.shared] : section.positions;
    const row=rows.find(item => item.element.uid === anchor.elementUid);
    if (!row || !finite(row.start) || !finite(row.end)) return invalid('器件没有有效的轴向位置。');
    z_mm=anchor.face === 'exit' ? row.end : row.start;
  }
  return {valid:true,z_mm,lane:section.lane,component:section.component,path_uid,section_uid:section.uid,placement_valid:section.placement_valid};
}
