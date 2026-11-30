import React, {createContext,useContext,useId,useLayoutEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {useUiText} from '../LanguageContext';

export const NetworkFieldContext=createContext(null);

const ignoreNotice = () => {};

export function NumberEntry({label,accessibleName=label,field,value,change,min,max,optional=false,placeholder,notify=ignoreNotice,owner,disabled}) {
  const ui=useUiText();
  const draft=useRef(null),hintId=useId();
  const [editing,setEditing]=useState(null);
  const applied=value!=null?ui('当前计算使用 '+value+'。','Current calculation uses '+value+'. '):
    placeholder?ui('当前设置为「'+placeholder+'」。','Current setting: '+placeholder+'. '):ui('当前模型中此值待补。','The model has no value for this field. ');
  const caption=[owner,label].filter(Boolean).join(' · ');
  const reverted=entry=>ui(caption+' 的输入「'+entry.display+'」已撤回。',caption+': discarded '+entry.display+'. ')+applied;

  // A diagram selection or an upstream revision can replace a field without
  // firing blur. Keep the explanation with the old field's identity.
  useLayoutEffect(()=>()=>{if(draft.current)notify(draft.current.onLeave);},[notify]);

  function describe(el) {
    const display=el.value || (el.validity.badInput?ui('未完成的数值','incomplete number'):ui('空值','empty value'));
    let reason='';
    if(el.validity.badInput || (el.value!=='' && !Number.isFinite(el.valueAsNumber)))reason=ui('请输入有限数值。','Enter a finite number. ');
    else if(!optional && el.value==='')reason=ui('此项需要数值。','A number is required. ');
    else if(el.validity.rangeUnderflow || el.validity.rangeOverflow)
      reason=min!=null && max!=null?ui('允许范围为 '+min+' 至 '+max+'。','Allowed range is '+min+' to '+max+'. '):
        min!=null?ui('最小值为 '+min+'。','Minimum is '+min+'. '):ui('最大值为 '+max+'。','Maximum is '+max+'. ');
    const entry={display,reason,next:el.value===''?null:el.valueAsNumber};
    entry.onLeave=reverted(entry);
    return entry;
  }

  function track(el) {
    const entry=describe(el);
    if(!entry.reason && entry.next===(value??null)) {
      draft.current=null;setEditing(null);notify('');return;
    }
    draft.current=entry;setEditing(entry);
    notify(ui(caption+' 正在编辑。','Editing '+caption+'. ')+applied+entry.reason);
  }

  function settle(el,{discard=false,saveKey=false}={}) {
    const entry=draft.current;
    if(!entry)return;
    draft.current=null;setEditing(null);
    if(discard || entry.reason) {
      el.value=value??'';
      notify(entry.onLeave+(saveKey?ui(' 再次按保存快捷键可保存当前工程。',' Press Save again to save the current version.'):''));
    } else {
      if(entry.next!==(value??null))change(entry.next);
      notify('');
    }
  }

  return <label>{label}<input aria-label={accessibleName} data-element-field={field} type="number" step="any" defaultValue={value??''} min={min} max={max} disabled={disabled}
    required={!optional} placeholder={placeholder??(optional?ui('待补','Missing'):'')} aria-invalid={editing?.reason?true:undefined}
    aria-describedby={editing?hintId:undefined} onChange={e=>track(e.currentTarget)} onBlur={e=>settle(e.currentTarget)}
    onKeyDown={e=>{
      if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='s' && draft.current) {
        if(draft.current.reason) {
          e.preventDefault();e.stopPropagation();settle(e.currentTarget,{saveKey:true});
        } else {
          // The project-file listener on window reads the current editor. Publish
          // the valid field before that same trusted shortcut opens the file picker.
          const field=e.currentTarget;
          flushSync(()=>settle(field));
        }
        return;
      }
      if(e.key==='Escape' && draft.current) {e.preventDefault();e.stopPropagation();settle(e.currentTarget,{discard:true});}
      if(e.key==='Enter'){e.preventDefault();if(!draft.current?.reason)e.currentTarget.blur();}
    }}/>
    {editing && <small id={hintId} className="bench-edit-instruction">{editing.reason}{applied}{editing.reason?ui('可继续修改，离开字段将恢复。','Finish editing or leave the field to restore the current value.'):
      ui('Enter 或移开焦点应用，Esc 恢复。','Enter or leave the field to apply. Esc restores the current value.')}</small>}
  </label>;
}

export default function Numeric({scope,...props}) {
  const fields=useContext(NetworkFieldContext);
  const {identity,owner}=fields[scope || 'terminal'];
  return <NumberEntry key={JSON.stringify([identity,props.label,props.value,props.placeholder])}
    {...props} owner={owner} notify={fields.notify}/>;
}
