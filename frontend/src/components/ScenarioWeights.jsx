import React, {useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import {basisLabels, scenarioBasisText, percent, readDistribution} from './studyScenarioWeights';
import OriginalFileInput from './OriginalFileInput';

export function Share({mass,field}) {
  const ui=useUiText();
  const exact=mass.exact?.[field];
  return <span title={exact || String(mass[field])}>{percent(mass[field],exact)}
    {exact && <small>{ui('精确占比','Exact fraction')} {exact}</small>}</span>;
}

export function ShareRange({mass}) {
  const ui=useUiText();
  if (!mass) return null;
  if (mass.lower===mass.upper && mass.exact?.lower===mass.exact?.upper) return <Share mass={mass} field="lower"/>;
  return <><Share mass={mass} field="lower"/> {ui('至','to')} <Share mass={mass} field="upper"/></>;
}

export default function ScenarioWeights({fields,points,draft,onChange,applied,dirty,onApply,onClear,open,onToggle,files}) {
  const ui=useUiText(), errorText=useErrorText();
  const [error,setError]=useState('');
  function update(patch) {
    setError('');
    onChange({...draft,...patch});
  }
  function paste(event,start) {
    const text=event.clipboardData?.getData('text/plain')?.trim();
    if (!text || !/[\t\n\r]/.test(text)) return;
    event.preventDefault();
    const entries=text.split(/\r?\n|\t/).map(v=>v.trim());
    if (start+entries.length>points.length || entries.some(v=>!v || !Number.isFinite(Number(v)) || Number(v)<0)) {
      setError('invalid_pasted_weights');
      return;
    }
    const weights={...draft.weights};
    entries.forEach((v,i)=>{weights[JSON.stringify(points[start+i])]=v;});
    update({weights});
  }
  function apply(event) {
    event.preventDefault();
    try { onApply(readDistribution(draft,points)); setError(''); }
    catch(cause) { setError(cause.message); }
  }
  const originals=draft.originals || [];
  return <details className="scenario-weights" open={open} onToggle={e=>{
    if(e.target===e.currentTarget)onToggle(e.currentTarget.open);
  }}>
    <summary>{ui('按工况出现频率评价','Evaluate by operating-condition frequency')}</summary>
    <form onSubmit={apply}><label>{ui('权重来源','Weight basis')}<select aria-label={ui('权重来源','Weight basis')} required value={draft.basis}
      onChange={e=>update({basis:e.target.value})}><option value="">{ui('选择依据','Select a basis')}</option>
      {Object.keys(basisLabels).map(key=><option key={key} value={key}>{scenarioBasisText(key,ui)}</option>)}</select></label>
      <label>{ui('测量来源或假设依据','Measurement source or assumption basis')}<textarea required maxLength={1500} rows={2} value={draft.source}
        onChange={e=>update({source:e.target.value})}/></label>
      <label>{ui('关联实验原件（可选）','Link original experiment files (optional)')}<OriginalFileInput files={files.filter(f=>!originals.some(ref=>ref.attachment_id===f.id))}
        aria-label={ui('关联工况原件','Link source file for operating conditions')} disabled={!files.length || originals.length>=32}
        onSelect={ref=>{if(ref)update({originals:[...originals,ref]});}}/></label>
      {originals.length>=32 && <small>{ui('本次已关联 32 份原件。','32 source files are linked.')}</small>}
      {originals.length>0 && <ul className="scenario-originals">{originals.map(ref=>{
        const file=files.find(f=>f.id===ref.attachment_id);
        return <li key={ref.attachment_id}>{file?.relative_path || file?.filename || ui('原件','Source file')} · #{ref.attachment_id}
          <button type="button" className="bench-text-btn" onClick={()=>update({originals:originals.filter(f=>f!==ref)})}>{ui('移除引用','Remove reference')}</button></li>;
      })}</ul>}
      <table><caption>{ui('联合工况及其相对权重','Joint operating conditions and relative weights')}</caption><thead><tr><th scope="col">{ui('工况','Operating condition')}</th><th scope="col">{ui('权重','Weight')}</th></tr></thead>
        <tbody>{points.map((coords,i)=>{
          const key=JSON.stringify(coords),label=fields.map((f,j)=>f.label+' = '+coords[j]).join('，') || ui('唯一工况','Only condition');
          return <tr key={key}><th scope="row">{label}</th><td>
            <input type="number" aria-label={ui('工况权重','Operating-condition weight')+' · '+label} min="0" step="any" required value={draft.weights[key] ?? ''}
              onPaste={e=>paste(e,i)} onChange={e=>update({weights:{...draft.weights,[key]:e.target.value}})}/></td></tr>;
        })}</tbody></table>
      <small>{ui('可填写次数或相对权重，计算使用它们占总权重的比例。可从表格粘贴一列；明确未出现的工况填 0。','Enter counts or relative weights. Calculations use each condition’s fraction of the total. Paste a column from a table or enter 0 for conditions that did not occur.')}</small>
      {dirty && <p role="status">{applied?ui('这些修改尚未应用，当前结论仍使用上次应用的权重。','Changes are unapplied. The assessment still uses the previous weights.'):ui('权重尚未应用，当前仅核对各采样工况是否达标。','Weights are unapplied. The assessment checks acceptance at each sampled condition.')}</p>}
      <button type="submit" className="btn btn-secondary">{ui('应用工况权重','Apply operating-condition weights')}</button>
      {(applied || dirty) && <button type="button" className="bench-text-btn" onClick={()=>{setError('');onClear();}}>{ui('清除工况权重','Clear operating-condition weights')}</button>}
      {error && <p role="alert">{error==='invalid_pasted_weights'?ui('请粘贴一列非负数，并确认从当前行起有足够的工况。','Paste one column of nonnegative numbers and make sure there are enough condition rows.'):errorText(error)}</p>}
    </form>
  </details>;
}
