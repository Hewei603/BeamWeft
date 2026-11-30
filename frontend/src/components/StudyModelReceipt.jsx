import PredictionComparison from './PredictionComparison';
import BeamComparison from './BeamComparison';
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {useErrorText,useUiText} from '../LanguageContext';
import { workbenchApi } from '../api/workbench';
import DraftReview from './DraftReview';
import {JsonDetails} from './DeferredDetails';
import { equalValues, planDraftMerge } from './projectDraft';

const label = (model,ui) => model?.kind === 'empty' ? ui('提问时尚未建立光路','No optical path was available when the question was asked') :
  (model?.variant_name || (model?.kind === 'draft' ? ui('试算快照','Trial snapshot') : ui('已存工程','Saved project'))) + ' #' + model.revision_id;

export default function StudyModelReceipt(props) {
  return props.input?.kind==='system_chain'||props.result?.kind==='system_chain'
    ? <SystemModelReceipt {...props}/>
    : <OpticalModelReceipt {...props}/>;
}

function SystemModelReceipt({caseId,input,result}) {
  const ui=useUiText();
  const initial=input.kind==='system_chain';
  const successor=result?.kind==='system_chain'&&result.chain_id!==input.chain_id;
  const systemLabel=ui('整机 #','System #');
  const origin=initial?systemLabel+input.chain_id:
    input.kind==='empty'?ui('空白工程','Empty project'):label(input,ui);
  return <details className="study-model-receipt">
    <summary>{ui('本轮整机','System for this turn')} · {origin}{successor&&' → '+systemLabel+result.chain_id}</summary>
    {initial&&<Link className="btn btn-secondary" to={`/cases/${caseId}?chain=${input.chain_id}`}>{ui('查看输入整机','View input system')} #{input.chain_id}</Link>}
    {!initial&&input.revision_id&&<Link className="btn btn-secondary" to={`/cases/${caseId}?model_revision=${input.revision_id}`}>{ui('查看输入光路','View input layout')} #{input.revision_id}</Link>}
    {successor&&<Link className="btn btn-secondary" to={`/cases/${caseId}?chain=${result.chain_id}`}>{ui('查看更新后的整机','View updated system')} #{result.chain_id}</Link>}
    {result?.chain_run_id&&<p>{ui('整机执行记录','System execution record')} #{result.chain_run_id}</p>}
  </details>;
}

function OpticalModelReceipt({ caseId, input, result, disabled, onAsk, onAdopting, fromCanvas = false }) {
  const ui=useUiText(), errorText=useErrorText();
  const [open, setOpen] = useState(false), [chosen, setChosen] = useState(null);
  const [record, setRecord] = useState(null), [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false), [adoptions, setAdoptions] = useState({}), [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState(null);
  const versions = [input];
  if (result?.revision_id && result.revision_id !== input.revision_id) versions.push(result);
  const version = versions.find(v => v.revision_id === chosen) || versions.at(-1);
  const id = version.revision_id;
  useEffect(() => {
    if (!open || !id) return;
    let active = true;
    workbenchApi.getModelInput(caseId, id).then(data => { if (active) { setRecord(data); setFailure(null); } })
      .catch(e => { if (active) setFailure({id, cause:e}); });
    return () => { active = false; };
  }, [caseId, id, open, attempt]);
  const saved = record?.revision_id === id ? record : null;
  const project = saved?.project;
  const loadReview = async () => {
    const [latest, base] = await Promise.all([
      workbenchApi.getModelInput(caseId),
      version.base_revision_id ? workbenchApi.getModelInput(caseId, version.base_revision_id) : null,
    ]);
    if (!latest.project) throw new Error('未取得正式工程，请重新读取。');
    const plan = base ? planDraftMerge(base.project, project, latest.project) : null;
    setReview({id, latest, plan});
  };
  const adopt = async (merged = null) => {
    const commitFinished = onAdopting();
    setBusy(true); setFailure(null);
    try {
      let notice, revision;
      if (merged && equalValues(merged, review.latest.project)) {
        const current = await workbenchApi.getModelInput(caseId);
        if (current.revision_id !== review.latest.revision_id) { await loadReview(); return; }
        revision = current.revision_id;
        notice = {kind:'kept',revision};
      } else {
        const selection = merged ? {reviewed_against:review.latest.revision_id, reviewed_project:merged} : {};
        const accepted = await workbenchApi.adoptSnapshot(caseId, id, version.base_revision_id, selection);
        revision = accepted.revision_id;
        notice = {kind:merged?'merged':'adopted',revision};
      }
      setAdoptions(all => ({...all, [id]:notice}));
      setReview(null);
      try { await commitFinished(revision); }
      catch (e) { setFailure({id, cause:e, notice, context:'refresh'}); }
    } catch (e) {
      if (e.status === 409) {
        try { await loadReview(); }
        catch (readError) { setFailure({id, cause:readError, context:'review'}); }
      } else setFailure({id, cause:e});
    } finally { setBusy(false); }
  };
  const adoptionText=notice=>{
    const prefix={kept:ui('已核对并保留工程 #','Reviewed and retained project #'),
      merged:ui('核对后保存为工程 #','Saved reviewed model as project #'),
      adopted:ui('已采用为工程 #','Adopted as project #')}[notice.kind];
    return prefix+notice.revision;
  };
  return <details className="study-model-receipt" onToggle={e => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
    <summary>{fromCanvas ? ui('查看与采用方案','View and adopt design') : ui('本轮光路','Optical path for this turn')} · {label(input,ui)}{versions.length === 2 && ' → ' + label(result,ui)}</summary>
    {open && <>
      {versions.length === 2 && <label>{ui('查看光路','View optical path')}<select disabled={busy} value={id ?? ''} onChange={e => {setReview(null); setChosen(e.target.value ? Number(e.target.value) : null);}}>
        {versions.map((v, i) => <option key={i} value={v.revision_id ?? ''}>{i ? ui('修改结果','Edited result') : ui('提问输入','Question input')} · {label(v,ui)}</option>)}</select></label>}
      {!id && <p>{ui('这条消息从案例资料开始，没有附带光路模型。','This message starts from case data and has no attached optical model.')}</p>}
      {id && !project && failure?.id !== id && <p role="status">{ui('读取本轮使用的模型…','Loading the model for this turn…')}</p>}
      {project && <><p><strong>{project.title}</strong> · {project.system.wavelength_nm} nm · {ui(`${project.system.elements.length} 个主光路元素`,`${project.system.elements.length} main-path components`)}</p>
        {version.kind === 'draft' && <p>{version.source_revision_id ? ui('源自版本 #','From revision #') + version.source_revision_id : ui('来源为尚未保存的光路','Source is an unsaved optical path')}{ui('。','. ')}
          {version.base_revision_id ? ui(`从主工程 #${version.base_revision_id} 分出。`,`Branch of main project #${version.base_revision_id}.`) : ui('从空白主工程分出。',' Branch of an empty main project.')}</p>}
        <ol>{project.system.elements.map(el => <li key={el.uid}>{el.name}
          {el.length_mm > 0 ? ' · ' + el.length_mm + ' mm' : el.focal_mm != null ? ' · f = ' + el.focal_mm + ' mm' : ''}</li>)}</ol>
        {!!project.incident_paths?.length && <p >{ui('入射支路','Incident branches')} · {project.incident_paths.map(p => p.name).join(ui('、',', '))}</p>}
        <JsonDetails key={'inputs-'+id} title={ui('查看完整计算输入','View complete calculation input')} value={project}/>
        <PredictionComparison key={'predictions-'+id} caseId={caseId} revision={id} project={project} onAsk={onAsk} disabled={disabled || busy}/>
        <BeamComparison key={caseId+'-'+id} caseId={caseId} revision={id} paths={project.incident_paths} onAsk={onAsk} disabled={disabled || busy} />
        {version.kind === 'draft' && review?.id !== id && <button className="btn btn-secondary" disabled={disabled || busy || !!adoptions[id]} onClick={() => adopt()}>
          {adoptions[id] ? adoptionText(adoptions[id]) : ui('采用此快照为工程新版本','Adopt this snapshot as a new project revision')}</button>}
        {review?.id === id && (review.plan ?
          <DraftReview key={review.latest.revision_id} plan={review.plan} latestId={review.latest.revision_id} disabled={disabled || busy}
            localLabel={ui('试算快照 #','Trial snapshot #') + id} explanation={ui('试算期间，正式工程有过修改。核对双方的改动后，系统会用选定参数重新计算。','The main project changed during the trial. Review both sets of edits to recalculate using the selected parameters.')}
            actionLabel={ui('确认核对结果','Confirm review')} onApply={adopt} /> :
          <section aria-label={ui('比较独立建立的两份光路','Compare independently created optical paths')}><h3>{ui(`试算期间建立了工程 #${review.latest.revision_id}`,`Project #${review.latest.revision_id} was created during the trial`)}</h3>
            <p>{ui('两份光路分别从空工程建立。请对照完整模型，选择要保留的一份。','Both paths started from an empty project. Compare the complete models and select one to retain.')}</p>
            <JsonDetails key={review.latest.revision_id} title={ui('查看工程 #','View project #')+review.latest.revision_id+' · '+review.latest.project.title}
              value={review.latest.project}/>
            <button disabled={busy || disabled} onClick={() => adopt(review.latest.project)}>{ui('保留该工程','Keep this project')}</button>
            <button disabled={busy || disabled} onClick={() => adopt(project)}>{ui('用整份试算模型建立后续版本','Create the next revision using the complete trial model')}</button>
          </section>)}
      </>}
      {failure?.id === id && <p role="alert" className="wb-error">{failure.notice && <>{adoptionText(failure.notice)}. </>}
        {failure.context==='refresh' && ui('刷新工作台失败，可重新载入。','Workspace refresh failed. Reload to see the adopted revision. ')}
        {failure.context==='review' && ui('试算记录已保留。读取待核对版本失败。','The trial record was kept. The revision to review failed to load. ')}{errorText(failure.cause)}
        {!project && <button onClick={() => { setFailure(null); setAttempt(n => n+1); }}>{ui('重试读取','Retry')}</button>}</p>}
    </>}
  </details>;
}
