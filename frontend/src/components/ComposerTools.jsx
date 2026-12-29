import React, {useEffect, useId, useRef, useState} from 'react';
import {useUiText} from '../LanguageContext';
import {ArchiveList, FileUpload} from './CaseFiles';

function Icon({path}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>;
}

export function SendIcon() {
  return <Icon path="M12 20V4m-7 7 7-7 7 7"/>;
}

export default function ComposerTools({caseId, transfers, uploading, setUploading, disabled, files, selected,
  setSelected, openWorkspace, basis, access, setAccess, budget, setBudget, children}) {
  const ui=useUiText();
  const [panel,show]=useState(null);
  const file=useRef(null), root=useRef(null), trigger=useRef(null), popup=useRef(null);
  const panelId=useId();
  const scopes=[
    ['auto',ui('按本轮要求','Follow request')], ['inspect',ui('只查阅','Inspect only')],
    ['run_only',ui('仅计算，不改设计','Run without edits')], ['save_only',ui('只存一个设计版本','Save one revision only')],
  ];
  const settings=ui('本轮设置','Task settings');
  const archive=ui('引用归档资料','Reference archived files');
  const add=ui('添加附件或引用','Add files or references');
  function close() {
    show(null);
    trigger.current?.focus({preventScroll:true});
  }
  function toggle(event, name) {
    trigger.current=event.currentTarget;
    show(panel===name || (panel==='archive' && name==='add') ? null : name);
  }
  useEffect(()=>{
    if(!panel)return;
    const outside=event=>{if(!root.current?.contains(event.target))show(null);};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('focusin',outside);
    popup.current?.querySelector('input:not(:disabled),select:not(:disabled),[data-action]:not(:disabled)')?.focus({preventScroll:true});
    return ()=>{
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('focusin',outside);
    };
  },[panel]);
  const restricted=access!=='auto' || !!budget;
  return <>
    <FileUpload composer pickerRef={file} caseId={caseId} transfers={transfers} disabled={disabled} onBusyChange={setUploading}/>
    <div className="agent-tools" ref={root} onKeyDown={event=>{
      if (panel && event.key==='Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    }}>
      <button type="button" className="agent-icon" title={add} aria-label={add}
        aria-expanded={panel==='add'||panel==='archive'} aria-controls={panelId} onClick={e=>toggle(e,'add')}>
        <Icon path="M12 4v16M4 12h16"/>
      </button>
      <button type="button" className="agent-icon" disabled={disabled} aria-label={settings} title={settings} data-custom={restricted}
        aria-expanded={panel==='settings'} aria-controls={panelId} onClick={e=>toggle(e,'settings')}>
        <Icon path="M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0"/>
      </button>
      <span className="agent-basis" title={basis}>{basis}</span>
      {children}
      {panel && <div role="group" className="agent-popover" data-panel={panel} ref={popup} id={panelId}
        aria-label={panel==='settings'?settings:panel==='archive'?archive:add}>
        {panel==='add' ? <>
          <button type="button" data-action="" disabled={disabled||uploading||!transfers} onClick={()=>{close();file.current?.click();}}>
            <Icon path="M20 11 11 20a6 6 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9"/>
            {ui('上传附件','Upload files')}</button>
          <button type="button" data-action="" disabled={!files.length||disabled||uploading} onClick={()=>show('archive')}>
            <Icon path="M3 4h18v4H3zM5 8v12h14V8m-9 4h4"/>{archive}</button>
          <button type="button" data-action="" onClick={()=>{close();openWorkspace();}}>
            <Icon path="M3 19V5h7l2 3h9v11H3z"/>{ui('工作区','Workspace')}</button>
        </> : <>
          <header><strong>{panel==='settings'?settings:archive}</strong>
            {panel==='archive' && <small>{selected.length} / 8</small>}
            <button type="button" onClick={close}>{ui('完成','Done')}</button>
          </header>
          {panel==='settings' ? <>
            <label>{ui('操作权限','Task access')}
              <select disabled={disabled} value={access} onChange={e=>setAccess(e.target.value)}>
                {scopes.map(([key,label])=><option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label>{ui('Token 预算','Token budget')}
              <select disabled={disabled} value={budget||''} onChange={e=>setBudget(Number(e.target.value)||null)}>
                <option value="">{ui('不额外限制','No additional cap')}</option>
                {[...new Set([60000,240000,650000,budget].filter(Boolean))].sort((a,b)=>a-b).map(value=>
                  <option key={value} value={value}>{value.toLocaleString()} tokens</option>)}
              </select>
            </label>
          </> : <div onKeyDown={e=>{if(e.key==='Enter'&&e.target.type==='search')e.preventDefault();}}>
            <ArchiveList files={files} label={archive}>{item=>{
              const checked=selected.includes(item.id);
              const name=item.relative_path||item.filename;
              return <label className="agent-file-row" title={name} key={item.id}>
                <input type="checkbox" disabled={disabled||uploading||(!checked && selected.length>=8)} checked={checked}
                  onChange={()=>setSelected(prev=>prev.includes(item.id)?prev.filter(id=>id!==item.id):[...prev,item.id])}/>
                <span>{name}</span><small>#{item.id}</small>
              </label>;
            }}</ArchiveList>
          </div>}
        </>}
      </div>}
    </div>
    {restricted && <button type="button" disabled={disabled} className="agent-scope" onClick={e=>toggle(e,'settings')}>
      {[access!=='auto' && scopes.find(([key])=>key===access)?.[1], budget && budget.toLocaleString()+' tokens'].filter(Boolean).join(' · ')}
    </button>}
  </>;
}
