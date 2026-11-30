import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { casesApi } from '../api/cases';
import { designApi } from '../api/design';
import './DesignWorkspace.css';
import OpticalAnalysis from './OpticalAnalysis';
import DesignBasis from './DesignBasis';
import {useErrorText, useLanguage, useUiText} from '../LanguageContext';
import {legacyChartMarker, legacyDiagnostic} from './legacyLabels';

function useDesignDisplay() {
  const q = useUiText();
  const {lang} = useLanguage();
  const locale = lang === 'en' ? 'en-US' : 'zh-CN';
  const fmt = (value, digits = 2) => value == null
    ? q('待补参数', 'Input required')
    : Number(value).toLocaleString(locale, {maximumFractionDigits: digits});
  const mirrorText = radius => radius == null
    ? q('平面', 'Flat')
    : q(`凹面 R${fmt(radius, 0)} mm`, `Concave R${fmt(radius, 0)} mm`);
  const sourceLabels = {
    image_reading: q('图片读取 · 请核对', 'Read from image · verify'),
    file_quote: q('原件摘录', 'Excerpt from original'),
    user_constraint: q('手工指定', 'Manually set'),
    user_stated: q('用户陈述', 'User statement'),
  };
  return {q, locale, fmt, mirrorText, sourceLabels};
}

function valueText(fact, q) {
  const choices = {
    fiber: q('光纤输出', 'Fiber output'),
    linear: q('直线腔', 'Linear cavity'),
    true: q('是', 'Yes'),
    false: q('否', 'No'),
  };
  const value = Array.isArray(fact.value)
    ? fact.value.join(' / ')
    : Object.hasOwn(choices, fact.value) ? choices[fact.value] : fact.value;
  return `${value} ${fact.unit || ''}`;
}

function Layout({ candidate }) {
  const {q,fmt} = useDesignDisplay();
  const nodes = candidate.positions.filter(p => !['active', 'pump_focus'].includes(p.id));
  return <div className="design-path" aria-label={q("全光路元件顺序", "Full optical path in component order")}>{nodes.map((p, index) => <React.Fragment key={p.id}>
    {index > 0 && <span className="design-path-arrow">→</span>}
    <div className={`design-path-node ${p.z_mm == null ? 'pending' : ''}`}><span>{String(index + 1).padStart(2, '0')}</span><strong>{legacyChartMarker(p.name, q)}</strong><small>{p.z_mm == null ? q("位置待补参数", "Position required") : `z ${fmt(p.z_mm)} mm`}</small></div>
  </React.Fragment>)}</div>;
}

function Constraints({ facts, inventory, patch, onChange, disabled, policy, onPolicyChange }) {
  const q = useUiText();
  const val = key => Object.hasOwn(patch, key) ? patch[key] ?? '' : facts?.[key]?.value ?? '';
  const update = (key, value) => onChange(prev => ({ ...prev, [key]: value }));
  return <details className="design-constraints"><summary>{q("已有元件 / 固定位置 / 设计约束", "Existing optics, fixed positions and constraints")}{Object.keys(patch).length ? q(" · 有待计算修改", " · Edits await recalculation") : ''}</summary>
    <label>{q("缺少参数时", "When inputs are missing")}<select value={policy} onChange={e => onPolicyChange(e.target.value)} disabled={disabled}>
      <option value="evidence_only">{q("保留未知值，计算已有数据支持的结果", "Leave unknown inputs blank and calculate from available evidence")}</option>
      <option value="exploratory">{q("允许用明确标出的设计假设比较方案", "Compare options under explicitly labeled assumptions")}</option>
    </select></label>
    <p>{q("可锁定已装好的器件。坐标相对 M1 镀膜面，泵浦侧为负值。", "Installed optics can be locked. Coordinates are relative to the M1 coated surface, negative toward the pump.")}</p>
    {[['collimator', q("准直镜", "Collimator"), 'lens'], ['focus_lens', q("聚焦镜", "Focusing lens"), 'lens'], ['crystal', q("增益晶体", "Gain crystal"), 'gain_crystal'], ['M1', q("输入镜 M1", "Input mirror M1"), 'mirror'], ['M2', q("输出镜 M2", "Output mirror M2"), 'mirror']].map(([role, label, category]) => <label key={role}>{label} {q("· 库存绑定", "· Inventory binding")}<select aria-label={q(`${label}库存绑定`, `${label} inventory binding`)} disabled={disabled} value={val(`${role}_inventory_id`)} onChange={e => update(`${role}_inventory_id`, e.target.value ? Number(e.target.value) : null)}><option value="">{q("自动选型 / 使用对话中的已有器件", "Select automatically or use existing optics from the conversation")}</option>{inventory.filter(i => i.category === category).map(i => <option key={i.id} value={i.id} disabled={i.condition === 'damaged' || i.available_quantity < 1}>#{i.id} {i.name} {q("· 可用", "· Available")} {i.available_quantity}</option>)}</select></label>)}
    {!inventory.length && <small>{q("元件库当前为空；已有器件可直接在对话中描述。", "Inventory is empty. Describe existing optics in the conversation.")}<Link to="/inventory">{q("导入元件库 →", "Import inventory →")}</Link></small>}
    <div className="design-constraint-grid">{[
      ['crystal_front_mm', q("M1 → 晶体前端面 / mm", "M1 to crystal front face / mm")], ['output_gap_mm', q("晶体后端面 → M2 / mm", "Crystal rear face to M2 / mm")],
      ['input_roc_mm', q("固定 M1 曲率 R / mm", "Fixed M1 radius R / mm")], ['output_roc_mm', q("固定 M2 曲率 R / mm", "Fixed M2 radius R / mm")], ['oc_transmission_pct', q("固定输出镜 T / %", "Fixed output coupler T / %")],
      ['pump_focus_depth_mm', q("焦点距晶体前端面 / mm", "Focus depth from crystal front face / mm")], ['target_mode_radius_um', q("目标模半径 / μm", "Target mode radius / μm")],
      ['collimator_f_mm', q("准直镜实测 f / mm", "Measured collimator f / mm")], ['focus_f_mm', q("聚焦镜 f / mm", "Focusing lens f / mm")],
      ['focus_lens_z_mm', q("固定聚焦镜 z / mm", "Fixed focusing lens z / mm")], ['collimator_z_mm', q("固定准直镜 z / mm", "Fixed collimator z / mm")], ['source_z_mm', q("固定光纤端 z / mm", "Fixed fiber end z / mm")],
      ['min_output_gap_mm', q("M2 最小间隙 / mm", "Minimum M2 gap / mm")], ['max_output_gap_mm', q("M2 最大间隙 / mm", "Maximum M2 gap / mm")],
    ].map(([key, label]) => <label key={key}>{label}<input type="number" step="any" aria-label={label} disabled={disabled} placeholder={q("未指定", "Unspecified")} value={val(key)} onChange={e => update(key, e.target.value === '' ? null : Number(e.target.value))} /></label>)}</div>
    <label className="design-check"><input type="checkbox" disabled={disabled} checked={Boolean(val('input_mirror_near_crystal'))} onChange={e => update('input_mirror_near_crystal', e.target.checked)} />{q("希望输入镜靠近晶体", "Prefer the input mirror near the crystal")}</label>
  </details>;
}

function Bom({ items }) {
  const {q,fmt} = useDesignDisplay();
  return <div className="design-bom">{items.map(item => <article key={item.role}>
    <div className="design-card-heading"><h4>{item.role === 'M1' ? q("输入腔镜 M1", "Input mirror M1") : q("输出耦合镜 M2", "Output coupler M2")}</h4><span className={`design-pill ${item.status === 'in_stock' ? 'good' : 'warn'}`}>{{ in_stock: q("有规格匹配库存", "Matching stock"), verify_or_buy: q("库存待核验 / 采购", "Verify stock or procure"), purchase: q("采购缺口", "To be procured"), owned: q("已拥有 · 保留实物", "Owned · Retain existing part") }[item.status]}</span></div>
    <p>{item.spec}</p>{item.coating_basis && <small>{item.coating_basis}</small>}<p>{q("有效通光口径 ≥", "Clear aperture ≥")} {fmt(item.min_clear_aperture_mm)} mm</p>
    {item.role === 'M2' && <p>{q("透过率：", "Transmittance:")}{item.transmission_pct != null ? `${item.transmission_pct}%` : item.transmission_candidates_pct?.length ? q(`${item.transmission_candidates_pct.join(' / ')}% 场景待比较（实物未知）`, `${item.transmission_candidates_pct.join(' / ')}% · Scenarios to compare (actual optic unspecified)`) : q("尚未指定", "Unspecified")}</p>}
    {item.matched.map(part => <div className="design-stock" key={part.id}><Link to={`/inventory?search=${encodeURIComponent(part.name)}`}>{part.name}</Link><small>{q("可用", "Available")} {part.available_quantity} · {part.location || q("库位未填", "No location recorded")}</small><p>{part.raw_spec}</p></div>)}
    {!!item.needs_verification.length && <details><summary>{q(`待核验库存（${item.counts.needs_verification}）`, `Stock needing verification (${item.counts.needs_verification})`)}</summary>{item.needs_verification.map(part => <div className="design-stock" key={part.id}><strong>{part.name}</strong><p>{part.unknowns.join('；')}</p><small>{part.raw_spec}</small></div>)}</details>}
    {!!item.rejected.length && <details><summary>{q(`已排除库存（${item.counts.rejected}）`, `Excluded stock (${item.counts.rejected})`)}</summary>{item.rejected.map(part => <p key={part.id}>{part.name}：{part.reasons.join('；')}</p>)}</details>}
  </article>)}</div>;
}

export default function DesignWorkspace({ caseData, savedOnly = false, onAsk, openingRevision, openingRow, openingTarget }) {
  const {q,fmt,mirrorText,sourceLabels,locale} = useDesignDisplay();
  const errorText = useErrorText();
  const [state, setState] = useState(null);
  const [revisionId, setRevisionId] = useState(openingRevision == null ? null : Number(openingRevision));
  const [rank, setRank] = useState(openingRow == null ? null : Number(openingRow));
  const [message, setMessage] = useState(caseData.description || '');
  const [images, setImages] = useState([]);
  const [selected, setSelected] = useState([]);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [constraints, setConstraints] = useState({});
  const [assumptionPolicy, setAssumptionPolicy] = useState('evidence_only');
  const inputRef = useRef(null);
  const resultsRef = useRef(null);
  const lastMessageRef = useRef(null);
  const id = caseData.id;
  const latestRun = state?.runs?.[0];
  const busy = sending || ['pending', 'running'].includes(latestRun?.status);
  const unknownOwner = latestRun?.execution_owner_state === 'unverified';
  const refresh = async () => {
    const data = await designApi.get(id);
    setState(data);
    return data;
  };
  useEffect(() => {
    let alive = true;
    Promise.all([designApi.get(id), casesApi.listAttachments(id)]).then(([data, attachments]) => {
      if (!alive) return;
      setState(data); setImages(attachments.filter(a => /\.(png|jpe?g|webp)$/i.test(a.filename)));
      if (data.messages.length) setMessage('');
    }).catch(err => { if (alive) setError(err); });
    return () => { alive = false; };
  }, [id]);
  useEffect(() => {
    if (!busy || unknownOwner) return;
    let alive = true;
    let timer;
    const poll = async () => {
      try { const data = await designApi.get(id); if (alive) { setState(data); setError(''); } }
      catch (err) { if (alive) setError(err); }
      if (alive) timer = setTimeout(poll, 1800);
    };
    timer = setTimeout(poll, 1000);
    return () => { alive = false; clearTimeout(timer); };
  }, [busy, id, unknownOwner]);
  useEffect(() => {
    const container = lastMessageRef.current?.parentElement;
    if (container) container.scrollTop = container.scrollHeight;
  }, [state?.messages?.length]);
  const revision = revisionId == null ? state?.revisions[0] : state?.revisions.find(r => r.id === revisionId);
  const selectedVersion = revision?.id;
  useEffect(() => {
    if (openingRevision != null && Number(openingRevision) === selectedVersion)
      resultsRef.current?.scrollIntoView({block:'start'});
  }, [openingRevision, selectedVersion]);
  const design = revision?.content.engineering_design;
  const selection = rank ?? design?.selected_rank ?? 1;
  const candidate = design?.candidates?.find(c => c.rank === selection);
  const rows = design?.evidence_assessment?.cold_cavity?.rows;
  const evidenceRow = rows?.[selection - 1];
  const invalidSelection = design && rank != null && !candidate && !evidenceRow;
  const runDesign = async (text, patch = constraints) => {
    if (busy || uploading) return;
    setSending(true); setError('');
    try {
      const run = await designApi.run(id, text, selected, patch, assumptionPolicy);
      setMessage(''); setSelected([]); setRevisionId(null); setRank(null); setConstraints({});
      setState(prev => ({ ...prev, runs: [{ id: run.task_id, status: 'pending', steps: [] }, ...(prev?.runs || [])] }));
      await refresh();
    } catch (err) { setError(err); } finally { setSending(false); }
  };
  const send = event => {
    event.preventDefault();
    runDesign(message.trim() || '根据案例标题、描述、已知条件和元件库，补齐缺失器件并优化全光路；固定本次面板指定的条件，输出仿真和元件位置。');
  };
  const upload = async event => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    setUploading(true); setError('');
    try {
      for (const file of files.slice(0, 4 - selected.length)) {
        const attachment = await casesApi.uploadAttachment(id, file);
        setImages(prev => [...prev, attachment]); setSelected(prev => [...prev, attachment.id]);
      }
    } catch (err) { setError(err); } finally { setUploading(false); }
  };
  const seed = text => { if (onAsk) { onAsk(text); return; } setMessage(text); inputRef.current?.focus(); };
  return <div className={`design-workspace ${savedOnly ? 'saved-only' : ''}`}>
    {unknownOwner && <div className="design-progress" role="status"><strong>{q("设计任务 #", "Design run #")}{latestRun.id} {q("的运行归属待确认", "has an unverified execution owner")}</strong>
      <p>{q("请先查看原执行窗口。确认该设计已停止后，可结束此编号并保留已有版本。", "Check the original execution window first. After verifying the run has stopped, you can end it and retain saved revisions.")}</p>
      <button className="btn btn-secondary" onClick={() => refresh().catch(e => setError(e))}>{q("重新检查状态", "Check status again")}</button>
      <button className="btn btn-secondary" onClick={() => designApi.endUnverified(id, latestRun.id).then(refresh).catch(e => setError(e))}>{q("结束设计任务 #", "End design run #")}{latestRun.id}</button></div>}
    {!savedOnly && <aside className="design-conversation">
      <div className="design-section-title"><span className="design-eyebrow">{q('设计 Agent', 'Design Agent')}</span><h2>{q("把实验目标交给 Agent", "Give the Agent your experiment objective")}</h2><p>{q("需求 → 数值计算 → 库存选型 → 光路位置", "Requirements → calculation → inventory selection → optical positions")}</p></div>
      <div className="design-messages" aria-live="polite">
        {!state?.messages.length && <div className="design-welcome"><strong>{q("从实验目标出发，补齐整条光路。", "Start with the experiment objective to complete the optical path.")}</strong><p>{q("直接按标题和描述开始；已有元件写在对话里，或在下方绑定库存、固定位置。Agent 选择缺失器件，再由物理内核计算和排序。", "Start from the title and description. Describe existing optics, bind inventory or fix positions below. The Agent selects missing parts and the solver calculates and ranks candidates.")}</p><small>{q("当前自动求解范围：端泵平凹直线腔、双透镜光纤成像。设计假设与实物参数分别保存。", "Automatic design supports end-pumped plano-concave linear cavities and two-lens fiber imaging. Assumptions and actual component parameters are kept separately.")}</small></div>}
        {state?.messages.map(m => <div key={m.id} className={`design-message ${m.role}`}><small>{m.role === 'user' ? q("你", "You") : q("设计 Agent", "Design Agent")}</small><p>{m.content}</p>{m.metadata?.attachment_ids?.length > 0 && <small>{q('附带标签图片','Label photos attached')} · {m.metadata.attachment_ids.length}</small>}</div>)}
        <div ref={lastMessageRef} />
      </div>
      {latestRun && !unknownOwner && <div className="design-progress" role="status"><strong>{busy ? q("正在生成新的设计版本…", "Creating a design revision…") : latestRun.status === 'cancelled' ? q("这轮设计已停止", "Design run stopped") : latestRun.status === 'failed' ? q("本次计算未完成，已有设计已保留", "Calculation incomplete. Saved designs are available.") : q("设计版本已保存", "Design revision saved")}</strong>{latestRun.steps.map((step, i) => <div key={i} title={legacyDiagnostic(step.detail, q)}><span>{step.status === 'completed' ? '✓' : step.status === 'failed' ? '!' : '◌'}</span>{legacyDiagnostic(step.title, q)}{step.status === 'failed' && <p>{errorText(legacyDiagnostic(step.detail, q))}</p>}</div>)}{latestRun.status === 'failed' && <button className="btn btn-secondary" onClick={() => { seed(latestRun.goal); const msg = state.messages.find(m => m.metadata?.design_run_id === latestRun.id && m.role === 'user'); setSelected(msg?.metadata?.attachment_ids || []); setConstraints(msg?.metadata?.constraints || {}); setAssumptionPolicy(msg?.metadata?.assumption_policy || 'exploratory'); }}>{q("恢复这次输入", "Restore inputs")}</button>}</div>}
      <form className="design-composer" onSubmit={send}>
        <label htmlFor="design-message">{q("告诉 Agent 你的需求或修改", "Describe what you need or what should change")}</label>
        <textarea id="design-message" ref={inputRef} value={message} onChange={e => setMessage(e.target.value)} rows={6} maxLength={20000} placeholder={q("例如：808 nm 泵浦 Nd:YVO4，获得 1064 nm 激光。已有两片透镜，请先设计腔镜与腔长。", "Example: Design a 1064 nm Nd:YVO4 laser with an 808 nm pump. I have two lenses. Start with cavity mirrors and length.")} />
        <Constraints facts={state?.facts} inventory={state?.inventory || []} patch={constraints} onChange={setConstraints} disabled={busy || uploading} policy={assumptionPolicy} onPolicyChange={setAssumptionPolicy} />
        {!!images.length && <details className="design-image-picker" open={selected.length > 0}><summary>{q("标签图片 · 已选", "Label photos selected")} {selected.length}/4</summary>{images.map(a => <label key={a.id}><input type="checkbox" checked={selected.includes(a.id)} disabled={busy || uploading || (!selected.includes(a.id) && selected.length >= 4)} onChange={() => setSelected(prev => prev.includes(a.id) ? prev.filter(x => x !== a.id) : [...prev, a.id])} />{a.filename}</label>)}</details>}
        <div className="design-composer-actions"><label className="btn btn-secondary design-upload">{uploading ? q("上传中…", "Uploading…") : q("＋ 元件标签", "＋ Part labels")}<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy || uploading || selected.length >= 4} onChange={upload} /></label><button className="btn btn-primary" disabled={busy || uploading}>{unknownOwner ? q("请先核实上一轮", "Verify the previous run") : busy ? q("计算中…", "Calculating…") : design ? q("更新设计 →", "Update design →") : q("按目标开始设计 →", "Start design →")}</button></div>
        {error && <div className="alert alert-error" role="alert">{errorText(error)} <button type="button" onClick={() => refresh().then(() => setError('')).catch(err => setError(err))}>{q("重新连接", "Reconnect")}</button></div>}
      </form>
    </aside>}
    <main className="design-results" ref={resultsRef}>
      <div className="design-results-header"><div><span className="design-eyebrow">{q('光学设计', 'Optical design')}</span><h2>{q("实验设计台", "Experiment design workspace")}</h2></div>{revision && <select aria-label={q("设计版本", "Design revision")} value={revision.id} onChange={e => { setRevisionId(Number(e.target.value)); setRank(null); }}><option disabled>{q("选择版本", "Select revision")}</option>{state.revisions.map((r, i) => <option value={r.id} key={r.id}>{q("版本", "Revision")} {state.revisions.length - i} · {new Date(r.generated_at).toLocaleString(locale)}</option>)}</select>}</div>
      {savedOnly && error && <p role="alert">{errorText(error)} <button className="btn btn-secondary" onClick={() => refresh().then(() => setError('')).catch(err => setError(err))}>{q("重试读取", "Retry loading")}</button></p>}
      {state && revisionId != null && !revision ? <div role="alert">{q(`找不到此工程的设计记录 #${revisionId}。`, `This project has no design record #${revisionId}.`)} <button className="btn btn-secondary" onClick={() => { setRevisionId(null); setRank(null); }}>{q("查看最近记录", "View latest record")}</button></div> : !design ? <div className="design-start"><div className="design-start-mark">λ</div><h3>{q("先提需求，再做设计", "Start with your design requirements")}</h3><p>{q("这里会生成可回看的设计版本，包括计算依据、腔型比较、光束包络、元件坐标和采购规格。", "Saved revisions include calculation inputs, cavity comparisons, beam envelopes, component coordinates and purchasing specifications.")}</p><div className="design-start-grid"><span>01<br /><strong>{q("事实与缺口", "Known and missing inputs")}</strong></span><span>02<br /><strong>{q("扫描与比较", "Scans and comparisons")}</strong></span><span>03<br /><strong>{q("位置与元件", "Components and positions")}</strong></span></div><p className="text-muted">{q("未知参数保留为空；可确定的部分先计算。", "Unknown inputs stay blank. Calculations use the available inputs.")}</p></div> : <>
        <div className="design-status-line"><span className={`design-pill ${design.status === 'modeled' ? 'good' : 'warn'}`}>{{ needs_input: q("部分计算需要补充输入", "Some calculations need more inputs"), preliminary: q("已取得阶段性计算结果", "Preliminary results"), modeled: q("名义模型已计算", "Nominal model calculated"), unsupported: q("超出当前模型的适用范围", "Outside the current model scope") }[design.status] || q("查看模型说明", "See model notes")}</span><small>{revision.model ? `${revision.model} · ` : ''} {fmt(revision.latency_ms / 1000, 1)} s</small></div>
        {!design.evidence_assessment && <p className="design-summary">{design.summary || revision.content.summary}</p>}
        <DesignBasis key={revision.id} design={design} caseId={id} contentId={revision.id} selectedRow={selection}
          onSelectRow={setRank} openingTarget={revision.id === Number(openingRevision) ? (openingTarget || (openingRow != null ? 'cold_cavity' : undefined)) : undefined}/>
        {invalidSelection && <p role="alert">{q("此版本没有第", "This revision has no entry")} {String(rank)} {q("项。", ".")}<button className="btn btn-secondary" onClick={() => setRank(null)}>{q("查看默认结果", "View default result")}</button></p>}
        {candidate?.placement && <section className="design-placement"><span className="design-eyebrow">{q("当前候选 · 设计坐标", "Selected candidate · design coordinates")}</span><div className="design-placement-grid"><div><small>{q("M1 → 晶体前端面", "M1 to crystal front face")}</small><strong>{fmt(candidate.placement.input_gap_mm)} <em>mm</em></strong></div><div><small>{q("晶体物理总长", "Total physical crystal length")}</small><strong>{fmt(candidate.crystal.thickness_mm)} <em>mm</em></strong></div><div><small>{q("晶体后端面 → M2", "Crystal rear face to M2")}</small><strong>{fmt(candidate.placement.output_gap_mm)} <em>mm</em></strong></div></div><p>{q("两镜间距", "Mirror spacing")} {fmt(candidate.length_mm)} mm · M1 {mirrorText(candidate.R1_mm)} · M2 {mirrorText(candidate.R2_mm)} · T={candidate.bom[1].transmission_pct == null ? q("未知", "Unknown") : `${candidate.bom[1].transmission_pct}%`}<br />{q("泵浦名义焦点：晶体前端面内", "Nominal pump focus depth from the crystal front face:")} {fmt(candidate.placement.focus_depth_mm)} {q("mm；掺杂段位于", "mm. Doped section:")} {fmt(candidate.placement.active_start_mm - candidate.placement.crystal_front_mm)}–{fmt(candidate.placement.active_end_mm - candidate.placement.crystal_front_mm)} mm。</p><small>{design.optimization?.claim}</small></section>}
        {!!design.issues?.length && <div className="design-issues">{design.issues.map((issue, i) => <p key={i}><strong>{issue.level === 'blocking' ? q("需修正", "Correction required") : q("待核验", "Verification needed")}</strong>{issue.text}</p>)}</div>}
        <details className="design-section"><summary>{q("已记录的事实 ·", "Recorded facts ·")} {Object.keys(design.facts || {}).length} {q("项（展开核对出处）", "entries (expand to review sources)")}</summary>
          <div className="design-facts">{Object.entries(design.facts || {}).map(([key, fact]) => <div key={key}>
            <small>{fact.label}</small><strong>{valueText(fact,q)}</strong><blockquote>{fact.quote}</blockquote>
            <small>{sourceLabels[fact.verification] || q("记录来源", "Record provenance")} · {fact.source_file
              ? `${fact.source_file.relative_path || fact.source_file.filename} · #${fact.source_file.attachment_id}`
              : fact.source}{fact.source_file?.display_copy && q(" · 首帧显示副本", " · First-frame preview")}</small>
          </div>)}</div>
          {design.changes?.map((change, i) => <p key={i}>{q("本轮修订", "Changes in this revision")} {change.key}：{String(change.before)} → {String(change.after)}</p>)}
          {design.intake_notes?.map((note, i) => <p key={i} className="text-muted">{note}</p>)}
        </details>
        {candidate && <>
          <section className="design-section"><div className="design-card-heading"><h3>{q("腔型候选", "Cavity candidates")}</h3><small>{design.search.evaluated} {q("个几何 ·", "geometries ·")} {design.search.step_mm} {q("mm 步长", "mm step")}</small></div><p className="text-muted">{design.search.objective}</p><div className="design-candidates">{design.candidates.map(c => <button key={c.rank} className={candidate.rank === c.rank ? 'selected' : ''} onClick={() => setRank(c.rank)}><small>{q("候选", "Candidate")} {c.rank}{c.rank === design.selected_rank ? q(" · 推荐", " · Recommended") : ''}</small><strong>M1 {mirrorText(c.R1_mm)} / M2 {mirrorText(c.R2_mm)}</strong><span>{q("腔长", "Cavity length")} {fmt(c.length_mm, 0)} mm</span><span>{q("模半径", "Mode radius")} {fmt(c.mode_radius_mm * 1000, 1)} μm</span></button>)}</div></section>
          <section className="design-section"><div className="design-card-heading"><h3>{q("全光路布局与仿真", "Full optical layout and simulation")}</h3><a className="btn btn-secondary" href={designApi.rezonatorUrl(id, revision.id, candidate.rank)}>{q("导出 Rezonator 冷腔", "Export cold cavity to Rezonator")}</a></div><Layout candidate={candidate} /><p className="text-muted">{q("顺序示意，非等比例；全部坐标相对 M1 镀膜面。透镜坐标为主面位置，设计假设见下方。", "Sequence diagram, not to scale. Coordinates use the M1 coated surface as zero. Lens coordinates refer to principal planes. Design assumptions appear below.")}</p>{candidate.pump.size_mismatch && <p className="design-mismatch">{q("现有透镜成像尺寸与腔模相差超过 3 倍。请在泵浦成像页查看；当前候选不能称为整机效率最优方案。", "The pump image size with existing lenses differs from the cavity mode by more than a factor of three. Check pump imaging. Overall efficiency is still undetermined.")}</p>}</section>
          <OpticalAnalysis key={`${revision.id}-${candidate.rank}`} caseId={id} revisionId={revision.id} revisionNumber={state.revisions.length - state.revisions.findIndex(r => r.id === revision.id)} candidate={candidate} busy={busy} onAdoptGap={gap => savedOnly ? seed(`沿用历史方案 #${revision.id} 候选 ${candidate.rank} 的设计条件进行试算。保持 M1 到晶体前端面 ${candidate.placement.input_gap_mm} mm、M1 ${mirrorText(candidate.R1_mm)}、M2 ${mirrorText(candidate.R2_mm)}，把 M2 到晶体后端面改为 ${gap} mm。请与原方案比较。`) : runDesign(`固定当前 M1 间隙和 M2 曲率，把 M2 距晶体后端面改为 ${gap} mm，重新计算完整光路。`, { ...constraints, output_gap_mm: gap, input_roc_mm: candidate.R1_mm, output_roc_mm: candidate.R2_mm, input_mirror_flat: candidate.R1_mm == null, output_mirror_flat: candidate.R2_mm == null, crystal_front_mm: candidate.crystal.position_mm })} />
          <section className="design-section"><div className="design-card-heading"><h3>{q("元件位置 / mm", "Component positions / mm")}</h3><a className="btn btn-secondary" href={designApi.positionsUrl(id, revision.id, candidate.rank)}>{q("导出坐标 CSV", "Export positions CSV")}</a></div><div className="design-table-scroll"><table><thead><tr><th>{q("元件", "Component")}</th><th>{q("z 起点", "Start z")}</th><th>{q("z 终点", "End z")}</th><th>{q("依据", "Basis")}</th></tr></thead><tbody>{candidate.positions.map(p => <tr key={p.id}><td>{legacyChartMarker(p.name, q)}</td><td className={p.z_mm == null ? 'design-pending' : ''}>{fmt(p.z_mm)}</td><td>{p.end_z_mm == null ? '—' : fmt(p.end_z_mm)}</td><td>{legacyDiagnostic(p.basis, q)}</td></tr>)}</tbody></table></div></section>
          <section className="design-section"><div className="design-card-heading"><h3>{q("腔镜选型与采购缺口", "Cavity mirror selection and purchasing gaps")}</h3><a className="btn btn-secondary" href={designApi.bomUrl(id, revision.id, candidate.rank)}>{q("导出选型 CSV", "Export selection CSV")}</a></div><p className="text-muted">{q("已检查元件库", "Inventory review:")} {design.inventory_count} {q("条记录。规格匹配仍需确认有效通光口径、镀膜面与入射角。", "records. Confirm the clear aperture, coated surface and incidence angle for matching parts.")}</p><Bom items={candidate.bom} /><Link to="/inventory">{q("打开元件库 →", "Open inventory →")}</Link></section>
          {!!candidate.components?.length && <section className="design-section"><h3>{q("整条光路 · 已有器件与补齐清单", "Full optical path · current and missing components")}</h3><div className="design-table-scroll"><table><thead><tr><th>{q("元件", "Component")}</th><th>{q("来源", "Source")}</th><th>{q("规格 / 要求", "Specification / requirement")}</th></tr></thead><tbody>{candidate.components.map(c => <tr key={c.role}><td>{c.name}</td><td>{{ owned: q("沿用已有", "Use existing part"), bound: c.inventory?.mode === 'locked' ? q("锁定库存", "Locked inventory") : q("推荐库存", "Recommended stock"), purchase: q("需配备", "Required part"), in_stock: q("库存匹配", "Matching stock"), verify_or_buy: q("库存待核验", "Verify stock") }[c.status]}{c.inventory && <small> #{c.inventory.id} {c.inventory.name}</small>}</td><td>{c.spec}</td></tr>)}</tbody></table></div></section>}
          {!!candidate.thermal_scan?.length && <section className="design-section"><h3>{q("热透镜敏感性", "Thermal lens sensitivity")}</h3><p className="text-muted">{q("每个焦距代表一种假设的会聚热透镜。实物热焦距需要测量，或结合热模型和冷却条件求解。", "Each focal length represents an assumed converging thermal lens. Determine the actual thermal focal length from measurements or a thermal model with cooling conditions.")}</p><div className="design-thermal">{candidate.thermal_scan.map(row => <div key={row.dioptre} className={row.stable ? 'stable' : 'unstable'}><small>f {row.f_mm == null ? '∞' : row.f_mm} mm</small><strong>{row.stable ? `${fmt(row.mode_radius_mm * 1000, 0)} μm` : q("不稳定", "Unstable")}</strong><small>m {fmt(row.m, 3)}</small></div>)}</div><p className="text-muted">{q('稳定条件 |(A+D)/2| < 1；尺寸为掺杂段中心的腔模半径。','The cavity is stable for |(A+D)/2| < 1. Reported sizes are mode radii at the center of the doped section.')}</p></section>}
          {!!design.threshold_scan?.length && <details className="design-section"><summary>{q("输出耦合率比较 · 所需阈值增益", "Output coupling comparison · required threshold gain")}</summary><p>{legacyDiagnostic(design.power_prediction?.reason, q)}</p><div className="design-table-scroll"><table><thead><tr><th>{q("输出镜 T", "Output coupler T")}</th><th>{q("其他往返损耗", "Other round-trip losses")}</th><th>{q("所需增益 / cm⁻¹", "Required gain / cm⁻¹")}</th></tr></thead><tbody>{design.threshold_scan.map((r, i) => <tr key={i}><td>{r.T_pct}%</td><td>{r.round_trip_loss_pct}%</td><td>{r.required_gain_cm_inv}</td></tr>)}</tbody></table></div></details>}
        </>}
        {!!design.questions?.length && <details className="design-section"><summary>{candidate ? q("进一步收敛不确定性（不阻止当前方案计算）", "Reduce remaining uncertainty (the current candidate can still be calculated)") : q("继续设计需要的目标信息", "Inputs needed to continue the design")}</summary><div className="design-questions">{design.questions.map(question => <button key={question.key} title={question.why} onClick={() => seed(`${question.question}\n${q('我的补充：', 'My input: ')}`)}><strong>{question.question}</strong><small>{question.why}</small><span>{q('补充 →', 'Add information →')}</span></button>)}</div></details>}
        <details className="design-section"><summary>{q("计算内核与优化依据", "Solver and optimization basis")}</summary>{design.engine && <p><strong>{design.engine.name} · {design.engine.implementation}</strong><br />{design.engine.rezonator}<br />{design.engine.scope}</p>}{design.search?.score_formula && <p>{design.search.score_formula}</p>}{design.sources?.map(s => <p key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></p>)}{design.next_steps?.map((s, i) => <p key={i}>{i + 1}. {s}</p>)}</details>
      </>}
    </main>
  </div>;
}
