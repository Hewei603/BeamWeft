import React, {useState} from 'react';
import {useUiText} from '../LanguageContext';
import {activityHighlights, executionTimeline, lastMilestone, runOutcome, stageLabel} from './agentRunActivity.js';

function ExecutionSteps({rows, onRecord}) {
  const ui = useUiText();
  const statuses = {
    completed: ui('已执行', 'Executed'), partial: ui('部分', 'Partial'),
    needs_input: ui('需输入', 'Input needed'), failed: ui('失败', 'Failed'),
    cancelled: ui('已停止', 'Stopped'), running: ui('执行中', 'Running'),
  };
  return <ol className="agent-recent" aria-label={ui('执行过程','Execution steps')}>
    {rows.map(row => {
      const title = stageLabel(row.tool, ui) || row.label || row.tool;
      return <li key={row.call} data-state={row.status}>
        <button type="button" title={ui('打开工具记录', 'Open tool record') + ' #' + row.call}
          onClick={() => onRecord(row.call)}>
          <span>{title} <span className="agent-run-id">#{row.call}</span>
            {row.purpose && <span className="agent-step-purpose">{row.purpose}</span>}
            {row.summary && row.summary !== row.purpose && <span className="agent-step-note">{row.summary}</span>}
          </span>
          <small>{statuses[row.status] || row.status}</small>
        </button>
      </li>;
    })}
  </ol>;
}

export default function AgentActivity({task, active, activity, stateText, onRecord, onResult, onMilestone}) {
  const ui = useUiText();
  const [expanded, setExpanded] = useState(false);
  const stream = active && activity?.runId === task.id ? activity : null;
  const rows = executionTimeline(task,stream);
  const outcome = runOutcome(task);
  const working = active && ['pending','running'].includes(outcome);
  const last = rows.at(-1);
  const purpose = !task.latest_steering_step || last?.stepIndex >= task.latest_steering_step ? last?.purpose : null;
  const busy = last?.status === 'running';
  const finish = stream?.last?.tool === 'finish' || task.steps?.at(-1)?.title === 'finish';
  const headline = working ? finish ? ui('整理结果', 'Preparing answer') : busy
    ? stageLabel(last.tool,ui) || last.label || ui('执行中','Running')
    : rows.length ? ui('处理中','Working') : ui('读取工程','Reading project')
    : stateText(outcome,ui);
  const highlights = activityHighlights(rows,task.latest_steering_step);
  const milestone = working && lastMilestone(task);
  return <section className="wb-progress agent-activity" aria-label={ui('任务','Run')+' #'+task.id} data-outcome={outcome}>
    <details onToggle={event=>setExpanded(event.currentTarget.open)}>
      <summary>
        {working && <i className="agent-busy" aria-hidden="true"/>}
        <span role={active ? 'status' : undefined}>{headline}</span>
        {!!rows.length && <span className="agent-count">{rows.length} {ui('项操作','actions')}</span>}
        <span className="agent-run-id">#{task.id}</span>
      </summary>
      {expanded && <>
        {task.token_budget && <p>{task.token_budget.estimated_calls>0 && ui('含估算 · ','Est. · ')}
          {ui('输入 ','Input ')}{task.token_budget.input.toLocaleString()} · {ui('输出 ','Output ')}{task.token_budget.output.toLocaleString()}
          {task.token_budget.limit != null && ' / '+task.token_budget.limit.toLocaleString()} tokens</p>}
        {task.model_basis?.revision_id && <p>{ui('输入光路 #','Layout input #')}{task.model_basis.revision_id}</p>}
        {task.model_basis?.chain_id && <p>{ui('输入整机 #','System input #')}{task.model_basis.chain_id}</p>}
        <ExecutionSteps rows={rows} onRecord={onRecord}/>
        <button type="button" onClick={()=>onRecord(null)}>{ui('完整执行记录', 'Full execution log')} ↗</button>
      </>}
    </details>
    {working && !finish && !expanded && purpose && <p className="agent-update">{purpose}</p>}
    {!expanded && !!highlights.length && <div className="agent-checkpoints">
      {highlights.map(row=><button type="button" key={row.call} onClick={()=>onRecord(row.call)}>
        {stageLabel(row.tool,ui)}{row.status === 'failed' && ui('失败',' failed')} ↗
      </button>)}
    </div>}
    {!expanded && milestone && !highlights.length && <button type="button" className="agent-milestone"
      onClick={()=>onMilestone ? onMilestone(task,milestone) : onRecord(milestone.tool_call_id ?? null)}>
      <strong>{stageLabel(milestone.title, ui)} ↗</strong><span>{milestone.summary}</span>
    </button>}
    {onResult && <button type="button" onClick={onResult}>{ui('查看与继续','Review & resume')} ↗</button>}
  </section>;
}
