import React from 'react';
import {useUiText} from '../LanguageContext';

const watts = value => String(Number(value.toPrecision(6))) + ' W';

export default function ReceiverPowerComparison({row}) {
  const ui = useUiText(), pair = row?.power_comparison;
  if (!Number.isFinite(pair?.waveform_w) || !Number.isFinite(pair?.field_w)) return null;
  return <p className="chain-notice">
    {ui('同一时刻','Same instant')} · {ui('横向场积分','Field integral')} {watts(pair.field_w)}
    {' · '}{ui('标量波形','Scalar waveform')} {watts(pair.waveform_w)}
    {Number.isFinite(pair.relative_difference) && <> · {ui('相对波形','Relative to waveform')} {(100*pair.relative_difference).toFixed(2)}%</>}
    <br/>{ui('两种模型分别计算。网格收敛仅反映横向场的数值精度。',
      'The two models are solved separately. Grid refinement checks transverse field sampling only.')}
  </p>;
}
