import React, {useEffect, useState} from 'react';
import { providerLabel } from '../brand';
import {workbenchApi} from '../api/workbench';
import {useErrorText,useUiText} from '../LanguageContext';
import {englishStudyTitle} from './studyEnglishLabels';
import {buildCapabilitySearchRequest} from './capabilitySearchRequest';

const categories={
  resonators_optics:['谐振腔光学','Resonator optics'],thermo_and_laser_dynamics:['光热动力学','Laser dynamics'],
  nonlinear_and_raman:['非线性光学','Nonlinear optics'],ultrafast:['超快光学','Ultrafast optics'],
  wave_ray_and_coatings:['波动与镀膜','Fields and coatings'],measurement_and_fitting:['测量拟合','Measurement and fitting'],
  full_chain_adapters:['全链路适配器','Chain adapters'],other:['其他方法','Other methods'],action:['工程操作','Project actions'],
};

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
  const [query,setQuery] = useState(''), [category,setCategory] = useState('');
  const [reply,setReply] = useState(null), [attempt,retry] = useState(0);
  const body = JSON.stringify(buildCapabilitySearchRequest({
    query,
    limit: 200,
    onSelect: Boolean(onSelect),
    originals,
    attachmentId,
    source,
  }));
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      async function allPages(){
        const request=JSON.parse(body),page=await workbenchApi.searchCapabilities(caseId,request,controller.signal);
        const items=[...page.items];
        let offset=page.next_offset;
        while(offset!=null&&!controller.signal.aborted){
          const next=await workbenchApi.searchCapabilities(caseId,{...request,offset},controller.signal);
          items.push(...next.items);offset=next.next_offset;
        }
        return {...page,items};
      }
      allPages()
        .then(data => { if (!controller.signal.aborted) setReply({caseId,body,data}); })
        .catch(error => { if (!controller.signal.aborted) setReply({caseId,body,error}); });
    }, query ? 120 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [caseId,body,ready,attempt,query]);
  const current = ready && reply?.body === body && reply.caseId === caseId ? reply : null;
  const page = current?.data;
  const group=s=>s.category || (s.kind==='action'?'action':'other');
  const visiblePool = (page?.items || []).filter(s => query.trim() || group(s) !== 'full_chain_adapters');
  const groups=[...new Set(visiblePool.map(group))];
  const items=visiblePool.filter(s=>!category || group(s)===category);
  const option=s=><option key={s.name} value={s.name}>{ui(s.title,englishStudyTitle(s.title))}{s.ambiguous_title && ' · '+providerLabel(s.provider)+' · '+s.name}</option>;
  const fileOptions=(match,label)=>{
    const group=items.filter(s=>s.original_match===match);
    return group.length>0 && <optgroup label={label}>{group.map(option)}</optgroup>;
  };
  return <div className="capability-browser">
    <div className="capability-search-row">
      <label className="capability-search-field">{onSelect?ui('查找计算方法','Search calculation methods'):ui('查找工具与方法','Search tools and methods')}
        <input type="search" value={query} maxLength={500}
          placeholder={ui('搜索物理量、方法名称或关键词（支持 64 项计算引擎）…','Search quantity, method name or keyword (64 physics engines)…')}
          onChange={e=>{setQuery(e.target.value);setCategory('');}}/>
      </label>
      {onSelect && <label className="capability-quick-select">{ui('快速切换','Quick jump')}
        <select aria-label={ui('选择计算','Choose calculation')} value={selected} disabled={disabled}
          onChange={e=>{const item=items.find(item=>item.name===e.target.value);
            onSelect(e.target.value,item?.matching_inputs || {},item?.original_inputs);}}>
          <option value="">{ui('请选择计算方法','Select a method')}</option>
          {selected && !items.some(s=>s.name===selected) && <option value={selected}>{ui('当前编辑','Editing')} · {selectedTitle ? ui(selectedTitle,englishStudyTitle(selectedTitle)) : selected}</option>}
          {attachmentId ? <>{fileOptions('recognized',ui('已识别文件格式','Recognized format'))}{fileOptions('unverified',ui('需要试读','Needs a read test'))}{fileOptions('table_columns',ui('数据列','Table columns'))}</> :
            groups.filter(key=>!category||key===category).map(key=><optgroup key={key} label={ui(...(categories[key]||categories.other))}>{items.filter(s=>group(s)===key).map(option)}</optgroup>)}
        </select>
      </label>}
    </div>
    {!originals && !attachmentId && !source && <div className="capability-topics" aria-label={ui('常用激光计算','Common laser calculations')}>
      <button type="button" aria-pressed={!category} onClick={()=>setCategory('')}>
        {ui('全部','All')} <span className="capability-count">{visiblePool.length}</span>
      </button>
      {groups.map(key=>{
        const count=visiblePool.filter(s=>group(s)===key).length;
        return <button key={key} type="button" disabled={disabled} aria-pressed={category===key}
          onClick={()=>setCategory(category===key?'':key)}>
          {ui(...(categories[key]||categories.other))} <span className="capability-count">{count}</span>
        </button>;
      })}
    </div>}
    {onSelect ? (items.length > 0 && <div className="capability-catalog-grid" role="listbox" aria-label={ui('物理计算目录','Physics calculation catalog')}>
      {items.map(s=>{
        const active = s.name === selected;
        const cat = categories[group(s)] || categories.other;
        return <button key={s.name} type="button" role="option" aria-selected={active} disabled={disabled}
          className={'capability-card'+(active?' selected':'')}
          onClick={()=>onSelect(s.name, s.matching_inputs || {}, s.original_inputs)}>
          <div className="capability-card-head">
            <strong>{ui(s.title,englishStudyTitle(s.title))}</strong>
            <span className="capability-card-cat">{ui(...cat)}</span>
          </div>
          {s.scope && <p className="capability-card-scope">{s.scope}</p>}
        </button>;
      })}
    </div>)
      : items.map(s=><details key={s.name}><summary>{ui(s.title,englishStudyTitle(s.title))} · {s.name}</summary><p>{s.scope}</p><small>{providerLabel(s.provider)}{s.version && ' · v'+s.version}</small></details>)}
    {ready && !current && <small role="status">{ui('正在查找…','Searching…')}</small>}
    {page && <div className="capability-pages"><small role="status">{page.total
      ? ui(`显示 ${items.length} / ${page.items.length} 项物理方法`,`Showing ${items.length} of ${page.items.length} methods`)
      : query?ui('没有匹配的方法。可以换用物理量、提供方或更短的关键词。','No matching methods. Try a physical quantity, a provider or a shorter keyword.'):ui('当前条件下没有兼容方法。','No compatible methods for the current inputs.')}</small>
      </div>}
    {current?.error && <p role="alert">{errorText(current.error)} <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重新查找','Retry search')}</button></p>}
    {page?.issues.map((issue,i)=><p key={i}>{ui(`扩展 ${issue.name} 未载入。`,`Extension ${issue.name} failed to load. `)}{errorText(issue.reason)}</p>)}
  </div>;
}
