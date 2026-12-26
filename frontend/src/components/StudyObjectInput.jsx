import {inputWidget} from '../brand.js';
import React, {useContext,useId, useRef, useState} from 'react';
import {StudyInputContext} from './StudyInputContext';
import {chainFieldKind} from './chainStudyChoices';
import StudyFieldGroups from './StudyFieldGroups';
import {channelChoices} from './studyScientificView';
import {useUiText} from '../LanguageContext';
import {englishInputTitle} from './studyEnglishLabels';
import {choiceLabel, matchesInputValue, newInputRecord, objectInputValue, usesMediumPreset} from './studyObjectSchema';
import OriginalFileInput from './OriginalFileInput';

function NestedObject({value,onChange,...props}) {
  const external=value===undefined?'':JSON.stringify(value),[draft,setDraft]=useState(null);
  const raw=draft?.basis===external?draft.raw:external;
  function change(next) {
    setDraft({basis:external,raw:next});
    try {onChange(next?JSON.parse(next):undefined);} catch { /* Keep incomplete JSON locally; native validity blocks submission. */ }
  }
  return <StudyObjectInput {...props} value={raw} onChange={change}/>;
}

function TaggedObject({title,field,value,files,onChange}) {
  const ui=useUiText();
  const id=useId(), previous=useRef(new Map());
  const {discriminator,variants}=field.union;
  const selected=variants.find(v=>v.value===value?.[discriminator]);
  function select(event) {
    if(selected)previous.current.set(selected.value,value);
    const next=variants.find(v=>JSON.stringify(v.value)===event.target.value);
    if(!next)return onChange(undefined);
    const common=Object.fromEntries(Object.entries(value || {}).filter(([key,item])=>
      key!==discriminator && next.config.properties[key] && matchesInputValue(item,next.config.properties[key])));
    onChange(previous.current.get(next.value) || {...newInputRecord(next.config.properties),...common,[discriminator]:next.value});
  }
  return <div className="study-tagged-object">
    <label htmlFor={id}>{title} · {ui('类型','Type')}</label>
    <select id={id} required={field.required} value={selected?JSON.stringify(selected.value):''} onChange={select}>
      <option value="">{ui('请选择模型','Select model')}</option>{variants.map(v=><option key={JSON.stringify(v.value)} value={JSON.stringify(v.value)}>{v.title}</option>)}
    </select>
    {field.description && <small>{field.description}</small>}
    {selected && <NestedObject key={JSON.stringify(selected.value)} title={title+' · '+selected.title} config={selected.config}
      value={value} files={files} required onChange={onChange}/>}
  </div>;
}

function ScalarArray({title,field,value,files,onChange}) {
  const ui=useUiText();
  const context=useContext(StudyInputContext),listId=useId();
  const rows=value || [], max=field.tuple?field.arrayFields.length:field.maxItems;
  const channels=field.channelPorts?context.channels:null;
  const target=ui('目标输出（可新建）','Target output (may be new)');
  const roles=context.process==='dfg' ? [ui('泵浦','Pump'),ui('信号','Signal'),ui('闲频（可新建）','Idler (may be new)')]
    :context.process==='sfg' ? [ui('输入 1','Input 1'),ui('输入 2','Input 2'),target] : [ui('输入 / 泵浦','Input / pump'),target];
  return <fieldset className="study-scalar-array"><legend>{title}{!field.required && '（可选）'}</legend>
    {field.description && <small>{field.description}</small>}
    {channels && <><small>{ui('按过程顺序选择通道，名称后为真空波长。新的目标通道可直接填写；原有通道保持标识不变。','Select channels in process order; labels show vacuum wavelength. Enter a new target name if needed; existing identifiers remain unchanged.')}</small><datalist id={listId}>{channels.map(c=><option key={c.value} value={c.value}>{c.label}</option>)}</datalist></>}
    {rows.map((item,index)=><div className="study-array-item" key={index}>
      {channels?<label>{roles[index] || '通道 '+(index+1)}<input required value={item ?? ''} list={listId} onChange={e=>onChange(rows.map((old,i)=>i===index?e.target.value:old))}/><small>{channels.find(c=>c.value===item)?.label || '新通道或尚未读取来源'}</small></label>:<RecordField name={String(index+1)} field={{...field.arrayFields[field.tuple?index:0],title:title+' · '+(index+1),required:true}}
        value={item} files={files} onChange={next=>onChange(rows.map((old,i)=>i===index?next ?? null:old))}/>
      }
      <button type="button" aria-label={ui('移除','Remove')+' '+title+' '+(index+1)} onClick={()=>onChange(rows.filter((_,i)=>i!==index))}>{ui('移除','Remove')}</button>
    </div>)}
    <button type="button" disabled={max!=null && rows.length>=max} onClick={()=>onChange([...rows,null])}>{ui('添加','Add')} {title}</button>
    {rows.length<(field.minItems || 0) && <small>至少需要 {field.minItems} 项；按说明顺序填写。</small>}
  </fieldset>;
}

function RecordField({name, field, value, files, onChange, medium}) {
  const ui=useUiText(),id = useId(), title = ui(field.title || name,englishInputTitle(name,field.title || name));
  const context=useContext(StudyInputContext);
  const objects=context.choices?.[chainFieldKind(name,field)];
  if(objects?.length)return <label>{title}<select value={value??''} required={field.required} onChange={event=>onChange(event.target.value||undefined)}>
    <option value="">{ui('请选择','Select')}</option>
    {value&&!objects.some(o=>o.value===value)&&<option value={value}>{value}</option>}
    {objects.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
  if(field.union)return <TaggedObject title={title} field={field} value={value} files={files} onChange={onChange}/>;
  if(field.objectConfig)return <NestedObject title={title} config={field.objectConfig} value={value}
    files={files} required={field.required} description={field.description} onChange={onChange}/>;
  if(field.arrayFields)return <ScalarArray title={title} field={{...field,channelPorts:name==='ports'}} value={value} files={files} onChange={onChange}/>;
  const choices = Object.hasOwn(field,'const') ? [field.const] : field.enum || (field.type==='boolean' ? [true,false] : null);
  const required = field.required;
  const preset=usesMediumPreset(name,medium);
  const hasDefault = Object.hasOwn(field,'default') && field.default != null && !(medium && name==='basis');
  const placeholder = preset ? ui('按材料预设取值','From medium preset')
    : hasDefault ? ui('默认 ','Default ')+ui(choiceLabel(field,field.default),String(field.default)) : '';
  function read(event) {
    const control=event.target;
    if (control.value === '') return onChange(undefined);
    if (choices) return onChange(JSON.parse(control.value));
    if (field.type==='number' || field.type==='integer') return onChange(control.valueAsNumber);
    onChange(control.value);
  }
  return <div className="study-object-cell">
    <label htmlFor={id}>{title}{!required && <span aria-hidden="true">{ui('（可选）',' (optional)')}</span>}</label>
    {inputWidget(field)==='original-file' ? <OriginalFileInput id={id} aria-label={title} required={required}
      reference={value} files={files} onSelect={onChange}/> : choices ? <select id={id} aria-label={title} value={value == null ? '' : JSON.stringify(value)} required={required} disabled={Object.hasOwn(field,'const')} onChange={read}>
      <option value="">{placeholder || (required?ui('请选择','Select'):ui('未指定','Not specified'))}</option>{choices.map(choice=>
        <option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>{ui(choiceLabel(field,choice),typeof choice==='boolean'?(choice?'Yes':'No'):String(choice))}</option>)}
    </select> : field.type==='string' && field.maxLength>240 ? <textarea id={id} aria-label={title} rows={3}
      required={required} value={value ?? ''} minLength={field.minLength} maxLength={field.maxLength}
      placeholder={placeholder} onChange={read}/> : <input id={id} aria-label={title} type={field.type==='string'?'text':'number'}
      step={field.type==='integer'?1:'any'} required={required} value={value ?? ''}
      min={field.minimum} max={field.maximum} minLength={field.minLength} maxLength={field.maxLength}
      placeholder={placeholder} onChange={read}/>}
    {preset && value!=null && <small>{ui('此值优先，清空后沿用材料预设。','This value overrides the medium preset. Clear to inherit.')}</small>}
    {field.description && <small>{field.description}</small>}
  </div>;
}

export default function StudyObjectInput({title,config,value,files,required,disabled,onChange,onBlur,description}) {
  const ui=useUiText();
  const context=useContext(StudyInputContext);
  const [rawMode,setRawMode]=useState(false);
  const id=useId();
  const parsed=objectInputValue(config,value);
  const showRaw=rawMode || Boolean(parsed.error);
  const rows=config.list ? (parsed.value ?? []) : parsed.value == null ? [] : [parsed.value];
  const present=parsed.value!=null;
  function write(rows) {onChange(JSON.stringify(config.list ? rows : rows[0]));}
  function changeCell(index,key,next) {
    const record={...rows[index],[key]:next};
    if (next === undefined) delete record[key];
    const updated=[...rows]; updated[index]=record; write(updated);
  }
  function move(index,direction) {
    const updated=[...rows];
    [updated[index],updated[index+direction]]=[updated[index+direction],updated[index]];
    write(updated);
  }
  function clear() {onChange('');}
  return <fieldset className="study-object-input" disabled={disabled}
    onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget)) onBlur?.(event);}}>
    <legend>{title}{!required && <span aria-hidden="true">{ui('（可选）',' (optional)')}</span>}</legend>
    {description && <small>{description}</small>}
    {showRaw ? <>
      <label htmlFor={id}>{title} JSON</label>
      <textarea id={id} rows={5} value={value ?? ''} required={required} spellCheck={false}
        onChange={e=>{
          let issue='';
          if(e.target.value)try{JSON.parse(e.target.value);}catch{issue='请检查 JSON 的括号、引号和逗号。';}
          e.target.setCustomValidity(issue);setRawMode(true);onChange(e.target.value);
        }}/>
      {parsed.error && <small role="status">{parsed.error}</small>}
      <button type="button" disabled={Boolean(parsed.error)} onClick={()=>setRawMode(false)}>{ui('逐项编辑','Edit fields')} {title}</button>
    </> : <>
      {(config.list ? rows : (present || required ? [parsed.value || {}] : [])).map((row,index)=>
        <fieldset className="study-object-row" key={index}>
          {config.list && <legend>{ui('项','Item')} {index+1}</legend>}
          <StudyInputContext.Provider value={config.properties.ports && config.properties.model?{...context,channels:channelChoices(context.waveform,rows,index),process:row.model?.process}:context}>
          <div className="study-object-cells"><StudyFieldGroups properties={config.properties} values={row} method={context.method} render={([key,field])=>
            <RecordField key={key} name={key} field={field} value={row[key]} medium={row.medium_preset} files={files} onChange={next=>changeCell(index,key,next)}/>}/></div>
          </StudyInputContext.Provider>
          {config.list && <div className="study-object-actions">
            {rows.length>1 && <><button type="button" disabled={!index} onClick={()=>move(index,-1)}>{ui('上移','Move up')}</button>
            <button type="button" disabled={index===rows.length-1} onClick={()=>move(index,1)}>{ui('下移','Move down')}</button></>}
            <button type="button" onClick={()=>write(rows.filter((_,i)=>i!==index))}>{ui('移除','Remove')}</button>
          </div>}
        </fieldset>)}
      <div className="study-object-actions">
        {config.list ? <button type="button" disabled={config.max!=null && rows.length>=config.max}
          onClick={()=>write([...rows,newInputRecord(config.properties)])}>{ui('添加一项','Add item')}</button> :
          !present && !required && <button type="button" onClick={()=>write([newInputRecord(config.properties)])}>{ui('填写','Enter')} {title}</button>}
        {!present && required && (config.list ? !config.min : Object.values(config.properties).every(field=>!field.required)) &&
          <button type="button" onClick={()=>write(config.list ? [] : [{}])}>{config.list?ui('使用空列表','Use empty list'):ui('使用默认设置','Use defaults')}</button>}
        {present && !required && <button type="button" onClick={clear}>{ui('留空','Leave unspecified')}</button>}
        <button type="button" onClick={()=>setRawMode(true)}>{ui('编辑此项 JSON','Edit this JSON')}</button>
      </div>
      {config.list && (required || present) && rows.length<(config.min ?? 0) && <small>至少需要 {config.min} 项。</small>}
    </>}
  </fieldset>;
}
