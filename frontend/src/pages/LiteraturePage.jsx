import React, { useState } from 'react';
import {Link} from 'react-router-dom';
import { literatureApi } from '../api/literature';
import { LiteratureSearchResult } from '../components/ModuleResults';
import { useLanguage, useUiText } from '../LanguageContext';
import { CaseSelect } from '../components/CaseBrowser';

// Standalone literature search: look something up without creating a case
// first. Archive the server's frozen search receipt, never the edited form.
function LiteraturePage() {
  const { t } = useLanguage();
  const q=useUiText();
  const [form, setForm] = useState({ query: '', yearFrom: '', maxResults: '20', sort: 'relevance' });
  const [result, setResult] = useState(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(null);
  const [saveCaseId, setSaveCaseId] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNote, setSavedNote] = useState(null);
  const [selected,setSelected]=useState([]);


  const handleSearch = async (event) => {
    event.preventDefault();
    if (searching || saving) return;
    if (!form.query.trim()) {
      setError(t('literaturePage.needQuery'));
      return;
    }
    setSearching(true);
    setError(null);
    setSavedNote(null);
    try {
      const response=await literatureApi.search({
        query: form.query.trim(),
        yearFrom: form.yearFrom.trim() || undefined,
        maxResults: form.maxResults.trim() || undefined,
        sort: form.sort,
      });
      setResult(response);setSelected((response.papers || []).map((_,index)=>index));
    } catch (err) {
      setError(t('literaturePage.searchFailed') + err.message);
      setResult(null);
    } finally {
      setSearching(false);
    }
  };

  const handleSaveToCase = async (indices = null) => {
    if (!saveCaseId || searching || saving || !result?.snapshot_id) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await literatureApi.archive(Number(saveCaseId), result.snapshot_id, indices);
      setSavedNote({count:saved.result_json.papers.length,query:result.query,caseId:saved.case_id,moduleId:saved.id});
    } catch (err) {
      setError(t('literaturePage.saveFailed') + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="detail-header">
        <div>
          <h1>{t('literaturePage.title')}</h1>
          <p className="muted">{t('literaturePage.subtitle')}</p>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      <form className="card" onSubmit={handleSearch}>
        <div className="input-row" style={{ flexWrap: 'wrap' }}>
          <label style={{ flexGrow: 1 }}>
            {t('literaturePage.query')}
            <input value={form.query} onChange={(e) => setForm({ ...form, query: e.target.value })}
              placeholder="Nd:YAG passive Q-switching" />
          </label>
          <label>
            {t('literaturePage.yearFrom')}
            <input value={form.yearFrom} onChange={(e) => setForm({ ...form, yearFrom: e.target.value })}
              placeholder="2015" />
          </label>
          <label>
            {t('literaturePage.maxResults')}
            <input value={form.maxResults} onChange={(e) => setForm({ ...form, maxResults: e.target.value })} />
          </label>
          <label>
            {t('literaturePage.sort')}
            <select value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value })}>
              <option value="relevance">{t('literaturePage.sortRelevance')}</option>
              <option value="citations">{t('literaturePage.sortCitations')}</option>
              <option value="year">{t('literaturePage.sortYear')}</option>
            </select>
          </label>
          <button className="btn btn-primary" type="submit" disabled={searching || saving}>
            {searching ? t('literaturePage.searching') : t('literaturePage.searchBtn')}
          </button>
        </div>
        <p className="muted">{t('literaturePage.sourcesHint')}</p>
      </form>

      {result && (
        <div className="card">
          {result.status !== 'completed' && result.message && (
            <div className={result.status === 'failed' ? 'error' : 'disclaimer'}>{result.message}</div>
          )}
          {result.status === 'completed' && (
            <>
                <p className="muted">{q('当前结果：','Current results: ')}{result.query} · {result.searched_at && new Date(result.searched_at).toLocaleString()}.
                  {q('存入案例会保留这次已显示的结果和检索条件，不重新检索。','Saving preserves the displayed results and their search settings without searching again.')}</p>
                <div className="action-row no-print">
                  <CaseSelect value={saveCaseId} onChange={setSaveCaseId} disabled={saving}
                    label={t('literaturePage.saveToCase')} emptyLabel={t('literaturePage.pickCase')}/>
                  <button className="btn btn-secondary" type="button"
                    disabled={!saveCaseId || saving || searching || !result.snapshot_id} onClick={()=>handleSaveToCase()}>
                    {saving ? t('literaturePage.saving') : q('整组结果存入案例','Save all results to project')}
                  </button>
                  <button className="btn btn-secondary" type="button" disabled={!saveCaseId || saving || searching || !selected.length}
                    onClick={()=>handleSaveToCase(selected)}>{q(`收藏所选 ${selected.length} 篇`,`Save ${selected.length} selected papers`)}</button>
                </div>
                {savedNote && <div className="no-print"><p role="status">{q(`已收藏 ${savedNote.count} 篇 · 工程 #${savedNote.caseId} · 检索「${savedNote.query}」`,`Saved ${savedNote.count} papers · Project #${savedNote.caseId} · Search “${savedNote.query}”`)}</p>
                  <div className="action-row"><Link className="btn btn-secondary" to={`/cases/${savedNote.caseId}?module=${savedNote.moduleId}`}>{q('查看工程内的文献记录 →','Open saved papers in project →')}</Link></div></div>}
              <p className="muted">{q('收藏的是题录和摘要。打开 DOI／PDF 是查看原文，不会把文献标记成已读；阅读后的笔记或原件可放入工程实验资料.','Saving keeps citation details and abstracts. Opening a DOI or PDF does not mark it as read. Add reading notes or originals to project files.')}</p>
              <LiteratureSearchResult result={result} renderPaperActions={(paper,index)=><div className="action-row">
                <label className="checkbox-row"><input type="checkbox" aria-label={q('选择文献 ','Select paper ')+paper.title} checked={selected.includes(index)} disabled={saving || searching}
                  onChange={event=>setSelected(current=>event.target.checked?[...current,index]:current.filter(value=>value!==index))}/>{q('选入收藏','Select to save')}</label>
                <button type="button" className="btn btn-secondary" disabled={!saveCaseId || saving || searching} onClick={()=>handleSaveToCase([index])}>{q('只收藏这篇','Save only this paper')}</button></div>}/>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default LiteraturePage;
