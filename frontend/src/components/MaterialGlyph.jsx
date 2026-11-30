import React, {useId} from 'react';
import './MaterialGlyph.css';

// All paint lies between the physical end faces. The small upper/lower bevels
// leave the calculated beam and position cursor visible through the middle.
export default function MaterialGlyph({x1,x2,y,halfHeight,medium,selected=false}) {
  const id = useId();
  if (!(x2 > x1) || !medium || medium.region === 'air') return null;
  const width = x2-x1, top = y-halfHeight, bottom = y+halfHeight;
  const crystal = medium.crystal;
  const cut = crystal ? Math.min(width*.19, halfHeight*.27, 7) : 0;
  const edge = Math.min(halfHeight*.19, 6);
  const outline = `M${x1+cut} ${top}H${x2-cut}L${x2} ${top+cut}V${bottom-cut}L${x2-cut} ${bottom}H${x1+cut}L${x1} ${bottom-cut}V${top+cut}Z`;
  return <g className={'material-optic '+medium.region+(selected?' is-selected':'')}
    data-medium-kind={crystal?'crystal':'medium'} pointerEvents="none" aria-hidden="true">
    <defs><linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0" stopColor="currentColor" stopOpacity=".50"/>
      <stop offset=".12" stopColor="currentColor" stopOpacity=".24"/>
      <stop offset=".42" stopColor="currentColor" stopOpacity=".07"/>
      <stop offset=".72" stopColor="currentColor" stopOpacity=".13"/>
      <stop offset="1" stopColor="currentColor" stopOpacity=".34"/>
    </linearGradient></defs>
    <path className="material-silhouette" d={outline} fill={'url(#'+id+')'} stroke="currentColor"/>
    {width >= 5 && <path className="material-polish" d={`M${x1} ${top+cut}L${x1+cut} ${top}H${x2-cut}L${x2} ${top+cut}L${x2-cut} ${top+edge}H${x1+cut}Z`}/>}
    {crystal && width >= 10 && <path className="material-facets" d={`M${x1} ${bottom-cut}L${x1+cut} ${bottom-edge}H${x2-cut}L${x2} ${bottom-cut}M${x2-cut} ${top+edge}V${bottom-edge}`}/>}
  </g>;
}
