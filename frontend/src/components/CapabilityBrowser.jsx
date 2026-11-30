import React, {useEffect, useState} from 'react';
import { providerLabel } from '../brand';
import {workbenchApi} from '../api/workbench';
import {useErrorText,useUiText} from '../LanguageContext';
import {englishStudyTitle} from './studyEnglishLabels';

const topics = [
  ['连续激光','CW laser'], ['调Q','Q-switching'], ['光热耦合','Thermal coupling'],
  ['倍频','Frequency doubling'], ['和频','Sum-frequency generation'], ['拉曼','Raman'],
];

export function useStudyDefinition(caseId, name, attempt) {
  const [reply, setReply] = useState(null);
  useEffect(() => {
    if (!name) return;
    const controller = new AbortController();
    workbenchApi.studyDefinition(caseId,name,controller.signal)
      .then(data => { if (!controller.signal.aborted) setReply({caseId,name,data}); })
      .catch(error => { if (!controller.signal.aborted) setReply({caseId,name,error}); });
    return () => controller.abort();
  }, [caseId,name,attempt]);
  return reply?.caseId === caseId && reply.name === name ? reply : null;
}

export default function CapabilityBrowser({caseId, onSelect, selected='', selectedTitle, disabled=false,
  originals=false, attachmentId=null, source=null, ready=true}) {
  const ui=useUiText(), errorText=useErrorText();
  const [query,setQuery] = useState(''), [offset,setOffset] = useState(0);
  const [reply,setReply] = useState(null), [attempt,retry] = useState(0);
  const limit = 20;
  const body = JSON.stringify({query,offset,limit,...(onSelect && {kind:'study'}),
    original_files:originals,...(attachmentId && {attachment_id:attachmentId}),...(source && {source})});
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      workbenchApi.searchCapabilities(caseId,JSON.parse(body),controller.signal)
        .then(data => { if (!controller.signal.aborted) setReply({caseId,body,data}); })
        .catch(error => { if (!controller.signal.aborted) setReply({caseId,body,error}); });
    }, query ? 120 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [caseId,body,ready,attempt,query]);
  const current = ready && reply?.body === body && reply.caseId === caseId ? reply : null;
  const page = current?.data;
  const items = page?.items ?? [];
  const option=s=><option key={s.name} value={s.name}>{ui(s.title,englishStudyTitle(s.title))}{s.ambiguous_title && ' · '+providerLabel(s.provider)+' · '+s.name}</option>;
  const fileOptions=(match,label)=>{
    const group=items.filter(s=>s.original_match===match);
    return group.length>0 && <optgroup label={label}>{group.map(option)}</optgroup>;
  };
  return <div className="capability-browser">
    <label>{onSelect?ui('查找计算方法','Search calculation methods'):ui('查找工具与方法','Search tools and methods')}<input type="search" value={query} maxLength={500}
      placeholder={ui('输入物理量、方法名称或提供方','Physical quantity, method name or provider')} onChange={e=>{setQuery(e.target.value);setOffset(0);}}/></label>
    {!originals && !attachmentId && !source && <div className="capability-topics" aria-label={ui('常用激光计算','Common laser calculations')}>
      {topics.map(([zh,en])=><button key={zh} type="button" disabled={disabled}
        aria-pressed={query===zh} onClick={()=>{setQuery(zh);setOffset(0);}}>{ui(zh,en)}</button>)}
      {query && <button type="button" onClick={()=>{setQuery('');setOffset(0);}}>{ui('全部方法','All methods')}</button>}
    </div>}
    {onSelect ? <label>{ui('选择计算','Choose calculation')}<select aria-label={ui('选择计算','Choose calculation')} value={selected} disabled={disabled}
      onChange={e=>{const item=items.find(item=>item.name===e.target.value);
        onSelect(e.target.value,item?.matching_inputs || {},item?.original_inputs);}}><option value="">{ui('请选择计算方法','Select a method')}</option>
      {selected && !items.some(s=>s.name===selected) && <option value={selected}>{ui('当前编辑','Editing')} · {selectedTitle ? ui(selectedTitle,englishStudyTitle(selectedTitle)) : selected}</option>}
      {attachmentId ? <>{fileOptions('recognized',ui('已识别文件格式','Recognized format'))}{fileOptions('unverified',ui('需要试读','Needs a read test'))}</> : items.map(option)}</select></label>
      : items.map(s=><details key={s.name}><summary>{ui(s.title,englishStudyTitle(s.title))} · {s.name}</summary><p>{s.scope}</p><small>{providerLabel(s.provider)}{s.version && ' · v'+s.version}</small></details>)}
    {ready && !current && <small role="status">{ui('正在查找…','Searching…')}</small>}
    {page && <div className="capability-pages"><small role="status">{page.total
      ? page.total<=limit ? ui(`${page.total} 项匹配`,`${page.total} matches`) : ui(`第 ${offset+1}–${offset+items.length} 项，共 ${page.total} 项`,`${offset+1}–${offset+items.length} of ${page.total}`)
      : query?ui('没有匹配的方法。可以换用物理量、提供方或更短的关键词。','No matching methods. Try a physical quantity, a provider or a shorter keyword.'):ui('当前条件下没有兼容方法。','No compatible methods for the current inputs.')}</small>
      {offset>0 && <button type="button" onClick={()=>setOffset(Math.max(0,offset-limit))}>{ui('上一页','Previous')}</button>}
      {page.next_offset!=null && <button type="button" onClick={()=>setOffset(page.next_offset)}>{ui('下一页','Next')}</button>}</div>}
    {current?.error && <p role="alert">{errorText(current.error)} <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重新查找','Retry search')}</button></p>}
    {page?.issues.map((issue,i)=><p key={i}>{ui(`扩展 ${issue.name} 未载入。`,`Extension ${issue.name} failed to load. `)}{errorText(issue.reason)}</p>)}
  </div>;
}
