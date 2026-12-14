import {positionText} from './plotViewport.js';

export function axialLabel(row, ui) {
  const {start,end}=row;
  if (end > start) {
    const span = Number((end - start).toPrecision(12));
    return ui(
      `段首 z = ${positionText(start)} mm → 段尾 z = ${positionText(end)} mm · 长度 ${positionText(span)} mm`,
      `Start z = ${positionText(start)} mm → End z = ${positionText(end)} mm · Length ${positionText(span)} mm`,
    );
  }
  return ui(`入射面 z = ${positionText(start)} mm`, `Entrance z = ${positionText(start)} mm`);
}
