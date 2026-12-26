import React, {createContext,useContext,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {useUiText} from '../LanguageContext';
import {useCommitOnCanvasSelection} from './usePointerGesture';
import {sliderBounds, splitLabelUnit} from './ScrubNumber';
import './ScrubNumber.css';

export const NetworkFieldContext=createContext(null);

const ignoreNotice = () => {};

function defaultScrubForField(field, value) {
  if (Number.isFinite(value)) return value;
  if (field === 'focal_mm') return 100;
  if (field === 'radius_mm' || field === 'front_radius_mm' || field === 'back_radius_mm' || field === 'r1_mm' || field === 'r2_mm') return 200;
  if (field === 'length_mm') return 50;
  if (field === 'thickness_mm') return 5;
  if (field === 'n') return 1.5;
  if (field === 'aoi_deg' || field === 'angle_deg') return 0;
  return 10;
}

function scrubStepForField(field, value) {
  if (field === 'n') return 0.005;
  if (field === 'aoi_deg' || field === 'angle_deg') return 0.2;
  if (field === 'gradient_per_mm') return 0.002;
  const mag = Math.abs(Number.isFinite(value) ? value : 10);
  if (mag < 1) return 0.02;
  if (mag < 20) return 0.2;
  if (mag < 200) return 1;
  return 2;
}

export function NumberEntry({label,accessibleName=label,field,value,change,min,max,optional=false,placeholder,notify=ignoreNotice,owner,disabled}) {
  const ui=useUiText();
  const draft=useRef(null),hintId=useId();
  const [editing,setEditing]=useState(null);
  const [scrubbing,setScrubbing]=useState(false);
  const input=useRef(null);
  const teardownRef=useRef(null);
  const activeRef=useRef(false);
  const liveRef=useRef({change, min, max, value});
  useEffect(()=>{liveRef.current={change, min, max, value};},[change, min, max, value]);
  useEffect(()=>{
    if(input.current && !editing && !scrubbing) {
      input.current.value = value ?? '';
    }
  },[value, editing, scrubbing]);
  useCommitOnCanvasSelection(input,Boolean(editing&&!editing.reason));

  const {title, unit} = splitLabelUnit(label);
  const applied=value!=null?ui('当前使用 '+value,'Current: '+value):
    placeholder?placeholder:ui('待填','Empty');
  const caption=[owner,label].filter(Boolean).join(' · ');
  const reverted=()=>ui(caption+' 的无效输入已恢复。',caption+': restored previous value.');

  useLayoutEffect(()=>()=>{if(draft.current)notify(draft.current.onLeave);},[notify]);
  useEffect(()=>()=>{teardownRef.current?.();},[]);

  function describe(el) {
    const display=el.value || (el.validity.badInput?ui('未完成的数值','incomplete number'):ui('空值','empty value'));
    let reason='';
    if(el.validity.badInput || (el.value!=='' && !Number.isFinite(el.valueAsNumber)))reason=ui('请输入有效数值','Enter a finite number');
    else if(!optional && el.value==='')reason=ui('此项不能为空','Required');
    else if(el.validity.rangeUnderflow || el.validity.rangeOverflow)
      reason=min!=null && max!=null?ui(`范围 ${min}–${max}`,`Range ${min}–${max}`):
        min!=null?ui(`需 ≥ ${min}`,`Min ${min}`):ui(`需 ≤ ${max}`,`Max ${max}`);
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
    if(entry.reason)notify(caption+': '+entry.reason);
    else notify('');
  }

  function settle(el,{discard=false,saveKey=false}={}) {
    const entry=draft.current;
    if(!entry)return;
    draft.current=null;setEditing(null);
    if(discard || entry.reason) {
      el.value=value??'';
      notify(entry.reason ? entry.onLeave+(saveKey?ui(' 再次按保存可存盘。',' Press Save again.'):'') : '');
    } else {
      if(entry.next!==(value??null))change(entry.next);
      notify('');
    }
  }

  function startScrub(event) {
    if(disabled || event.button!==0 || activeRef.current)return;
    event.preventDefault();
    activeRef.current=true;
    const startVal=defaultScrubForField(field, liveRef.current.value);
    const step=scrubStepForField(field, startVal);
    const startX=event.clientX;
    let lastEmitted=startVal;
    setScrubbing(true);

    const onMove=moveEvent=>{
      const dx=moveEvent.clientX - startX;
      const scale=moveEvent.shiftKey ? 0.1 : moveEvent.altKey ? 5 : 1;
      let next=startVal + (dx / 4) * step * scale;
      if(Number.isFinite(liveRef.current.min))next=Math.max(liveRef.current.min, next);
      if(Number.isFinite(liveRef.current.max))next=Math.min(liveRef.current.max, next);
      const decimals=Math.max(0, Math.min(5, Math.ceil(-Math.log10(Math.max(step * scale, 1e-5))) + 1));
      next=Number(next.toFixed(decimals));
      if(Object.is(next, lastEmitted))return;
      lastEmitted=next;
      if(input.current)input.current.value=String(next);
      liveRef.current.change(next);
    };
    const cleanup=()=>{
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('mouseup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      teardownRef.current=null;
      activeRef.current=false;
    };
    const onEnd=()=>{
      cleanup();
      setScrubbing(false);
    };
    teardownRef.current=cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('mouseup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
  }

  const fallbackVal = defaultScrubForField(field, value);
  const bounds = sliderBounds(value, min, max, fallbackVal);
  const sliderVal = Number.isFinite(value) ? Math.min(bounds.hi, Math.max(bounds.lo, value)) : bounds.lo;
  const pct = bounds.hi > bounds.lo ? Math.max(0, Math.min(100, ((sliderVal - bounds.lo) / (bounds.hi - bounds.lo)) * 100)) : 0;

  return <div className="scrub-entry-wrap">
    <div className={`scrub-field${scrubbing?' is-scrubbing':''}${disabled?' is-disabled':''}`} style={{'--scrub-pct':`${pct.toFixed(1)}%`}}>
      <span className="scrub-handle" title={disabled?title:ui(`${title}（按住左右拖动或拉动下方滑条微调，Shift 更精细）`,`${title} (drag handle or bottom bar to scrub, Shift for fine)`)}
        onPointerDown={startScrub} onMouseDown={startScrub}>
        <span className="scrub-grip" aria-hidden="true">↔</span>
        <span className="scrub-label">{title}</span>
      </span>
      <span className="scrub-input-wrap">
        <input ref={input} aria-label={accessibleName} data-element-field={field} type="number" step="any" defaultValue={value??''} min={min} max={max} disabled={disabled}
          required={!optional} placeholder={placeholder??(optional?'—':'')} aria-invalid={editing?.reason?true:undefined}
          aria-describedby={editing?.reason?hintId:undefined} onChange={e=>track(e.currentTarget)} onBlur={e=>settle(e.currentTarget)}
          onKeyDown={e=>{
            if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='s' && draft.current) {
              if(draft.current.reason) {
                e.preventDefault();e.stopPropagation();settle(e.currentTarget,{saveKey:true});
              } else {
                const targetEl=e.currentTarget;
                flushSync(()=>settle(targetEl));
              }
              return;
            }
            if(e.key==='Escape' && draft.current) {e.preventDefault();e.stopPropagation();settle(e.currentTarget,{discard:true});}
            if(e.key==='Enter'){e.preventDefault();if(!draft.current?.reason)e.currentTarget.blur();}
          }}/>
        {unit && <span className="scrub-unit" aria-hidden="true">{unit}</span>}
      </span>
      {!disabled && (
        <input
          type="range"
          className="scrub-slider"
          tabIndex={-1}
          aria-hidden="true"
          min={bounds.lo}
          max={bounds.hi}
          step={scrubStepForField(field, fallbackVal)}
          value={sliderVal}
          onChange={e => {
            const num = Number(e.target.value);
            if (!Number.isFinite(num)) return;
            if (input.current) input.current.value = String(num);
            change(num);
          }}
        />
      )}
    </div>
    {editing?.reason && <small id={hintId} className="bench-edit-instruction">{editing.reason}（{applied}）</small>}
  </div>;
}

export default function Numeric({scope,...props}) {
  const fields=useContext(NetworkFieldContext);
  const {identity,owner}=fields[scope || 'terminal'];
  return <NumberEntry key={JSON.stringify([identity,props.label,props.placeholder])}
    {...props} owner={owner} notify={fields.notify}/>;
}
