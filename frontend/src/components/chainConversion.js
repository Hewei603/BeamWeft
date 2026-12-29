export const conversionType = 'frequency_conversion_stage';
export const conversions = [
  ['auto','自动选择','Automatic'],['shg','倍频 SHG','Second harmonic (SHG)'],
  ['sfg','和频 SFG','Sum frequency (SFG)'],['dfg','差频 DFG','Difference frequency (DFG)'],
  ['opa','参量放大 OPA','Parametric amplification (OPA)'],['opo','参量振荡 OPO','Parametric oscillation (OPO)'],
  ['raman','受激拉曼','Stimulated Raman'],['thg','三次谐波 THG','Third harmonic (THG)'],
  ['4hg','四次谐波 4HG','Fourth harmonic (4HG)'],
];

const positive = value=>Number.isFinite(value)&&value>0;
const named = value=>typeof value==='string'&&value.trim().length>0;
const wavelengthMatches=(a,b)=>Math.abs(a-b)<=1e-9*Math.max(a,b);

// Only wavelengths implied by a declared model and its own ordered ports are
// selectable. In a projected Type II stage the two inputs have equal wavelengths
// but separate port IDs. The pre-projection beam no longer exists on that output.
function stageChannels({model,ports}={}) {
  if(!model||!Array.isArray(ports)||!ports.every(named)||new Set(ports).size!==ports.length)return [];
  const {process,fundamental_nm:fund,first_nm:first,second_nm:second,pump_nm:pump,signal_nm:signal,raman_shift_cm1:shift}=model;
  let waves;
  if(process==='shg')waves=[fund,fund/2];
  else if(process==='sfg')waves=[first,second,1/(1/first+1/second)];
  else if(process==='dfg'&&signal>pump)waves=[pump,signal,pump*signal/(signal-pump)];
  else if(process==='raman'&&positive(shift))waves=[pump,1e7/(1e7/pump-shift)];
  if(!waves||waves.length!==ports.length||!waves.every(positive))return [];
  return ports.map((channel,i)=>({channel,wavelength:waves[i]}));
}

export function conversionPorts(study,port) {
  if(study?.method==='nonlinear_waveform_cascade'&&port==='waveform'&&Array.isArray(study.inputs?.stages))
    return study.inputs.stages.map(stage=>stageChannels(stage||{}));
  if(study?.method==='nanosecond_opo_model'&&port==='power_waveform')
    return [stageChannels({ports:['pump','signal','idler'],model:{...study.inputs,process:'dfg'}})];
  return [];
}

export function conversionInput(graph) {
  const section = graph.nodes.findLast(n=>n.kind==='layout');
  const current = section?.stage_output;
  const node = current && graph.nodes.find(n=>n.uid===current.node);
  const known = new Map();
  if(named(current?.channel_uid)&&positive(current.wavelength_nm))known.set(current.channel_uid,current.wavelength_nm);
  // An output is local to the node publishing the waveform. In particular a
  // receiver may republish just one channel, dropping earlier residuals.
  const stages=conversionPorts(node,current?.port??'waveform');
  const published=stages.at(-1)?.at(-1);
  if(published&&published.channel===current.channel_uid&&wavelengthMatches(published.wavelength,current.wavelength_nm)){
    for(const {channel,wavelength} of stages.flat()){
      const previous=known.get(channel);
      if(previous===undefined)known.set(channel,wavelength);
      else if(!wavelengthMatches(previous,wavelength))known.set(channel,null);
    }
  }
  const channels=[...known].filter(([,wave])=>positive(wave)).map(([channel,wavelength])=>({channel,wavelength}));
  const stage = node?.method==='nonlinear_waveform_cascade' && Array.isArray(node.inputs?.stages) && node.inputs.stages.at(-1);
  const residual = stage?.model?.process==='shg' && channels.find(wave=>wave.channel===stage.ports?.[0]) || null;
  return {channel:current?.channel_uid, wavelength:current?.wavelength_nm, residual, channels, empty:!section};
}

export const mixes = operation => ['sfg','dfg','opa'].includes(operation);

// Same local radius as StageSpec.input_radius_mm. The solver uses the full
// precision expression; the form rounds only its illustrative placeholder.
export const defaultStageRadius=0.3;
export function stageAreaHint(value) {
  const radius=Number(String(value??'').trim()||defaultStageRadius);
  const area=Math.PI*radius**2;
  return radius>0&&Number.isFinite(area)&&area>0?String(Number(area.toPrecision(6))):'';
}

// Only send the fields present for the selected process. Empty optional values
// defer to StageSpec, so quick add retains the installed compiler's defaults.
export function conversionSpec(input, fields, ui=zh=>zh) {
  const {operation}=fields;
  if(!conversions.some(([key])=>key===operation)) throw Error(ui('请选择转换过程。','Select a conversion process.'));
  const spec=operation==='auto'?{}:{operation};
  const crystal={};
  const number=(key, required=false, positive=true)=>{
    const raw=String(fields[key]??'').trim();
    if(!required&&!raw)return;
    const value=Number(raw);
    if(!raw||!Number.isFinite(value)||(positive&&value<=0))
      throw Error(positive?ui('请填写大于零的数值。','Enter a positive number.'):ui('请填写有效数值。','Enter a valid number.'));
    return value;
  };
  if(input.empty && fields.wavelength_nm)spec.wavelength_nm=number('wavelength_nm');
  if(String(fields.input_radius_mm??'').trim()){
    spec.input_radius_mm=number('input_radius_mm');
    if(!stageAreaHint(spec.input_radius_mm))throw Error(ui('半径超出计算范围。','Radius is outside the calculation range.'));
  }
  const channelInfo=uid=>input.channels?.find(wave=>wave.channel===uid);
  if(mixes(operation)&&fields.first_channel?.trim()){
    const wave=channelInfo(fields.first_channel.trim());
    if(!wave)throw Error(ui('无法确认第一通道的上游波长，请重新选择。','Choose a first channel with a known upstream wavelength.'));
    spec.first_channel=wave.channel;
    spec.wavelength_nm=wave.wavelength;
  }
  const firstChannel=spec.first_channel||input.channel;
  const first=spec.wavelength_nm ?? input.wavelength;
  if(fields.channel_uid?.trim() && operation!=='opo')spec.channel_uid=fields.channel_uid.trim();
  if(spec.channel_uid&&(spec.channel_uid===input.channel||spec.channel_uid===firstChannel))
    throw Error(ui('输出通道请使用独立名称。','Choose a separate output channel name.'));
  for(const key of ['length_mm','effective_area_mm2','temperature_c']){
    const value=number(key,false,key!=='temperature_c');
    if(value!=null)crystal[key]=value;
  }
  if(fields.material?.trim())crystal.material=fields.material.trim();
  if(operation==='raman'){
    if(!crystal.material)throw Error(ui('请填写拉曼材料。','Enter the Raman material.'));
    for(const key of ['raman_shift_cm1','gain_m_per_w','dephasing_time_ps','n_pump','n_stokes'])
      crystal[key]=number(key,true);
    if(!fields.basis?.trim())throw Error(ui('请说明增益及偏振条件的依据。','Describe the gain and polarization basis.'));
    crystal.parameter_basis=fields.basis.trim();
    crystal.polarization_basis=fields.basis.trim();
    if(first&&crystal.raman_shift_cm1>=1e7/first)throw Error(ui('拉曼位移须低于泵浦波数。','Raman shift must be below the pump wavenumber.'));
    if(fields.power_w){
      if(!first)throw Error(ui('种子波长需要已知的泵浦波长。','Seed registration requires a known pump wavelength.'));
      spec.seeds=[{uid:spec.channel_uid||'stokes',wavelength_nm:1e7/(1e7/first-crystal.raman_shift_cm1),power_w:number('power_w',true)}];
    }
  }else{
    if(fields.pm_type)crystal.pm_type=fields.pm_type;
    if(mixes(operation)||operation==='opo'){
      if(mixes(operation)){
        const uid=fields.second_channel?.trim();
        if(uid&&uid===firstChannel)
          throw Error(ui('两束光使用了同一通道，请选择两个不同的通道。','Both beams use the same channel. Choose two distinct channels.'));
        if(!uid||uid===spec.channel_uid)
          throw Error(ui('第二通道需有单独的名称。','The second channel needs a distinct name.'));
        const known=channelInfo(uid);
        if(fields.inject&&known)
          throw Error(ui('种子名称已被上游占用，请使用新名称或选择已有通道。','Use a new seed name or select the existing channel.'));
        spec.second_nm=number('second_nm',!known)??known?.wavelength;
        if(known&&!wavelengthMatches(known.wavelength,spec.second_nm))
          throw Error(ui('第二波长与上游通道不一致。','The second wavelength does not match the upstream channel.'));
        spec.second_channel=uid;
        if(fields.inject)spec.seeds=[{uid,wavelength_nm:spec.second_nm,power_w:number('power_w',true)}];
      }else spec.second_nm=number('second_nm',true);
      if(operation!=='sfg'&&first&&spec.second_nm<=first)
        throw Error(ui('信号波长需大于泵浦波长。','Signal wavelength must exceed pump wavelength.'));
    }
  }
  if(Object.keys(crystal).length)spec.crystal=crystal;
  return spec;
}
