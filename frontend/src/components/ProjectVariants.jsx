import React, { useEffect, useRef, useState } from 'react';
import { workbenchApi } from '../api/workbench';
import StudyModelReceipt from './StudyModelReceipt';
import ModelInputComparison from './ModelInputComparison';
import BenchToolPanel from './BenchToolPanel';
import {useUiText} from '../LanguageContext';

function versionLabel(row, headId, ui) {
  const label = row.kind === 'optical_snapshot' ? row.variant_name || row.change_note || ui('独立试算','Independent trial')
    : row.id === headId ? ui('当前主工程','Current project') : ui('历史主工程','Past project revision');
  return label + ' · #' + row.id;
}

export default function ProjectVariants({caseId, current, headId, dirty, disabled, forkDisabled, refreshToken, onFork, onOpen, onAsk, onAdopting, draft, readWorkingDraft, pending}) {
  const ui=useUiText();
  const [open, setOpen] = useState(false), [name, setName] = useState(''), [query, setQuery] = useState('');
  const [page, setPage] = useState(null), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [reference,setReference]=useState(null);
  const generation = useRef(0);
  const currentId = current?.revision_id;
  useEffect(() => {
    const ticket = ++generation.current;
    if (!open) return;
    const timer = setTimeout(() => {
      setPage(null); setLoading(true); setError('');
      workbenchApi.modelVersions(caseId, undefined, query.trim()).then(result => {
        if (generation.current === ticket) setPage({...result, query:query.trim()});
      }).catch(e => { if (generation.current === ticket) setError(e.message); })
        .finally(() => { if (generation.current === ticket) setLoading(false); });
    }, query ? 160 : 0);
    return () => { clearTimeout(timer); generation.current++; };
  }, [open, caseId, query, currentId, headId, refreshToken, attempt]);
  const more = async () => {
    const ticket = generation.current;
    setLoading(true); setError('');
    try {
      const next = await workbenchApi.modelVersions(caseId, page.next_before_id, query.trim());
      if (generation.current === ticket) setPage({...next, query:page.query, items:[...page.items, ...next.items]});
    } catch (e) { if (generation.current === ticket) setError(e.message); }
    finally { if (generation.current === ticket) setLoading(false); }
  };
  const trial = current?.model_kind === 'draft';
  const alternatives = (page?.query===query.trim()?page.items:[]).filter(row=>readWorkingDraft || row.id!==currentId);
  const preferred=reference ?? (readWorkingDraft?currentId:current?.source_revision_id || current?.parent_revision_id);
  const referenceId=alternatives.find(row=>row.id===preferred)?.id ?? alternatives[0]?.id;
  return <BenchToolPanel title={ui('方案与版本','Variants and revisions')} className="op-variants" caseId={caseId} open={open} onOpenChange={setOpen}>
    {open && <section aria-label={ui('方案与版本','Variants and revisions')}>
      <form onSubmit={async e => { e.preventDefault(); if (await onFork(name.trim())) setName(''); }}>
        <label>{ui('新方案名称','New variant name')}<input maxLength={160} value={name} onChange={e => setName(e.target.value)} placeholder={ui('可选','Optional')}/></label>
        <button className="btn btn-secondary" disabled={forkDisabled}>{ui('从当前光路另存方案','Save current path as a variant')}</button>
      </form>
      <label>{ui('按方案名查找','Search variants')}<input type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={160}/></label>
      <label>{ui('打开光路版本','Open optical revision')}<select value="" disabled={!page?.items.length || page.query !== query.trim() || disabled || dirty}
        onChange={e => onOpen(Number(e.target.value))}>
        <option value="" disabled>{ui('选择要打开的版本','Choose a revision')}</option>
        {page?.items.map(row => <option key={row.id} value={row.id}>{versionLabel(row,headId,ui)}</option>)}
      </select></label>
      {dirty && <small>{ui('先保存当前改动，即可切换版本。','Save your edits to switch revisions.')}</small>}
      {loading && <small role="status">{ui('读取版本…','Loading revisions…')}</small>}
      {page && !loading && !page.items.length && <small>{query ? ui('没有匹配这个名称的方案。','No variants match that name.') : ui('还没有已存版本。','No saved revisions yet.')}</small>}
      {error && <small role="alert">{error} <button onClick={() => setAttempt(n => n + 1)}>{ui('重新读取','Retry')}</button></small>}
      {page?.next_before_id && <button disabled={loading} onClick={more}>{ui('更早版本','Older revisions')}</button>}
      {!!alternatives.length && (currentId || readWorkingDraft) && <ModelInputComparison key={caseId+'/'+currentId}
        caseId={caseId} revision={currentId} referenceId={referenceId} draft={draft} readWorkingDraft={readWorkingDraft} pending={pending} onAsk={onAsk}>
        <label>{ui('基准版本','Baseline revision')}<select value={referenceId} onChange={e=>setReference(Number(e.target.value))}>
          {alternatives.map(row=><option key={row.id} value={row.id}>{versionLabel(row,headId,ui)}</option>)}</select></label>
      </ModelInputComparison>}
      {currentId && currentId !== headId && <button className="btn btn-secondary" disabled={disabled || dirty}
        onClick={() => onOpen(headId)}>{headId ? ui('返回当前主工程 #','Return to current project #')+headId : ui('返回空白主工程','Return to empty project')}</button>}
      {trial && <StudyModelReceipt key={currentId} fromCanvas caseId={caseId} input={{kind:'draft', ...current}}
        disabled={disabled || dirty} onAsk={onAsk} onAdopting={onAdopting}/>}
    </section>}
  </BenchToolPanel>;
}
