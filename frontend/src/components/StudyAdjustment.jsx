import {assistantName} from '../brand';
import React, {useEffect, useId, useRef, useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import {studySpecText} from './studyTerms';
import {workbenchApi} from '../api/workbench';
import {axisField, Limits} from './StudyTolerance';
import {adjustmentRoles as roleLabels, selectedDesignIndex} from './studyAdjustmentRoles';
import ScenarioWeights, {Share, ShareRange} from './ScenarioWeights';
import {basisLabels, scenarioBasisText, distributionDraft, readDistribution, requestDistribution, sameDistribution, scenarioCoordinates} from './studyScenarioWeights';
const states={pass:'达标',outside:'超限',unknown:'待核对'};
const coverage={pass:'可覆盖全部采样工况',outside:'无法覆盖全部采样工况',unknown:'能否覆盖全部采样工况待核对'};
const policyLabels={fixed:'固定设定',adaptive:'按可辨别工况调节'};

function coordinates(fields,values) {
  return fields.map((f,i)=>f.label+' = '+String(values[i])).join('，');
}

const stateText=(state,ui)=>ui(states[state],({pass:'Pass',outside:'Outside limits',unknown:'Needs review'})[state]);
const coverageText=(state,ui)=>ui(coverage[state],({pass:'Covers all sampled conditions',outside:'Fails to cover all sampled conditions',unknown:'Coverage of all sampled conditions needs review'})[state]);
const policyText=(key,ui)=>ui(policyLabels[key],({fixed:'Fixed settings',adaptive:'Adjust by observable condition'})[key]);
const roleText=(key,ui)=>ui(roleLabels[key],({design:'Design choice',control:'Adjustment control',observed:'Observable condition',hidden:'Unobservable condition'})[key]);

function countsText(counts,ui) {
  return Object.keys(states).map(key=>ui(counts[key]+' 个'+states[key],counts[key]+' '+stateText(key,ui))).join(ui('，',', '));
}

function Status({state}) {
  const ui=useUiText();
  return <strong className={'adjustment-status '+state}>{stateText(state,ui)}</strong>;
}

function Picker({label,value,choices,onChange}) {
  return <label>{label}<select aria-label={label} value={value} onChange={e=>onChange(Number(e.target.value))}>
    {choices.map(({id,text})=><option value={id} key={id}>{text}</option>)}
  </select></label>;
}

const designsPerPage=6;
function DesignTable({designs,fields,adaptive,selected,page,onPage,onSelect}) {
  const ui=useUiText();
  const start=page*designsPerPage,end=Math.min(start+designsPerPage,designs.length);
  return <><table className="adjustment-summary"><caption>{ui(`比较 ${designs.length} 个方案的采样结果`,`Sample results for ${designs.length} designs`)}</caption>
    <thead><tr><th scope="col">{fields.length===1?fields[0].label:ui('方案参数','Design parameter')}</th><th scope="col">{ui('固定设定','Fixed settings')}</th>
      {adaptive && <th scope="col">{ui('按工况调节','Condition-dependent settings')}</th>}</tr></thead>
    <tbody>{designs.slice(start,end).map((d,i)=>{
      const id=start+i,text=coordinates(fields,d.design);
      return <tr key={id} className={id===selected?'selected':''} onClick={()=>onSelect(id)}>
        <th scope="row"><button type="button" className="bench-text-btn" aria-label={ui('查看方案 ','View design ')+text} aria-pressed={id===selected}>
          {fields.length===1?String(d.design[0]):text}</button></th>
        <td><Status state={d.fixed.state}/>{d.fixed.mass && <small>{ui('加权达标','Weighted pass fraction')} <ShareRange mass={d.fixed.mass}/></small>}</td>
        {adaptive && <td><Status state={d.adaptive.state}/>{d.adaptive.mass && <small>{ui('加权达标','Weighted pass fraction')} <ShareRange mass={d.adaptive.mass}/></small>}</td>}</tr>;
    })}</tbody></table>
    {designs.length>designsPerPage && <nav className="adjustment-pages" aria-label={ui('方案表分页','Design table pages')}>
      <button type="button" disabled={start===0} onClick={()=>onPage(page-1)}>{ui('上一页','Previous page')}</button>
      <span>{ui(`第 ${start+1}–${end} 个，共 ${designs.length} 个`,`${start+1}–${end} of ${designs.length}`)}</span>
      <button type="button" disabled={end===designs.length} onClick={()=>onPage(page+1)}>{ui('下一页','Next page')}</button>
    </nav>}</>;
}

function AcceptedControls({available,fields,adaptive,chose,onSelect}) {
  const ui=useUiText();
  const passed=available.map((o,index)=>({...o,index})).filter(o=>o.state==='pass');
  function settings(list) {
    return <ul className="adjustment-settings">{list.map(o=><li key={o.index}><button type="button" className="bench-text-btn"
      aria-pressed={chose===o.index} onClick={()=>onSelect(o.index)}>{coordinates(fields,o.control)}</button></li>)}</ul>;
  }
  return <div className="accepted-controls" aria-label={ui('达标调节设定','Passing adjustment settings')}>
    <p>{adaptive?ui('覆盖此工况的调节设定','Settings for this condition'):ui('覆盖全部工况的调节设定','Settings for all conditions')} · {ui(`${passed.length} / ${available.length} 组达标`,`${passed.length} of ${available.length} pass`)}</p>
    {settings(passed.slice(0,3))}
    {passed.length>3 && <details><summary>{ui(`其余 ${passed.length-3} 组达标设定`,`${passed.length-3} more passing settings`)}</summary>{settings(passed.slice(3))}</details>}
  </div>;
}

function CellEvidence({cell,report,limits,onOpen,selection}) {
  const ui=useUiText(), errorText=useErrorText();
  return <div className="adjustment-evidence"><p><Status state={cell.state}/> · {errorText(cell.reason)}</p>
    {cell.rows.map((r,i)=>{
      const row=Number.isInteger(r.row_index) ? report.rows[r.row_index] : null;
      return <div key={i} className="adjustment-record">
        {Number.isInteger(r.row_index) && <small>{ui(`原比较第 ${r.row_index+1} 行`,`Original comparison row ${r.row_index+1}`)} · {stateText(r.state,ui)}</small>}
        {r.reason && r.reason!==cell.reason && <small>{errorText(r.reason)}</small>}
        {r.run_id && r.solver_identity==='unavailable' && <small>{ui('原计算未留可核对的方法指纹。','The source calculation has no verifiable method fingerprint.')}</small>}
        {row && <small>{r.state==='unknown' && !r.issues.length?ui('原比较保存的读数，当前依据不足以核验。','Saved reading from the original comparison. Available evidence is insufficient for verification.'):ui('原比较保存的读数','Reading saved in the original comparison')}</small>}
        {row && limits.map(m=>{
          const issue=r.issues?.find(v=>v.output===m.output);
          const inherited=row?.root_measurements?.includes(m.output) && (row.measurement_source_search_id ?? report.root_search_id);
          const v=row?.values?.[m.output];
          return <div key={m.output}><span>{studySpecText(ui,m.label)} · {Number.isFinite(v)?[v,m.unit].filter(x=>x!=null && x!=='').join(' '):ui('缺少读数','Reading missing')}</span>
            {issue?.message && <small>{errorText(issue.message)}</small>}
            {inherited && <small>{ui('读数沿用首轮比较 #','Reading inherited from first comparison #')}{inherited}</small>}</div>;
        })}
        {r.run_id && <button type="button" className="bench-text-btn" onClick={()=>onOpen(r.run_id,selection)}>{ui('查看计算 #','View calculation #')}{r.run_id}</button>}
      </div>;
    })}
  </div>;
}

function WeightedSetting({strategy,fields,selected,onSelect}) {
  const ui=useUiText();
  const low=strategy.lower_option_indices,high=strategy.upper_option_indices;
  const tied=JSON.stringify(low)===JSON.stringify(high);
  const indices=tied ? [[ui('达标占比上下界均最优','Highest lower and upper bounds for the pass fraction'),low]] : [[ui('达标占比下界最高','Highest lower bound for the pass fraction'),low],[ui('达标占比上界最高','Highest upper bound for the pass fraction'),high]];
  return <div className="weighted-settings">{indices.map(([label,choices])=>
    <div key={label}><span>{label}</span>{choices.map(i=><button key={i} type="button" className="bench-text-btn"
      aria-pressed={selected===i} onClick={()=>onSelect(i)}>{coordinates(fields,strategy.options[i].control)}</button>)}</div>)}</div>;
}

function distributionReference(data,report) {
  if (!data.distribution) return '';
  const dist=requestDistribution(data.distribution);
  const files=(dist.originals || []).map(f=>'#'+f.attachment_id+' SHA-256 '+f.sha256).join('、');
  const source='工况权重为'+basisLabels[dist.basis]+'，依据为「'+dist.source+'」。'+(files?'核对的原件为 '+files+'。':'');
  if (report.adjustment_evaluation===data) return source+'使用比较 #'+report.id+' 保存的完整联合分布。';
  const full=JSON.stringify(dist.scenarios);
  if (full.length<12000) return source+'按原参数列顺序给出各联合工况与权重 '+full+'。';
  const refs=dist.scenarios.map((s,i)=>[data.cells.findIndex(c=>c.scenario_index===i),s.weight]);
  return source+'以该策略核对结果的 cells（从0计）标识各工况的一个代表单元。以下每对数字依次为单元索引、联合权重 '+JSON.stringify(refs)+'。';
}

function PolicyResult({data,report,groups,roles,view,setView,onOpen,onAsk,formView,openFiles}) {
  const ui=useUiText();
  const fieldsFor=role=>groups.flatMap((g,i)=>roles[i]===role?g:[]);
  const designFields=fieldsFor('design'),observedFields=fieldsFor('observed'),controlFields=fieldsFor('control');
  const allFields=groups.flat();
  const designIndex=selectedDesignIndex(data,view);
  const design=data.designs[designIndex];
  const canAdapt=observedFields.length>0 && controlFields.length>0;
  const retuningRequired=data.designs.filter(d=>d.fixed.state==='outside' && d.adaptive.state==='pass').length;
  const fixedUnresolved=data.designs.filter(d=>d.fixed.state==='unknown' && d.adaptive.state==='pass').length;
  const policy=canAdapt && view.policy==='adaptive' ? 'adaptive':'fixed';
  const adaptive=policy==='adaptive';
  const groupIndex=design.adaptive.groups[view.groupIndex]?view.groupIndex:design.adaptive.groups.findIndex(g=>g.state===design.adaptive.state);
  const group=design.adaptive.groups[groupIndex];
  const available=adaptive?group.options:design.fixed.options;
  const optionIndex=available[view.optionIndex]?view.optionIndex:available.findIndex(o=>o.state===(adaptive?group:design.fixed).state);
  const option=available[optionIndex];
  const cellIndex=option.cell_indices.includes(view.cellIndex)?view.cellIndex:option.cell_indices.find(index=>data.cells[index].state===option.state);
  const cell=data.cells[cellIndex];
  const selection={mode:'adjustment',roles,designIndex,...(designFields.length>0 && {focus_design:design.design}),
    policy,groupIndex,optionIndex,cellIndex,...formView};
  const switchDesign=id=>setView({designIndex:id,policy});
  const switchSetting=id=>setView({designIndex,policy,groupIndex,optionIndex:id});
  function ask() {
    const assignments=groups.map((g,i)=>g.map(f=>f.label).join(' ＋ ')+' → '+roleLabels[roles[i]]);
    const context='比较 #'+report.id+'，装调假设中的参数组依序为 '+assignments.join('、')+'。角色 '+JSON.stringify(roles)+'。';
    const hypothesis=canAdapt?'按工况调节以调节前能区分工况、实物能达到设定为前提。':'';
    const subject=designFields.length?'当前方案 '+coordinates(designFields,design.design)+'（按方案参数原序排列为 '+JSON.stringify(design.design)+'）':'当前方案';
    const findings=subject+'的采样结果为固定设定'+states[design.fixed.state]+(canAdapt?'、按可辨别工况调节'+states[design.adaptive.state]:'')+'。';
    onAsk(context+'\n'+findings+hypothesis+distributionReference(data,report)+'当前查看'+policyLabels[policy]+'，证据取值为 '+coordinates(allFields,cell.coordinates)+'（'+states[cell.state]+'）。\n',
      {artifact_ids:[report.id],...(data.distribution?.originals?.length && {attachment_ids:data.distribution.originals.map(f=>f.attachment_id)})});
  }
  return <section className="tolerance-result adjustment-result" aria-label={ui('调节策略比较结果','Adjustment strategy results')}>
    {!!data.scope_warnings?.length && <details className="study-note">
      <summary>{ui('含未标定工况，达标占比仅供试算','Unverified conditions · estimated pass fraction')}</summary>
      {data.scope_warnings.map(note=><p key={note}>{note}</p>)}
    </details>}
    <Limits limits={data.limits}/>
    {data.distribution && <section aria-label={ui('所选方案的加权达标占比','Weighted pass fraction for the selected design')} className="weighted-result">
      <h5>{designFields.length?coordinates(designFields,design.design)+' · ':''}{ui('达标占比','Pass fraction')}</h5>
      <dl>{(canAdapt?['fixed','adaptive']:['fixed']).map(key=><div key={key}>
        <dt>{policyText(key,ui)}</dt><dd><ShareRange mass={design[key].mass}/>
          <small className="coverage-status">{coverageText(design[key].state,ui)}</small></dd>
      </div>)}</dl>
      <p className="scenario-basis"><strong>{scenarioBasisText(data.distribution.basis,ui)}</strong> · {data.distribution.source}</p>
      <small>{ui('达标判定来自已存的模型结果。下界只计已有达标证据的权重，上界也计入待核对工况。两端可能由不同调节设定达到。','Acceptance comes from saved model results. Lower bounds count only verified passing weight. Upper bounds also include unverified conditions. Different settings may achieve the two bounds.')}</small>
    </section>}
    {data.distribution?.originals?.length>0 && <details className="scenario-originals"><summary>{ui('本次权重引用的原件','Original files cited for these weights')}</summary>
      <small>{ui('文件指纹用于核对引用的原件，工况权重由填写者提供。','File fingerprints verify the cited source files. The author supplied the condition weights.')}</small>
      {data.distribution.originals.map(f=><div key={f.attachment_id}>
        {openFiles?<button type="button" className="bench-text-btn" onClick={()=>openFiles(f.attachment_id)}>{f.relative_path || ui('原件','Source file')} · #{f.attachment_id}</button>
          :<span>{f.relative_path || ui('原件','Source file')} · #{f.attachment_id}</span>}<small>SHA-256 · {f.sha256}</small></div>)}</details>}
    {designFields.length>0 && <DesignTable designs={data.designs} fields={designFields} adaptive={canAdapt} selected={designIndex}
      page={view.page ?? Math.floor(designIndex/designsPerPage)} onPage={page=>setView({...view,page})} onSelect={switchDesign}/>}
    {canAdapt && data.designs.length>1 && retuningRequired>0 && <p>{ui(`有 ${retuningRequired} 个方案的固定设定均曾超限，按工况选择设定后可覆盖全部采样工况。`,`${retuningRequired} designs exceed limits under fixed settings and cover all sampled conditions when adjusted by condition.`)}</p>}
    {canAdapt && data.designs.length>1 && fixedUnresolved>0 && <p>{ui(`有 ${fixedUnresolved} 个方案已找到按工况调节的达标设定，固定设定的依据仍不完整。`,`${fixedUnresolved} designs pass with condition-dependent adjustments. Fixed settings are still unverified.`)}</p>}
    <small>{ui('固定设定要求同一组调节值覆盖全部采样工况。','Fixed settings use the same values for all sampled conditions.')}{canAdapt && ui('按工况调节假设能在调节前辨别所选工况，每种可辨别工况可以采用不同设定。',' Condition-dependent adjustment assumes operating conditions can be distinguished before choosing a setting.')}
      {roles.includes('hidden') && ui(' 无法辨别的变化须由同一设定覆盖。',' A single setting must cover unobservable variation.')}
      {data.distribution && ui(' 全部工况的判定也涵盖零权重采样点。',' Overall acceptance also includes zero-weight samples.')}
      {controlFields.length>0 && ui(' 采用某个设定还需确认实物可调到对应取值。',' Verify that the actual hardware can reach a chosen setting.')}{ui(' 采样点之间的表现仍待验证。',' Performance between sample points still needs verification.')}</small>
    <div className="grid-fields tolerance-selectors">
      {designFields.length>0 && <Picker label={ui('查看方案','Select a design')} value={designIndex} choices={data.designs.map((d,id)=>({id,
        text:coordinates(designFields,d.design)+ui(' · 固定',' · Fixed ')+stateText(d.fixed.state,ui)+(canAdapt?ui(' / 按工况',' / By condition ')+stateText(d.adaptive.state,ui):'')}))}
        onChange={switchDesign}/>}
      {canAdapt && <label>{ui('查看策略','Select a strategy')}<select aria-label={ui('查看策略','Select a strategy')} value={policy} onChange={e=>setView({designIndex,policy:e.target.value})}>
        {Object.keys(policyLabels).map(k=><option key={k} value={k}>{policyText(k,ui)}</option>)}</select></label>}
    </div>
    {!data.distribution && <p>{designFields.length?coordinates(designFields,design.design):ui('本次比较的方案','Designs in this comparison')} · {ui('固定设定','Fixed settings')} <Status state={design.fixed.state}/>
      {canAdapt && <> · {ui('按工况调节','Condition-dependent settings')} <Status state={design.adaptive.state}/></>}</p>}
    <div className="grid-fields tolerance-selectors">
      {adaptive && <Picker label={ui('可辨别工况','Observable operating condition')} value={groupIndex} choices={design.adaptive.groups.map((g,id)=>({id,
        text:coordinates(observedFields,g.observed)+' · '+stateText(g.state,ui)}))}
        onChange={id=>setView({designIndex,policy,groupIndex:id})}/>}
      {controlFields.length>0 && <Picker label={ui('调节设定','Adjustment setting')} value={optionIndex} choices={available.map((o,id)=>({id,
        text:coordinates(controlFields,o.control)+' · '+stateText(o.state,ui)}))}
        onChange={switchSetting}/>}
    </div>
    {adaptive && <small>{ui('此工况','This condition')} · {coordinates(observedFields,group.observed)}</small>}
    {adaptive && group.mass && <p>{ui('所选可辨别工况占全部权重的 ','Selected condition’s share of total weight: ')}<Share mass={group} field="fraction"/>{ui('，可贡献的达标占比为 ','. Contribution to the passing fraction: ')}<ShareRange mass={group.mass}/>{ui('。','.')}</p>}
    {option.mass && controlFields.length>0 && <WeightedSetting strategy={adaptive?group:design.fixed}
      fields={controlFields} selected={optionIndex} onSelect={switchSetting}/>}
    {controlFields.length>0 && <AcceptedControls {...{available,adaptive}} fields={controlFields} chose={optionIndex} onSelect={switchSetting}/>}
    <p>{controlFields.length?coordinates(controlFields,option.control):ui('当前方案','Current design')} · {ui('在该设定对应的采样组合中，','Sampled combinations under this setting: ')}{countsText(option.counts,ui)}.</p>
    {option.mass && <p>{ui('按全部工况的总权重计，此设定已达标 ','Share of total condition weight: pass ')}<Share mass={option.mass} field="pass"/>{ui('，已超限 ',' · outside limits ')}<Share mass={option.mass} field="outside"/>{ui('，待核对 ',' · needs review ')}<Share mass={option.mass} field="unknown"/>{ui('。','.')}</p>}
    <Picker label={ui('采样证据','Sample evidence')} value={cellIndex} choices={option.cell_indices.map(i=>({id:i,
      text:stateText(data.cells[i].state,ui)+' · '+coordinates(allFields,data.cells[i].coordinates)}))}
      onChange={id=>setView({...selection,cellIndex:id})}/>
    <p className="adjustment-coordinates">{coordinates(allFields,cell.coordinates)}</p>
    {data.distribution && <p>{ui('这组证据对应的联合工况占全部权重的 ','This joint operating condition’s share of total weight: ')}<Share mass={data.distribution.scenarios[cell.scenario_index]} field="fraction"/>{ui('。','.')}</p>}
    <CellEvidence {...{cell,report,onOpen,selection}} limits={data.limits}/>
    {onAsk && <button type="button" className="bench-text-btn" onClick={ask}>{ui(`引用调节策略问 ${assistantName}`,`Ask ${assistantName} about this adjustment strategy`)}</button>}
  </section>;
}

export default function StudyAdjustment({caseId,report,options,onOpen,onAsk,initial,hasLimits,onSetLimits,onSavePolicy,files=[],openFiles}) {
  const ui=useUiText(), errorText=useErrorText();
  const archived=report.adjustment_evaluation;
  const [open,setOpen]=useState(Boolean(initial));
  const [roles,setRoles]=useState(()=>initial?.roles || archived?.roles || report.recipe.axes.map(()=>''));
  const [view,setView]=useState(initial || {});
  const [distribution,setDistribution]=useState(()=>requestDistribution(initial?initial.distribution:archived?.distribution));
  const [draft,setDraft]=useState(()=>initial?.weightDraft || distributionDraft(distribution));
  const [editorOpen,setEditorOpen]=useState(Boolean(initial?.weightEditorOpen));
  const [saveError,setSaveError]=useState(''),[saving,setSaving]=useState(false);
  const previousConditions=useRef(new Map());
  const [reply,setReply]=useState(null),[attempt,retry]=useState(0);
  const header=useRef(null);
  const fieldId=useId();
  const complete=roles.length===report.recipe.axes.length && roles.every(r=>Object.hasOwn(roleLabels,r));
  const showArchive=archived && JSON.stringify(roles)===JSON.stringify(archived.roles) && sameDistribution(distribution,archived.distribution);
  useEffect(()=>{if(initial)header.current?.focus();},[initial]);
  useEffect(()=>{
    if(!open || !complete || !hasLimits || showArchive)return;
    const controller=new AbortController();
    const request={search_id:report.id,roles,...(distribution && {distribution})};
    workbenchApi.adjustmentPolicy(caseId,request,controller.signal)
      .then(data=>{if(!controller.signal.aborted)setReply({roles,distribution,attempt,data});})
      .catch(error=>{if(!controller.signal.aborted)setReply(old=>({roles,distribution,attempt,data:old?.data,error}));});
    return ()=>controller.abort();
  },[open,complete,roles,distribution,attempt,caseId,report.id,hasLimits,showArchive]);
  const current=showArchive?{data:archived}:reply?.roles===roles && reply.distribution===distribution && reply.attempt===attempt ? reply : null;
  const groups=open && hasLimits?report.recipe.axes.map(a=>a.paths.map(p=>axisField(p,options))):[];
  const conditionFields=groups.flatMap((g,i)=>['observed','hidden'].includes(roles[i])?g:[]);
  const points=scenarioCoordinates(reply?.data?.cells || archived?.cells || report.rows,groups,roles);
  let dirty=Boolean(draft.basis || draft.source || draft.originals?.length || Object.keys(draft.weights).length);
  if (distribution) {
    try {dirty=!sameDistribution(readDistribution(draft,points),distribution);}
    catch {dirty=true;}
  }
  function changeRole(index,value) {
    const next=roles.map((r,i)=>i===index?value:r);
    const dimensions=values=>values.map(r=>['observed','hidden'].includes(r)?1:0).join('');
    if (dimensions(roles)!==dimensions(next)) {
      previousConditions.current.set(dimensions(roles),{draft,distribution});
      const previous=previousConditions.current.get(dimensions(next));
      setDistribution(previous?.distribution || null);
      setDraft(previous?.draft || distributionDraft(null));
    }
    setRoles(next);setView({});setSaveError('');
  }
  async function save() {
    setSaving(true);setSaveError('');
    const weights=requestDistribution(current.data.distribution);
    const focus=current.data.designs[selectedDesignIndex(current.data,view)].design;
    try {await onSavePolicy({search_id:report.id,roles,...(focus.length>0 && {focus_design:focus}),
      ...(weights && {distribution:weights})});}
    catch(cause){setSaveError(cause);}
    finally {setSaving(false);}
  }
  return <details className="study-adjustment" open={open} onToggle={e=>{if(e.target===e.currentTarget)setOpen(e.currentTarget.open);}}>
    <summary ref={header}>{ui('比较固定与按工况调节','Compare fixed and condition-dependent adjustment')}</summary>
    {open && !hasLimits && <div><p>{ui('这次比较只指定了优化方向。要判断设定能否达标，请给至少一个评价量设置允许上限或下限，再保存新评价。','This comparison has optimization objectives only. To assess acceptance, set a lower or upper limit for at least one metric and save the new assessment.')}</p>
      <button type="button" className="bench-text-btn" onClick={onSetLimits}>{ui('设置验收限值','Set acceptance limits')}</button></div>}
    {open && hasLimits && <><p>{ui('为参与比较的参数指定角色。同一参数组保留原来的联动取值。','Assign a role to each parameter group. Parameters in a group retain their linked values.')}</p>
      <div className="grid-fields tolerance-selectors">{groups.map((g,i)=><label key={i}><span id={fieldId+'-'+i}>{g.map(f=>f.label).join(' ＋ ')}</span>
        <select aria-label={ui(`参数组 ${i+1} 的角色`,`Role for parameter group ${i+1}`)} aria-describedby={fieldId+'-'+i} disabled={saving} value={roles[i]} onChange={e=>changeRole(i,e.target.value)}>
          <option value="">{ui('选择角色','Select a role')}</option>{Object.keys(roleLabels).map(k=><option key={k} value={k}>{roleText(k,ui)}</option>)}
        </select></label>)}</div>
      {complete && (conditionFields.length>0 || distribution) && <ScenarioWeights fields={conditionFields} points={points} files={files}
        draft={draft} onChange={value=>{setDraft(value);setSaveError('');}} applied={distribution} dirty={dirty}
        open={editorOpen} onToggle={setEditorOpen} onApply={value=>{setDistribution(value);setSaveError('');}}
        onClear={()=>{setDistribution(null);setDraft(distributionDraft(null));setSaveError('');}}/>}
      {complete && !editorOpen && dirty && <small role="status">{ui('工况权重有尚未应用的修改。','The condition weights have unapplied changes.')}</small>}
      {complete && (!current?<p role="status">{ui('正在核对已存采样…','Checking saved samples…')}</p>: current.error?<p role="alert">{errorText(current.error)}
        <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重试','Retry')}</button></p>:<>
        {showArchive && <small>{ui(`正在查看已保存的工况评价 #${report.id}。`,`Showing saved condition assessment #${report.id}.`)}</small>}
        <PolicyResult data={current.data} {...{view,setView,report,groups,roles,onOpen,onAsk,openFiles}}
          formView={{distribution:requestDistribution(current.data.distribution),weightEditorOpen:editorOpen,...(dirty && {weightDraft:draft})}}/>
        {onSavePolicy && !dirty && !showArchive && <button type="button" className="btn btn-secondary"
          disabled={saving} onClick={save}>{saving?ui('正在保存…','Saving…'):ui('保存本次工况评价','Save this condition assessment')}</button>}
        {saveError && <p role="alert">{errorText(saveError)}</p>}</>)}
    </>}
  </details>;
}
