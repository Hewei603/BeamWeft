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

// Let the installed compiler define each study and waveform port. Compile
// against a temporary section UID so even long or reused section IDs work.
export function oscillatorSpec(uid,{target,gain,operation,medium,values}) {
  const inputs={medium_preset:medium.trim(),pump_powers_w:[Number(values.pump_powers_w)]};
  for(const [key,value] of Object.entries(values)){
    if(key==='pump_powers_w'||value===''||(key==='repetition_rate_hz'&&operation!=='active_q'))continue;
    if(!Number.isFinite(Number(value)))throw Error('Invalid condition: '+key);
    inputs[key]=Number(value);
  }
  if(!inputs.medium_preset || String(values.pump_powers_w??'').trim()==='' || !Number.isFinite(inputs.pump_powers_w[0]) || inputs.pump_powers_w[0]<0)
    throw Error('Missing medium or pump power.');
  return {uid,operation,inputs,...(target?{project:target.project,gain_uid:gain.uid,wavelength_nm:target.project.system.wavelength_nm}:{})};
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
  if(!layout || !thermal || !output || !conditions || !['cw','active_q'].includes(operation) ||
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
  return {graph:{...graph,nodes,edges:[...graph.edges,...edges]},thermal:thermal.uid};
}
