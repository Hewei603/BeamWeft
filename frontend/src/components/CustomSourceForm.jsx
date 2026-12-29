import React, {useState} from 'react';
import {useUiText} from '../LanguageContext';
import './CustomSourceForm.css';

export default function CustomSourceForm({elements=[], selected, allowPrimary=false, pathLimit=false,
  defaultWave, preferBranch=false, pumpArm=false, directEntry=false, disabled, onCancel, onAdd}) {
  const ui = useUiText();
  const [values, setValues] = useState({});
  const [separate, setSeparate] = useState(false);
  const targets = elements.filter(el=>el.uid);
  const canLaunch = allowPrimary && !pumpArm;
  const [target, setTarget] = useState(canLaunch && (!preferBranch || pathLimit) ? '' : (selected ?? targets[0]?.uid));
  const existing = elements.length > 0;
  const main = existing && canLaunch && target === '';
  const branch = pumpArm || (existing && !main);
  const title = pumpArm ? ui('端泵耦合组','Pump coupling arm') : ui('光源','Light source');
  const fields = [
    ['wavelength_nm', ui('波长 / nm','Wavelength / nm'), pumpArm ? 808 : (defaultWave ?? 1064), 1e6],
    ['power_w', ui('源面功率 / W','Source power / W'), 1],
    ...(pumpArm ? [
      ['length_mm', ui('源到透镜 / mm','Source to lens / mm'),30,1e6],
      ['focal_mm', ui('聚焦镜焦距 / mm','Focusing lens focal length / mm'),25,1e6],
      ['after_mm', ui('透镜到接入点 / mm','Lens to join / mm'),22,1e6],
    ] : main ? [] : directEntry && branch
      ? [['length_mm',ui('到接入点距离 / mm','Distance to entrance / mm'),0,1e6,0]]
      : [['length_mm', ui('自由传播 / mm','Free space / mm'), 100, 1e6]]),
    ['radius', (separate?'T ':'')+ui('束腰半径 / mm','Waist radius / mm'), pumpArm ? .2 : .5],
    ['quality', (separate?'T ':'')+'M²', pumpArm ? 20 : 1, 10000, 1],
    ...(separate ? [
      ['radiusS', ui('S 束腰半径 / mm','S waist radius / mm'), .5],
      ['qualityS', 'S M²', 1, 10000, 1]
    ] : []),
  ];
  const numbers = Object.fromEntries(fields.map(([key,,fallback])=>[key, Number(values[key]?.trim() || fallback)]));
  const invalid = fields.find(([key,,,max,min])=>!Number.isFinite(numbers[key]) ||
    (min == null ? numbers[key]<=0 : numbers[key]<min) || numbers[key]>max);
  const axis = suffix=>({radius_mm:numbers['radius'+suffix], m2:numbers['quality'+suffix], wavefront:'waist'});
  const validTarget = !branch || (!pathLimit && targets.some(el=>el.uid===target));
  return <div className="custom-source" role="group" aria-label={title}>
    <strong>{title}</strong>
    <p>{pumpArm ? ui('向已有光路接入光源和聚焦镜。镜片透过率与异波长折射率需另设。','Add a source and focusing lens. Specify lens transmission and wavelength-dependent indices separately.') :
      main ? ui('从现有主光路的起点入射，保留元件位置。','Launch at the current entrance without moving optics.') :
      branch ? ui('为已有光路接入独立入射支路。','Add an independent input arm to this path.') :
      ui('单程传播，仅放置光源和空气段。','Single pass with a source and free space only.')}
      {' '}{ui('源面为束腰。留空采用框内默认值。','The source starts at a waist. Blank fields use the defaults shown.')}</p>
    <div className="custom-source-fields">
      {existing && <label>{ui('接入位置','Join at')}
        <select value={target || ''} onChange={e=>setTarget(e.target.value)} disabled={disabled}>
          {canLaunch ? <option value="">{ui('主光路起点','Main entrance')}</option> :
            !validTarget && <option value="">{ui('选择元件','Select an element')}</option>}
          {targets.map((el,i)=><option key={el.uid} disabled={pathLimit} value={el.uid}>{i+1} · {el.name}</option>)}
        </select></label>}
      {fields.map(([key,label,fallback])=><label key={key}>{label}
        <input type="text" name={key} inputMode="decimal" aria-invalid={invalid?.[0]===key}
          placeholder={String(fallback)} disabled={disabled} value={values[key] ?? String(fallback)}
          onChange={event=>setValues({...values,[key]:event.target.value})}/>
      </label>)}
    </div>
    <label className="custom-source-ellipse"><input type="checkbox" checked={separate} disabled={disabled}
      onChange={e=>setSeparate(e.target.checked)}/>{ui('椭圆光束，独立设置 S 轴','Elliptical beam with independent S axis')}</label>
    {invalid && <p role="alert">{invalid[1]} · {invalid[4] ?? 0} {invalid[4] ? '≤' : '<'} x {invalid[3] ? '≤ '+invalid[3] : ''}</p>}
    <div className="custom-source-actions">
      <button type="button" className="btn btn-secondary" onClick={onCancel}>{ui('取消','Cancel')}</button>
      <button type="button" className="btn btn-primary" disabled={disabled || Boolean(invalid) || !validTarget}
        onClick={()=>onAdd({wavelength_nm:numbers.wavelength_nm,power_w:numbers.power_w,length_mm:numbers.length_mm,
          ...(pumpArm && {focal_mm:numbers.focal_mm,after_mm:numbers.after_mm}),
          target_uid:target,main,source:{tangential:axis(''),...(separate?{sagittal:axis('S')}:{})}})}>
        {pumpArm ? ui('接入耦合组','Attach pump arm') : branch ? ui('接入光源','Attach source') : ui('放置光源','Place source')}
      </button>
    </div>
  </div>;
}
