export function taskState(task) {
  return task?.stop_pending ? 'stopping' : task?.execution_owner_state==='unverified' ? 'unverified' : task?.status;
}
export function linkedTaskId(value) {
  return /^[1-9]\d*$/.test(value || '') && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}
export function elapsedSeconds(start,now=Date.now()) {
  if(!start)return null;
  const value=Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(start)?start:start+'Z');
  return Number.isFinite(value)?Math.max(0,Math.floor((now-value)/1000)):null;
}
export function correctionText(task,correction) {
  const text='继续原任务 #'+task.id+'：\n'+task.goal+'\n\n更正与补充（以下内容优先）：\n'+correction.trim();
  if(text.length>24000)throw Error('原目标与更正合计超过24000字，请先缩短待发更正；原草稿仍保留。');
  return text;
}
import {appendDraft} from './draftComposer.js';


export function correctionDraft(task,message,current,attachments) {
  const original=task.request_references?.context_refs || {};
  const base={...original,project_revision_id:task.model_basis?.revision_id || original.project_revision_id || null,
    ...(task.model_basis?.chain_id ? {system_chain_id:task.model_basis.chain_id} : {}),
    startEmpty:task.model_basis?.kind==='empty',
    attachment_ids:task.request_references?.attachment_ids || [],
    tool_call_ids:[...new Set([...(original.tool_call_ids || []),...(task.tools || [])
      .filter(call=>['completed','partial'].includes(call.status)).map(call=>call.id)])]};
  const {refs}=appendDraft('','',base,{...current,attachment_ids:attachments});
  for(const [key,limit] of Object.entries({attachment_ids:8,element_uids:200,project_objects:200,inventory_ids:100,tool_call_ids:100,artifact_ids:100})) {
    if((refs[key] || []).length>limit)throw Error('原任务与更正引用合计超过限制（'+key+'：'+limit+'）。原任务尚未停止；请核对引用，或先停止再从任务记录继续。');
  }
  return {text:correctionText(task,message),refs};
}
