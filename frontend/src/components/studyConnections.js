import {chineseStudyText,studyOutputText,studySpecText} from './studyTerms.js';

export function fitsPort(target,source) {
  const shapes=source.connects_as ?? (source.shape==='scalar' ? ['scalar','interval'] : [source.shape]);
  if (source.power_basis==='peak' && target.power_basis==='steady') return false;
  return source.quantity===target.quantity && shapes.includes(target.shape) && (source.unit!==target.unit || source.scale===target.scale)
    && (target.shape!=='state' || source.unit===target.unit);
}

const number=(value,ui)=>typeof value==='number'?String(Number(value.toPrecision(8))):Array.isArray(value)?value.map(item=>number(item,ui)).join(ui(' 至 ',' to ')):String(value);
const read=(record,path)=>record.output_readings?.[path] ?? path.split('.').reduce((value,key)=>value?.[key],record.output);
const roles={pump_output_w:'残余泵浦',stokes_output_w:'Stokes 出射（含种子）',fundamental_output_w:'残余基频',harmonic_output_w:'倍频出射（含种子）',first_output_w:'第一模式残余',second_output_w:'第二模式残余',sum_output_w:'和频出射（含种子）'};

export function describedStudyOutputs(record, ui=chineseStudyText) {
  const entries=Object.entries(record.available_outputs || {});
  const aliases={single_pass_raman:'stokes_output_w',single_pass_shg:'harmonic_output_w',single_pass_sfg:'sum_output_w',crystal_directional_conversion:'sum_output_w'};
  const alias=aliases[record.name || record.definition?.name];
  const generic=record.available_outputs?.converted_power_w,specific=record.available_outputs?.[alias];
  const sameAlias=generic && specific && read(record,'converted_power_w')!=null && read(record,'converted_power_w')===read(record,alias)
    && ['quantity','unit','scale','shape'].every(key=>generic[key]===specific[key])
    && JSON.stringify(generic.condition_values || {})===JSON.stringify(specific.condition_values || {});
  return entries.filter(([path])=>path!=='converted_power_w' || !sameAlias).map(([path,port])=>{
    const value=read(record,path),parts=path.split('.'),key=parts.at(-1);
    const stage=parts[0]==='stages' && /^\d+$/.test(parts[1]) ? record.output?.stages?.[Number(parts[1])]?.material : null;
    const role=roles[key] || port.label;
    const conditions=Object.entries(port.condition_values || {}).map(([id,v])=>{
      const caption=port.conditions?.[id]?.label || id;
      return studySpecText(ui,caption)+' '+number(v,ui);
    });
    const extra=record.output_context?.[path] || stage;
    const label=[studyOutputText(ui,role),extra,...conditions,port.shape==='state'?'':value==null?ui('数值未载入','Value unavailable'):number(value,ui)+' '+port.unit].filter(Boolean).join(' · ');
    return {path,port,value,label};
  }).map((entry,index,all)=>({...entry,label:all.some((other,j)=>j!==index && other.label===entry.label)?entry.label+' · '+entry.path:entry.label}));
}

export function compatiblePorts(target, records, ui=chineseStudyText) {
  return records.flatMap(record=>describedStudyOutputs(record,ui)
    .filter(({port})=>fitsPort(target,port))
    .map(({path,port:source,label,value})=>{
      const units=source.unit!==target.unit ? ui('换算为 ','Converted to ')+target.unit : '';
      return {run_id:record.id,port:path,declaration:source,value,label:[`#${record.id} ${studySpecText(ui,record.title || record.definition?.title)}`,label,units].filter(Boolean).join(' · ')};
    }));
}

export const sourceKey=ref=>ref.table ? JSON.stringify([ref.sha256,Object.entries(ref.table).sort(([a],[b])=>a.localeCompare(b))])
  : ref.revision_id ? JSON.stringify(['project',ref.revision_id,ref.port]) : JSON.stringify([ref.run_id,ref.port]);

export function exclusiveFields(schema) {
  // More complex JSON Schema alternatives must retain every control for manual editing.
  const fields=[];
  for(const option of schema.oneOf || []) {
    if(option.required?.length!==1 || Object.keys(option).some(k=>k!=='required' && k!=='properties'))return [];
    const key=option.required[0];
    if(!Object.hasOwn(schema.properties,key) || fields.includes(key))return [];
    if(option.properties) {
      const constraint=option.properties[key];
      if(Object.keys(option.properties).length!==1 || !constraint || Object.keys(constraint).length!==1 ||
        !constraint.not || Object.keys(constraint.not).length!==1 || constraint.not.type!=='null')return [];
    }
    fields.push(key);
  }
  return fields.length>1?fields:[];
}
