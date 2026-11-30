import React, {useId, useState} from 'react';
import {positionText} from './plotViewport';
import {enteredPosition} from './positionIntent';
import {radiusBasisLabels} from './beamWidths';
import {useUiText} from '../LanguageContext';

function valueText(sample, ui) {
  if (sample.kind === 'multiple') return ui('参考面多值','Multiple plane readings');
  if (!Number.isFinite(sample.value)) return '—';
  const number = Number((sample.value * 1000).toPrecision(5));
  return (sample.kind === 'interpolated' ? '≈ ' : '') + number;
}

const basisText=(basis,ui)=>basis==='gaussian' ? ui('高斯 1/e² 半径','Gaussian 1/e² radius') : radiusBasisLabels[basis] || ui('半径约定待核对','Radius convention unconfirmed');

function RadiusReadout({beam,showShape}) {
  const ui=useUiText();
  const {name,radii,bases}=beam;
  const sameBasis=bases[0]===bases[1];
  const equal=sameBasis && Number.isFinite(radii[0].value) && radii[0].value===radii[1].value &&
    radii[0].kind===radii[1].kind;
  const shape=showShape && radii.every(item=>Number.isFinite(item.value) && item.value>0);
  const max=shape && Math.max(radii[0].value,radii[1].value);
  const rx=shape && 19*radii[0].value/max, ry=shape && 19*radii[1].value/max;
  const gaussian=bases.every(b=>b==='gaussian');
  return <>{shape && <figure className="bench-cursor-shape"><svg viewBox="-24 -24 48 48" width="40" height="40" role="img"
    aria-label={gaussian?ui('高斯 1/e² 半径的相对轮廓','Relative Gaussian 1/e² radius'):ui('T 和 S 宽度的相对比例','Relative T and S widths')}>
    <title>{gaussian?ui('高斯模型截面的相对形状','Relative Gaussian section shape'):ui('线段标出相对宽度，强度分布待定','Lines show relative width. Intensity distribution is unspecified.')}</title>
    <path d="M-23 0H23 M0 -23V23" className="bench-cursor-axes"/>
    {gaussian ? <ellipse rx={rx} ry={ry}/> :
      <path d={`M${-rx} 0H${rx} M0 ${-ry}V${ry}`} className="bench-cursor-widths"/>}
  </svg><figcaption>{gaussian?ui('相对形状','Relative shape'):ui('相对宽度','Relative width')}</figcaption></figure>}
  <div className="bench-cursor-beam" data-cursor-beam={beam.uid}>
    <small>{name} · {sameBasis ? basisText(bases[0],ui) : ui('半径','Radius')} / μm</small>
    <div className="bench-cursor-values">{equal ? <b>T = S <strong>{valueText(radii[0],ui)}</strong></b> :
      radii.map((sample,i)=><b key={i}>{i===0?'T':'S'} <strong>{valueText(sample,ui)}</strong>
        {!sameBasis && <small> {basisText(bases[i],ui)}</small>}</b>)}</div>
  </div></>;
}

export default function BenchCursor({z, bounds, rows, center, centerName, axis, awaiting, reference,
  pinned, hovering, onSet, onFollow}) {
  const ui=useUiText();
  const [entry, setEntry] = useState(null);
  const id = useId();
  const active = entry?.origin === z && entry?.reference === reference ? entry : null;
  const text = active?.text ?? positionText(z);
  const problem = active?.problem;
  const outOfBounds = z < bounds.start || z > bounds.end;
  const samples = [...rows.flatMap(beam=>beam.radii), ...(center ? [center] : [])];
  const note = outOfBounds ? ui('游标在当前光路范围外','Cursor outside current path') : awaiting ||
    (samples.some(item=>item.kind==='multiple') ? ui('同一坐标有多个参考面读数','Several reference planes share this coordinate') :
      samples.some(item=>item.kind==='interpolated') ? ui('≈ 表示图线采样点间的线性插值','≈ means linear interpolation between samples') :
      samples.some(item=>item.kind==='sample') ? ui('计算采样点','Calculated sample') : ui('此处无可读取的计算采样','No calculated sample at this position'));
  function apply(event) {
    event.preventDefault();
    let value;
    try { value = enteredPosition(text, {min:bounds.start, max:bounds.end}); }
    catch (error) {
      setEntry({origin:z, reference, text, problem:error.message});
      return;
    }
    setEntry(null);
    onSet(value);
  }
  return <section className="bench-cursor-panel" aria-label={ui('轴向测量游标','Axial measurement cursor')} data-z-mm={z}>
    <div className="bench-cursor-position">
      <form onSubmit={apply} noValidate>
        <label htmlFor={id+'-z'}>{ui('游标 z','Cursor z')}</label>
        <input id={id+'-z'} aria-label={ui('测量游标轴向位置 / mm','Measurement cursor position / mm')} type="text" inputMode="decimal"
          autoComplete="off" spellCheck={false} value={text} aria-invalid={Boolean(problem) || undefined}
          aria-describedby={problem ? id+'-error' : undefined}
          title={ui('输入坐标后按 Enter，仅移动测量游标','Enter a coordinate and press Enter to move the cursor')}
          onChange={event=>setEntry({origin:z, reference, text:event.target.value})}
          onKeyDown={event=>{if(event.key==='Escape' && active){event.preventDefault();event.stopPropagation();setEntry(null);}}}/>
        <span>mm</span>{active && <button type="submit">{ui('定位','Locate')}</button>}
      </form>
      {problem && <small role="alert" id={id+'-error'}>{problem}</small>}
      {pinned ? <button type="button" className="bench-cursor-follow" onClick={()=>{setEntry(null);onFollow();}}>
        {reference?ui('回到','Return to ')+reference:ui('恢复悬停','Resume hover sampling')}</button> : <small>{hovering ? ui('悬停读数 · 点击空白处固定','Hover reading · Click the plot to pin') : reference || ui('自由读数','Free reading')}</small>}
    </div>
    <div className="bench-cursor-sample">
      {rows.map(beam=><RadiusReadout key={beam.uid} beam={beam} showShape={rows.length===1}/>)}
      {center && <div><small>{centerName}{ui('束心',' beam center')} {axis} / μm</small><div className="bench-cursor-values"><strong>{valueText(center,ui)}</strong></div></div>}
    </div>
    <small className="bench-cursor-note">{note}{samples.some(s=>s.kind==='missing') && samples.some(s=>s.kind!=='missing') && ui(' · — 表示此处没有读数',' · — means no reading here')}
      {rows[1]?.beforeJoin && rows.every(row=>row.radii.some(r=>Number.isFinite(r.value))) && ui(' · 两束尚未合路，仅按展开坐标对照',' · Beams have not yet joined. Coordinates show geometric alignment only.')}</small>
  </section>;
}
