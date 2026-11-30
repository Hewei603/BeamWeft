import React, {useEffect, useRef, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {designApi} from '../api/design';
import {ScientificStudyOutput} from './StudyPanels';
import {useErrorText, useUiText} from '../LanguageContext';
import {legacyDiagnostic} from './legacyLabels';

const policyLabelsFor = q => ({
  evidence_only: q("仅采用有依据的输入", "Evidence-backed inputs only"),
  exploratory: q("条件设计探索", "Conditional design exploration"),
});
const measurement = (value, digits = 3) => value == null ? '—' : Number(value).toLocaleString('zh-CN', {maximumFractionDigits: digits});
const stabilityChart = q => ({name:'cold-cavity-stability', title:q("冷腔稳定性", "Cold-cavity stability"), chart:[q("后间隙 / mm", "Rear gap / mm"), q("稳定性 (A+D)/2", "Stability (A+D)/2"), [[q("冷腔稳定性", "Cold-cavity stability"), 'rows.*.output_gap_mm', 'rows.*.stability_m', 'lines+markers']]]});
const radiusChart = q => ({name:'pump-beam-radius', title:q("泵浦二阶矩半径", "Pump second-moment radius"), chart:[q("位置 z / mm", "Position z / mm"), q("泵浦二阶矩半径 / mm", "Pump second-moment radius / mm"), [[q("光束半径", "Beam radius"), 'points.*.z_mm', 'points.*.w_mm', 'lines']]]});

function assumptionValue(value, q) {
  if (value == null) return '—';
  if (Array.isArray(value)) return value.map(entry => assumptionValue(entry, q)).join(' / ');
  if (typeof value === 'boolean') return value ? q('是', 'Yes') : q('否', 'No');
  if (typeof value !== 'object') return String(value);
  const labels = {
    source: q('泵浦源', 'Pump source'),
    collimator: q('准直镜', 'Collimator'),
    focus_lens: q('聚焦镜', 'Focusing lens'),
  };
  return Object.entries(value).map(([key, entry]) =>
    `${Object.hasOwn(labels, key) ? labels[key] : key} = ${assumptionValue(entry, q)}`
  ).join(' · ');
}

function TargetComparison({comparison, rows}) {
  const q = useUiText();
  const depth = comparison.depth_from_crystal_front_mm;
  // Older saved assessments recorded array indices instead of the number used to open a sample.
  const closest = comparison.closest_rows ?? comparison.closest_row_indices?.map(index => index + 1) ?? [];
  return <section aria-label={q("目标模半径比较", "Target mode radius comparison")}><h5>{q("目标模半径比较", "Target mode radius comparison")}</h5>
    <p>{q("目标为增益段中心的模半径", "Target mode radius at the center of the gain section:")} {measurement(comparison.target_radius_um, 6)} μm。
      {depth == null ? q("需要确定增益段中心的位置才能比较。", "Locate the center of the gain section to compare.") : q(`目标面距晶体前端面 ${measurement(depth, 6)} mm。`, `The target plane is ${measurement(depth, 6)} mm from the crystal front face.`)}</p>
    {closest.length > 0 ? <div className="design-table-scroll"><table>
      <caption>{closest.length === 1 ? q("最接近目标的试算点", "Sample closest to target") : q(`并列最接近目标的 ${closest.length} 个试算点`, `${closest.length} samples tied as closest to target`)}</caption>
      <thead><tr><th>{q("试算点", "Sample")}</th><th>{q("后间隙 / mm", "Rear gap / mm")}</th><th>{q("目标面模半径 / μm", "Mode radius at target plane / μm")}</th><th>{q("绝对误差 / μm", "Absolute error / μm")}</th></tr></thead>
      <tbody>{closest.map(number => {
        const row = rows[number - 1];
        return row && <tr key={number}><th scope="row">#{number}</th><td>{measurement(row.output_gap_mm, 6)}</td>
          <td>{measurement(row.target_plane_radius_um, 6)}</td><td>{measurement(row.target_error_um, 6)}</td></tr>;
      })}</tbody>
    </table></div> : depth != null && <p>{q("此范围内没有可用于比较的稳定腔模。", "No stable cavity modes are available for comparison in this range.")}</p>}
  </section>;
}

const geometryLabelsFor = q => ({cold_cavity:q("冷腔", "Cold cavity"), pump_path:q("泵浦光路", "Pump path"), coupled_layout:q("泵浦与冷腔（共用晶体）", "Pump path and cold cavity (shared crystal)")});

function editablePump(design, candidate) {
  if (design.assumption_policy === 'evidence_only') {
    const pump = design.evidence_assessment?.pump_imaging;
    return pump?.editable_geometry ?? (pump?.status === 'modeled' && pump.beam?.points?.length ? 'propagation' : null);
  }
  if (!candidate) return null;
  if ('editable_pump' in candidate) return candidate.editable_pump;
  const pump = candidate.pump;
  if (!pump || !['geometry_only','geometric_model','assumed_beam'].includes(pump.status)) return null;
  const inputs = design.resolved_inputs || {};
  const f1 = pump.collimator_f_mm ?? inputs.collimator_f_mm, f2 = pump.focus_f_mm ?? inputs.focus_f_mm;
  if (!(f1 > 0 && f2 > 0) || !['source','collimator','focus_lens'].every(key=>Number.isFinite(pump.positions?.[key]))) return null;
  return pump.status === 'geometry_only' ? 'geometry' : 'propagation';
}

function OpenDesignGeometry({caseId, contentId, target, selection, selectTarget, targets, pumpKind}) {
  const q = useUiText();
  const geometryLabels = geometryLabelsFor(q);
  const navigate = useNavigate();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  const open = async () => {
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError('');
    try {
      const model = await designApi.importGeometry(caseId, contentId, selection, target, request.signal);
      if (!request.signal.aborted) navigate(`/cases/${caseId}?model_revision=${model.revision_id}`);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  };
  return <div className="design-open-geometry">
    {targets.length > 1 && <label>{q("打开的光路", "Optical path to open")} <select aria-label={q("打开的光路", "Optical path to open")} value={target} onChange={e => selectTarget(e.target.value)} disabled={busy}>
      {targets.map(key => <option value={key} key={key}>{geometryLabels[key]}</option>)}
    </select></label>}
    <button className="btn btn-secondary" type="button" disabled={busy} onClick={open}>
      {busy ? q("正在建立独立方案…", "Creating an independent candidate…") : targets.length > 1 ? q("作为独立方案打开", "Open as independent candidate") : q(`将此${geometryLabels[target]}作为独立方案打开`, `Open ${geometryLabels[target]} as independent candidate`)}
    </button>
    {pumpKind === 'geometry' && target !== 'cold_cavity' && <p>{q("可打开已记录的泵浦元件与位置。补齐缺少的传播参数后，可在画布上查看泵浦光斑。", "Open the recorded pump components and positions. Supply the missing propagation inputs to see pump spot sizes on the canvas.")}</p>}
    {error && <p role="alert">{errorText(error)}</p>}
  </div>;
}

export default function DesignBasis({design, caseId, contentId, selectedRow, onSelectRow, openingTarget}) {
  const q = useUiText();
  const policyLabels = policyLabelsFor(q);
  const {cold_cavity: cavity, pump_imaging: pump} = design.evidence_assessment || {};
  const assumptions = design.assumptions || [];
  const scan = cavity?.mode === 'scan';
  const rows = cavity?.rows || [];
  const [localRow, setLocalRow] = useState(design.selected_rank || 1);
  const selection = selectedRow ?? localRow;
  const selectRow = onSelectRow || setLocalRow;
  const [preferredTarget, selectTarget] = useState(openingTarget);
  const candidate = design.candidates?.find(item => item.rank === selection);
  const pumpKind = editablePump(design, candidate);
  const hasCavity = !!rows[selection - 1] || !!candidate;
  const targets = [...(pumpKind && hasCavity ? ['coupled_layout'] : []),
    ...(hasCavity ? ['cold_cavity'] : []), ...(pumpKind ? ['pump_path'] : [])];
  const target = targets.includes(preferredTarget) ? preferredTarget : targets[0];
  const entry = design.assumption_policy === 'evidence_only' && target === 'pump_path' ? 1 : selection;
  const table = !!rows.length && <div className="design-table-scroll"><table>
    <thead><tr><th>{q("前间隙 / mm", "Front gap / mm")}</th><th>{q("后间隙 / mm", "Rear gap / mm")}</th><th>{q("腔长 / mm", "Cavity length / mm")}</th><th>{q("稳定性 (A+D)/2", "Stability (A+D)/2")}</th><th>{q("模式半径 / mm", "Mode radius / mm")}</th><th>{q("取样位置 z / mm", "Sample position z / mm")}</th></tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i}>
      <td>{measurement(row.input_gap_mm)}</td><td>{measurement(row.output_gap_mm)}</td><td>{measurement(row.length_mm)}</td>
      <td>{measurement(row.stability_m, 5)} · {row.marginal ? q("稳定边界", "Stability boundary") : row.stable ? q("稳定", "Stable") : q("不稳定", "Unstable")}</td>
      <td>{measurement(row.mode_radius_mm, 5)}</td><td>{measurement(row.evaluation_z_mm)}</td>
    </tr>)}</tbody>
  </table></div>;
  return <section className="design-section" aria-label={q("本轮计算依据", "Calculation basis for this run")}>
    <h3>{policyLabels[design.assumption_policy] || q("历史版本未记录计算取值方式", "This historical revision has no recorded input policy")}</h3>
    {!!assumptions.length && <details><summary>{q("本次计算采用的假设与约定 ·", "Assumptions and conventions for this calculation ·")} {assumptions.length} {q("项", "entries")}</summary>
      <ul>{assumptions.map((item, index) => <li key={index}>
        <strong>{legacyDiagnostic(item.name, q)}</strong> {assumptionValue(item.value, q)} {item.unit}<br/>{legacyDiagnostic(item.basis, q)}
      </li>)}</ul>
    </details>}
    {cavity && <section><h4>{q("冷腔几何", "Cold-cavity geometry")}</h4>
      <p>{legacyDiagnostic(cavity.summary, q)}</p>
      {cavity.geometry && <p>{legacyDiagnostic(cavity.geometry.scope, q)}</p>}
      {cavity.target_comparison && <TargetComparison comparison={cavity.target_comparison} rows={rows}/>}
      {scan ? <>
        <ScientificStudyOutput definition={stabilityChart(q)} output={{rows}}/>
        <details><summary>{q("查看", "View")} {rows.length} {q("个试算点的坐标和腔模", "samples with coordinates and cavity modes")}</summary>{table}</details>
        {contentId && target !== 'pump_path' && <label>{q("要打开的试算点", "Sample to open")} <select value={selection} onChange={event => selectRow(Number(event.target.value))}>
          {rows.map((row, i) => <option value={i + 1} key={i}>#{i + 1} {q("· 后间隙", "· Rear gap")} {measurement(row.output_gap_mm)} {q("mm · 腔长", "mm · Cavity length")} {measurement(row.length_mm)} mm</option>)}
        </select></label>}
      </> : table}
    </section>}
    {pump && <section><h4>{q("泵浦几何成像", "Pump geometric imaging")}</h4>
      <p>{legacyDiagnostic(pump.summary, q)}</p>
      {pump.status === 'modeled' && pump.magnification != null && <p>{q("设计共轭倍率", "Design conjugate magnification:")} {measurement(pump.magnification)} {q("倍", "×")}</p>}
      {pump.geometric_core_image_radius_mm != null && <p>{q("名义共轭处的纤芯几何像半径", "Geometric image radius of the fiber core at the nominal conjugate:")} {measurement(pump.geometric_core_image_radius_mm, 5)} mm</p>}
      {!!pump.beam?.points?.length && <><ScientificStudyOutput definition={radiusChart(q)} output={pump.beam}/><p>{legacyDiagnostic(pump.scope, q)}</p></>}
    </section>}
    {!onSelectRow && contentId && design.candidates?.length > 1 && <label>{q("要打开的候选", "Candidate to open")} <select value={selection} onChange={e => selectRow(Number(e.target.value))}>
      {design.candidates.map(candidate => <option key={candidate.rank} value={candidate.rank}>#{candidate.rank} {q("· 腔长", "· Cavity length")} {measurement(candidate.length_mm)} mm</option>)}
    </select></label>}
    {contentId && target && <OpenDesignGeometry key={`${target}-${entry}`} caseId={caseId} contentId={contentId} target={target}
      selection={entry} targets={targets} selectTarget={selectTarget} pumpKind={pumpKind}/>}
  </section>;
}
