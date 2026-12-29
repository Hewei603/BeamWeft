import React from 'react';
import {useUiText} from '../LanguageContext';
import {activityLabel, runOutcome} from './agentRunActivity.js';
import TaskProgress from './TaskProgress';

function ExecutionSteps({task, stream, onRecord}) {
  const ui = useUiText();
  const entries = stream?.entries || [];
  const rows = entries.length ? entries.slice(-6) : (task.steps || []).slice(-6);
  const statuses = {
    completed: ui('已执行', 'Executed'), partial: ui('部分', 'Partial'),
    needs_input: ui('需输入', 'Input needed'), failed: ui('失败', 'Failed'),
    cancelled: ui('已停止', 'Stopped'), running: ui('已开始', 'Started'),
  };
  return <>
    {!!rows.length && <ol className="agent-recent" aria-label={ui('最近的执行记录','Recent activity')}>
      {rows.map((row, index) => {
        const step = row.tool && task.steps?.findLast(s => s.title === row.tool);
        const title = row.kind === 'tool' ? step?.label || row.tool
          : row.kind === 'revision' ? ui('已保存光路', 'Saved layout') + ' #' + row.revision
          : row.kind === 'chain' ? ui('已保存整机', 'Saved system') + ' #' + row.chain
          : row.label || row.title;
        const content = <><span>{title}</span>{row.status && <small>{statuses[row.status] || row.status}</small>}</>;
        return <li key={row.call || 'event-' + index} data-state={row.status}>
          {row.call ? <button type="button" title={ui('打开工具记录', 'Open tool record') + ' #' + row.call}
            onClick={() => onRecord(row.call)}>{content}</button> : <div title={row.purpose || row.summary}>{content}</div>}
        </li>;
      })}
    </ol>}
    <button type="button" onClick={() => onRecord(null)}>{ui('完整执行记录', 'Full execution log')} ↗</button>
  </>;
}

export default function AgentActivity({task, active, activity, stateText, stopping, stop, recheck, onResult, onRecord}) {
  const ui = useUiText();
  const stream = activity?.runId === task.id ? activity : null;
  const unknown = task.execution_owner_state === 'unverified';
  const outcome = runOutcome(task);
  const state = stateText(outcome, ui);
  const headline = active && !unknown && outcome !== 'stopping' ? activityLabel(task, stream, ui) : state;
  const purpose = task.steps?.at(-1)?.purpose;
  return <section className="wb-progress agent-activity" aria-label={ui('最近任务', 'Latest run')} data-outcome={outcome}>
    <div className="agent-task-row">
      <details>
        <summary title={state}>
          <span className="agent-run-id">#{task.id}</span>
          <span role="status">{headline}</span>
        </summary>
        {task.model_basis?.revision_id && <p>{ui('任务输入 · 光路 #','Task input · Layout #')}{task.model_basis.revision_id}</p>}
        {task.model_basis?.chain_id && <p>{ui('任务输入 · 整机 #','Task input · System #')}{task.model_basis.chain_id}</p>}
        {active && purpose && <p>{purpose}</p>}
        <ExecutionSteps task={task} stream={stream} onRecord={onRecord}/>
      </details>
      <div className="agent-task-actions">
        {unknown && <button type="button" onClick={recheck}>{ui('重新检查状态','Check status again')}</button>}
        {active ? <button type="button" disabled={stopping || task.stop_pending} onClick={stop}>
          {stopping ? ui('正在请求停止…','Requesting stop…') : task.stop_pending ? ui('等待结束','Finishing')
            : unknown ? ui('结束任务 #','End task #')+task.id : ui('请求停止','Request stop')}
        </button> : <button type="button" onClick={onResult}>
          {['cancelled','failed'].includes(outcome) ? ui('查看与继续', 'Review & resume') : ui('查看结果', 'View result')} ↗
        </button>}
      </div>
    </div>
    {active && <TaskProgress task={task}/>}
    {task.stop_pending && <p>{ui('等待当前调用结束。已保存的结果会保留，结束后可发送下一轮。','Waiting for the current call to finish. Saved results are retained. Send a new run once it finishes.')}</p>}
    {unknown && <p>{ui('先检查原执行窗口。结束该编号会保留已存结果。','Check the original execution window first. Ending this run retains its saved results.')}</p>}
  </section>;
}
