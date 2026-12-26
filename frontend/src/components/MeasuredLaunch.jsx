import React, {useEffect, useRef, useState} from 'react';
import {workbenchApi} from '../api/workbench';
import {useUiText} from '../LanguageContext';

export default function MeasuredLaunch({caseId, fitId, focusSeq=0, current, disabled, dirty, onBind, onClose, onOpenFiles}) {
  const ui = useUiText();
  const [fits, setFits] = useState(null), [retry, setRetry] = useState(0);
  const singlePass = current?.project.system.mode === 'single_pass';
  const [fit, setFit] = useState(fitId ? String(fitId) : '');
  const [path, setPath] = useState(!fitId && singlePass ? 'primary' : '');
  const [first, setFirst] = useState(''), [last, setLast] = useState('');
  const [axis, setAxis] = useState(''), [position, setPosition] = useState(''), [note, setNote] = useState('');
  const [normalExit, setNormalExit] = useState(false);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const panel = useRef(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      panel.current?.scrollIntoView({behavior:'auto', block:'center'});
      panel.current?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSeq]);
  useEffect(() => {
    let active=true;
    workbenchApi.readBeamStudies(caseId).then(items=>{
      if(active) {setFits(items.filter(item=>item.type==='beam_caustic_study'));setError('');}
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[caseId,retry]);
  const elements=current?.project.system.elements || [], paths=current?.project.incident_paths || [];
  const entry=first || elements[0]?.uid, exit=last || elements.at(-1)?.uid;
  const selected=fits?.find(item=>item.id===Number(fit));
  const inMaterial = selected?.medium_n != null && selected.medium_n !== 1;
  async function submit(event) {
    event.preventDefault();setBusy(true);setError('');
    try {
      await onBind({revision_id:current.revision_id,study_id:Number(fit),axis,source_z_mm:Number(position),
        registration:note.trim(),...(inMaterial && normalExit ? {normal_exit_to_air:true} : {}),
        ...(path ? {path_uid:path} : {entry_uid:entry,exit_uid:exit})});
    } catch(cause) {setError(cause.message);} finally {setBusy(false);}
  }
  return <section className="measured-launch" ref={panel} tabIndex={-1} aria-label={ui('用实测拟合建立入射光束','Launch beam from caustic fit')}>
    <header><h3>{ui('用实测拟合建立入射光束','Launch beam from measured caustic fit')}</h3><button type="button" onClick={onClose} disabled={busy}>{ui('关闭','Close')}</button></header>
    {!elements.length || dirty ? <p>{ui('先在画布上保存要使用的顺序光路，再把实测光束接到这个版本。','Save the sequential optical path on the bench first, then bind the measured beam to that revision.')}</p> :
      fits && !fits.length ? <div className="measured-launch-empty">
        <p>{ui(
          '尚未登记可接入光路的实测光斑拟合记录（注：在「分析记录 / 科学计算」中单独运行的通用 M² 焦散拟合与画布工程坐标独立存档）。请前往「实验资料 → 用原件拟合光斑传播」选定轴向位置列、宽度列与波长并保存拟合，即可在此一键接入光路。',
          'No bench-registered beam caustic fit found yet (note: standalone M² fits run in Calculations are archived separately from bench coordinates). Open Files & Data → Fit beam propagation from original data to register axial positions, beam widths, and wavelength, then bind the saved fit here.'
        )}</p>
        {onOpenFiles && <button type="button" className="btn btn-secondary" onClick={onOpenFiles}>
          {ui('前往实验资料 → 用原件拟合光斑传播','Go to Files & Data → Fit beam propagation')}
        </button>}
      </div> :
      <form onSubmit={submit}><fieldset disabled={busy || disabled || !fits}>
        <label>{ui('使用的光斑拟合','Beam caustic fit')}<select required value={fit} onChange={e=>{setFit(e.target.value);setNormalExit(false);}}>
          <option value="">{ui('选择拟合','Choose a fit')}</option>{fits?.map(item=><option key={item.id} value={item.id}>#{item.id} · {item.conditions} · {item.axis} {ui('向','axis')}</option>)}</select></label>
        <label>{ui('接入哪束光','Target beam')}<select value={path} onChange={e=>setPath(e.target.value)}><option value="">{ui('新增一束沿工程元件传播的光','Create a new probe beam along bench optics')}</option>
          {singlePass && <option value="primary">{ui('更新主光束的入射轴','Update main beam source axis')}</option>}
          {paths.map(p=><option key={p.uid} value={p.uid}>{p.name}</option>)}</select></label>
        {!path && <><label>{ui('首个经过的元件','First shared optic')}<select value={entry} onChange={e=>{setFirst(e.target.value);setLast('');}}>
          {elements.map(el=><option key={el.uid} value={el.uid}>{el.name}</option>)}</select></label>
          <label>{ui('最后经过的元件','Last shared optic')}<select value={exit} onChange={e=>setLast(e.target.value)}>
            {elements.slice(elements.findIndex(el=>el.uid===entry)).map(el=><option key={el.uid} value={el.uid}>{el.name}</option>)}</select></label></>}
        <label>{selected ? ui(`实测 ${selected.axis} 向对应的模型轴`, `Model axis for measured ${selected.axis} axis`) : ui('实测方向对应的模型轴','Model axis for measured axis')}<select required aria-label={ui('对应的模型轴','Target model axis')} value={axis} onChange={e=>setAxis(e.target.value)}>
          <option value="">{ui('选择方向','Choose axis')}</option><option value="tangential">{ui('T 切向','T tangential')}</option><option value="sagittal">{ui('S 弧矢','S sagittal')}</option></select></label>
        <label>{ui('源面在原测量坐标中的位置 / mm','Source plane position in original fit frame / mm')}<input required type="number" step="any" value={position} onChange={e=>setPosition(e.target.value)}/></label>
        {inMaterial && <label><input type="checkbox" required checked={normalExit} onChange={e=>setNormalExit(e.target.checked)}/>
          {ui(`此坐标是 n = ${selected.medium_n} 到空气的垂轴平面界面。测量在介质内侧，工程入射面在空气侧。`,`This coordinate is a normal flat exit face from n = ${selected.medium_n} into air (measured inside medium, launched on air side).`)}</label>}
        <label>{ui('坐标和工况如何对应','Coordinate & operating-condition registration')}<input required maxLength={800} value={note} onChange={e=>setNote(e.target.value)}
          placeholder={ui('说明同一工况、轴向正方向、横轴及源面前的连续介质段','State common operating conditions, forward z direction, transverse axis, and homogeneous span')}/></label>
        <button className="btn btn-primary" disabled={!selected || !note.trim()}>{ui('建立试算并查看光路','Create trial variant & view path')}</button>
      </fieldset></form>}
    {error && <p role="alert">{error} {!fits && <button type="button" onClick={()=>setRetry(n=>n+1)}>{ui('重新读取拟合','Reload fits')}</button>}</p>}
  </section>;
}
