import React, {useId} from 'react';
import {lensBodyPath, pupilProjection, surfacePath} from './opticSurface';
import './OpticGlyph.css';

const radiusText = r => r == null || Math.abs(r) === Infinity ? '平面' : r === 0 ? 'R 不能为 0' : 'R = '+r+' mm';

export function MirrorGlyph({x, y, halfHeight, element, orientation, className, backing=false}) {
  const coatingId = 'mirror-film-' + useId().replace(/:/g,'');
  const radius = element.radius_mm;
  const d = surfacePath({x,y,halfHeight,radiusMm:radius,orientation});
  if (!d) return <g><title>{element.name+' · '+radiusText(radius)}</title>
    <path d={`M${x-3} ${y-3}l6 6m-6 0 6 -6`} stroke="currentColor" fill="none"/></g>;
  const depth = backing ? 3 : 1.15;
  return <g className="optic-mirror-glyph" data-optic-surface="mirror" data-radius-mm={radius ?? 'plane'}>
    <title>{element.name+' · '+radiusText(radius)+' · 球面剖面示意，顶点位于镜面坐标'}</title>
    <defs><linearGradient id={coatingId} gradientUnits="userSpaceOnUse" x1={x} x2={x} y1={y-halfHeight} y2={y+halfHeight}>
      <stop stopColor="#b1a0ba"/><stop offset=".17" stopColor="#c4ceec"/><stop offset=".34" stopColor="#f5fffa"/>
      <stop offset=".48" stopColor="#8bc1bc"/><stop offset=".69" stopColor="#78a3b6"/><stop offset=".87" stopColor="#ced5de"/>
      <stop offset="1" stopColor="#94a8ad"/>
    </linearGradient></defs>
    <g transform={`translate(${-orientation*depth} 0)`}>
      {backing && <path d={d} className="bench-mirror-back optic-mirror-backing"/>}
      <path d={d} className="optic-mirror-spine" strokeWidth={backing ? 2 : 1.3} pointerEvents="none" aria-hidden="true"/>
    </g>
    <path className={className+' optic-reflecting-face'} style={{fill:'none'}} strokeWidth={backing ? 3 : 2} d={d}/>
    <path className="optic-coating" stroke={`url(#${coatingId})`} strokeWidth={backing ? 1.45 : .8}
      fill="none" pointerEvents="none" aria-hidden="true" d={d}/>
  </g>;
}

export function LensBody({x1, x2, y, halfHeight, element, className, selected=false}) {
  const glassId = 'optic-glass-' + useId().replace(/:/g,'');
  const {front_radius_mm:frontRadiusMm, back_radius_mm:backRadiusMm} = element;
  const d = lensBodyPath({x1,x2,y,halfHeight,frontRadiusMm,backRadiusMm});
  return <g className={'optic-glass-glyph'+(selected?' optic-selected':'')} style={{'--optic-glass':`url(#${glassId})`}}>
    <defs><linearGradient id={glassId} x1="0%" y1="4%" x2="70%" y2="100%">
      <stop stopColor="#a5d4df" stopOpacity=".57"/><stop offset=".14" stopColor="#96c7de" stopOpacity=".24"/>
      <stop offset=".27" stopColor="#cbdae6" stopOpacity=".37"/><stop offset=".35" stopColor="#9cbed1" stopOpacity=".11"/>
      <stop offset=".6" stopColor="#74b6b7" stopOpacity=".09"/><stop offset=".82" stopColor="#7cafbe" stopOpacity=".24"/>
      <stop offset="1" stopColor="#b3d9cc" stopOpacity=".44"/>
    </linearGradient></defs>
    <path d={d} className={className+' optic-glass-surface'} data-optic-surface="thick_lens"
      data-front-radius-mm={frontRadiusMm ?? 'plane'} data-back-radius-mm={backRadiusMm ?? 'plane'}>
      <title>{element.name+' · 前表面 '+radiusText(frontRadiusMm)+' · 后表面 '+radiusText(backRadiusMm)+' · 顶点间距 '+element.length_mm+' mm'}</title>
    </path>
  </g>;
}

export function ApertureGlyph({x, y, halfHeight, aperture, axis, className}) {
  const opening = pupilProjection(aperture,axis);
  if (!opening) return <path className={className} d={`M${x} ${y-halfHeight}v${halfHeight*2}`} strokeDasharray="3 3">
    <title>光阑开口尺寸待补</title></path>;
  // A monotone display scale accommodates both microscopic and macroscopic
  // stops without changing the beam plot's vertical axis or its camera.
  const project = mm => y - halfHeight * (mm / Math.hypot(1,mm));
  return <path className={className} strokeWidth="4" data-optic-surface="aperture"
    d={`M${x} ${y-halfHeight}V${project(opening.max)} M${x} ${project(opening.min)}V${y+halfHeight}`}>
    <title>{(axis==='sagittal'?'S':'T')+' 向入口投影 · '+Number(opening.min.toPrecision(5))+' 至 '+Number(opening.max.toPrecision(5))+' mm · 开口示意'}</title>
  </path>;
}

export function projectedPupilTitle(aperture, axis) {
  if (axis !== 'tangential' && axis !== 'sagittal') return '';
  const opening = pupilProjection(aperture,axis);
  if (!opening) return '';
  const value = mm => Number(mm.toPrecision(5));
  return `${axis === 'tangential' ? 'T' : 'S'} 向入射面通光范围 ${value(opening.min)} 至 ${value(opening.max)} mm。曲线是无限孔径参考，实际截断需用光线或波动模型求解。`;
}

// Draw the physical entrance-plane opening independently of the illustrated
// glass diameter. Clip only the opaque pieces; a view edge is never a rim.
export function ProjectedPupilGlyph({x, y, top, bottom, aperture, axis}) {
  if ((axis !== 'tangential' && axis !== 'sagittal') || !(bottom > top)) return null;
  const opening = pupilProjection(aperture,axis);
  if (!opening) return null;
  const upper = y(opening.max), lower = y(opening.min);
  const bars = [], rims = [];
  if (upper > top) bars.push(`M${x} ${top}V${Math.min(upper,bottom)}`);
  if (lower < bottom) bars.push(`M${x} ${Math.max(lower,top)}V${bottom}`);
  // Opposite ticks stay legible even when a narrow opening is subpixel.
  if (upper >= top && upper <= bottom) rims.push(`M${x-4} ${upper}H${x}`);
  if (lower >= top && lower <= bottom) rims.push(`M${x} ${lower}h4`);
  if (!bars.length && !rims.length) return null;
  const opaque = bars.join(' ');
  return <g className="optic-physical-pupil" data-optic-surface="projected-aperture" pointerEvents="none">
    <title>{projectedPupilTitle(aperture,axis)}</title>
    {opaque && <><path className="optic-stop-body" d={opaque}/><path className="optic-stop-hatch" d={opaque}/></>}
    {rims.length > 0 && <path className="optic-stop-rims" d={rims.join(' ')}/>}
  </g>;
}
