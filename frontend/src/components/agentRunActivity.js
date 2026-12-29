import {canvasTag} from './canvasSignal.js';

// The run stream replays the server's bounded history on reconnect. Sequence
// numbers are scoped to one run. Keep a short view, never tool arguments.
export function acceptActivity(previous, runId, packet, lastEventId) {
  const state = previous?.runId === runId ? previous : {runId, sequence: 0, entries: []};
  const sequence = Number(lastEventId);
  if (Number.isSafeInteger(sequence) && sequence > 0 && sequence <= state.sequence) return state;
  const {type, tool, tool_call_id: call, status, round, revision_id: revision, chain_id: chain} = packet;
  let entries = state.entries;
  if ((type === 'tool_start' || type === 'tool_complete') && tool !== 'finish' && Number.isSafeInteger(call)) {
    const item = {kind: 'tool', call, tool, status: type === 'tool_start' ? 'running' : status};
    if(packet.canvas)item.canvas=canvasTag(packet.canvas);
    entries = [...entries.filter(row => row.call !== call), item];
  } else if (type === 'revision' && (Number.isSafeInteger(revision) || Number.isSafeInteger(chain))) {
    entries = [...entries, Number.isSafeInteger(revision) ? {kind: 'revision', revision} : {kind: 'chain', chain}];
  }
  return {
    runId, entries: entries.slice(-12),
    sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : state.sequence,
    last: {type, tool, call, status, round, revision, chain},
  };
}

export function runOutcome(task) {
  if (task.stop_pending) return 'stopping';
  if (task.execution_owner_state === 'unverified') return 'unverified';
  // A successfully finished run can have a partial physical result.
  return task.status === 'completed' && task.result?.status ? task.result.status : task.status;
}

const milestones = ['design_plan', 'compare_designs', 'review_design'];
const solves = ['run_system_chain', 'resume_design'];
const mutations = ['save_system_chain', 'update_system_chain_layout', ...solves];
const bareStatus = new Set(['completed', 'partial', 'failed', 'needs_input', 'running', 'cancelled']);

// Compact task snapshots already carry the persisted step and call IDs.
// Polling and stream reconnects can therefore refresh the list without
// fetching every solver output or waiting for a final answer.
export function lastChainChange(task) {
  return task?.steps?.findLast(step=>mutations.includes(step.title) &&
    Number.isSafeInteger(step.tool_call_id) &&
    ['completed','partial','failed','needs_input'].includes(step.tool_status ?? step.status))?.tool_call_id;
}

export async function milestoneChainId(task,step,loadDetails) {
  const callId=step?.tool_call_id;
  if(!solves.includes(step?.title)||!Number.isSafeInteger(callId))return null;
  const detail=task.tools?.some(call=>call.id===callId)?task:await loadDetails(task.id);
  if(detail?.id!==task.id)return null;
  const call=detail.tools?.find(item=>item.id===callId&&item.name===step.title);
  // For a solve output.id identifies the run, not the system revision.
  const chain=call?.output?.chain_view?.chain_id??call?.output?.chain_id;
  return Number.isSafeInteger(chain)&&chain>0?chain:null;
}

// Older runs sometimes store only the machine status on the step. A matching
// receipt can supply a useful summary, but a different run of this tool cannot.
function summaryFor(step, call) {
  const summary = step?.summary && !bareStatus.has(step.summary) ? step.summary : call?.output?.summary;
  // The standalone receipt has its own prefix. Both card views already label the source.
  return (step?.title || call?.name) === 'resume_design' ? summary?.replace(/^复用已存求解 · /,'') : summary;
}

export function stageLabel(name, ui) {
  if (name === 'design_plan') return ui('设计计划', 'Design plan');
  if (name === 'run_system_chain') return ui('整机求解', 'System solve');
  if (name === 'resume_design') return ui('复用已存求解', 'Reused solve');
  if (name === 'compare_designs') return ui('方案比较', 'Design comparison');
  if (name === 'review_design') return ui('AI 独立复核', 'Independent AI review');
  return null;
}

export function lastMilestone(task) {
  const step = task.steps?.findLast(row => milestones.includes(row.title) ||
    solves.includes(row.title) || (mutations.includes(row.title) && row.tool_status !== 'failed'));
  if (!step || (task.latest_steering_step && !(step.step_index >= task.latest_steering_step)) ||
    !(milestones.includes(step.title) || solves.includes(step.title))) return null;
  const call = Number.isSafeInteger(step.tool_call_id) && task.tools?.find(row => row.id === step.tool_call_id);
  const summary = summaryFor(step, call);
  return summary ? {...step, summary} : null;
}

// A finished model round can contain a failed tool. Prefer its actual receipt;
// a name match alone cannot identify one of several runs of the same solver.
export function executionTimeline(task, stream) {
  // The purpose and summary on a batched step belong only to its final call.
  const steps = (task.steps || []).flatMap(step => step.batch?.length ? step.batch.map(call =>
    ({...(step.tool_call_id===call.tool_call_id ? step : {step_index:step.step_index}), ...call})) : [step]
  ).filter(step => step.title !== 'finish' && Number.isSafeInteger(step.tool_call_id));
  const tools = new Map((task.tools || []).map(call => [call.id,call]));
  const live = stream?.runId == null || stream.runId === task.id ? stream?.entries : [];
  const events = new Map((live || []).filter(row => row.kind === 'tool').map(row => [row.call,row]));
  const rows = steps.map(step => {
    const id = step.tool_call_id;
    const call = tools.get(id);
    const event = events.get(id);
    events.delete(id);
    const status = call?.status || step.tool_status;
    return {kind:'tool', call:id, tool:step.title, label:step.label || call?.label, stepIndex:step.step_index,
      purpose:step.purpose?.trim(), summary:summaryFor(step,call),
      status:status && status !== 'running' ? status : event?.status || status || step.status};
  });
  // A stream packet can arrive just before the persisted row. Never guess its
  // purpose from another call, even when two operations have the same name.
  return [...rows, ...events.values()].sort((a,b) => a.call - b.call);
}

export function activityHighlights(rows,afterUpdate) {
  const change = rows.findLastIndex(row => mutations.includes(row.tool) && row.status !== 'failed');
  const comparison = rows.findLastIndex(row => row.tool === 'compare_designs');
  const review = rows.findLastIndex(row => row.tool === 'review_design');
  return rows.filter((row,index) => (!afterUpdate || row.stepIndex >= afterUpdate) && index >= change && (index === comparison ||
    (index === review && index > comparison)) && row.status !== 'running');
}

export function steerState(message, task, ui) {
  if (!message.metadata?.steering) return null;
  if (message.metadata.steering === 'delivered') return ui('已送达', 'Delivered');
  const pending = task && ['pending','running'].includes(runOutcome(task));
  return pending ? ui('等待接收', 'Queued') : ui('未确认送达', 'Delivery unconfirmed');
}

// A receipt names one frozen version. A later change or simulation ends its
// applicability even if the new solve is only partial.
export function designLog(calls,afterUpdate) {
  const lastChange = calls.findLastIndex(call => mutations.includes(call.name) &&
    (call.output?.id || call.output?.chain_view?.chain_id || call.output?.chain_id));
  return milestones.map(name => {
    const index = calls.findLastIndex(call => call.name === name && call.output);
    if (index < 0) return null;
    const laterComparison = name === 'review_design' &&
      calls.slice(index + 1).some(call => call.name === 'compare_designs' && call.output?.rows);
    const superseded = !!afterUpdate && !(calls[index].step_index >= afterUpdate);
    return {call:calls[index], historic:superseded || (name !== 'design_plan' && (index < lastChange || laterComparison))};
  }).filter(Boolean);
}

export function resultChainId(calls, resultModel) {
  // The selected revision can precede the last candidate evaluated.
  if (Number.isSafeInteger(resultModel?.chain_id)) return resultModel.chain_id;
  const withSystem = call => Number.isSafeInteger(call.output?.chain_view?.chain_id);
  return calls.findLast(withSystem)?.output.chain_view.chain_id;
}

export function activityLabel(task, activity, ui) {
  if (task.stop_pending) return ui('正在停止', 'Stopping');
  if (task.execution_owner_state === 'unverified') return ui('待核实', 'Check run');
  const event = activity?.runId === task.id ? activity.last : null;
  const step = task.steps?.at(-1);
  if (event?.type === 'revision') {
    if (Number.isSafeInteger(event.revision)) return ui('光路已保存', 'Layout saved') + ' #' + event.revision;
    if (Number.isSafeInteger(event.chain)) return ui('整机已保存', 'System saved') + ' #' + event.chain;
  }
  if (event?.type === 'done') return ui('读取回执', 'Fetching receipt');
  if (event?.type === 'round' && Number.isSafeInteger(event.round)) return ui('第 ' + event.round + ' 轮', 'Round ' + event.round);
  if (event?.tool === 'finish' || step?.title === 'finish') return ui('整理结果', 'Preparing results');
  const stage = stageLabel(event?.tool || step?.title, ui);
  if (stage) return stage;
  if (event?.tool && event.tool !== step?.title) return event.tool;
  return step?.label || step?.title || ui('读取工程', 'Reading project');
}
