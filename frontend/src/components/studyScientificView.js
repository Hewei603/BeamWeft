import {chineseStudyText} from './studyTerms.js';

export function powerWaveform(output) {
  for(const value of [output?.power_waveform,output?.waveform,output]) {
    if(Array.isArray(value?.time_ns) && value.time_ns.length>1 && Array.isArray(value.channels) &&
      value.channels.every(c=>Array.isArray(c.power_w) && c.power_w.length===value.time_ns.length))return value;
  }
  return null;
}

// A display window around all recorded excursions above each channel's floor.
// No resampling, FWHM estimation, or pulse-energy integration is performed here.
export function waveformWindow(waveform) {
  const t=waveform.time_ns,active=new Set();
  for(const c of waveform.channels) {
    let low=Infinity,high=-Infinity;
    for(const p of c.power_w){low=Math.min(low,p);high=Math.max(high,p);}
    if(!(high-low>Math.max(Math.abs(high)*1e-9,1e-15)))continue;
    const threshold=low+.01*(high-low);
    c.power_w.forEach((p,i)=>{if(p>threshold)active.add(i);});
  }
  if(!active.size)return {range:[t[0],t.at(-1)],local:false};
  const first=Math.min(...active),last=Math.max(...active);
  const a=t[Math.max(0,first-1)],b=t[Math.min(t.length-1,last+1)];
  const margin=Math.max((b-a)*.35,(t.at(-1)-t[0])*1e-6);
  return {range:[Math.max(t[0],a-margin),Math.min(t.at(-1),b+margin)],local:true};
}

export function waveformRows(waveform,ui=chineseStudyText) {
  const columns={time_ns:ui('时间 / ns','Time / ns')};
  waveform.channels.forEach((c,i)=>{
    columns['p'+i]=c.uid+' · '+c.wavelength_nm+' nm · '+ui('功率 / W','Power / W');
    if(Array.isArray(c.phase_rad))columns['phase'+i]=c.uid+' · '+ui('慢变相位 / rad','Slowly varying phase / rad');
  });
  return {columns,rows:waveform.time_ns.map((time_ns,index)=>{
    const row={time_ns};
    waveform.channels.forEach((c,i)=>{row['p'+i]=c.power_w[index];if(Array.isArray(c.phase_rad))row['phase'+i]=c.phase_rad[index];});
    return row;
  })};
}

const qFields=new Set(['repetition_rate_hz','q_open_loss','q_closed_loss','q_opening_ns','q_hold_open_ns','q_closing_ns']);
const numerical=new Set(['max_periods','periodic_tolerance','rtol','relative_tolerance','max_step_ns','verify_numerics','max_iterations','tolerance','relaxation','grid_points','steps','time_window_fs','window_fs','samples']);
const ultrafastMixingFields=new Set(['second_nm','second_energy_j','delta_k_per_mm','coupling_per_sqrt_w_mm','beta1_mismatch_fs_per_mm','beta2_second_fs2_per_mm','beta2_output_fs2_per_mm','beta1_output_fs_per_mm','second_gvm_fs_per_mm','second_beta2_fs2_per_mm','gvm_fs_per_mm','harmonic_beta2_fs2_per_mm']);
export function scientificFieldGroups(properties,values={},method='') {
  const groups={primary:[],numerical:[],inactive:[],modeOptional:[]};
  const recognized=/^(active_q_switch|coupled_laser_scan|scan_saved_thermal_cavity)$/.test(method);
  const isUltrafast=method==='ultrafast_pulse_propagation';
  let operation=values.operation ?? properties.operation?.default;
  if(typeof operation==='string' && operation.startsWith('"'))try{operation=JSON.parse(operation);}catch{/* incomplete draft */}
  let mode=values.mode ?? properties.mode?.default;
  if(typeof mode==='string' && mode.startsWith('"'))try{mode=JSON.parse(mode);}catch{/* incomplete draft */}
  for(const entry of Object.entries(properties)) {
    const key=entry[0];
    const group=recognized && operation==='cw' && qFields.has(key)?'inactive'
      : isUltrafast && mode==='gnlse' && ultrafastMixingFields.has(key)?'modeOptional'
      : (recognized || isUltrafast) && numerical.has(key)?'numerical':'primary';
    groups[group].push(entry);
  }
  return groups;
}

export function channelChoices(waveform,stages=[],beforeIndex=stages.length) {
  const known=new Map((waveform?.channels || []).map(c=>[c.uid,{value:c.uid,label:c.uid+' · '+c.wavelength_nm+' nm',wavelength_nm:c.wavelength_nm}]));
  for(const stage of stages.slice(0,beforeIndex)) {
    const model=stage.model || {},target=stage.ports?.at(-1);
    const wavelength=model.process==='sfg'?1/(1/model.first_nm+1/model.second_nm):model.process==='shg'?model.fundamental_nm/2:
      model.process==='dfg' && model.signal_nm>model.pump_nm?model.signal_nm*model.pump_nm/(model.signal_nm-model.pump_nm):
      model.process==='raman'?1e7/(1e7/model.pump_nm-model.raman_shift_cm1):null;
    // Wavelength is only a selection hint from explicit input parameters, not a material prediction.
    const count=['sfg','dfg'].includes(model.process)?3:2;
    if(stage.ports?.length===count && target && !known.has(target))known.set(target,{value:target,label:target+(Number.isFinite(wavelength)?' · '+Number(wavelength.toPrecision(8))+' nm':'')+' · 前级目标'});
  }
  return [...known.values()];
}
