import React, {useEffect, useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import {studySpecText} from './studyTerms';
import {workbenchApi} from '../api/workbench';

const stateNames = {same:['沿途引用的工程输入相同','Linked project inputs match across the chain'], changed:['直接引用的数值或模型已变','Directly referenced value or model changed'], conditions:['引用条件有变化','Binding conditions changed'], unavailable:['引用的工程量待核对','The referenced project quantity needs verification'], review:['上游有待复核的输入','Upstream inputs need review']};
const valueLabel = (value,unit) => (Array.isArray(value) ? (value[0]===value[1]?value[0]:value.join(' – ')) : value) + ' ' + unit;

function InputUse({item}) {
  const ui=useUiText();
  const role = item.input_label || item.input || item.input_path?.map(key=>typeof key==='number'?ui('第 '+(key+1)+' 项','Item '+(key+1)):key).join(' › ') || ui('整份原件','Complete source file');
  return <li>{studySpecText(ui,role)}{item.column && ui(` · 原件第 ${item.column} 列`,` · Source column ${item.column}`)}{item.label && item.label!==role && ' · '+studySpecText(ui,item.label)}
    {item.relative_path && ' · '+item.relative_path}
    {item.sha256 && <small>{ui('保存时的 SHA-256','SHA-256 at save time')} · {item.sha256}</small>}
    {item.previous != null && <> · {valueLabel(item.previous,item.previous_unit)}{item.value_changed || item.previous_unit!==item.current_unit
      ? ' → '+valueLabel(item.current,item.current_unit) : ui('（数值相同）',' (same value)')}</>}
    {item.basis_changed && !item.condition_changes?.length && ui(' · 物理量声明有变化',' · Quantity declaration changed')}
    {item.condition_changes?.map(change=><small key={change.key}>{studySpecText(ui,change.label)} · {String(change.previous ?? ui('未记录','Unrecorded'))} → {String(change.current ?? ui('未记录','Unrecorded'))}</small>)}
    {item.reference_changes?.map(change=><small key={change.key}>{studySpecText(ui,change.label)} · {change.previous} → {change.current}{ui('（来源记录）',' (source record)')}</small>)}
    {item.state==='unavailable' && (item.missing==='previous'?ui(' · 原版本缺少该输出',' · Original revision lacks this output'):ui(' · 新版本缺少该输出',' · New revision lacks this output'))}</li>;
}

export function StudyUsageResults({data,onOpen}) {
  const ui=useUiText(), errorText=useErrorText();
  const {source_id:sourceId,compare_revision_id:compareId}=data;
  const warning=data.unreadable_binding_count>0 && <p role="status">{ui(`${data.unreadable_binding_count} 条记录的来源格式损坏，引用范围和统计可能不完整。`,`${data.unreadable_binding_count} records contain damaged bindings. Reference counts and totals may be incomplete.`)}</p>;
  if(!data.total)return <>{warning}<p>{warning?ui('可核对的绑定中没有找到对这一来源的引用。','No reference to this source was found in readable bindings.'):ui('已存记录中尚无对这一来源的引用。','No saved calculation references this source.')}</p></>;
  return <>{warning}<p>{ui(`关联 ${data.total} 条已存记录，其中 ${data.direct_count} 条直接引用，${data.terminal_count} 条位于计算链末端。`,`${data.total} saved records are linked, including ${data.direct_count} direct references and ${data.terminal_count} at the end of the chain.`)}
    {compareId && <>{ui(` 与工程 #${compareId} 对照，有 ${data.review_count} 条需要复核。`,` ${data.review_count} need review when compared with project #${compareId}.`)}</>}</p>
    <ul className="usage-list">{data.items.map(run=>{
      const assessment=run.content_type==='study_search';
      const title='#'+run.id+' · '+(assessment?ui('工况评价 · ','Condition assessment · '):'')+(studySpecText(ui,run.title) || ui('未命名','Untitled'));
      const view=run.workbench_view;
      return <li key={run.id}>
        {assessment && !view ? <span>{title}<small>{errorText(run.navigation_issue)}</small></span>
          : <button type="button" className="bench-text-btn" onClick={()=>view ? onOpen(view.run_id,null,view.comparison_id) : onOpen(run.id)}>{title}</button>}
        <small>{[run.terminal?ui('链末端','End of chain'):ui('中间计算','Intermediate calculation'),(stateNames[run.state] && ui(...stateNames[run.state]))].filter(Boolean).join(' · ')}</small>
        {!!run.inputs.length && <ul>{run.inputs.map((item,index)=><InputUse key={index} item={item}/>)}</ul>}
        {!!run.via.length && <small>{ui('经计算 ','Via calculations ')}{run.via.map(id=>'#'+id).join(ui('、',', '))}{run.upstream_needs_review && ui(' · 上游有待复核的输入',' · Upstream inputs need review')}</small>}
        {!assessment && compareId && run.state!=='same' && <button type="button" className="btn btn-secondary"
          aria-label={ui(`预览计算 #${run.id} 的复算`,`Preview recalculation of #${run.id}`)} onClick={()=>onOpen(run.id,{sourceId,replacementId:compareId})}>{ui('预览复算','Preview recalculation')}</button>}
      </li>;
    })}</ul>
  </>;
}

function UsagePage({caseId,sourceId,fileId,compareId,onOpen}) {
  const ui=useUiText(), errorText=useErrorText();
  const [offset,setOffset]=useState(0),[attempt,retry]=useState(0),[reply,setReply]=useState(null);
  useEffect(()=>{
    const controller=new AbortController();
    workbenchApi.studyUsage(caseId,{...(fileId?{attachment_id:fileId}:{source_id:sourceId}),
      ...(compareId?{compare_revision_id:compareId}:{}),offset,limit:10},controller.signal)
      .then(data=>{if(!controller.signal.aborted)setReply({offset,attempt,data});})
      .catch(cause=>{if(!controller.signal.aborted)setReply({offset,attempt,error:cause});});
    return ()=>controller.abort();
  },[caseId,sourceId,fileId,compareId,offset,attempt]);
  if(reply?.offset!==offset || reply.attempt!==attempt)return <p role="status">{ui('正在查找已存计算…','Looking for saved calculations…')}</p>;
  if(reply.error)return <p role="alert">{errorText(reply.error)} <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重新查找','Search again')}</button></p>;
  const data=reply.data;
  return <><StudyUsageResults data={data} onOpen={onOpen}/>
    {(offset>0 || data.next_offset!=null) && <nav aria-label={ui('关联计算分页','Linked calculation pages')}>
      <button type="button" disabled={!offset} onClick={()=>setOffset(n=>Math.max(0,n-10))}>{ui('上一页','Previous page')}</button>
      <button type="button" disabled={data.next_offset==null} onClick={()=>setOffset(data.next_offset)}>{ui('下一页','Next page')}</button>
    </nav>}
  </>;
}

export default function StudyUsage({caseId,recordId,fileId,versions,parentId,onOpen}) {
  const ui=useUiText();
  const [opened,setOpened]=useState(false);
  const [source,setSource]=useState(parentId && versions?.some(v=>v.id===parentId) ? parentId : recordId);
  const compareId=versions && source!==recordId ? recordId : null;
  return <details className="study-usage" onToggle={e=>{if(e.target===e.currentTarget)setOpened(e.currentTarget.open);}}>
    <summary>{ui('使用这一来源的计算','Calculations using this source')}</summary>
    {opened && <>{versions && <label>{ui('查找使用哪个版本的计算','Choose the revision to search by')}
      <select aria-label={ui('查找使用哪个版本的计算','Choose the revision to search by')} value={source} onChange={e=>setSource(Number(e.target.value))}>
        {!versions.some(v=>v.id===recordId) && <option value={recordId}>#{recordId}{ui('（正在查看）',' (current view)')}</option>}
        {versions.map(v=><option key={v.id} value={v.id}>{ui('工程 #','Project #')}{v.id} · {v.title}{v.id===recordId?ui('（正在查看）',' (current view)'):''}</option>)}
      </select></label>}
      {compareId && <small>{ui(`工程 #${source} → 已存工程 #${compareId}。这里只核对输入，复算后可比较结论。`,`Project #${source} → saved project #${compareId}. This view checks inputs. Recalculate to compare results.`)}</small>}
      <UsagePage key={String(source)+'/'+compareId} caseId={caseId} sourceId={source} fileId={fileId} compareId={compareId} onOpen={onOpen}/>
    </>}
  </details>;
}
