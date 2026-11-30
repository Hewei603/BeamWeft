import React from 'react';
import {cascadeLedgerRows,cascadeLedgerColumns} from './cascadePresentation';
import {studyTableCSV} from './studyPresentation';
import {downloadBlob} from './downloadFile';
import {useUiText} from '../LanguageContext';

const show=value=>value==null?'未归档':typeof value==='number'?Number(value.toPrecision(8)).toString():value;
export default function StudyCascadeResults({output,inputs,filename}) {
  const ui=useUiText();
  const rows=cascadeLedgerRows(output,inputs);
  const english=['Stage','Material / process','Participating channels (process order)','Total input / µJ','Target seed input / µJ','Residual input modes / µJ','Target output (including seed) / µJ','Net target generation / µJ','Deposited heat / µJ','Cycle-mean deposited heat / W','Energy residual / J'];
  if(!rows.length)return null;
  const columns=Object.fromEntries(Object.entries(cascadeLedgerColumns).map(([key,label],i)=>[key,ui(label,english[i])]));
  return <section className="study-cascade-ledger" aria-label={ui('逐级晶体能量账本','Crystal energy ledger by stage')}>
    <h5>{ui('逐级晶体能量账本','Crystal energy ledger by stage')}</h5>
    <p>{ui('出射能量包含入口种子；净生成量才表示该级新转换的目标频率能量。残余输入模式不包含目标通道。能量对应本次输入时间窗口；仅明确完整周期时给出平均热功率。','Output includes the input seed. Net generation is the newly converted target-frequency energy. Residual input modes exclude the target. Energies use the recorded time window; mean heat is reported only for an explicit full cycle.')}</p>
    <div className="study-scroll" tabIndex={0} aria-label={ui('逐级晶体账本，可横向滚动','Stage ledger; horizontally scrollable')}><table><thead><tr>{Object.entries(columns).map(([key,label])=><th key={key} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map((row,index)=><tr key={index}>{Object.keys(cascadeLedgerColumns).map(key=><td key={key}>{row[key]==null?ui('未归档','Not archived'):show(row[key])}</td>)}</tr>)}</tbody></table></div>
    <small>{ui('优先采用归档量；未单独归档的目标量，仅在已存无吸收账本足以确定时按能量差额显示。其余保持“未归档”。','Archived quantities are preferred. Missing target quantities are inferred only from a sufficient archived zero-absorption ledger; otherwise they remain unarchived.')}</small>
    <button type="button" className="btn btn-secondary" onClick={()=>downloadBlob(filename+'-crystal-ledger.csv',new Blob([studyTableCSV(rows,columns,{},ui)],{type:'text/csv;charset=utf-8'}))}>{ui('导出逐级账本 CSV','Export stage ledger CSV')}</button>
  </section>;
}
