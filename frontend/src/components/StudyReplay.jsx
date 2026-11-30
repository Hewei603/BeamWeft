import React, {useEffect, useRef, useState} from 'react';
import {workbenchApi} from '../api/workbench';
import ScientificPlot from './ScientificPlot';
import {curveTraces} from './studyTable.js';
import {SolverReceipt} from './SolverReceipt';
import {useErrorText,useUiText} from '../LanguageContext';
import {studySpecText,studyStatus} from './studyTerms';

const actions={reuse:['沿用','Reuse'],replace:['替换来源','Replace source'],recalculate:['待重算','Ready to recalculate'],
  computed:['已复算','Recalculated'],unavailable:['需要处理','Action needed'],waiting:['等待上游','Waiting for upstream']};
const reading=value=>value==null?'—':typeof value==='number'?String(Number(value.toPrecision(8))):String(value);

function CurveComparison({caseId,original,newId}) {
  const ui=useUiText(), errorText=useErrorText();
  const [current,setCurrent]=useState(null),[error,setError]=useState(''),[choice,setChoice]=useState('');
  const [opened,setOpened]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    if(!opened)return;
    let live=true;
    workbenchApi.studyRun(caseId,newId).then(data=>{if(live){setCurrent(data);setError('');}})
      .catch(cause=>{if(live)setError(cause);});
    return ()=>{live=false;};
  },[caseId,newId,opened,attempt]);
  const [xTitle,yTitle,series]=original.definition.chart;
  const chart=current?.definition.chart;
  const pairs=chart && chart[0]===xTitle && chart[1]===yTitle ? series.flatMap(spec=>{
    const match=chart[2].find(other=>other[1]===spec[1] && other[2]===spec[2] && other[3]===spec[3]);
    if(!match)return [];
    const [old]=curveTraces([spec],original.output), [next]=curveTraces([match],current.output);
    return old && next ? [{label:spec[0],key:JSON.stringify(spec),old,next}] : [];
  }):[];
  const active=pairs.find(item=>item.key===choice) || pairs[0];
  const layout={autosize:true,margin:{l:70,r:20,t:20,b:65},xaxis:{title:{text:studySpecText(ui,xTitle)}},yaxis:{title:{text:studySpecText(ui,yTitle)}},
    legend:{orientation:'h',y:-.25},paper_bgcolor:'#131d2a',plot_bgcolor:'#131d2a',font:{color:'#d2dfe5'}};
  return <details onToggle={e=>{if(e.currentTarget.open)setOpened(true);}}><summary>{ui('叠加原曲线与新曲线','Overlay original and recalculated plots')}</summary>
    {opened && !current && !error && <p role="status">{ui('正在读取已存曲线…','Loading saved plots…')}</p>}
    {error && <p role="alert">{errorText(error)} <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重读曲线','Reload plots')}</button></p>}
    {current && !active && <p>{ui('两次结果没有同时发布可按相同坐标叠加的曲线。','These two records have no plots with compatible axes.')}</p>}
    {active && <>{pairs.length>1 && <label>{ui('对照曲线','Overlay quantity')}<select aria-label={ui('对照曲线','Overlay quantity')} value={active.key} onChange={e=>setChoice(e.target.value)}>
      {pairs.map(item=><option key={item.key} value={item.key}>{studySpecText(ui,item.label)}</option>)}</select></label>}
      <ScientificPlot ariaLabel={ui('复算曲线对照 · ','Replay plot comparison · ')+studySpecText(ui,active.label)} filename="study-comparison" layout={layout}
        data={[{...active.old,name:ui('原 #','Original #')+original.id,line:{dash:'dash',color:'#f0ba79'},marker:{symbol:'circle-open',color:'#f0ba79'}},
          {...active.next,name:ui('新 #','New #')+newId,line:{color:'#72d7ce'},marker:{symbol:'cross',color:'#72d7ce'}}]}/></>}
  </details>;
}

function ReplacementOptions({caseId,source,value,onChange}) {
  const ui=useUiText(), errorText=useErrorText();
  const [page,setPage]=useState(null), [error,setError]=useState(''), [loading,setLoading]=useState(false);
  const [attempt,retry]=useState(0);
  const load=source.kind==='project'?workbenchApi.modelVersions:workbenchApi.studyRuns;
  useEffect(()=>{
    let active=true;
    load(caseId).then(result=>{if(active){setPage(result);setError('');}})
      .catch(cause=>{if(active)setError(cause);});
    return ()=>{active=false;};
  },[caseId,load,attempt]);
  async function more() {
    setLoading(true);
    try {
      const result=await load(caseId,page.next_before_id);
      setPage({...result,items:[...page.items,...result.items]});setError('');
    } catch(cause){setError(cause);} finally{setLoading(false);}
  }
  const options=(page?.items || []).filter(item=>item.id!==source.id);
  return <><label>{ui('替代来源','Replacement source')}<select aria-label={ui('替代来源','Replacement source')} value={value} onChange={e=>onChange(Number(e.target.value))}>
    <option value="">{source.kind==='project'?ui('选择另一个工程版本或试算','Choose another project revision or trial'):ui('选择另一次已存计算','Choose another saved calculation')}</option>
    {value && !options.some(item=>item.id===value) && <option value={value}>#{value}</option>}
    {options.map(item=><option key={item.id} value={item.id}>#{item.id} · {item.variant_name || studySpecText(ui,item.title)}{item.change_note && ' · '+item.change_note}</option>)}
  </select></label>
    {page && !options.length && !page.next_before_id && <small>{ui('此案例还没有其他同类来源。','This project has no other sources of this type.')}</small>}
    {page?.next_before_id && <button type="button" disabled={loading} onClick={more}>{ui('更早的来源','Older sources')}</button>}
    {error && <p role="alert">{errorText(error)} <button type="button" onClick={()=>page?more():retry(n=>n+1)}>{ui('重读来源','Reload sources')}</button></p>}
  </>;
}

function ReplayEditor({caseId,record,initial,onOpen,onSaved}) {
  const ui=useUiText(), errorText=useErrorText();
  const [sourceId,setSource]=useState(initial?.sourceId || 0), [replacement,setReplacement]=useState(initial?.replacementId || 0);
  const [notes,setNotes]=useState({}), [preview,setPreview]=useState(null), [result,setResult]=useState(null);
  const [attempt,retry]=useState(0), [running,setRunning]=useState(false), [error,setError]=useState('');
  const request=JSON.stringify({run_id:record.id,...(sourceId && replacement?{source_id:sourceId,replacement_id:replacement}:{})});
  useEffect(()=>{
    const controller=new AbortController();
    workbenchApi.replayStudy(caseId,JSON.parse(request),controller.signal).then(data=>{
      if(!controller.signal.aborted){setPreview({request,data});setError('');}
    }).catch(cause=>{if(!controller.signal.aborted)setError(cause);});
    return ()=>controller.abort();
  },[caseId,request,attempt]);
  const plan=preview?.request===request?preview.data:null;
  const source=preview?.data.sources.find(s=>s.id===sourceId);
  const displayed=result || plan;
  const resultsById=new Map(displayed?.steps.map(step=>[step.id,step.result_id]));
  const dependency=(kind,id,next)=>kind+' #'+id+(next && next!==id?' → #'+next:'');
  function replace(id) {setReplacement(id);setNotes({});setResult(null);setError('');}
  async function submit(e) {
    e.preventDefault();setRunning(true);setError('');
    try {
      const reply=await workbenchApi.replayStudy(caseId,{...JSON.parse(request),execute:true,registrations:notes});
      setResult(reply);if(reply.steps.some(s=>s.action==='computed'))onSaved();
    } catch(cause){setError(cause);} finally{setRunning(false);}
  }
  return <form onSubmit={submit} className="study-replay"><fieldset disabled={running}>
    <label>{ui('替换哪一项来源','Source to replace')}<select aria-label={ui('替换哪一项来源','Source to replace')} value={sourceId} onChange={e=>{setSource(Number(e.target.value));replace(0);}}>
      <option value="0">{ui('选择原来源','Choose original source')}</option>{preview?.data.sources.map(item=><option key={item.id} value={item.id}>
        {item.kind==='project'?ui('工程','Project'):ui('计算','Calculation')} #{item.id} · {studySpecText(ui,item.title)}</option>)}</select></label>
    {source && <ReplacementOptions key={source.id} caseId={caseId} source={source} value={replacement || ''} onChange={replace}/>}
    {!plan && !error && <small role="status">{ui('正在读取计算依赖…','Loading calculation dependencies…')}</small>}
    {displayed && <ol className="replay-steps">{displayed.steps.map(step=><li key={step.id}>
      <strong>#{step.id} · {studySpecText(ui,step.title)}</strong> · {step.execution==='reused' ? ui('已沿用计算','Reused calculation') : actions[step.action]?ui(...actions[step.action]):step.action}
      {step.science_status && step.science_status!=='completed' && <> ({studyStatus(ui,step.science_status)})</>}
      {step.result_id && step.result_id!==step.id && <> → {ui('计算','Calculation')} #{step.result_id}</>}
      {step.installed_solver_receipt && <SolverReceipt saved={step.saved_solver_receipt} current={step.installed_solver_receipt}
        left={ui('原计算','Original calculation')} right={ui('本次方法','Current method')}/>}
      {step.action==='computed' && step.id!==record.id && <button type="button" className="bench-text-btn"
        onClick={()=>onOpen(step.result_id)}>{ui('查看计算','Open calculation')} #{step.result_id}</button>}
      {(step.projects.length>0 || step.parents.length>0) && <small>{[
        ...step.projects.map(id=>dependency(ui('工程','Project'),id,id===sourceId && source?.kind==='project'?replacement:null)),
        ...step.parents.map(id=>dependency(ui('计算','Calculation'),id,resultsById.get(id)))].join(ui('、',', '))}</small>}
      {step.message && <small role="alert">{errorText(step.message)}</small>}
      {step.row_matches?.map(match=><small key={match.input}>{studySpecText(ui,match.label)} · {ui(`原第 ${match.old_row} 行 → 新第 ${match.new_row} 行`,`Original row ${match.old_row} → New row ${match.new_row}`)}
        {' · '+Object.entries(match.coordinates).map(([key,value])=>key+' = '+value).join('，')}</small>)}
    </li>)}</ol>}
    {plan?.steps.flatMap(step=>Object.entries(step.registrations || {}).map(([field,info])=><label key={step.id+':'+field}>
      #{step.id} · {studySpecText(ui,info.label)}{info.required?ui('（必填）',' (required)'):ui('（需要跨工况引用时填写）',' (for references across operating conditions)')}
      {info.previous && <small>{ui('原先的依据','Previous basis')} · {info.previous}</small>}
      <input aria-label={ui('计算 #','Calculation #')+step.id+' · '+studySpecText(ui,info.label)} required={info.required} maxLength={500} value={notes[step.id]?.[field] || ''} onChange={e=>{
        setNotes({...notes,[step.id]:{...notes[step.id],[field]:e.target.value}});setResult(null);
      }}/></label>))}
    {plan?.replacement_id && <button className="btn btn-primary" type="submit"
      disabled={!plan.steps.some(s=>s.action==='recalculate')}>{running?ui('正在复算…','Recalculating…'):ui('重算受影响步骤','Recalculate affected steps')}</button>}
    {error && <p role="alert">{errorText(error)} <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重新读取','Reload')}</button></p>}
    {result?.result_id && <section aria-label={ui('两次计算对照','Compare calculations')}><p>{ui('新计算','New calculation')} #{result.result_id} · {studyStatus(ui,result.status)}</p>
      {result.comparison?.length>0 && <div className="study-scroll"><table><thead><tr><th>{ui('结果','Result')}</th><th>{ui('原计算','Original calculation')} #{record.id}</th><th>{ui('新计算','New calculation')} #{result.result_id}</th></tr></thead>
        <tbody>{result.comparison.map((item,i)=><tr key={i}><th scope="row">{studySpecText(ui,item.label)}</th>
          <td>{reading(item.previous)}</td><td>{reading(item.current)}</td></tr>)}</tbody></table></div>}
      {record.definition.chart && <CurveComparison key={result.result_id} caseId={caseId} original={record} newId={result.result_id}/>}
      <button type="button" className="btn btn-secondary" onClick={()=>onOpen(result.result_id)}>{ui('查看新计算','Open new calculation')} #{result.result_id}</button>
    </section>}
  </fieldset></form>;
}

export default function StudyReplay(props) {
  const ui=useUiText();
  const [visited,setVisited]=useState(Boolean(props.initial));
  const details=useRef(null);
  useEffect(()=>{
    if(props.initial && details.current) {
      details.current.open=true;
      details.current.querySelector('summary')?.focus();
    }
  },[props.initial]);
  if(!Object.values(props.record.connections || {}).some(r=>r.run_id || r.revision_id))return null;
  return <details ref={details} onToggle={e=>{if(e.target===e.currentTarget && e.currentTarget.open)setVisited(true);}}>
    <summary>{ui('计算依赖与换来源复算','Calculation dependencies and replay with a replacement source')}</summary>{visited && <ReplayEditor key={props.initial ? props.initial.sourceId+'/'+props.initial.replacementId : 'manual'} {...props}/>}
  </details>;
}
