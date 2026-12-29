import React from 'react';
import {Link} from 'react-router-dom';
import {useUiText} from '../LanguageContext';
import {designLog, stageLabel} from './agentRunActivity.js';
import './DesignReceipt.css';

function verdict(value, ui) {
  if (value === 'accepted') return ui('通过', 'Accepted');
  if (value === 'revise') return ui('需修改', 'Revise');
  return ui('依据有限', 'Limited');
}

function Outcome({call, historic}) {
  const ui = useUiText();
  if (historic) return <span data-alert>{ui('历史记录', 'Historical record')}</span>;
  if (call.status === 'failed') return <span data-alert>{ui('执行失败', 'Execution failed')}</span>;
  const data = call.output;
  if (data?.verdict) return <span data-alert={data.verdict !== 'accepted' || undefined}>{verdict(data.verdict, ui)}
    {data.verdict === 'accepted' && data.reviews?.some(review => review.issues?.length) && ui(' · 有补充说明', ' · See notes')}</span>;
  if (data?.target_met === true) return <span>{ui('达到目标', 'Target met')}</span>;
  if (data?.target_met === false) return <span data-alert>{ui('未达到目标', 'Target missed')}</span>;
  return null;
}

function Source({row, caseId, onRecord}) {
  const ui = useUiText();
  return <span className="design-source">
    {Number.isSafeInteger(row.chain_id) && <Link to={`/cases/${caseId}?chain=${row.chain_id}`}>
      {ui('整机', 'System')} #{row.chain_id}</Link>}
    {Number.isSafeInteger(row.run_id) && <span>{ui('计算', 'Solve')} #{row.run_id}</span>}
    {Number.isSafeInteger(row.call_id) && (onRecord
      ? <button type="button" onClick={() => onRecord(row.call_id)}>{ui('记录', 'Record')} #{row.call_id} ↗</button>
      : <span>{ui('记录', 'Record')} #{row.call_id}</span>)}
  </span>;
}

function ReceiptBody({call, caseId, onRecord}) {
  const ui = useUiText();
  const data = call.output;
  const exclusions = {
    duplicate_design:ui('与已有方案相同','Duplicate design'),
    incomplete_run:ui('未完整求解','Incomplete solve'),
    missing_metric:ui('缺少指标','Metric unavailable'),
    fixed_input_changed:ui('固定参数改变或缺失','Fixed input changed or missing'),
  };
  if (call.name === 'design_plan' && data.objective) return <>
    <p>{data.objective}</p>
    {!!data.constraints?.length && <p>{ui('约束条件', 'Constraints')} · {data.constraints.join(' · ')}</p>}
    <ol>{data.plan?.map((item,i) => <li key={i}>{item}</li>)}</ol>
    {(data.optimize || data.review) && <small>{ui('计划包含', 'Includes')} · {[
      data.optimize && ui('方案优化', 'Optimization'), data.review && ui('独立复核', 'Independent review')
    ].filter(Boolean).join(' · ')}</small>}
  </>;
  if (call.name === 'compare_designs' && Array.isArray(data.rows)) return <>
    <p>{data.direction === 'min' ? ui('越小越好', 'Lower is better') : ui('越大越好', 'Higher is better')} · {data.metric}</p>
    {data.fixed_inputs?.length ? <details>
      <summary>{ui('逐项核对的固定参数','Verified fixed inputs')} · {data.fixed_inputs.length}</summary>
      {data.fixed_inputs.map((entry,i)=><div key={i}>{entry.path.join(' / ')} = {String(entry.value)}</div>)}
    </details> : <small>{ui('按所选指标排名，未自动核对固定参数。','Ranked by metric only. No fixed inputs were checked automatically.')}</small>}
    <ul className="design-rows">{data.rows.map((row,i) => {
      const chosen = row.eligible && row.call_id != null && row.call_id === data.best_call_id;
      return <li key={i}>
        <Source row={row} caseId={caseId} onRecord={onRecord}/>
        <span>{row.call_id === data.baseline_call_id && <span>{ui('基线','Baseline')} · </span>}
          {!row.eligible ? <span data-alert>{exclusions[row.reason] || ui('未参加排名', 'Unranked')} · </span>
          : chosen && <strong>{ui('该指标最佳', 'Best on this metric')} · </strong>}
          {Number.isFinite(row.value) ? <span title={String(row.value)}>{Number(row.value.toPrecision(7))} {data.unit}</span> : '—'}
        </span>
        {row.violations?.map((entry,j)=><div key={j} data-alert>{entry.path.join(' / ')} · {String(entry.value)} → {entry.actual == null ? '—' : String(entry.actual)}</div>)}
        {!!row.changes?.length && <details>
          <summary>{ui('相对基线的改动', 'Changes from baseline')} · {row.changes.length}{row.changes_truncated && '+'}</summary>
          {row.changes.map((change,j) => <div key={j}>{change.path} · {change.from} → {change.to}</div>)}
        </details>}
      </li>;
    })}</ul>
  </>;
  if (call.name === 'review_design' && Array.isArray(data.reviews)) return <>
    <Source row={{...data, call_id:data.run_call_id ?? call.input?.run_call_id}} caseId={caseId} onRecord={onRecord}/>
    {data.reviews.map((item,i) => <div className="design-review" key={i}>
      <strong>{item.role === 'physics' ? ui('物理模型', 'Physics') : ui('任务要求', 'Requirements')}</strong>
      {' · '}<span data-alert={item.verdict !== 'accepted' || undefined}>{verdict(item.verdict, ui)}</span>
      {item.error && <p data-alert>{item.error}</p>}
      {!!item.issues?.length && <ul>{item.issues.map((issue,j) => <li key={j}>{issue}</li>)}</ul>}
      {item.summary && <p>{item.summary}</p>}
    </div>)}
  </>;
  return null;
}

export function DesignReceipt({call, caseId, onRecord}) {
  const ui = useUiText();
  if (!stageLabel(call.name, ui) || !call.output) return null;
  return <div className="design-receipt">
    {!onRecord && call.output.summary && <p>{call.output.summary}</p>}
    {call.output.error && call.output.error !== call.error && <p data-alert>{call.output.error}</p>}
    <ReceiptBody call={call} caseId={caseId} onRecord={onRecord}/>
  </div>;
}

export default function DesignHistory({calls, caseId, onRecord, afterUpdate}) {
  const ui = useUiText();
  const history = designLog(calls,afterUpdate);
  if (!history.length) return null;
  return <section className="design-history" aria-label={ui('设计与复核记录', 'Design and review history')}>
    {history.map(({call,historic}) => <details key={call.id}>
      <summary>
        <strong>{stageLabel(call.name, ui)}</strong> #{call.id}
        <Outcome call={call} historic={historic}/>
        <span className="design-note">{call.error || call.output.summary}</span>
      </summary>
      <DesignReceipt call={call} caseId={caseId} onRecord={onRecord}/>
      <button type="button" onClick={() => onRecord(call.id)}>{ui('查看完整记录', 'Open full record')} #{call.id} ↗</button>
    </details>)}
  </section>;
}
