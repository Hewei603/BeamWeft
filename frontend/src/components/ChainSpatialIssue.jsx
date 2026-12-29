import React from 'react';
import {useErrorText,useUiText} from '../LanguageContext';

export default function ChainSpatialIssue({issue,onOpenStudy}){
  const ui=useUiText(),errorText=useErrorText();
  const {label,message,missing}=issue;
  const prefix=label&&<strong>{label} · </strong>;
  if(!missing)return <p>{prefix}{errorText(message)}</p>;
  const field=missing.key==='power_waveform'?ui('功率波形','power waveform'):ui('输出字段','output field');
  return <div>
    <p>{prefix}{ui('上游阶段「'+missing.label+'」未发布'+field,
      'The upstream stage “'+missing.label+'” did not publish the '+field)} <code>{missing.port}</code>
      {ui('。请核对上游计算记录中的工况和输出。','. Check the conditions and outputs in the upstream record.')}</p>
    {missing.studyRunId&&onOpenStudy&&<button type="button" className="chain-link-button"
      onClick={()=>onOpenStudy(missing.studyRunId)}>{ui('打开上游计算记录','Open upstream record')} #{missing.studyRunId} ↗</button>}
    <details><summary>{ui('原始诊断','Original diagnostic')}</summary><code>{message}</code></details>
  </div>;
}
