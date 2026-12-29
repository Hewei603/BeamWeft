import {resolveInputField} from './studyObjectSchema.js';

export const oscillatorType='cw_or_q_oscillator';
export const thermalMethod='scan_saved_thermal_cavity';

export function cavityChoices(graph) {
  return graph.nodes.filter(node=>node.kind==='layout' && node.project?.system?.mode==='standing_wave').map(node=>{
    const system=node.project.system;
    const elements=system.elements||[];
    const gains=elements.filter(el=>el.uid&&el.kind==='space'&&el.medium_role==='gain'&&el.length_mm>0&&el.n>0);
    const thermal=graph.nodes.find(study=>study.kind==='study'&&
      [thermalMethod,'scan_bound_thermal_cavity'].includes(study.method) &&
      (study.section===node.uid || graph.edges.some(edge=>edge.from_node===node.uid && edge.to_node===study.uid && edge.to_input==='layout')));
    const output=graph.nodes.find(n=>n.uid===node.stage_output?.node);
    const lenses=elements.filter(el=>['lens','thick_lens','astigmatic_lens'].includes(el.kind));
    const reason=thermal||output?'existing':elements[0]?.kind!=='mirror'||elements.at(-1)?.kind!=='mirror'?'mirrors':
      !gains.length?'gain':!(system.wavelength_nm>0)?'wavelength':null;
    return {node,gains,lenses,reason,existing:thermal||output};
  });
}

export function oscillatorConditions(definition) {
  const root=definition?.inputs;
  return resolveInputField(root?.properties?.conditions,root)?.properties;
}

// A CW cavity emits scalar power through an adapter. A Q-switched cavity
// already emits a waveform. Change the two as a single undoable graph edit.
export function editOscillator(graph,node,ui=zh=>zh) {
  const previous=graph.nodes.find(n=>n.uid===node.uid);
  const next={...graph,nodes:graph.nodes.map(n=>n===previous?node:n)};
  if(![thermalMethod,'scan_bound_thermal_cavity'].includes(node.method))return next;
  const mode=node.inputs?.conditions?.operation;
  if(mode===previous?.inputs?.conditions?.operation)return next;
  const layout=graph.nodes.find(n=>n.uid===node.section&&n.stage_type===oscillatorType);
  if(!layout)return next; // Standalone studies have no generated output contract.
  const output=layout.stage_output;
  const cw=mode==='cw';
  if(output?.continuous===cw&&mode)return next;
  const reject=()=>{throw Error(ui('当前输出含自定义接线或参数，已保留原图。请恢复原运转方式，另建振荡源后核对下游波形接线。',
    'This output has custom wiring or parameters. Restore the previous mode, add an independent oscillator and review downstream waveform connections.'));};
  const sourceId=node.uid.replace(/-thermal$/,'-source');
  const source=graph.nodes.find(n=>n.uid===sourceId);
  if(!output||!['cw','active_q','passive_q'].includes(mode)||sourceId===node.uid||
    output.channel_uid!=='fundamental'||!graph.edges.some(e=>e.from_node===layout.uid&&e.from_port==='v1/layout'&&e.to_node===node.uid&&e.to_input==='layout'))reject();
  const target=cw?{node:sourceId,port:'waveform'}:{node:node.uid,port:'rows.0.power_waveform'};
  if(cw){
    if(source||output.node!==node.uid||output.port!=='rows.0.power_waveform')reject();
    if(graph.nodes.length>=36)throw Error(ui('切换连续光需要一个空余节点。','CW operation needs one free node.'));
    next.nodes.push({uid:sourceId,kind:'study',section:layout.uid,method:'continuous_power_waveform',
      label:ui('振荡源 · 连续功率','Oscillator · CW power'),inputs:{},connections:{},metadata:{}});
  }else{
    const inputs=graph.edges.filter(e=>e.to_node===sourceId);
    if(output.node!==sourceId||output.port!=='waveform'||source?.method!=='continuous_power_waveform'||
        source.section!==layout.uid||source.provider||source.version||Object.keys(source.connections||{}).length||
        Object.keys(source.inputs||{}).length||Object.values(source.metadata||{}).some(Boolean)||inputs.length!==2||
        !inputs.some(e=>e.from_node===node.uid&&e.from_port==='rows.0.cw_output_w'&&e.to_input==='power_w')||
        !inputs.some(e=>e.from_node===layout.uid&&e.from_port==='v1/primary/wavelength'&&e.to_input==='wavelength_nm'))reject();
    next.nodes=next.nodes.filter(n=>n!==source);
  }
  const fed=new Set([output.node]);
  for(const uid of fed){
    for(const edge of graph.edges.filter(e=>e.from_node===uid)){
      const downstream=graph.nodes.find(n=>n.uid===edge.to_node);
      if(edge.from_port!==(uid===output.node?output.port:'waveform')){
        if(uid===output.node)reject();
        continue;
      }
      if(edge.to_input!=='waveform'||!['waveform_receiver_readout','nonlinear_waveform_cascade','prepare_crystal_drive'].includes(downstream?.method))reject();
      fed.add(edge.to_node);
    }
  }
  next.nodes=next.nodes.map(n=>{
    const out=n.stage_output;
    if(!out||!fed.has(out.node))return n;
    return {...n,stage_output:{...out,...(out.node===output.node?target:{}),continuous:cw}};
  });
  next.edges=graph.edges.filter(e=>e.to_node!==sourceId).map(e=>e.from_node===output.node?
    {...e,from_node:target.node,from_port:target.port}:e);
  if(cw){
    const registration=ui('共轴级联参考面','Coaxial reference plane');
    next.edges.push({from_node:node.uid,from_port:'rows.0.cw_output_w',to_node:sourceId,to_input:'power_w',registration},
      {from_node:layout.uid,from_port:'v1/primary/wavelength',to_node:sourceId,to_input:'wavelength_nm',registration});
  }
  return next;
}

// Let the installed compiler define each study and waveform port. Compile
// against a temporary section UID so even long or reused section IDs work.
export function oscillatorSpec(uid,{target,gain,operation,medium,values,wavelength_nm}) {
  const inputs={medium_preset:medium.trim(),pump_powers_w:[Number(values.pump_powers_w)]};
  for(const [key,value] of Object.entries(values)){
    if(key==='pump_powers_w'||value===''||(key==='repetition_rate_hz'&&operation!=='active_q'))continue;
    if(!Number.isFinite(Number(value)))throw Error('Invalid condition: '+key);
    inputs[key]=Number(value);
  }
  if(!inputs.medium_preset || String(values.pump_powers_w??'').trim()==='' || !Number.isFinite(inputs.pump_powers_w[0]) || inputs.pump_powers_w[0]<0)
    throw Error('Missing medium or pump power.');
  const wave=target?target.project.system.wavelength_nm:wavelength_nm;
  if(wave!=null&&!(Number.isFinite(Number(wave))&&Number(wave)>0))throw Error('Invalid cavity wavelength.');
  return {uid,operation,inputs,...(wave!=null?{wavelength_nm:Number(wave)}:{}),...(target?{project:target.project,gain_uid:gain.uid}:{})};
}

// The compiler response can arrive from a different server version. Verify the
// submitted operating point and every required connection before changing a draft.
export function checkOscillator(compiled,spec,ui=zh=>zh) {
  const {nodes,edges}=compiled;
  const layout=nodes.find(n=>n.kind==='layout');
  const thermal=nodes.find(n=>n.kind==='study'&&n.method===thermalMethod);
  const source=nodes.find(n=>n.kind==='study'&&n.method==='continuous_power_waveform');
  const output=layout?.stage_output;
  const conditions=thermal?.inputs?.conditions;
  const operation=spec?.operation??conditions?.operation;
  const cw=operation==='cw';
  const wired=(from,port,to,key)=>edges.some(e=>e.from_node===from.uid&&e.from_port===port&&e.to_node===to.uid&&e.to_input===key);
  const reject=()=>{throw Error(ui('振荡源返回的参数或连接与请求不符，已保留草稿。','The oscillator parameters or wiring differ from the request. Your draft was preserved.'));};
  if(!layout || !thermal || !output || !conditions || !['cw','active_q','passive_q'].includes(operation) ||
      conditions.operation!==operation || output.continuous!==cw ||
      nodes.length!==(cw?3:2) || edges.length!==(cw?3:1) ||
      nodes.some(n=>!n.uid || (n!==layout&&n.section!==layout.uid)) ||
      new Set(nodes.map(n=>n.uid)).size!==nodes.length ||
      !wired(layout,'v1/layout',thermal,'layout'))reject();
  if(cw){
    if(!source || output.node!==source.uid || output.port!=='waveform' ||
        !wired(thermal,'rows.0.cw_output_w',source,'power_w') ||
        !wired(layout,'v1/primary/wavelength',source,'wavelength_nm'))reject();
  }else if(output.node!==thermal.uid || output.port!=='rows.0.power_waveform')reject();
  if(spec){
    if(layout.uid!==spec.uid || layout.stage_type!==oscillatorType ||
        (spec.gain_uid && spec.gain_uid!==thermal.inputs.gain_uid) ||
        (spec.wavelength_nm!=null && spec.wavelength_nm!==output.wavelength_nm) ||
        Object.entries(spec.inputs).some(([key,value])=>JSON.stringify(conditions[key])!==JSON.stringify(value)))reject();
  }
  return {layout,thermal};
}

export function mergeOscillator(graph,compiled,target,ui=zh=>zh,spec) {
  const {layout,thermal}=checkOscillator(compiled,spec,ui);
  const studies=compiled.nodes.filter(n=>n.kind==='study');
  if(target){
    const candidate=cavityChoices(graph).find(choice=>choice.node===target);
    if(!candidate || candidate.reason || !candidate.gains.some(el=>el.uid===thermal.inputs.gain_uid))
      throw Error(ui('所选腔或增益段已变化，请重新选择。','The cavity or gain section changed. Select it again.'));
  }
  const additions=target?studies:compiled.nodes;
  if(additions.length+graph.nodes.length>36)throw Error(ui('加入振荡源后会超过 36 个节点，请先精简链路。','The oscillator would exceed 36 nodes. Remove unused nodes first.'));
  if(additions.some(item=>graph.nodes.some(n=>n.uid===item.uid)))throw Error(ui('阶段标识冲突，请重新添加。','Stage ID conflict. Add the stage again.'));
  const uid=target?.uid||layout.uid;
  const nodes=graph.nodes.map(n=>n===target?{...n,stage_type:layout.stage_type,stage_output:layout.stage_output}:n);
  // Retain the exact imported layout and its reference planes. New independent
  // oscillators have no registration to any previous optical section.
  for(const node of additions){
    const next={...node,position:null};
    if(node.kind==='study'){
      next.section=uid;
      if(node.uid===thermal.uid)next.label=ui('振荡源 · 热腔','Oscillator · Thermal cavity');
      if(node.method==='continuous_power_waveform')next.label=ui('振荡源 · 连续功率','Oscillator · CW power');
    }
    nodes.push(next);
  }
  const edges=compiled.edges.map(e=>e.from_node===layout.uid?{...e,from_node:uid}:e);
  const title=graph.title?.trim()?graph.title:compiled.title||layout.label;
  return {graph:{...graph,title,nodes,edges:[...graph.edges,...edges]},thermal:thermal.uid};
}
