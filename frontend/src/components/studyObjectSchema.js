import {inputWidget} from '../brand.js';
const scalarTypes = new Set(['string', 'integer', 'number', 'boolean']);
const composites = ['allOf','oneOf','not','if','then','else','dependentSchemas','patternProperties','discriminator'];
const plainObject = value => value != null && typeof value === 'object' && !Array.isArray(value);

// The solver resolves these fields from its gain-medium card. Do not duplicate
// card values here or submit a template's display defaults as user overrides.
const mediumFields = new Set(['pump_nm','signal_nm','crystal_index','group_index','conductivity_w_mk',
  'dn_dt_per_k','expansion_per_k','emission_cm2','lifetime_us','ion_density_cm3']);
export function usesMediumPreset(name, preset) {
  return typeof preset === 'string' && !!preset.trim() && mediumFields.has(name);
}
export function studyDefaultValue(field) {
  return plainObject(field.default) && Object.hasOwn(field.default,'medium_preset') ? {} : field.default;
}

// Conditional/ambiguous plugin schemas stay in JSON. Explicit tagged unions are editable.
export function resolveInputField(field, root, depth=0) {
  if (!plainObject(field) || depth>8) return null;
  if (field.$ref) {
    const ref = /^#\/\$defs\/([^/]+)$/.exec(field.$ref);
    const definition = ref && root.$defs?.[ref[1].replace(/~1/g,'/').replace(/~0/g,'~')];
    const resolved=definition && resolveInputField(definition,root,depth+1);
    if (!resolved) return null;
    return {...resolved,...Object.fromEntries(Object.entries(field).filter(([key])=>key!=='$ref'))};
  }
  if (typeof field.discriminator?.propertyName==='string' && Array.isArray(field.oneOf) &&
    !composites.filter(key=>!['discriminator','oneOf'].includes(key)).some(key=>Object.hasOwn(field,key))) return field;
  if (composites.some(key=>Object.hasOwn(field,key))) return null;
  if (field.anyOf) {
    const alternatives = field.anyOf.filter(option=>option.type !== 'null');
    if (alternatives.length !== 1) return null;
    const {anyOf,...annotations} = field;
    const resolved = resolveInputField(alternatives[0],root,depth+1);
    return resolved && {...resolved,...annotations,nullable:anyOf.some(option=>option.type==='null')};
  }
  return field;
}

// A vector per channel is an array of fixed tuples. Both levels use the existing
// array controls. Unbounded matrices and mixed objects stay in the JSON editor.
function arrayEntry(declaration, root) {
  const entry=resolveInputField(declaration,root);
  if (!entry || inputWidget(entry)) return null;
  if (scalarTypes.has(entry.type)) return entry;
  if (entry.type !== 'array' || !entry.prefixItems?.length) return null;
  const tuple=entry.prefixItems.map(p=>resolveInputField(p,root));
  return tuple.every(p=>p && scalarTypes.has(p.type) && !inputWidget(p))
    ? {...entry, arrayFields:tuple, tuple:true} : null;
}

export function objectInputSchema(field, root, depth=0) {
  if(depth>6)return null;
  const outer = resolveInputField(field,root);
  if (!outer || inputWidget(outer)) return null;
  const list = outer.type === 'array';
  const object = list ? resolveInputField(outer.items,root) : outer;
  if (object?.type !== 'object' || !object.properties || inputWidget(object) ||
      plainObject(object.additionalProperties) || object.propertyNames || object.dependentRequired) return null;
  const properties = Object.create(null);
  for (const [key, declaration] of Object.entries(object.properties)) {
    let property = resolveInputField(declaration,root);
    if (!property || property.readOnly) return null;
    const widget=inputWidget(property);
    if(widget && widget!=='original-file')return null;
    if(!widget && !scalarTypes.has(property.type)) {
      if(property.discriminator && property.oneOf) {
        const discriminator=property.discriminator.propertyName;
        const variants=property.oneOf.map(option=>{
          const config=objectInputSchema(option,root,depth+1);
          const tag=config?.properties[discriminator];
          return config && !config.list && tag && Object.hasOwn(tag,'const') ? {value:tag.const,title:choiceLabel(tag,tag.const),config} : null;
        });
        if(variants.some(v=>!v) || new Set(variants.map(v=>v.value)).size!==variants.length)return null;
        property={...property,union:{discriminator,variants}};
      } else if(property.type==='array' && (property.items || property.prefixItems)) {
        const entries=(property.prefixItems || [property.items]).map(p=>arrayEntry(p,root));
        if(entries.every(Boolean)) property={...property,arrayFields:entries,tuple:Boolean(property.prefixItems)};
        else {
          const nested=objectInputSchema(property,root,depth+1);
          if(!nested)return null;
          property={...property,objectConfig:nested};
        }
      } else {
        const nested=objectInputSchema(property,root,depth+1);
        if(!nested)return null;
        property={...property,objectConfig:nested};
      }
    }
    // Parent templates can specify different starting geometry from the child model.
    if (object.properties.medium_preset && plainObject(object.default) && Object.hasOwn(object.default,key))
      property={...property,default:object.default[key]};
    properties[key] = {...property,required:object.required?.includes(key) ?? false};
  }
  if (!Object.keys(properties).length) return null;
  return {list,properties,min:outer.minItems,max:outer.maxItems,nullable:outer.nullable ?? false};
}

export function matchesInputValue(value, field) {
  if (value === null) return field.nullable;
  if(inputWidget(field)==='original-file')return plainObject(value) && Number.isSafeInteger(value.attachment_id)
    && value.attachment_id>0 && Object.keys(value).every(key=>key==='attachment_id' || key==='sha256')
    && (value.sha256==null || typeof value.sha256==='string');
  if(field.union) {
    const variant=field.union.variants.find(v=>v.value===value?.[field.union.discriminator]);
    return Boolean(variant && !objectInputValue(variant.config,JSON.stringify(value)).error);
  }
  if(field.objectConfig)return !objectInputValue(field.objectConfig,JSON.stringify(value)).error;
  // Long sampled waveforms keep the compact JSON/source editor instead of thousands of controls.
  if(field.arrayFields)return Array.isArray(value) && value.length<=64 && value.every((entry,index)=>{
    const item=field.arrayFields[field.tuple?index:0];
    return item && (entry===null || matchesInputValue(entry,item));
  });
  if (Object.hasOwn(field,'const') && value !== field.const) return false;
  if (field.enum && !field.enum.includes(value)) return false;
  if (field.type === 'integer') return Number.isSafeInteger(value);
  if (field.type === 'number') return Number.isFinite(value);
  return typeof value === field.type;
}

export function objectInputValue(config, raw) {
  if (raw == null || raw === '') return {value:undefined};
  let value;
  try {value=JSON.parse(raw);} catch {return {error:'请检查 JSON 的括号、引号和逗号。'};}
  if (value === null && config.nullable) return {value};
  const records = config.list ? value : [value];
  if (!Array.isArray(records) || !records.every(plainObject)) {
    return {error:config.list ? '逐项编辑需要一个对象数组。' : '逐项编辑需要一个对象。'};
  }
  for (const row of records) {
    for (const [key,entry] of Object.entries(row)) {
      if (!Object.hasOwn(config.properties,key) || !matchesInputValue(entry,config.properties[key])) {
        return {error:'字段 '+key+' 的现有内容需要在 JSON 中编辑。'};
      }
    }
  }
  return {value};
}

export function newInputRecord(properties) {
  return Object.fromEntries(Object.entries(properties).filter(([,p])=>p.required && Object.hasOwn(p,'const'))
    .map(([key,p])=>[key,p.const]));
}
export function choiceLabel(field, value) {
  const labels=field['x-enum-labels'];
  if (labels && Object.hasOwn(labels, value) && typeof labels[value]==='string') return labels[value];
  return typeof value==='boolean' ? (value ? '是' : '否') : String(value);
}
