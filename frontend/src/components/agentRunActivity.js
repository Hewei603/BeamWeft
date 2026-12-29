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
  if (event?.tool && event.tool !== step?.title) return event.tool;
  return step?.label || step?.title || ui('读取工程', 'Reading project');
}
