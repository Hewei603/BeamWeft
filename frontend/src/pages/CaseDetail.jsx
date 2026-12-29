import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { agentApi } from '../api/agent';
import { API_BASE_URL, nativeFileId, nativeFileSource, openedCase } from '../api/client';
import { casesApi } from '../api/cases';
import { knowledgeApi } from '../api/knowledge';
import { workbenchApi } from '../api/workbench';
import { deferredPanel } from '../components/deferredPanel';
import ModuleConfigForm, { buildModuleConfig, configToFormValues, OWNED_KEYS } from '../components/ModuleConfigForm';
import { useErrorText, useLanguage, useUiText } from '../LanguageContext';
import { ModuleFile } from '../components/ModuleFile';
import { legacyDiagnostic, legacyModuleTitle, legacyReadMode, legacyState } from '../components/legacyLabels';
import ExperimentWorkbench from '../components/ExperimentWorkbench';
import { ArchiveList, FilePreview, FileUpload } from '../components/CaseFiles';
import ResearchWorkspace from '../components/ResearchWorkspace';
import BeamStudy from '../components/BeamStudy';
import StudyUsage from '../components/StudyUsage';
import { useCaseRead } from './useCaseRead';
import { commitCaseTitleRename, createInlineTitleGuard } from './inlineTitleCommit';
import { ProjectFileActions } from '../components/ProjectFile';
import { transfersFor } from '../components/archiveTransfers';
import './CaseDetail.css';

const readLatest = (caseId, type) => casesApi.getGeneratedContents(caseId, type, 1);
const loadModuleResults = () => import('../components/ModuleResults');
const ModuleResult = deferredPanel(loadModuleResults, ['模块计算结果','module calculation results'], 'ModuleResult');
const PhysicsFactsBlock = deferredPanel(loadModuleResults, ['物理计算依据','calculation basis'], 'PhysicsFactsBlock');

function ReadStatus({ record, label }) {
  const q = useUiText();
  const errorText = useErrorText();
  if (record.error) return <div className="error" role="alert">
    <p>{q(`${label}读取失败。`,`Could not load ${label}. `)}{errorText(record.error)}</p>
    {record.data != null && <p>{q('当前显示上次成功读取的记录。','Showing the last successfully loaded records.')}</p>}
    <button className="btn btn-secondary" onClick={record.refresh}>{q(`重新读取${label}`,`Reload ${label}`)}</button>
  </div>;
  if (record.pending && record.data == null) return <p className="muted" role="status">{q(`正在读取${label}…`,`Loading ${label}…`)}</p>;
  return null;
}

function RemoveOriginal({file, onDeleted}) {
  const { t } = useLanguage();
  const errorText = useErrorText();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    if (!window.confirm(t('caseDetail.attachmentsTab.deleteConfirm') + '\n\n' +
      (file.relative_path || file.filename) + ' · #' + file.id)) return;
    setPending(true);
    setError('');
    try {
      await casesApi.deleteAttachment(file.id);
      onDeleted(file.id);
    } catch (cause) {
      setError(cause);
    } finally {
      setPending(false);
    }
  };
  return <>
    <button type="button" className="btn btn-danger" disabled={pending} onClick={remove}>{t('common.delete')}</button>
    {error && <div className="error archive-delete-error" role="alert">{errorText(error)}</div>}
  </>;
}

function CaseDetail() {
  const { id } = useParams();
  const [search,setSearch] = useSearchParams();
  const navigate = useNavigate();
  const { t, te, lang } = useLanguage();
  const q = useUiText();
  const errorText = useErrorText();

  const tabs = [
    ['plan', t('caseDetail.workbenchView')],
    ['overview', t('caseDetail.tabs.overview')],
    ['attachments', t('caseDetail.filesView')],
  ];
  const caseId = Number(id);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [localTitle, setLocalTitle] = useState(null);
  const titleCommittingRef = useRef(createInlineTitleGuard());
  const caseRecord = useCaseRead(caseId, casesApi.get);
  const caseData = caseRecord.data;
  const displayTitle = (localTitle && caseData?.title === localTitle.serverAtCommit
    ? localTitle.nextTitle
    : caseData?.title) ?? '';
  async function commitInlineTitle() {
    await commitCaseTitleRename({
      guard: titleCommittingRef.current,
      draft: titleDraft,
      currentTitle: caseData ? displayTitle : null,
      caseId: id,
      updateDetails: casesApi.updateDetails,
      onCloseEdit: () => setEditingTitle(false),
      onOptimistic: nextTitle => {
        setLocalTitle({ serverAtCommit: caseData?.title, nextTitle });
        setActionError(null);
      },
      onRefresh: () => caseRecord.refresh(),
      onRevert: () => setLocalTitle(null),
      onError: err => setActionError({ key: 'caseDetail.actionFailed', cause: err }),
    });
  }
  const projectTitle = useRef(null);
  const readyId = caseData?.id;
  useEffect(() => {
    if (readyId === caseId && document.activeElement === document.body) {
      projectTitle.current?.focus({preventScroll:true});
    }
  }, [readyId, caseId]);
  const [attachments, setAttachments] = useState([]);
  const [selectedFileIds, setSelectedFileIds] = useState([]);
  const localReceipts = useRef(new Map());
  const [previewId, setPreviewId] = useState(null);
  const [viewSlot, setViewSlot] = useState(null);
  const [archiveVisit,setArchiveVisit] = useState({key:0, fileId:null});
  const [previewRequest,setPreviewRequest] = useState(0);
  const [fileSelections] = useState(()=>new Map());
  const composerActions = useRef(null);
  const [documentState, setDocumentState] = useState(null);
  const transfers = transfersFor(API_BASE_URL,caseId,caseData?.draft_scope);
  const [localActiveTab,setLocalActiveTab] = useState('plan');
  const moduleLink=search.get('module');
  const requestedModule=/^[1-9]\d*$/.test(moduleLink || '') && Number.isSafeInteger(Number(moduleLink))?Number(moduleLink):null;
  const activeTab=search.has('study') || search.has('chain')?'plan':moduleLink!==null?'modules':localActiveTab;
  const setActiveTab=useCallback(next=>{
    if(search.has('study') || search.has('chain') || search.has('module')){const query=new URLSearchParams(search);query.delete('study');query.delete('chain');query.delete('module');setSearch(query,{replace:true});}
    setLocalActiveTab(next);
  },[search,setSearch]);
  const [artifactVersion, setArtifactVersion] = useState(0);
  const ready = caseData != null;
  const type = ['report', 'troubleshooting'].includes(activeTab) ? activeTab : null;
  const projectRecord = useCaseRead(caseId, workbenchApi.getModelInput, ready && activeTab === 'overview');
  const projectInfo = projectRecord.data;
  const contentRecord = useCaseRead(caseId, readLatest, ready && !!type, type);
  const generationRecord=useCaseRead(caseId, casesApi.generationBasis, ready && !!type);
  const readFiles = useCallback(async id => {
    const confirmedBeforeRequest = [...localReceipts.current.keys()];
    return {items:await casesApi.listAttachments(id), confirmedBeforeRequest};
  }, []);
  const filesRecord = useCaseRead(caseId, readFiles, ready);
  const sourceRecord = useCaseRead(caseId, knowledgeApi.listSources, ready && activeTab === 'knowledge');
  const taskRecord = useCaseRead(caseId, agentApi.listTasks, ready && activeTab === 'agent');
  const moduleRecord = useCaseRead(caseId, casesApi.listModules, ready && activeTab === 'modules');
  const partsRecord = useCaseRead(caseId, casesApi.listComponents, ready && activeTab === 'modules');
  const modules = moduleRecord.data || [];
  useEffect(()=>{
    if(!requestedModule || !moduleRecord.data || activeTab!=='modules')return;
    const target=document.getElementById('case-module-'+requestedModule);
    target?.focus({preventScroll:true});target?.scrollIntoView({block:'start'});
  },[requestedModule,moduleRecord.data,activeTab]);
  const components = partsRecord.data || [];
  const sources = sourceRecord.data || [];
  const tasks = taskRecord.data || [];
  const [generating, setGenerating] = useState({});
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [agentGoal, setAgentGoal] = useState('');
  const [agentMode, setAgentMode] = useState('troubleshooting');
  const [agentRunning, setAgentRunning] = useState(false);
  const [analyzingAttachment, setAnalyzingAttachment] = useState(null);
  const [newModuleType, setNewModuleType] = useState('stability');
  const [moduleRunning, setModuleRunning] = useState(null);
  const [moduleConfigs, setModuleConfigs] = useState({});
  const [moduleForms, setModuleForms] = useState({});
  const [actionError, setActionError] = useState(null);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  useEffect(() => { window.scrollTo(0, 0); }, [id]);
  useEffect(() => transfers?.onArchived((item,composer) => {
    localReceipts.current.set(item.id, item);
    setAttachments(previous => previous.some(file => file.id === item.id) ? previous : [...previous, item]);
    if (composer) setSelectedFileIds(previous => [...new Set([...previous,item.id])].slice(0,8));
  }), [transfers]);
  useEffect(() => {
    if (!filesRecord.data) return;
    const {items:listed, confirmedBeforeRequest} = filesRecord.data;
    transfers?.reconcile(listed);
    for (const id of confirmedBeforeRequest) localReceipts.current.delete(id);
    for (const file of listed) localReceipts.current.delete(file.id);
    const currentFiles = [...listed, ...localReceipts.current.values()];
    const currentIds = new Set(currentFiles.map(file => file.id));
    setAttachments(currentFiles);
    setSelectedFileIds(previous => previous.filter(fileId => currentIds.has(fileId)));
  }, [filesRecord.data, transfers]);

  const refreshArtifacts = async () => {
    caseRecord.refresh();
    contentRecord.refresh();
    projectRecord.refresh();
    setArtifactVersion(value => value + 1);
  };

  const savedForm = module => configToFormValues(module.module_type, module.config_json || {});

  const handleGenerate = async (type) => {
    setGenerating((prev) => ({ ...prev, [type]: true }));
    try {
      if (type === 'plan') await casesApi.generatePlan(id);
      if (type === 'troubleshooting') await casesApi.generateTroubleshooting(id);
      if (type === 'report') await casesApi.generateReport(id);
      await refreshArtifacts();
      generationRecord.refresh();
    } catch (err) {
      setActionError({key:'caseDetail.attachmentsTab.generateFailed',cause:err});
    } finally {
      setGenerating((prev) => ({ ...prev, [type]: false }));
    }
  };

  const handleSearch = async (event) => {
    event.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const response = await knowledgeApi.search({ query: searchQuery, caseId, topK: 8 });
      setSearchResults(response.results);
      setHasSearched(true);
    } catch (err) {
      setActionError({key:'caseDetail.actionFailed',cause:err});
    } finally {
      setSearching(false);
    }
  };

  const handleAgentSubmit = async (event) => {
    event.preventDefault();
    if (!agentGoal.trim()) return;
    setAgentRunning(true);
    try {
      await agentApi.createTask({ caseId, goal: agentGoal, mode: agentMode });
      setAgentGoal('');
      taskRecord.refresh();
      caseRecord.refresh();
      setActiveTab('agent');
    } catch (err) {
      setActionError({key:'caseDetail.agentTab.taskFailed',cause:err});
    } finally {
      setAgentRunning(false);
    }
  };

  const openFiles = (fileId, selection, target) => {
    setActiveTab('attachments');
    if (target === 'workspace') {
      requestAnimationFrame(() => {
        const panel = document.getElementById('case-research-workspace');
        panel?.focus({preventScroll:true});
        panel?.scrollIntoView({block:'start'});
      });
      return;
    }
    if (Number.isInteger(fileId)) {
      if (filesRecord.data && !attachments.some(item=>item.id===fileId)) {
        setActionError({fileId});
        return;
      }
      if (selection) {
        fileSelections.set(fileId, selection);
        setPreviewRequest(n=>n+1);
      }
      setPreviewId(fileId);
      setArchiveVisit(previous=>({key:previous.key+1,fileId}));
      requestAnimationFrame(() => document.getElementById('case-file-'+fileId)?.scrollIntoView({block:'start'}));
    }
  };
  const askWithFiles = (text, refs) => {
    setActiveTab('plan');
    // Focus the composer once the workbench is visible, even if the dock was
    // already open when the user switched to project files.
    requestAnimationFrame(() => composerActions.current?.quote(text, refs));
  };
  const quoteFile = (text, fileId) => askWithFiles(text, {attachment_ids:[fileId]});
  const focusUpload = () => {
    const target = document.getElementById('case-upload-files');
    target?.scrollIntoView({block:'start'});
    target?.querySelector('.case-file-upload button')?.focus({preventScroll:true});
  };

  const handleAnalyzeAttachment = async (attachmentId) => {
    setAnalyzingAttachment(attachmentId);
    try {
      await casesApi.analyzeAttachment(attachmentId);
      filesRecord.refresh();
      await refreshArtifacts();
      setActiveTab('attachments');
    } catch (err) {
      setActionError({key:'caseDetail.actionFailed',cause:err});
    } finally {
      setAnalyzingAttachment(null);
    }
  };

  const handleCreateModule = async () => {
    try {
      await casesApi.createModule(id, { module_type: newModuleType });
      moduleRecord.refresh();
      setActiveTab('modules');
    } catch (err) {
      setActionError({key:'caseDetail.actionFailed',cause:err});
    }
  };

  const handleModuleUpload = async (moduleId, event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      await casesApi.uploadModuleFile(moduleId, file);
      event.target.value = '';
      moduleRecord.refresh();
    } catch (err) {
      setActionError({key:'caseDetail.modulesTab.uploadFailed',cause:err});
    }
  };

  const handleRunModule = async (module) => {
    // The typed form is the primary input; the advanced JSON textarea (if
    // filled) is merged over it so power users can still override anything.
    const built = buildModuleConfig(module.module_type, moduleForms[module.id] ?? savedForm(module));
    if (built.errors.length > 0) {
      setActionError({key:'caseDetail.modulesTab.badFieldValue', badFields:built.errors});
      return;
    }
    // The run payload replaces the stored config wholesale, so stored keys the
    // form doesn't own (inline power-curve data, vendor curves, hand-written
    // extras) must ride along — otherwise this click silently deletes them.
    const owned = new Set(OWNED_KEYS[module.module_type] || []);
    const preserved = {};
    Object.entries(module.config_json || {}).forEach(([key, value]) => {
      if (!owned.has(key)) preserved[key] = value;
    });
    let config = { ...preserved, ...built.config };
    const text = (moduleConfigs[module.id] || '').trim();
    if (text) {
      try {
        const advanced = JSON.parse(text);
        // A valid-JSON string/number/array would silently spread into
        // nonsense keys — only a plain object is a config override.
        if (typeof advanced !== 'object' || advanced === null || Array.isArray(advanced)) {
          setActionError({key:'caseDetail.modulesTab.badConfig'});
          return;
        }
        config = { ...config, ...advanced };
      } catch {
        setActionError({key:'caseDetail.modulesTab.badConfig'});
        return;
      }
    }
    setActionError(null);
    setModuleRunning(module.id);
    try {
      await casesApi.runModule(module.id, { config_json: config });
      moduleRecord.refresh();
      partsRecord.refresh();
    } catch (err) {
      setActionError({key:'caseDetail.modulesTab.runFailed',cause:err});
    } finally {
      setModuleRunning(null);
    }
  };

  const handleToggleOwned = async (item) => {
    try {
      await casesApi.updateComponent(item.id, { owned: !item.owned });
      partsRecord.refresh();
    } catch (err) {
      setActionError({key:'caseDetail.actionFailed',cause:err});
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(t('caseDetail.confirmDelete'))) return;
    try {
      await casesApi.delete(id);
      navigate('/cases');
    } catch (err) {
      setActionError({key:'caseDetail.actionFailed',cause:err});
    }
  };

  const renderJson = (value) => (
    <pre className="json-view">{JSON.stringify(value, null, 2)}</pre>
  );

  const renderCitations = (citations = []) => {
    if (!citations.length) return null;
    return (
      <section className="generated-section">
        <h3>{t('caseDetail.citations')}</h3>
        <div className="citation-list">
          {citations.map((citation) => (
            <article key={`${citation.source_id}-${citation.chunk_id}`} className="generated-card">
              <div className="generated-card-title">
                <span>{citation.title}</span>
                <span className="meta-pill">{citation.source_type} · {citation.score}</span>
              </div>
              <p>{citation.snippet}</p>
            </article>
          ))}
        </div>
      </section>
    );
  };

  const moduleLabel = (type) => {
    const labels = {
      stability: t('caseDetail.modulesTab.stability'),
      beam_profile: t('caseDetail.modulesTab.beamProfile'),
      spectrum: t('caseDetail.modulesTab.spectrum'),
      components: t('caseDetail.modulesTab.components'),
      cavity_design: t('caseDetail.modulesTab.cavityDesign'),
      phase_match: t('caseDetail.modulesTab.phaseMatch'),
      coating_tmm: t('caseDetail.modulesTab.coatingTmm'),
      component_match: t('caseDetail.modulesTab.componentMatch'),
      power_curve: t('caseDetail.modulesTab.powerCurve'),
      literature_search: t('caseDetail.modulesTab.literatureSearch'),
    };
    return labels[type] || type;
  };

  const moduleTitle = (module) => legacyModuleTitle(module, moduleLabel(module.module_type));

  const latestPowerCurveId = Math.max(
    -1, ...modules.filter((m) => m.module_type === 'power_curve').map((m) => m.id),
  );

  const renderModules = () => (
    <div>
      <section className="card"><h2 className="card-title">{q('独立模块与归档文献','Independent modules and saved papers')}</h2>
        <p>{q('模块按下方自己的参数、文件及必要的案例资料运行，结果留在该模块。当前画布草稿和正在查看的研究不会自动成为这里的输入。','Each module uses its own parameters and files below, plus relevant project details, and keeps its results here. The current canvas draft and open study are not automatically used as inputs.')}</p>
        <div className="action-row"><button className="btn btn-secondary" onClick={()=>setActiveTab('plan')}>{q('返回当前光路与计算','Return to current optical model and calculations')}</button>
          <button className="btn btn-secondary" onClick={()=>setActiveTab('attachments')}>{q('查看工程实验资料','View project files')}</button></div></section>
      {moduleLink!==null && moduleRecord.data && !modules.some(module=>module.id===requestedModule) && <p role="alert">{q('此工程没有链接指定的文献或模块。','The linked paper or module is not in this project.')}<button onClick={()=>setActiveTab('modules')}>{q('查看全部模块','View all modules')}</button></p>}
      <div className="card">
        <h2 className="card-title">{t('caseDetail.modulesTab.addTitle')}</h2>
        <div className="input-row">
          <select aria-label={q("模块类型", "Module type")} value={newModuleType} onChange={(event) => setNewModuleType(event.target.value)}>
            <optgroup label={t('caseDetail.modulesTab.groupMeasure')}>
              <option value="power_curve">{t('caseDetail.modulesTab.powerCurve')}</option>
              <option value="stability">{t('caseDetail.modulesTab.stability')}</option>
              <option value="beam_profile">{t('caseDetail.modulesTab.beamProfile')}</option>
              <option value="spectrum">{t('caseDetail.modulesTab.spectrum')}</option>
            </optgroup>
            <optgroup label={t('caseDetail.modulesTab.groupCompute')}>
              <option value="cavity_design">{t('caseDetail.modulesTab.cavityDesign')}</option>
              <option value="phase_match">{t('caseDetail.modulesTab.phaseMatch')}</option>
              <option value="coating_tmm">{t('caseDetail.modulesTab.coatingTmm')}</option>
              <option value="component_match">{t('caseDetail.modulesTab.componentMatch')}</option>
            </optgroup>
            <optgroup label={t('caseDetail.modulesTab.groupLiterature')}>
              <option value="literature_search">{t('caseDetail.modulesTab.literatureSearch')}</option>
            </optgroup>
            <optgroup label="—">
              <option value="components">{t('caseDetail.modulesTab.components')}</option>
            </optgroup>
          </select>
          <button className="btn btn-primary" onClick={handleCreateModule}>{t('common.add')}</button>
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">{t('caseDetail.modulesTab.runConfig')}</h2>
        <p className="muted">{t('caseDetail.modulesTab.configHint')}</p>
        <details>
          <summary className="muted">{t('caseDetail.modulesTab.configExamples')}</summary>
          <p className="muted mono">{t('caseDetail.modulesTab.exCavity')}</p>
          <p className="muted mono">{t('caseDetail.modulesTab.exPhase')}</p>
          <p className="muted mono">{t('caseDetail.modulesTab.exCoating')}</p>
          <p className="muted mono">{t('caseDetail.modulesTab.exPower')}</p>
          <p className="muted mono">{t('caseDetail.modulesTab.exLiterature')}</p>
        </details>
      </div>

      {modules.length === 0 && <div className="card"><p>{t('caseDetail.modulesTab.empty')}</p></div>}
      {modules.map((module) => (
        <article key={module.id} id={'case-module-'+module.id} tabIndex={-1} className="card" aria-label={q('模块 #','Module #')+module.id+' '+moduleTitle(module)}>
          <div className="generated-card-title">
            <div>
              <h2 className="card-title">{moduleTitle(module)}</h2>
              <span className="meta-pill">{moduleLabel(module.module_type)}</span>
              <span className={`meta-pill status-${module.status}`}>{legacyState(module.status, q)}</span>
            </div>
            {module.result_json?.archive_origin!=='reviewed_search_snapshot' && <div className="action-row">
              <input type="file" aria-label={q('上传模块输入文件','Upload module input file')} onChange={(event) => handleModuleUpload(module.id, event)} />
              <button className="btn btn-primary" disabled={moduleRunning === module.id} onClick={() => handleRunModule(module)}>
                {moduleRunning === module.id ? t('caseDetail.modulesTab.running') : q('运行此独立模块','Run this independent module')}
              </button>
            </div>}
          </div>
          {module.result_json?.archive_origin==='reviewed_search_snapshot' ? <p>{q('已收藏的文献快照 · 检索','Saved paper snapshot · Search')} “{module.config_json.query}” · {new Date(module.result_json.searched_at).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN')}.
            {q('保留当时选定的题录与摘要；没有把打开 PDF 当作已阅读原文。','Preserves the selected citation details and abstracts. Opening a PDF does not mark the paper as read.')}</p> : <>
          <ModuleConfigForm
            moduleType={module.module_type}
            values={moduleForms[module.id] ?? savedForm(module)}
            onChange={(key, value) => setModuleForms((prev) => (
              { ...prev, [module.id]: { ...(prev[module.id] ?? savedForm(module)), [key]: value } }
            ))}
          />
          <details>
            <summary className="muted">{t('caseDetail.modulesTab.advancedJson')}</summary>
            <textarea
              className="module-config"
              aria-label={t('caseDetail.modulesTab.advancedJson')}
              value={moduleConfigs[module.id] || ''}
              onChange={(event) => setModuleConfigs((prev) => ({ ...prev, [module.id]: event.target.value }))}
              rows={2}
              placeholder={t('caseDetail.modulesTab.runConfig')}
            />
          </details>
          </>}

          {module.files.length > 0 && (
            <div className="generated-section">
              <h3>{t('caseDetail.modulesTab.files')}</h3>
              {module.files.map(file => <ModuleFile key={file.id} file={file}/>)}
            </div>
          )}

          {module.module_type === 'components' && (
            <div className="generated-section">
              <div className="generated-card-title">
                <h3>{t('caseDetail.modulesTab.componentList')}</h3>
                <a className="btn btn-secondary" href={casesApi.procurementUrl(id)} target="_blank" rel="noreferrer">{t('caseDetail.modulesTab.exportProcurement')}</a>
                <a className="btn btn-secondary" href={casesApi.bomUrl(id)} target="_blank" rel="noreferrer" title={t('caseDetail.modulesTab.exportBomHint')}>{t('caseDetail.modulesTab.exportBom')}</a>
              </div>
              {partsRecord.data == null ? null : components.length === 0 ? <p>{t('caseDetail.modulesTab.noComponents')}</p> : components.map((item) => (
                <div key={item.id} className="source-row">
                  <div>
                    <strong>{item.name}</strong>
                    <p className="muted">{item.category} · {item.specification || '-'} · {item.quantity} {item.unit}</p>
                  </div>
                  <div className="action-row">
                    <span className="meta-pill">{legacyState(item.procurement_status, q)}</span>
                    <button className="btn btn-secondary" onClick={() => handleToggleOwned(item)}>
                      {item.owned ? t('caseDetail.modulesTab.owned') : t('caseDetail.modulesTab.markOwned')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <ModuleResult moduleType={module.module_type} result={module.result_json}
            showComparison={module.id === latestPowerCurveId} />
          {module.result_json && Object.keys(module.result_json).length > 0 && (
            <details>
              <summary className="muted">{t('caseDetail.modulesTab.rawResult')}</summary>
              {renderJson(module.result_json)}
            </details>
          )}
        </article>
      ))}
    </div>
  );

  // Keys handled specially (or internal) — everything else renders generically,
  // so no provider's output field silently disappears from the card again.
  const HANDLED_KEYS = new Set([
    'title', 'summary', 'disclaimer', 'notice', 'citations', 'computed_physics',
    'retrieval', 'confidence', 'usage', 'model', 'model_provider', 'goal',
    'generation_basis',
  ]);

  const sectionTitle = (key) => {
    const translated = t(`caseDetail.genSections.${key}`);
    return translated !== `caseDetail.genSections.${key}` ? translated : key.replace(/_/g, ' ');
  };

  const entryLine = (entry) => {
    if (typeof entry !== 'object' || entry === null) return String(entry);
    return entry.title || entry.step_title || entry.description || entry.step || entry.name
      || entry.symptom || entry.check || entry.action || JSON.stringify(entry);
  };

  const renderValue = (key, value) => {
    if (value == null || value === '') return null;
    if (Array.isArray(value)) {
      if (value.length === 0) return null;
      return (
        <div key={key} className="generated-section">
          <h3>{sectionTitle(key)}</h3>
          <ol>
            {value.map((entry, i) => (
              <li key={i}>{entryLine(entry)}
                {typeof entry === 'object' && entry !== null && (entry.detail || (entry.description && entry.title)) && (
                  <p className="muted">{entry.detail || entry.description}</p>
                )}
                {typeof entry === 'object' && entry !== null && Array.isArray(entry.possible_causes) && (
                  <ul>
                    {entry.possible_causes.map((cause, j) => <li key={j} className="muted">{cause}</li>)}
                  </ul>
                )}
                {typeof entry === 'object' && entry !== null && Array.isArray(entry.solutions || entry.recommended_actions) && (
                  <ul>
                    {(entry.solutions || entry.recommended_actions).map((s, j) => <li key={j}>{s}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </div>
      );
    }
    if (typeof value === 'object') {
      return (
        <div key={key} className="generated-section">
          <h3>{sectionTitle(key)}</h3>
          <table className="mini-table">
            <tbody>
              {Object.entries(value).map(([k, v]) => (
                <tr key={k}><td>{k}</td><td className="num">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return (
      <div key={key} className="generated-section">
        <h3>{sectionTitle(key)}</h3>
        <p>{String(value)}</p>
      </div>
    );
  };

  const renderGenerationBasis=(basis)=>basis && <><p>{q('光路依据：','Optical input: ')}{basis.project_revision_id?q('已保存工程 #','Saved revision #')+basis.project_revision_id:
    basis.geometry_source==='engineering_design'?q('已存专用设计','Saved dedicated design'):q('案例参数','Project parameters')} · {q('最近 Agent 结果：','Latest Agent result: ')}{basis.workbench_content_id?q('记录 #','Record #')+basis.workbench_content_id:q('无','None')}.</p>
    <p>{q('已完成独立模块：','Completed independent modules: ')}{basis.modules.length?basis.modules.map(module=>'#'+module.id+' '+moduleTitle(module)).join('; '):q('无','None')}.</p>
    <details><summary>{q('核对案例资料与测量记录','Review project details and measurements')}</summary><p>{q('目标：','Goal: ')}{basis.case_record.goal || q('未填写','Not specified')}</p>
      {renderJson({[q('参数','Parameters')]:basis.case_record.parameters,[q('症状','Symptoms')]:basis.case_record.symptoms,[q('测量','Measurements')]:basis.case_record.measurements,[q('结论','Conclusions')]:basis.case_record.conclusions})}</details></>;
  const generationContext=type=><section className="card" aria-label={q('生成内容的数据来源','Sources for generated content')}><h2 className="card-title">{type==='report'?q('文字实验报告','Written experiment report'):q('案例故障排查建议','Project troubleshooting advice')}</h2>
    <p>{q('采用执行时最新保存的光路、最近 Agent 答复、已完成模块和案例资料，并检索本工程与全局知识。未保存草稿不在其中；不会重新运行物理仿真或自动打包所有独立研究。','Uses the latest saved optical model, latest Agent response, completed modules and project details at execution time, with project and global knowledge retrieval. Unsaved drafts are excluded. This does not rerun physics or bundle every independent study.')}</p>
    <ReadStatus record={generationRecord} label={q('生成依据','generation inputs')}/>{renderGenerationBasis(generationRecord.data)}
    <p>{q('这里生成供核对的文字记录，保存在本页。含波形、热图和完整工况的计算报告，请从对应研究结果导出。','The written record is saved on this page for review. Export calculation reports with waveforms, thermal maps and complete conditions from the corresponding study result.')}</p>
    <div className="action-row"><button className="btn btn-secondary" onClick={()=>setActiveTab('plan')}>{q('回工作台查看计算结果','View calculations in workbench')}</button>
      <button className="btn btn-secondary" onClick={()=>setActiveTab('overview')}>{q('核对案例资料','Review project details')}</button></div></section>;
  const renderGenerated = (type) => {
    const item = contentRecord.data?.[0];
    if (!item) {
      return (
        <>{generationContext(type)}<div className="card">
          <p>{t('caseDetail.noContent')}</p>
          <button className="btn btn-primary" disabled={generating[type]} onClick={() => handleGenerate(type)}>
            {generating[type] ? t('caseDetail.generating') : type==='report'?q('生成文字报告','Generate written report'):q('生成排查建议','Generate troubleshooting advice')}
          </button>
          {generating[type] && <p className="muted">{t('caseDetail.generatingHint')}</p>}
        </div></>
      );
    }
    const c = item.content || {};
    return (
      <>{generationContext(type)}<div className="card">
        <p className="field-note">{q('已存记录','Saved record')} #{item.id} · {new Date(item.generated_at).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN')}.
          {c.generation_basis?q('下方可核对本次实际采用的输入。','Review the actual inputs used below.'):q('这份历史记录没有输入快照，可核对文末引用；上方显示下一次生成的当前依据。','This historical record has no input snapshot. Check its citations; the current inputs above apply to the next generation.')}</p>
        {c.generation_basis && <details><summary>{q('本记录实际输入依据','Actual inputs for this record')}</summary>{renderGenerationBasis(c.generation_basis)}</details>}
        <div className="generated-card-title">
          <h2 className="card-title">{c.title || c.summary || item.content_type}</h2>
          <div className="action-row">
            {item.model && <span className="meta-pill">{t('caseDetail.modelLabel')}: {item.model}</span>}
            {item.latency_ms != null && <span className="meta-pill">{t('caseDetail.latencyLabel')}: {(item.latency_ms / 1000).toFixed(1)}s</span>}
            {/* Print lives with the content, not in the page header: only the
                active tab is mounted, so a header button would print whatever
                tab happens to be open rather than what the user is looking at. */}
            <button className="btn btn-secondary" onClick={() => window.print()}
              title={t('caseDetail.printHint')}>
              {t('caseDetail.print')}
            </button>
            <button className="btn btn-secondary" disabled={generating[type]} onClick={() => handleGenerate(type)}>
              {generating[type] ? t('caseDetail.generating') : type==='report'?q('生成新版文字报告','Generate a new written report'):q('生成新版排查建议','Generate new troubleshooting advice')}
            </button>
          </div>
        </div>
        {generating[type] && <p className="muted">{t('caseDetail.generatingHint')}</p>}
        {c.notice && <div className="disclaimer">{c.notice}</div>}
        {type === 'plan' && <PhysicsFactsBlock physics={c.computed_physics} />}
        {c.summary && c.title && <p className="result-summary">{c.summary}</p>}
        {Object.entries(c).filter(([key]) => !HANDLED_KEYS.has(key)).map(([key, value]) => renderValue(key, value))}
        {c.disclaimer && <div className="disclaimer">{c.disclaimer}</div>}
        {renderCitations(c.citations)}
        <details>
          <summary className="muted">{t('caseDetail.modulesTab.rawResult')}</summary>
          {renderJson(c)}
        </details>
      </div></>
    );
  };

  if (!caseData) return <ReadStatus record={caseRecord} label={q('案例','project')} />;

  const {workbench_session_id: workbenchSession, design_session_id: designSession, ...parameters} = caseData.parameters || {};
  const projectFacts = [
    [t('caseDetail.overview.goal'), caseData.goal],
    [t('caseDetail.overview.desc'), caseData.description],
    [t('caseDetail.overview.cavity'), caseData.cavity_type && caseData.cavity_type !== 'custom' && t('cavityTypes.' + caseData.cavity_type)],
    [t('caseDetail.overview.status'), t('caseStatus.' + caseData.status) !== 'caseStatus.' + caseData.status ? t('caseStatus.' + caseData.status) : caseData.status],
    [t('caseDetail.overview.visibility'), te(caseData.visibility)],
    [t('caseDetail.overview.projectId'), caseData.project_id],
    [t('caseDetail.overview.tags'), caseData.tags?.join(', ')],
    [t('caseDetail.overview.safetyNotes'), caseData.safety_notes],
    [t('caseDetail.overview.conclusions'), caseData.conclusions],
    [q('工作台会话', 'Workbench session'), workbenchSession != null && '#' + workbenchSession],
    [q('设计会话', 'Design session'), designSession != null && '#' + designSession],
  ].filter(([,value]) => value != null && value !== false && String(value).trim() !== '');

  const revision = documentState?.sourceId;
  const hasDraft = documentState?.wholeSystem ? documentState?.systemDirty : (documentState?.dirty || documentState?.positionPending || documentState?.rawPending);
  const modelTitle = documentState?.wholeSystem
    ? q('整机工程','Whole system') + (documentState.systemChainId != null ? ' #' + documentState.systemChainId : '')
    : revision != null
    ? [documentState.variantName || t(documentState.trial ? 'caseDetail.alternativeModel' : 'caseDetail.savedRevision'), '#' + revision].join(' ')
    : t(documentState?.dirty ? 'caseDetail.draftLayout' : documentState ? 'caseDetail.emptyLayout' : 'caseDetail.loadingLayout');

  return (
    <div className="case-workspace">
      <header className="case-project-bar">
        <div className="case-project-name">
          {editingTitle ? (
            <input
              className="case-title-input"
              aria-label={q('工程名称', 'Project name')}
              value={titleDraft}
              maxLength={255}
              autoFocus
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={commitInlineTitle}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); commitInlineTitle(); }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  titleCommittingRef.current.cancelEdit();
                  setEditingTitle(false);
                }
              }}
            />
          ) : (
            <h1
              ref={projectTitle}
              tabIndex={-1}
              className="case-title-editable"
              title={q('双击或点击重命名工程', 'Click to rename project')}
              onClick={() => {
                titleCommittingRef.current.beginEdit();
                setTitleDraft(displayTitle);
                setEditingTitle(true);
              }}
            >
              {displayTitle}
            </h1>
          )}
          {activeTab==='plan' && documentState?.hasVisibleCanvas!==false && <a className="canvas-skip" href={documentState?.wholeSystem?'#current-system-canvas':'#current-optical-canvas'}
            onClick={event=>{
              const canvas=document.querySelector('#current-system-canvas:not([hidden])') ||
                document.querySelector('.wb-stage:not([hidden]) #current-optical-canvas') || document.querySelector('.wb-stage:not([hidden])');
              if (canvas) { event.preventDefault(); canvas.focus(); canvas.scrollIntoView({block:'nearest'}); }
            }}>{t('nav.skipCanvas')}</a>}
          <div className="case-document-context">
            <span className="case-document-version" title={modelTitle}>{modelTitle}</span>
            {hasDraft && !documentState?.wholeSystem && <span className="case-document-dirty">{t('caseDetail.unsavedLayout')}</span>}
            {nativeFileSource?.caseId === String(id)
              ? <details className="project-file-location">
                  <summary title={nativeFileSource.label}>{t('caseDetail.nativeOpened')}</summary>
                  <div><bdi dir="auto">{nativeFileSource.path}</bdi></div>
                </details>
              : openedCase && <details className="project-file-location">
                  <summary>{t('caseDetail.workingCopy')}</summary>
                  <div>{t(String(id) === nativeFileId ? 'caseDetail.nativeOpened' : openedCase === 'legacy' ? 'caseDetail.legacyCopy' : 'caseDetail.localCopy')}</div>
                </details>}
          </div>
        </div>
        <div className="case-view-slot" ref={setViewSlot} hidden={activeTab!=='plan'}/>
        <nav className="tab-row" aria-label={t('caseDetail.projectViews')}>
          {tabs.map(([key, label]) => (
            <button key={key} className={activeTab === key ? 'tab active' : 'tab'}
              aria-current={activeTab === key ? 'page' : undefined} onClick={() => setActiveTab(key)}>{label}</button>
          ))}
        </nav>
        <ProjectFileActions id={id} createdAt={caseData.created_at}
          agentActive={documentState?.agentActive}
          editor={composerActions} transfers={transfers} onDelete={caseData.is_open_document ? undefined : handleDelete}
          onRepairInput={()=>{setActiveTab('plan'); requestAnimationFrame(()=>composerActions.current?.focusEditor());}}/>
      </header>

      {caseData.recovered_from && <details className="no-print project-file-location"><summary>{t('caseDetail.restoredFile')}</summary>
        <p>{t('caseDetail.previousWorkspace')} <code>{caseData.recovered_from}</code></p></details>}
      <ReadStatus record={caseRecord} label={q('案例','project')} />
      {activeTab === 'overview' && <ReadStatus record={projectRecord} label={q('当前工程记录','current saved project')} />}
      {type && <ReadStatus record={contentRecord} label={type === 'report' ? q('报告','report') : q('排障记录','troubleshooting records')} />}
      {actionError && (
        <div className="error action-error" role="alert">
          <span>{actionError.fileId != null
            ? q(`当前案例的资料清单中找不到原件 #${actionError.fileId}。可以回到相应任务或分析记录，查看当时保留的工具输入和结果。`,
                `Original file #${actionError.fileId} is absent from this project. Open the associated task or analysis to review its recorded inputs and results.`)
            : (actionError.key === 'caseDetail.modulesTab.badConfig'
              ? q('高级参数必须填写有效的 JSON 对象（例如 {"lambda1_nm":1064}）。',
                  'Advanced parameters require a valid JSON object, such as {"lambda1_nm":1064}.')
              : t(actionError.key)) + (actionError.badFields?.map(key => t(`caseDetail.modulesTab.form.${key}`)).join(q('、', ', ')) || '') +
              (actionError.cause ? errorText(actionError.cause) : '')}</span>
          <button className="btn btn-secondary" onClick={() => setActionError(null)}>{t('caseDetail.dismiss')}</button>
        </div>
      )}

      {activeTab === 'overview' && (
        <div className="case-overview">
          {projectInfo?.project && <section className="card case-current-project">
            <div className="wb-row"><h2 className="card-title">{q("当前光学工程 · #", "Current optical model · #")}{projectInfo.revision_id}</h2><button className="btn btn-secondary" onClick={() => setActiveTab('plan')}>{q("前往实验工作台", "Open experiment workbench")}</button></div>
            <h3>{projectInfo.project.title}</h3>
            <p>{projectInfo.change_note}</p>
            <p className="field-note">{q("此处为最新保存的计算模型，按该版本的假设解释；尚不能作为实测光路或已出光的证明。下方保留原始案例记录，后续更正以最新工程及对话为依据。", "This is the latest saved model, interpreted under its recorded assumptions. The model alone cannot establish the measured layout or lasing. The original project records remain listed below.")}</p>
            <div className="table-scroll"><table className="mini-table"><thead><tr><th>{q("光学元件 / 传播段", "Optical element / propagation segment")}</th><th>{q("物理长度 / mm", "Physical length / mm")}</th><th>{q("折射率 n", "Refractive index n")}</th><th>{q("曲率或焦距 / mm", "Radius of curvature or focal length / mm")}</th></tr></thead><tbody>{projectInfo.project.system.elements.map((element, index) => <tr key={element.uid || index}>
              <td>{element.name}</td><td>{element.length_mm || 0}</td><td>{element.n ?? q("待补", "Input required")}</td><td>{element.kind === 'mirror' ? element.radius_mm == null ? q("平面", "Flat") : 'R=' + element.radius_mm : element.kind === 'lens' ? q("空气等效 f=", "Air-equivalent f =") + element.focal_mm : '—'}</td>
            </tr>)}</tbody></table></div>
          </section>}
          <section className="card">
            <h2 className="card-title">{t('caseDetail.overview.basicInfo')}</h2>
            <dl className="case-facts">
              {projectFacts.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </section>
          <section className="card">
            <h2 className="card-title">{t('caseDetail.overview.paramsSymptoms')}</h2>
            {Object.keys(parameters).length > 0 && <details open={!projectInfo?.project || undefined}>
              <summary>{projectInfo?.project ? q("原始案例参数（保留记录）", "Original project parameters (recorded)") : t('caseDetail.overview.parameters')}</summary>
              <dl className="case-facts">
                {Object.entries(parameters).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}
              </dl>
            </details>}
            {!!caseData.symptoms?.length && <div>
              <h3>{t('caseDetail.overview.symptoms')}</h3>
              <div className="stat-row">
                {caseData.symptoms.map((sym) => <span key={sym} className="meta-pill">{sym}</span>)}
              </div>
            </div>}
            {!Object.keys(parameters).length && !caseData.symptoms?.length && <p className="muted">
              {q('尚未记录实验参数或症状。','No experimental parameters or symptoms recorded.')}
            </p>}
            {Object.keys(caseData.measurements || {}).length > 0 && (
              <details><summary className="muted">{t('caseDetail.overview.measurements')}</summary>{renderJson(caseData.measurements)}</details>
            )}
          </section>
        </div>
      )}

      <div hidden={activeTab !== 'plan'}><ExperimentWorkbench key={id} caseData={caseData} caseFiles={attachments} fileListReady={filesRecord.data != null} selected={selectedFileIds} setSelected={setSelectedFileIds} refreshFiles={filesRecord.refresh} transfers={transfers} onArtifactsChanged={refreshArtifacts} composerActions={composerActions} openFiles={openFiles} onDocumentState={setDocumentState} navSlot={viewSlot} /></div>
      {activeTab === 'troubleshooting' && contentRecord.data != null && renderGenerated('troubleshooting')}
      {activeTab === 'report' && contentRecord.data != null && renderGenerated('report')}

      {activeTab === 'knowledge' && (
        <div>
          <form className="card search-panel" onSubmit={handleSearch}>
            <h2 className="card-title">{t('caseDetail.knowledge.searchTitle')}</h2>
            <div className="input-row">
              <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder={t('caseDetail.knowledge.searchPlaceholder')} />
              <button className="btn btn-primary" type="submit" disabled={searching}>{searching ? t('caseDetail.knowledge.searching') : t('common.search')}</button>
            </div>
          </form>

          <div className="card">
            <h2 className="card-title">{t('caseDetail.knowledge.sourcesTitle')}</h2>
            <ReadStatus record={sourceRecord} label={q('知识来源','knowledge sources')} />
            {sourceRecord.data == null ? null : sources.length === 0 ? <p>{t('caseDetail.knowledge.noSources')}</p> : sources.map((source) => (
              <div key={source.id} className="source-row">
                <strong>{source.title}</strong>
                <span className="meta-pill">{source.source_type}</span>
                <span className="meta-pill">{legacyState(source.governance_status, q)}</span>
                <span className="meta-pill">v{source.version}</span>
              </div>
            ))}
          </div>

          {hasSearched && searchResults.length === 0 && (
            <div className="card"><p className="muted">{t('caseDetail.knowledge.noResults')}</p></div>
          )}
          {searchResults.length > 0 && (
            <div className="card">
              <h2 className="card-title">{t('caseDetail.knowledge.resultsTitle')}</h2>
              {searchResults.map((result) => (
                <article key={result.chunk_id} className="generated-card">
                  <div className="generated-card-title">
                    <span>{result.title}</span>
                    <span className="meta-pill">#{result.rank} · {result.score}</span>
                  </div>
                  <p>{result.snippet}</p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'modules' && <>
        <ReadStatus record={moduleRecord} label={q('仿真模块','simulation modules')} />
        <ReadStatus record={partsRecord} label={q('元件记录','component records')} />
        {moduleRecord.data != null && renderModules()}
      </>}

      {activeTab === 'agent' && (
        <div>
          <form className="card" onSubmit={handleAgentSubmit}>
            <h2 className="card-title">{t('caseDetail.agentTab.newTask')}</h2>
            <textarea aria-label={q('任务目标','Task goal')} value={agentGoal} onChange={(event) => setAgentGoal(event.target.value)} placeholder={t('caseDetail.agentTab.placeholder')} rows={4} />
            <div className="input-row">
              <select aria-label={q('任务模式','Task mode')} value={agentMode} onChange={(event) => setAgentMode(event.target.value)}>
                <option value="troubleshooting">{t('caseDetail.agentTab.mTroubleshooting')}</option>
                <option value="plan">{t('caseDetail.agentTab.mPlan')}</option>
                <option value="report">{t('caseDetail.agentTab.mReport')}</option>
                <option value="cavity_design">{t('caseDetail.agentTab.mCavityDesign')}</option>
                <option value="phase_match">{t('caseDetail.agentTab.mPhaseMatch')}</option>
                <option value="coating_tmm">{t('caseDetail.agentTab.mCoatingTmm')}</option>
                <option value="component_match">{t('caseDetail.agentTab.mComponentMatch')}</option>
                <option value="power_curve">{t('caseDetail.agentTab.mPowerCurve')}</option>
                <option value="literature_search">{t('caseDetail.agentTab.mLiteratureSearch')}</option>
              </select>
              <button className="btn btn-primary" disabled={agentRunning} type="submit">
                {agentRunning ? t('caseDetail.agentTab.running') : t('caseDetail.agentTab.run')}
              </button>
            </div>
          </form>

          <ReadStatus record={taskRecord} label={q('历史任务','task history')} />
          {tasks.map((task) => (
            <article key={task.id} className="card">
              <div className="generated-card-title">
                <h2 className="card-title">{t('caseDetail.agentTab.taskTitle')}{task.id}</h2>
                <span className={`meta-pill status-${task.status}`}>{legacyState(task.status, q)} · {legacyState(task.risk_level, q)}</span>
              </div>
              <p>{task.goal}</p>
              <div className="timeline">
                {task.steps.map((step) => (
                  <div key={step.id} className="timeline-step">
                    <span className="step-index">{step.step_index}</span>
                    <div>
                      <strong>{step.title}</strong>
                      <p>{legacyDiagnostic(step.result_summary || step.rationale, q)}</p>
                    </div>
                  </div>
                ))}
              </div>
              <h3>{t('caseDetail.agentTab.toolCalls')}</h3>
              {task.tool_calls.map((call) => (
                <div key={call.id} className="source-row">
                  <strong>{call.tool_name}</strong>
                  <div className="action-row">
                    <span className="meta-pill">{legacyState(call.status, q)}</span>
                    {call.latency_ms != null && <span className="meta-pill">{call.latency_ms} ms</span>}
                  </div>
                </div>
              ))}
            </article>
          ))}
        </div>
      )}

      <div className="case-materials" hidden={activeTab !== 'attachments'}>
          <div className="card" id="case-upload-files" tabIndex={-1}>
            <h2 className="card-title">{t('caseDetail.attachmentsTab.uploadTitle')}</h2>
            <button type="button" className="btn btn-secondary" onClick={()=>setActiveTab('modules')}>{q('查看已归档文献与模块','View saved papers and modules')}</button>
            <FileUpload caseId={caseId} transfers={transfers} />
            <p className="muted">{t('caseDetail.attachmentsTab.formats')}</p>
            <ResearchWorkspace caseId={caseId} active={activeTab === 'attachments'} attachments={attachments} refreshFiles={filesRecord.refresh}
              onPreview={openFiles} onAsk={askWithFiles} onUpload={focusUpload} />
          </div>
          <ReadStatus record={filesRecord} label={q('实验资料','project files')} />
          <BeamStudy key={caseId} caseId={caseId} files={attachments} refreshToken={artifactVersion}
            onAddFiles={focusUpload}
            onUseFit={fit=>{setActiveTab('plan');composerActions.current?.useFit(fit);}}/>
          <ArchiveList key={'archive-'+archiveVisit.key} files={attachments} initialId={archiveVisit.fileId} label={t('caseDetail.archivedFiles')}>{attachment => (
            <div key={attachment.id} id={'case-file-'+attachment.id} className="card attachment-row">
              <div>
                <strong>{attachment.relative_path || attachment.filename}</strong>
                <p className="muted">#{attachment.id} · {legacyReadMode(attachment.read_mode, q) || attachment.file_type} · {new Date(attachment.uploaded_at).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN')}</p>
              </div>
              <div className="action-row">
                <button className="btn btn-secondary" aria-expanded={previewId === attachment.id} onClick={() => setPreviewId(previewId === attachment.id ? null : attachment.id)}>{previewId === attachment.id ? q("收起", "Collapse") : q("查看原件信息", "View original file details")}</button>
                <button type="button" className="btn btn-secondary" onClick={()=>{
                  setActiveTab('plan');composerActions.current?.useOriginal(attachment);
                }}>{q("用整份原件计算", "Use entire original file for calculation")}</button>
                {attachment.read_mode === 'image' && (
                  <button
                    className="btn btn-primary"
                    disabled={analyzingAttachment === attachment.id}
                    onClick={() => handleAnalyzeAttachment(attachment.id)}
                  >
                    {analyzingAttachment === attachment.id ? t('caseDetail.attachmentsTab.analyzing') : t('caseDetail.attachmentsTab.analyzeImage')}
                  </button>
                )}
                <a href={`${API_BASE_URL}/api/attachments/${attachment.id}`} className="btn btn-secondary" target="_blank" rel="noreferrer">{t('common.download')}</a>
                <RemoveOriginal file={attachment} onDeleted={id => {
                  localReceipts.current.delete(id);
                  setSelectedFileIds(previous => previous.filter(fileId => fileId !== id));
                  setAttachments(previous => previous.filter(file => file.id !== id));
                  filesRecord.refresh();
                }} />
              </div>
              {attachment.index_note && <p className="field-note">{attachment.index_note}</p>}
              {previewId === attachment.id && <><FilePreview key={attachment.id+'-'+previewRequest} file={attachment} caseId={caseId} onQuote={quoteFile} selections={fileSelections}
                onUseSelection={source=>{setActiveTab('plan');composerActions.current?.useMeasurement(source);}}/>
                <button type="button" className="btn btn-secondary" onClick={()=>quoteFile('关于这份原件：\n',attachment.id)}>{t('caseDetail.quoteOriginal')}</button>
                <StudyUsage caseId={caseId} fileId={attachment.id} onOpen={(...args)=>{setActiveTab('plan');composerActions.current?.openStudy(...args);}}/></>}
            </div>
          )}</ArchiveList>
        </div>
    </div>
  );
}

export default function CaseDetailRoute() {
  const { id } = useParams();
  return <CaseDetail key={id} />;
}
