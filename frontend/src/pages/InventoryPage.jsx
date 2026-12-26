import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { inventoryApi, inventoryCategoryLabels } from '../api/inventory';
import { useLanguage, useUiText } from '../LanguageContext';
import ComponentEditor, { crystalDescription } from '../components/ComponentEditor';
import ReturnLoanDialog from '../components/ReturnLoanDialog';
import InventoryImportReview from '../components/InventoryImportReview';
import {createLatestRead} from '../components/latestRead';

function coatingChip(coating) {
  const range = coating.wl_min_nm === coating.wl_max_nm
    ? `${coating.wl_min_nm}`
    : `${coating.wl_min_nm}-${coating.wl_max_nm}`;
  const value = coating.value_pct != null
    ? ` ${coating.value_type}${coating.comparator}${coating.value_pct}%`
    : '';
  return `${coating.surface}: ${coating.function}@${range}${value}`;
}

function InventoryPage() {
  const { t, te } = useLanguage();
  const ui=useUiText();
  const [searchParams] = useSearchParams();
  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(true);
  const [error, setError] = useState(null);
  const [importReport, setImportReport] = useState(null);
  const [itemReads] = useState(createLatestRead);
  const [appliedFilters,setAppliedFilters]=useState(null);
  const [itemsError,setItemsError]=useState('');
  const [filters, setFilters] = useState({ category: '', wavelengthNm: '', functionName: '' });
  const [nameQuery, setNameQuery] = useState(searchParams.get('search') || '');
  const [showReview, setShowReview] = useState(false);
  const [matchForm, setMatchForm] = useState({
    mode: 'coating',                     // coating = 镜片镀膜需求, crystal = 非线性晶体切角需求
    wavelength: '1064', functionName: 'HR', roc: '', minD: '', minR: '',
    lambda1: '1064', lambda2: '', pmType: '', crystalMat: '',
  });
  const [matchResult, setMatchResult] = useState(null);
  const [curvatureKind,setCurvatureKind]=useState('any');
  const [matching, setMatching] = useState(false);
  const [sources, setSources] = useState([]);
  const [sourcesError,setSourcesError]=useState('');
  const [loans, setLoans] = useState([]);
  const [loansError, setLoansError] = useState(''), [loadingLoans, setLoadingLoans] = useState(true);
  const [returningLoan, setReturningLoan] = useState(null);
  const [editorItem, setEditorItem] = useState(undefined);
  const [savedNotice, setSavedNotice] = useState('');
  const [workflow,setWorkflow]=useState('browse');

  const savedComponent = async item => {
    setEditorItem(undefined);
    setSavedNotice([`已保存到元件库 · #${item.id} ${item.name}`, `Saved to inventory · #${item.id} ${item.name}`]);
    const emptyFilters = { category: '', wavelengthNm: '', functionName: '' };
    setFilters(emptyFilters); setShowReview(false); setNameQuery(item.name);
    await Promise.all([loadItems({...emptyFilters,nameQuery:item.name}, false), loadSources()]);
  };

  useEffect(() => { loadItems(); loadSources(); loadLoans(); return ()=>itemReads.cancel(); }, []);

  const loadSources = async () => {
    try {
      setSources(await inventoryApi.listSources());
      setSourcesError('');
    } catch(cause) {
      setSourcesError(cause.message);
    }
  };

  const loadLoans = async () => {
    setLoadingLoans(true);
    try {
      setLoans(await inventoryApi.listLoans({ openOnly: true }));
      setLoansError('');
    } catch (cause) { setLoansError([`借用记录读取失败，当前借用状态未知：${cause.message}`, `Failed to load loan records; current loan status unknown: ${cause.message}`]); }
    finally { setLoadingLoans(false); }
  };

  // Who currently holds each item, so the row can offer the right action.
  const loansByItem = loans.reduce((acc, loan) => {
    (acc[loan.item_id] = acc[loan.item_id] || []).push(loan);
    return acc;
  }, {});

  const refresh = () => Promise.all([loadItems(), loadLoans()]);

  const handleBorrow = async (item) => {
    const borrower = window.prompt(t('inventoryPage.borrowWho'));
    if (!borrower || !borrower.trim()) return;
    const purpose = window.prompt(t('inventoryPage.borrowPurpose'));
    if (purpose === null) return;
    try {
      await inventoryApi.borrow(item.id, { borrower_name: borrower.trim(), quantity: 1, purpose });
      await refresh();
    } catch (err) {
      setError(t('inventoryPage.borrowFailed') + err.message);
    }
  };

  const handleReturn = async (loan, payload) => {
    await inventoryApi.returnLoan(loan.id, payload);
    setReturningLoan(null); setSavedNotice([`借用记录 #${loan.id} 已归还，历史记录已保留。`, `Loan #${loan.id} returned; history preserved.`]);
    await refresh();
  };

  const handleMarkCondition = async (item) => {
    const isDamaged = (item.effective_condition || item.condition) === 'damaged';
    if (isDamaged) {
      if (!window.confirm(t('inventoryPage.confirmClearDamage'))) return;
      try {
        await inventoryApi.setCondition(item.id, { condition: null });
        await refresh();
      } catch (err) {
        setError(t('inventoryPage.conditionFailed') + err.message);
      }
      return;
    }
    const note = window.prompt(t('inventoryPage.damageNote'));
    if (note === null) return;
    try {
      await inventoryApi.setCondition(item.id, { condition: 'damaged', note: note || undefined });
      await refresh();
    } catch (err) {
      setError(t('inventoryPage.conditionFailed') + err.message);
    }
  };

  const handleDeleteSource = async (sourceFile) => {
    if (!window.confirm(t('inventoryPage.confirmClearSource'))) return;
    try {
      await inventoryApi.clearItems(sourceFile);
      await Promise.all([loadItems(), loadSources(), loadLoans()]);
    } catch (err) {
      setError(t('inventoryPage.deleteFailed') + err.message);
    }
  };

  const loadItems = async (override = {}, reviewFlag = showReview) => {
    setLoadingItems(true);
    setItemsError('');
    const merged = { ...filters, nameQuery:nameQuery.trim(), ...override };
    await itemReads.run(()=>inventoryApi.listItems({
        category: merged.category || undefined,
        nameQuery: merged.nameQuery,
        wavelengthNm: merged.wavelengthNm ? Number(merged.wavelengthNm) : undefined,
        functionName: merged.functionName || undefined,
        needsReview: reviewFlag,
        limit: 500,
      }), {success:data=>{setItems(data);setAppliedFilters({...merged, review:reviewFlag});},
        failure:err=>setItemsError(t('inventoryPage.loadFailed')+err.message), settled:()=>setLoadingItems(false)});
  };

  const imported = async report => {
    setImportReport(report);
    await Promise.all([loadItems(), loadSources(), loadLoans()]);
  };

  const handleMatch = async (event) => {
    event.preventDefault();
    setMatching(true);
    setError(null);
    try {
      let requirement;
      if (matchForm.mode === 'crystal') {
        // Cut-angle requirement: the evaluator computes the phase-match angle
        // for each crystal's own material and compares it with the label.
        const l1 = Number(matchForm.lambda1);
        if (!matchForm.lambda1.trim() || Number.isNaN(l1) || l1 <= 100) {
          setError(t('inventoryPage.badLambda'));
          setMatching(false);
          return;
        }
        const pm = { lambda1_nm: l1 };
        if (matchForm.lambda2.trim()) {
          const l2 = Number(matchForm.lambda2);
          if (Number.isNaN(l2) || l2 <= 100) {
            setError(t('inventoryPage.badLambda'));
            setMatching(false);
            return;
          }
          pm.lambda2_nm = l2;
        }
        if (matchForm.pmType) pm.pm_type = matchForm.pmType;
        if (matchForm.crystalMat) pm.crystal = matchForm.crystalMat;
        requirement = { role: 'ui crystal match', phase_match: pm };
      } else {
        const surface = { wavelength_nm: Number(matchForm.wavelength), function: matchForm.functionName };
        // A reflectivity floor turns "HR" from a label into a hard判定:
        // R=85% nominal vs min_R_pct=99.5 → below_spec, exactly as documented.
        if (matchForm.minR.trim() && !Number.isNaN(Number(matchForm.minR))) {
          surface.min_R_pct = Number(matchForm.minR);
        }
        requirement = {
          role: 'ui match',
          surfaces: [surface],
        };
        const rawRoc = matchForm.roc.trim().toLowerCase();
        if (rawRoc) {
          if (['flat', '平镜', '平', 'inf', '无限', '平面'].includes(rawRoc)) {
            requirement.roc_mm = 'flat';
          } else if (!Number.isNaN(Number(rawRoc))) {
            requirement.roc_mm = Number(rawRoc);
          } else {
            setError(t('inventoryPage.badRoc'));
            setMatching(false);
            return;
          }
        }
        if (matchForm.minD.trim()) requirement.min_diameter_mm = Number(matchForm.minD);
      }
      const result = await inventoryApi.match(requirement);
      setMatchResult(result);
    } catch (err) {
      setError(t('inventoryPage.matchFailed') + err.message);
    } finally {
      setMatching(false);
    }
  };

  const geometry = (item) => {
    if (item.roc_is_flat) return t('inventoryPage.flat');
    const parts = [];
    if (item.roc_mm != null) parts.push(`R=${item.roc_mm}mm`);
    if (item.focal_length_mm != null) parts.push(`F=${item.focal_length_mm}mm`);
    if (item.diameter_mm != null) parts.push(`D=${item.diameter_mm}mm`);
    if (item.dimensions) parts.push(item.dimensions);
    return parts.join(' · ') || '-';
  };
  const visibleItems=items;
  const filtered=Boolean(appliedFilters && Object.values(appliedFilters).some(Boolean));
  const clearFilters=()=>{const next={category:'',wavelengthNm:'',functionName:''};setFilters(next);setShowReview(false);setNameQuery('');loadItems({...next,nameQuery:''},false);};

  return (
    <div>
      <div className="detail-header">
        <div>
          <h1>{t('inventoryPage.title')}</h1>
          <p className="muted">{t('inventoryPage.subtitle')}</p>
        </div>
        <button className="btn btn-primary" onClick={() => { setEditorItem(null); setSavedNotice(''); }}>{ui('＋ 新增元件','＋ New Component')}</button>
      </div>

      {error && <div className="error">{error}</div>}
      {loansError && <div className="error" role="alert">{Array.isArray(loansError) ? ui(...loansError) : loansError}<button className="btn btn-secondary" onClick={loadLoans}>{ui('重试读取借用记录','Retry loading loans')}</button></div>}
      {returningLoan && <ReturnLoanDialog loan={returningLoan} onReturn={handleReturn} onClose={() => setReturningLoan(null)} />}
      {savedNotice && <p className="component-success" role="status">{Array.isArray(savedNotice) ? ui(...savedNotice) : savedNotice}</p>}
      {editorItem !== undefined && <ComponentEditor key={editorItem?.id || 'new'} item={editorItem} onSaved={savedComponent} onCancel={() => setEditorItem(undefined)} />}
      <nav className="tab-row" aria-label={ui('元件库工作方式','Inventory workflow')}>
        {[['browse','查看库存','Browse stock'],['import','导入清单','Import workbook'],['match','按需求匹配','Match requirements']].map(([key,zh,en])=><button key={key} type="button"
          className={workflow===key?'tab active':'tab'} aria-pressed={workflow===key} onClick={()=>setWorkflow(key)}>{ui(zh,en)}</button>)}
      </nav>

      <div hidden={workflow==='browse'}>
        <div className="card" hidden={workflow!=='import'}>
          <h2 className="card-title">{t('inventoryPage.importTitle')}</h2>
          {sourcesError && <p className="error" role="alert">{ui('批次目录读取失败：','Failed to load import batches: ')}{sourcesError} <button type="button" onClick={loadSources}>{ui('重新读取批次','Reload batches')}</button></p>}
          <InventoryImportReview sources={sources} onImported={imported}/>
          {importReport && (
            <div className="stat-row">
              <div className="stat-chip"><span className="stat-label">{t('inventoryPage.importedItems')}</span><span className="stat-value">{importReport.imported}</span></div>
              <div className="stat-chip"><span className="stat-label">{t('inventoryPage.coatingBands')}</span><span className="stat-value">{importReport.coating_bands}</span></div>
              <div className="stat-chip"><span className="stat-label">{t('inventoryPage.needsReview')}</span><span className="stat-value">{importReport.needs_review + importReport.partial}</span></div>
            </div>
          )}
          {sources.length > 0 && (
            <div style={{ marginTop: '0.75rem' }}>
              <h3>{t('inventoryPage.sourcesTitle')}</h3>
              {sources.map((source) => (
                <div key={source.source_file} className="source-row">
                  <span>{source.source_file} · {source.items}</span>
                  <button className="btn btn-danger" type="button" onClick={() => handleDeleteSource(source.source_file)}>
                    {t('inventoryPage.deleteSource')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <form className="card" onSubmit={handleMatch} hidden={workflow!=='match'}>
          <h2 className="card-title">{t('inventoryPage.matchTitle')}</h2>
          <p className="muted">{t('inventoryPage.matchHint')}</p>
          <div className="input-row">
            <label>
              {t('inventoryPage.reqMode')}
              <select value={matchForm.mode} onChange={(e) => setMatchForm({ ...matchForm, mode: e.target.value })}>
                <option value="coating">{t('inventoryPage.modeCoating')}</option>
                <option value="crystal">{t('inventoryPage.modeCrystal')}</option>
              </select>
            </label>
          </div>
          {matchForm.mode === 'coating' ? (
            <>
              <div className="input-row">
                <label>
                  {t('inventoryPage.reqWavelength')}
                  <input value={matchForm.wavelength} onChange={(e) => setMatchForm({ ...matchForm, wavelength: e.target.value })} />
                </label>
                <label>
                  {t('inventoryPage.reqFunction')}
                  <select value={matchForm.functionName} onChange={(e) => setMatchForm({ ...matchForm, functionName: e.target.value })}>
                    <option value="HR">HR</option>
                    <option value="AR">AR</option>
                    <option value="HT">HT</option>
                    <option value="PR">PR</option>
                  </select>
                </label>
              </div>
              <div className="input-row">
                <label>
                  {t('inventoryPage.reqRoc')}
                  <select aria-label={ui('曲率条件','Curvature condition')} value={curvatureKind} onChange={event=>{setCurvatureKind(event.target.value);setMatchForm({...matchForm,roc:event.target.value==='flat'?'flat':''});}}>
                    <option value="any">{ui('不限曲率','Any curvature')}</option><option value="flat">{ui('平面镜','Flat mirror')}</option><option value="curved">{ui('指定曲率半径','Specify radius R')}</option></select>
                  {curvatureKind==='curved' && <input aria-label={ui('指定曲率半径 / mm','Specified radius of curvature / mm')} type="number" step="any" required value={matchForm.roc}
                    onChange={event=>setMatchForm({...matchForm,roc:event.target.value})} placeholder={ui('曲率半径 / mm','Radius R / mm')}/>}
                </label>
                <label>
                  {t('inventoryPage.reqMinD')}
                  <input value={matchForm.minD} onChange={(e) => setMatchForm({ ...matchForm, minD: e.target.value })} placeholder="12.7" />
                </label>
                <label>
                  {t('inventoryPage.reqMinR')}
                  <input value={matchForm.minR} onChange={(e) => setMatchForm({ ...matchForm, minR: e.target.value })} placeholder="99.5" title={t('inventoryPage.reqMinRHint')} />
                </label>
              </div>
              <p className="muted">{t('inventoryPage.reqMinRHint')}</p>
            </>
          ) : (
            <>
              <div className="input-row">
                <label>
                  {t('inventoryPage.reqLambda1')}
                  <input value={matchForm.lambda1} onChange={(e) => setMatchForm({ ...matchForm, lambda1: e.target.value })} placeholder="1064" />
                </label>
                <label>
                  {t('inventoryPage.reqLambda2')}
                  <input value={matchForm.lambda2} onChange={(e) => setMatchForm({ ...matchForm, lambda2: e.target.value })} placeholder={t('inventoryPage.reqLambda2Hint')} />
                </label>
              </div>
              <div className="input-row">
                <label>
                  {t('inventoryPage.reqPmType')}
                  <select value={matchForm.pmType} onChange={(e) => setMatchForm({ ...matchForm, pmType: e.target.value })}>
                    <option value="">{t('inventoryPage.pmAuto')}</option>
                    <option value="I">I</option>
                    <option value="II">II</option>
                  </select>
                </label>
                <label>
                  {t('inventoryPage.reqCrystalMat')}
                  <select value={matchForm.crystalMat} onChange={(e) => setMatchForm({ ...matchForm, crystalMat: e.target.value })}>
                    <option value="">{t('inventoryPage.anyMaterial')}</option>
                    <option value="lbo">LBO</option>
                    <option value="bbo">BBO</option>
                    <option value="bibo">BIBO</option>
                    <option value="ktp">KTP</option>
                  </select>
                </label>
              </div>
              <p className="muted">{t('inventoryPage.crystalMatchHint')}</p>
            </>
          )}
          <button className="btn btn-primary" type="submit" disabled={matching}>
            {matching ? t('inventoryPage.matching') : t('inventoryPage.matchBtn')}
          </button>
        </form>
      </div>

      {workflow==='match' && matchResult && (
        <div className="card">
          <h2 className="card-title">{t('inventoryPage.verdictTitle')}</h2>
          <p className="result-summary">{matchResult.summary}</p>
          {matchResult.candidates.map((c) => (
            <div key={c.item_id} className="source-row">
              <div>
                <strong>#{c.item_id} {c.name}</strong>
                <p className="muted">{c.raw_spec}</p>
                {c.parameters?.cut_angle && (
                  <p className="muted">
                    ∠ {t('inventoryPage.cutAngle')}
                    [{['design_match', 'maybe_usable', 'unknown', 'off', 'material_mismatch'].includes(c.parameters.cut_angle.status)
                      ? t(`inventoryPage.cutStatus.${c.parameters.cut_angle.status}`)
                      : c.parameters.cut_angle.status}]
                    ：{c.parameters.cut_angle.detail}
                  </p>
                )}
                {(c.must_measure || []).length > 0 && (
                  <p className="muted">⚠ {t('caseDetail.modulesTab.mustMeasure')}: {c.must_measure.join('；')}</p>
                )}
              </div>
              <span className={`meta-pill ${c.frontier ? 'pill-frontier' : ''}`}>
                {c.frontier ? t('caseDetail.modulesTab.frontier') : t('caseDetail.modulesTab.eligible')}
              </span>
            </div>
          ))}
          {Object.keys(matchResult.rejection_reasons || {}).length > 0 && (
            <div>
              <h3>{t('caseDetail.modulesTab.matchRejected')}</h3>
              <div className="stat-row">
                {Object.entries(matchResult.rejection_reasons).map(([reason, count]) => (
                  <div key={reason} className="stat-chip"><span className="stat-label">{reason}</span><span className="stat-value">×{count}</span></div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div hidden={workflow!=='browse'}><div className="card">
        <h2 className="card-title">{t('inventoryPage.filterTitle')}</h2>
        <form className="input-row" onSubmit={event=>{event.preventDefault();loadItems();}}>
          <label>
            {t('inventoryPage.category')}
            <select value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value })}>
              <option value="">{t('inventoryPage.anyCategory')}</option>
              {Object.entries(inventoryCategoryLabels).map(([key,label]) => <option key={key} value={key}>{t('inventoryPage.'+label)}</option>)}
            </select>
          </label>
          <label>
            {t('inventoryPage.wavelength')}
            <input value={filters.wavelengthNm} onChange={(e) => setFilters({ ...filters, wavelengthNm: e.target.value })} placeholder="1064" />
          </label>
          <label>
            {t('inventoryPage.functionLabel')}
            <select value={filters.functionName} onChange={(e) => setFilters({ ...filters, functionName: e.target.value })}>
              <option value="">{t('inventoryPage.anyFunction')}</option>
              <option value="HR">HR</option>
              <option value="AR">AR / HT</option>
              <option value="PR">PR</option>
            </select>
          </label>
          <label>
            {t('inventoryPage.nameFilter')}
            <input value={nameQuery} maxLength={180} onChange={(e) => setNameQuery(e.target.value)} placeholder={ui('拉曼 / SESAM …','Raman / SESAM …')} />
          </label>
          <button className="btn btn-primary" type="submit">{t('inventoryPage.searchBtn')}</button>
        </form>
        <label className="checkbox-row">
          <input type="checkbox" checked={showReview}
            onChange={(e) => { setShowReview(e.target.checked); loadItems({}, e.target.checked); }} />
          {t('inventoryPage.reviewQueueTitle')}
        </label>
      </div>

      <div className="card">
        {appliedFilters && <p className="muted">{ui('下方结果条件：','Showing results for: ')}{appliedFilters.category?t('inventoryPage.'+inventoryCategoryLabels[appliedFilters.category]):ui('全部类别','All categories')} ·{' '}
          {appliedFilters.wavelengthNm?appliedFilters.wavelengthNm+' nm':ui('不限波长','Any wavelength')} · {appliedFilters.functionName || ui('不限功能','Any function')} · {appliedFilters.review?ui('仅待复核','Review needed'):ui('全部解析状态','Any parse status')}
          {appliedFilters.nameQuery && (ui(' · 名称含「',' · Name contains “')+appliedFilters.nameQuery+ui('」','”'))}
          {JSON.stringify({...filters,nameQuery:nameQuery.trim(),review:showReview})!==JSON.stringify(appliedFilters) && ui('。填写中的条件尚未应用，请点击筛选。','. Apply the current filters to update these results.')}</p>}
        {itemsError && <p className="error" role="alert">{itemsError}{appliedFilters && ui(' 下方保留上次成功读取的结果。',' Showing previously loaded results below.')} <button type="button" onClick={()=>loadItems()}>{ui('重试当前筛选','Retry current filter')}</button></p>}
        <p className="muted">{t('inventoryPage.totalItems')} {visibleItems.length} {t('inventoryPage.itemsUnit')}</p>
        {items.length >= 500 && <div className="disclaimer">{t('inventoryPage.truncated')}</div>}
        {loadingItems ? <p role="status">{t('common.loading')}</p> : !appliedFilters ? null : visibleItems.length === 0 ? (
          filtered ? <p>{ui('当前条件下没有匹配元件。','No matching components for current filters.')}<button type="button" className="btn btn-secondary" onClick={clearFilters}>{ui('清除筛选并查看库存','Clear filters & browse stock')}</button></p>
            : <p>{ui('库存中还没有元件。','No components in inventory yet.')}<button type="button" className="btn btn-secondary" onClick={()=>setWorkflow('import')}>{ui('导入清单','Import workbook')}</button>
              <button type="button" className="btn btn-secondary" onClick={()=>setEditorItem(null)}>{ui('新增元件','New component')}</button></p>
        ) : (
          <div className="table-scroll">
          <table className="mini-table wide">
            <thead>
              <tr>
                <th>{t('inventoryPage.colName')}</th>
                <th>{t('inventoryPage.colGeometry')}</th>
                <th>{t('inventoryPage.colCoatings')}</th>
                <th className="num">{t('inventoryPage.colQty')}</th>
                <th>{t('inventoryPage.colLocation')}</th>
                <th>{t('inventoryPage.colLoan')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                <tr key={item.id} className={item.parse_confidence !== 'parsed' ? 'row-review' : ''}>
                  <td className="name-cell"><strong>{item.name}</strong>
                    {item.crystal_spec && <p className="component-inventory-summary">{crystalDescription(item, ui)}<br />{ui('端面：','End faces: ')}{(!item.crystal_spec.coating_note || item.crystal_spec.coating_note === '未知') ? ui('待核实','Unverified') : item.crystal_spec.coating_note}</p>}
                    {Object.hasOwn(inventoryCategoryLabels,item.category) && <button className="btn btn-secondary btn-tiny" onClick={() => { setEditorItem(item); setSavedNotice(''); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>{ui('编辑参数','Edit specs')}</button>}
                    {(item.effective_condition || item.condition) !== 'ok' && (
                      <span className="meta-pill">{te(item.effective_condition || item.condition)}</span>
                    )}
                    {item.condition_manual && (
                      <span className="meta-pill" title={item.condition_note || ''}>
                        {t('inventoryPage.manualMark')}
                      </span>
                    )}
                  </td>
                  <td>{geometry(item)}</td>
                  <td>
                    {(item.coatings || []).slice(0, 4).map((coating) => (
                      <span key={coating.id} className="meta-pill">{coatingChip(coating)}</span>
                    ))}
                    {(item.coatings || []).length > 4 && <span className="muted">+{item.coatings.length - 4}</span>}
                  </td>
                  <td className="num">
                    {item.available_qty != null && item.available_qty !== item.quantity
                      ? `${item.available_qty} / ${item.quantity}`
                      : item.quantity}
                  </td>
                  <td>{item.location || '-'}</td>
                  <td className="loan-cell">
                    {(loansByItem[item.id] || []).map((loan) => (
                      <span key={loan.id} className="loan-line">
                        <span className="meta-pill">{loan.borrower_name} ×{loan.quantity}</span>
                        <button className="btn btn-secondary btn-tiny"
                          disabled={loadingLoans || Boolean(loansError)} onClick={() => setReturningLoan(loan)}>
                          {t('inventoryPage.returnBtn')}
                        </button>
                      </span>
                    ))}
                    {(item.available_qty == null || item.available_qty > 0)
                      && (item.effective_condition || item.condition) !== 'damaged' && (
                      <button className="btn btn-secondary btn-tiny"
                        disabled={loadingLoans || Boolean(loansError)} onClick={() => handleBorrow(item)}>
                        {t('inventoryPage.borrowBtn')}
                      </button>
                    )}
                    <button className="btn btn-secondary btn-tiny"
                      onClick={() => handleMarkCondition(item)}>
                      {(item.effective_condition || item.condition) === 'damaged'
                        ? t('inventoryPage.clearDamage') : t('inventoryPage.markDamaged')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}

export default InventoryPage;
