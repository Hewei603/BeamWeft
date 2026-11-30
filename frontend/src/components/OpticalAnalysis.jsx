import React, { useEffect, useMemo, useRef, useState } from 'react';
import { designApi } from '../api/design';
import ScientificPlot from './ScientificPlot';
import {useErrorText, useUiText} from '../LanguageContext';
import {legacyChartMarker, legacyDiagnostic, legacyState} from './legacyLabels';
import './OpticalAnalysis.css';

const number = (value, digits = 6) => value == null ? '∞' : Number(value).toLocaleString('en-US', { maximumFractionDigits: digits, useGrouping: false });
const colors = ['#76d9d0', '#9cabff', '#e4b779', '#d995df', '#fa8989', '#dce5ef'];
const csvCell = value => `"${String(value ?? 'Infinity').replaceAll('"', '""')}"`;
function downloadCsv(data, filename, scanning) {
  const meta = [['BeamWeft ABCD optical analysis', filename], ['mode', data.mode], ['wavelength_nm', data.wavelength_nm], ['effective_wavelength_nm', data.effective_wavelength_nm], ['output_gap_mm', data.output_gap_mm], ['thermal_f_mm', data.thermal_f_mm], ['beam_width_definition', '1/e^2 intensity radius'], ['model', data.planes], ...data.notes.map(note => ['note', note])];
  const keys = ['z_mm', 'w_mm', 'R_mm', 'inverse_R_per_mm', 'q_real_mm', 'q_imag_mm', 'n', 'segment'];
  const rows = scanning ? [['gap_mm', ...data.scan.series.map(s => `m_f_${s.f_mm ?? 'cold'}_mm`)], ...data.scan.series[0].points.map((p, i) => [p.gap_mm, ...data.scan.series.map(s => s.points[i].m)])] : [keys, ...data.trace.points.map(p => keys.map(k => p[k]))];
  const url = URL.createObjectURL(new Blob(['\uFEFF' + [...meta, [], ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `${filename}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function makePlot(data, view, unit, diameter, window, probeZ, gap, pan, identity, q) {
  const scanning = view === 'stability', factor = (unit === 'um' ? 1000 : 1) * (diameter ? 2 : 1);
  const widthPlot = ['radius', 'envelope'].includes(view);
  const value = p => view === 'inverse' ? p.inverse_R_per_mm : view === 'curvature' ? p.R_mm : p.w_mm * factor;
  const xRange = scanning ? data.scan.range_mm : window;
  const traces = [], shapes = [], annotations = [];
  const traceFor = (trace, label, color, reference = false) => {
    if (!trace?.points.length) return;
    // Separate R branches at every waist. Never draw a line through infinity.
    const x = [], y = [];
    trace.points.forEach((p, index) => {
      const before = trace.points[index - 1];
      if (view === 'curvature' && before?.segment === p.segment && before.q_real_mm * p.q_real_mm < 0) { x.push(null); y.push(null); }
      x.push(p.z_mm); y.push(value(p));
    });
    traces.push({ type: 'scatter', mode: 'lines', x, y, name: label, connectgaps: false, line: { color, width: reference ? 1.5 : 2.5, dash: reference ? 'dash' : 'solid', simplify: false }, hovertemplate: 'z = %{x:.6f} mm<br>%{y:.6g}<extra>%{fullData.name}</extra>' });
    if (view === 'envelope') traces.push({ type: 'scatter', mode: 'lines', x, y: y.map(v => v == null ? null : -v), name: label, showlegend: false, line: { color, width: reference ? 1 : 2, dash: reference ? 'dash' : 'solid', simplify: false }, hoverinfo: 'skip' });
    if (!reference && widthPlot && trace.waists.length) traces.push({ type: 'scatter', mode: 'markers', x: trace.waists.map(p => p.z_mm), y: trace.waists.map(value), name: q("解析束腰", "Analytic waist"), marker: { color: '#ffcf88', size: 9, symbol: 'diamond', line: { color: '#111b29', width: 1 } }, hovertemplate: q("束腰 z = %{x:.8f} mm<br>%{y:.6g}<extra>解析极值</extra>", "Waist z = %{x:.8f} mm<br>%{y:.6g}<extra>Analytic extremum</extra>") });
  };
  if (scanning) {
    data.scan.series.forEach((s, i) => traces.push({ type: 'scatter', mode: 'lines', x: s.points.map(p => p.gap_mm), y: s.points.map(p => p.m), name: s.f_mm == null ? q("冷腔", "Cold cavity") : q(`f热 ${s.f_mm} mm`, `Thermal f = ${s.f_mm} mm`), line: { color: colors[i % colors.length], width: s.f_mm === data.thermal_f_mm ? 2.8 : 1.5 }, hovertemplate: 'd₂ = %{x:.6f} mm<br>m = %{y:.8f}<extra>%{fullData.name}</extra>' }));
    shapes.push({ type: 'rect', xref: 'paper', x0: 0, x1: 1, y0: -1, y1: 1, fillcolor: '#76d9d011', line: { width: 0 }, layer: 'below' });
    [-1, 1].forEach(y => shapes.push({ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: y, y1: y, line: { color: '#dcb778', width: 1, dash: 'dash' } }));
  } else {
    traceFor(data.cold_reference, q("冷腔参考", "Cold-cavity reference"), '#8e9cac', true);
    traceFor(data.trace, data.mode === 'pump' ? q("泵浦 · 等效 M² 场景", "Pump · Effective M² scenario") : data.thermal_f_mm == null ? q("冷腔 · T = S", "Cold cavity · T = S") : q(`热腔 f=${data.thermal_f_mm} mm · T = S`, `Thermal cavity f=${data.thermal_f_mm} mm · T = S`), data.mode === 'pump' ? '#e4b779' : colors[0]);
    const addRegion = (start, end, color) => shapes.push({ type: 'rect', x0: start, x1: end, yref: 'paper', y0: 0, y1: 1, fillcolor: color, line: { width: 0 }, layer: 'below' });
    addRegion(data.crystal.position_mm, data.crystal.position_mm + data.crystal.thickness_mm, '#6c91ba12');
    addRegion(data.active_start_mm, data.active_end_mm, '#77c49d18');
    const visibleMarkers = data.markers.filter(m => m.z_mm >= xRange[0] && m.z_mm <= xRange[1]);
    visibleMarkers.forEach((m, i) => {
      shapes.push({ type: 'line', x0: m.z_mm, x1: m.z_mm, yref: 'paper', y0: 0, y1: 1, line: { color: m.kind === 'active' ? '#7caa944d' : '#b3c4d066', width: 1, dash: m.kind === 'mirror' ? 'solid' : 'dot' }, layer: 'below' });
      annotations.push({ x: m.z_mm, yref: 'paper', y: i % 2 ? 1.085 : 1.02, text: legacyChartMarker(m.label, q), showarrow: false, font: { size: 10, color: '#adbdcf' }, xanchor: i === 0 ? 'left' : i === visibleMarkers.length - 1 ? 'right' : 'center' });
    });
  }
  const cursor = scanning ? gap : probeZ;
  if (Number.isFinite(cursor)) shapes.push({ type: 'line', x0: cursor, x1: cursor, yref: 'paper', y0: 0, y1: 1, line: { color: '#eef5faaa', width: 1, dash: 'dash' } });
  let yRange;
  if (scanning) yRange = [-1.5, 1.5]; // Display range only: all raw m values remain in traces and CSV.
  else {
    const ys = traces.flatMap(t => t.y.filter((v, i) => v != null && Number.isFinite(v) && t.x[i] >= xRange[0] && t.x[i] <= xRange[1]));
    if (ys.length) {
      const low = Math.min(...ys), high = Math.max(...ys), pad = Math.max((high - low) * .12, Math.abs(high) * .015, 1e-9);
      yRange = [view === 'radius' ? Math.max(0, low - pad) : low - pad, high + pad];
    }
  }
  const axis = { gridcolor: '#9aabc21c', zerolinecolor: '#98adc247', linecolor: '#637388', showline: true, mirror: true, ticks: 'outside', ticklen: 5, tickfont: { size: 11 }, showspikes: true, spikecolor: '#d4e4f1aa', spikethickness: 1, spikedash: 'dot', spikemode: 'across', exponentformat: 'power', automargin: true };
  return { data: traces, layout: {
    autosize: true, paper_bgcolor: '#101925', plot_bgcolor: '#101925', font: { color: '#b7c8db', family: 'Segoe UI, Microsoft YaHei, sans-serif', size: 12 },
    title: { text: `λ = ${data.wavelength_nm} nm · ${data.mode === 'pump' ? q('等效 M² 泵浦场景','Effective M² pump scenario') : `d₂ = ${data.output_gap_mm} mm · ${data.thermal_f_mm == null ? q('冷腔','Cold cavity') : q('f热','Thermal f') + ` = ${data.thermal_f_mm} mm`}`} · T = S`, x: .04, y: .98, xanchor: 'left', font: { size: 11, color: '#93aec2' } },
    margin: { l: 78, r: 25, t: 72, b: 94 }, dragmode: pan ? 'pan' : 'zoom', hovermode: 'closest', shapes, annotations,
    xaxis: { ...axis, title: { text: scanning ? q("晶体后端面 → M2 · d₂ / mm", "Crystal rear face to M2 · d₂ / mm") : q("物理位置 z / mm · M1 = 0", "Physical position z / mm · M1 = 0"), standoff: 16 }, range: xRange },
    yaxis: { ...axis, title: { text: scanning ? 'm = (A + D) / 2' : view === 'inverse' ? q("波前曲率 1/R / mm⁻¹", "Wavefront curvature 1/R / mm⁻¹") : view === 'curvature' ? q("波前曲率半径 R / mm", "Wavefront radius of curvature R / mm") : q(`${diameter ? '直径 2w' : '半径 w'} / ${unit === 'um' ? 'μm' : 'mm'} · 1/e² 强度`, `${diameter ? 'Diameter 2w' : 'Radius w'} / ${unit === 'um' ? 'μm' : 'mm'} · 1/e² intensity`), standoff: 14 }, range: yRange, autorange: !yRange },
    legend: { orientation: 'h', x: 0, y: -.21, font: { size: 11 } }, uirevision: identity,
  } };
}

export default function OpticalAnalysis({ caseId, revisionId, revisionNumber, candidate, busy, onAdoptGap }) {
  const q = useUiText();
  const errorText = useErrorText();
  const savedGap = candidate.length_mm - candidate.crystal.position_mm - candidate.crystal.thickness_mm;
  const [mode, setMode] = useState('cavity'), [view, setView] = useState('radius');
  const [gap, setGap] = useState(savedGap), [heat, setHeat] = useState(''), [samples, setSamples] = useState(900);
  const [unit, setUnit] = useState('um'), [diameter, setDiameter] = useState(false), [pan, setPan] = useState(false);
  const [extent, setExtent] = useState('all'), [customRange, setCustomRange] = useState(['', '']);
  const [expanded, setExpanded] = useState(false), [result, setResult] = useState(null), [error, setError] = useState('');
  const [cursor, setCursor] = useState(candidate.active_center_mm), [probeResult, setProbeResult] = useState(null);
  const [detail, setDetail] = useState('points'), [page, setPage] = useState(0);
  const plot = useRef(null), section = useRef(null);
  const params = useMemo(() => ({ candidate: candidate.rank, mode, output_gap_mm: mode === 'pump' ? savedGap : Number(gap), thermal_f_mm: mode === 'pump' || heat === '' ? null : Number(heat), samples: Number(samples) }), [candidate.rank, mode, gap, heat, samples, savedGap]);
  const requestKey = JSON.stringify(params), valid = mode === 'pump' || (gap !== '' && params.output_gap_mm >= .001 && params.output_gap_mm <= 2000);
  const data = result?.key === requestKey ? result.data : null;
  useEffect(() => {
    if (!valid) return;
    let alive = true;
    const timer = setTimeout(() => {
      setError('');
      designApi.analyze(caseId, revisionId, params).then(response => { if (alive) { setResult({ key: requestKey, data: response }); setPage(0); } }).catch(err => { if (alive) setError(err); });
    }, 220);
    return () => { alive = false; clearTimeout(timer); };
  }, [caseId, revisionId, requestKey, valid]);
  const probeKey = `${requestKey}:${cursor}`;
  const point = probeResult?.key === probeKey ? probeResult.point : null;
  useEffect(() => {
    if (!data?.trace.points.length || cursor === '' || Number(cursor) < data.z_range_mm[0] || Number(cursor) > data.z_range_mm[1]) return;
    let alive = true;
    const timer = setTimeout(() => {
      designApi.probe(caseId, revisionId, { ...params, z_mm: Number(cursor) }).then(response => { if (alive) setProbeResult({ key: probeKey, point: response.point }); }).catch(err => { if (alive) setError(err); });
    }, 160);
    return () => { alive = false; clearTimeout(timer); };
  }, [data, probeKey]);
  useEffect(() => {
    if (!expanded) return;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const escape = e => { if (e.key === 'Escape') setExpanded(false); };
    const trap = e => {
      if (e.key !== 'Tab') return;
      const items = [...section.current.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex="0"]')].filter(el => el.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    const previous = document.activeElement;
    section.current.querySelector('button')?.focus();
    window.addEventListener('keydown', escape); window.addEventListener('keydown', trap);
    return () => { document.body.style.overflow = oldOverflow; window.removeEventListener('keydown', escape); window.removeEventListener('keydown', trap); previous?.focus(); };
  }, [expanded]);
  const range = useMemo(() => {
    if (!data) return [0, candidate.length_mm];
    if (extent === 'crystal') return [data.crystal.position_mm, data.crystal.position_mm + data.crystal.thickness_mm];
    if (extent === 'active') return [data.active_start_mm, data.active_end_mm];
    if (extent === 'focus') {
      const crystalWaists = data.trace.waists.filter(p => p.z_mm >= data.crystal.position_mm && p.z_mm <= data.crystal.position_mm + data.crystal.thickness_mm);
      const z = (mode === 'pump' ? crystalWaists.sort((a, b) => a.w_mm - b.w_mm)[0]?.z_mm : data.trace.minimum?.z_mm) ?? candidate.active_center_mm;
      return [Math.max(data.z_range_mm[0], z - 2), Math.min(data.z_range_mm[1], z + 2)];
    }
    if (extent === 'custom' && customRange.every(v => v !== '' && Number.isFinite(Number(v))) && Number(customRange[1]) > Number(customRange[0])) return customRange.map(Number);
    return data.z_range_mm;
  }, [data, extent, customRange, candidate, mode]);
  const identity = `${requestKey}-${view}-${unit}-${diameter}-${range.join(',')}-${expanded}`;
  const figure = useMemo(() => data ? makePlot(data, view, unit, diameter, range, cursor === '' ? null : Number(cursor), Number(gap), pan, identity, q) : null, [data, view, unit, diameter, range, cursor, gap, pan, identity, q]);
  const scanning = view === 'stability', filename = `design-${revisionId}-c${candidate.rank}-${mode}-${view}-d${params.output_gap_mm}-f${params.thermal_f_mm ?? 'cold'}`;
  const selectMode = next => { setMode(next); setView('radius'); setExtent('all'); setCursor(candidate.active_center_mm); };
  const stable = data?.stability?.stable;
  const matrix = data?.round_trip;
  const boundRows = data?.boundaries.flatMap(b => Math.abs(b.before.n - b.after.n) > 1e-10 || Math.abs(b.before.inverse_R_per_mm - b.after.inverse_R_per_mm) > 1e-10 ? [{ ...b.before, side: q("入射侧", "Incident side") }, { ...b.after, side: q("出射侧", "Exit side") }] : [{ ...b.after, side: q("截面", "Plane") }]) || [];
  return <section ref={section} className={`optical-analysis ${expanded ? 'oa-expanded' : ''}`} role={expanded ? 'dialog' : undefined} aria-modal={expanded || undefined} aria-label={q("光学分析台", "Optical analysis")}>
    <header className="oa-header"><div><span className="oa-eyebrow">CAUSTIC & CAVITY ANALYSIS</span><h3>{q("光学分析台", "Optical analysis")} <small>{q("版本", "Revision")} {revisionNumber} {q("· 候选", "· Candidate")} {candidate.rank}</small></h3></div><button onClick={() => setExpanded(!expanded)}>{expanded ? q("收起分析台 · Esc", "Close analysis · Esc") : q("展开分析台 ↗", "Expand analysis ↗")}</button></header>
    <div className="oa-modes"><button className={mode === 'cavity' ? 'active' : ''} onClick={() => selectMode('cavity')}>{q("激光腔模", "Laser cavity mode")}</button><button className={mode === 'pump' ? 'active' : ''} onClick={() => selectMode('pump')}>{q("泵浦成像", "Pump imaging")}</button><span>{data ? q(`${number(data.wavelength_nm, 1)} nm · ${mode === 'cavity' ? '自洽本征模' : '等效 M² 场景'}`, `${number(data.wavelength_nm, 1)} nm · ${mode === 'cavity' ? 'Self-consistent eigenmode' : 'Effective M² scenario'}`) : q("ABCD 物理内核", "ABCD solver")}</span></div>
    <div className="oa-controls">
      <label>{q("晶体后端面 → M2 / mm", "Crystal rear face to M2 / mm")}<input aria-label={q("分析 M2 间隙 mm", "M2 analysis gap / mm")} type="number" min="0.001" max="2000" step="0.1" value={mode === 'pump' ? savedGap : gap} disabled={mode === 'pump'} onChange={e => setGap(e.target.value)} /></label>
      <label>{q("热透镜试算焦距 / mm", "Trial thermal lens focal length / mm")}<select aria-label={q("分析热透镜焦距", "Thermal lens focal length")} disabled={mode === 'pump'} value={heat} onChange={e => setHeat(e.target.value)}><option value="">{q("∞ · 冷腔", "∞ · Cold cavity")}</option>{[2000, 1000, 500, 200, 100, 50].map(f => <option value={f} key={f}>{f}</option>)}</select></label>
      <label>{q("曲线采样", "Curve samples")}<select aria-label={q("曲线采样密度", "Curve sampling density")} value={samples} onChange={e => setSamples(Number(e.target.value))}><option value="300">{q("300 · 快速", "300 · Quick")}</option><option value="900">{q("900 · 精细", "900 · Fine")}</option><option value="2400">{q("2400 · 高密度", "2400 · Dense")}</option></select></label>
      <div className="oa-preview"><strong>{q("实时计算预览", "Live calculation preview")}</strong><small>{q("保存的 M2 间隙", "Saved M2 gap")} {number(savedGap, 3)} mm</small><button disabled={busy || !data || mode !== 'cavity' || !stable || Math.abs(Number(gap) - savedGap) < 1e-9} onClick={() => onAdoptGap(Number(gap))}>{q("将此间隙用于新设计 →", "Use this gap in a new design →")}</button></div>
    </div>
    <div className="oa-toolbar"><label>{q("分析量", "Display quantity")}<select aria-label={q("光学分析量", "Optical analysis quantity")} value={view} onChange={e => setView(e.target.value)}><option value="radius">{q("光束尺寸 w(z)", "Beam size w(z)")}</option><option value="envelope">{q("对称包络 ±w(z)", "Symmetric envelope ±w(z)")}</option><option value="inverse">{q("波前曲率 1/R(z)", "Wavefront curvature 1/R(z)")}</option><option value="curvature">{q("波前曲率半径 R(z)", "Wavefront radius of curvature R(z)")}</option>{mode === 'cavity' && <option value="stability">{q("M2 稳定性扫描", "M2 stability scan")}</option>}</select></label>{['radius', 'envelope'].includes(view) && <><select aria-label={q("光束尺寸单位", "Beam size unit")} value={unit} onChange={e => setUnit(e.target.value)}><option value="um">μm</option><option value="mm">mm</option></select><select aria-label={q("半径或直径", "Radius or diameter")} value={diameter ? 'diameter' : 'radius'} onChange={e => setDiameter(e.target.value === 'diameter')}><option value="radius">{q("半径 w", "Radius w")}</option><option value="diameter">{q("直径 2w", "Diameter 2w")}</option></select></>}
      <div className="oa-export"><button disabled={!data} onClick={() => downloadCsv(data, filename, scanning)}>{q("数据 CSV", "Data CSV")}</button><button disabled={!figure} onClick={() => plot.current?.exportImage('svg').catch(err => setError(err))}>SVG</button><button disabled={!figure} onClick={() => plot.current?.exportImage('png').catch(err => setError(err))}>PNG</button></div>
    </div>
    <div className="oa-workbench"><div className="oa-graph-panel">
      <div className="oa-zoom"><span>{q("视野", "View")}</span>{!scanning && [['all', q("全程", "Full path")], ['crystal', q("晶体", "Crystal")], ['active', q("掺杂段", "Doped section")], ['focus', q("束腰 ±2 mm", "Waist ±2 mm")]].map(([key, title]) => <button className={extent === key ? 'active' : ''} key={key} onClick={() => setExtent(key)}>{title}</button>)}<button className={pan ? 'active' : ''} onClick={() => setPan(!pan)}>{pan ? q("拖动平移", "Drag to pan") : q("框选放大", "Drag to zoom")}</button></div>
      {!scanning && <div className="oa-range"><span>{q("自定 z / mm", "Custom z / mm")}</span>{[0, 1].map(i => <input type="number" step="any" key={i} aria-label={i ? q("视野终点 mm", "View end / mm") : q("视野起点 mm", "View start / mm")} placeholder={number(range[i], 3)} value={customRange[i]} onChange={e => { setCustomRange(prev => prev.map((v, j) => j === i ? e.target.value : v)); setExtent('custom'); }} />)}<small>{q("双击图面复位 · 图例可切换曲线", "Double-click plot to reset · toggle traces in the legend")}</small></div>}
      {!valid ? <div className="oa-placeholder" role="alert">{q("请输入 0.001–2000 mm 的 M2 间隙。", "Enter an M2 gap between 0.001 and 2000 mm.")}</div> : error && !data ? <div className="oa-placeholder" role="alert">{errorText(error)}</div> : !figure ? <div className="oa-placeholder" role="status">{q("正在计算分段 q 参数与稳定性曲线…", "Calculating segment q parameters and stability curves…")}</div> : <ScientificPlot ref={plot} data={figure.data} layout={figure.layout} filename={filename} onPoint={x => { if (Number.isFinite(x)) { if (scanning) setGap(Number(x.toFixed(6))); else setCursor(x); } }} />}
      <div className="oa-plot-caption">{scanning ? q("−1 < m < 1 为稳定区。纵轴初始显示 ±1.5；曲线保留真实数值，可缩放查看。点击曲线即可移动 M2。", "The cavity is stable for −1 < m < 1. The initial vertical view spans ±1.5. Zoom to inspect other values. Click a trace to move M2.") : q("点击曲线定位游标；输入任意 z 可精确求值。浅色区域为晶体，绿色区域为掺杂段。", "Click a trace to place the cursor or enter z for an exact value. Light shading marks the crystal. Green marks the doped section.")}{data && !scanning && q(` 实际 ${data.trace.sample_count} 点（包含边界与束腰加密点）。`, ` ${data.trace.sample_count} actual samples including additional points at boundaries and waists.`)}</div>
      {data && mode === 'cavity' && !stable && <p className="oa-alert">{q("当前参数下无稳定自洽腔模。", "No stable self-consistent cavity mode for these inputs.")}{scanning ? q("可沿扫描曲线选择稳定区内的 M2 间隙。", "Select an M2 gap inside the stable region of the scan.") : data.cold_reference?.points.length ? q("虚线仅为同间隙冷腔参考。", "The dashed trace shows the cold cavity at the same gap for reference.") : q("不绘制虚构光束；切换稳定性扫描查看边界。", "Switch to the stability scan to see the limits.")}</p>}
      {error && data && <p role="alert" className="oa-alert">{errorText(error)}</p>}
    </div><aside className="oa-inspector">
      <div className="oa-inspector-title">{q("精确游标", "Exact cursor")} <span>{q("非插值", "Direct evaluation")}</span></div><label>{q("z / mm · 相对 M1", "z / mm · Relative to M1")}<input type="number" step="any" aria-label={q("精确游标 z mm", "Exact cursor z / mm")} value={cursor} onChange={e => setCursor(e.target.value)} /></label>
      {point ? <><div className="oa-probe-main"><small>{q("1/e² 强度半径 w", "1/e² intensity radius w")}</small><strong>{number(point.w_mm * 1000, 6)} <em>μm</em></strong></div><dl><dt>{q("波前半径 R", "Wavefront radius R")}</dt><dd>{number(point.R_mm, 5)} mm</dd><dt>{q("曲率 1/R", "Curvature 1/R")}</dt><dd>{number(point.inverse_R_per_mm, 9)} mm⁻¹</dd><dt>Re(q)</dt><dd>{number(point.q_real_mm, 6)} mm</dd><dt>Im(q)</dt><dd>{number(point.q_imag_mm, 6)} mm</dd><dt>{q("介质折射率 n", "Refractive index n")}</dt><dd>{number(point.n, 7)}</dd></dl></> : <p className="oa-note">{data && cursor !== '' && (Number(cursor) < data.z_range_mm[0] || Number(cursor) > data.z_range_mm[1]) ? q(`可用范围 ${number(data.z_range_mm[0], 3)} 至 ${number(data.z_range_mm[1], 3)} mm`, `Valid range ${number(data.z_range_mm[0], 3)} to ${number(data.z_range_mm[1], 3)} mm`) : data?.trace.points.length ? q("正在求值…", "Evaluating…") : q("无可用腔模读数", "No cavity-mode reading available")}</p>}
      <p className="oa-note">{q("介质 / 透镜边界取出射侧，终点取内侧。R = ∞ 表示平波前。", "Material and lens interfaces use the exit side. The final point uses the interior side. R = ∞ indicates a flat wavefront.")}</p>
      {matrix && <div className="oa-matrix"><div className="oa-inspector-title">{q("往返矩阵 · M1", "Round-trip matrix · M1")}</div><div className="oa-matrix-grid">{[['A', matrix.A, ''], ['B', matrix.B_mm, 'mm'], ['C', matrix.C_per_mm, 'mm⁻¹'], ['D', matrix.D, '']].map(([key, val, suffix]) => <div key={key}><small>{key} {suffix}</small><strong>{number(val, 7)}</strong></div>)}</div><dl><dt>det(M)</dt><dd>{number(matrix.determinant, 9)}</dd><dt>m = (A+D)/2</dt><dd className={stable ? 'oa-good' : 'oa-bad'}>{number(data.stability.m, 8)}</dd><dt>{q('稳定余量 1−|m|','Stability margin 1−|m|')}</dt><dd>{number(1 - Math.abs(data.stability.m), 7)}</dd></dl></div>}
      <p className="oa-note">{legacyDiagnostic(data?.planes, q)}</p>
    </aside></div>
    {data && <div className="oa-details"><div className="oa-detail-tabs">{[['points', q("束腰与关键截面", "Waists and key planes")], ['raw', q("原始数值", "Raw values")], ['model', q("模型与假设", "Model and assumptions")]].map(([key, name]) => <button className={detail === key ? 'active' : ''} onClick={() => setDetail(key)} key={key}>{name}</button>)}</div>
      {detail === 'points' && <><div className="oa-waists">{data.trace.waists.length ? data.trace.waists.map((w, i) => <article key={i}><small>{q("解析束腰", "Analytic waist")} {i + 1} · z {number(w.z_mm, 6)} mm</small><strong>w₀ {number(w.w_mm * 1000, 6)} μm</strong><span>{q("局部 zR", "Local zR")} {number(w.z_R_mm, 6)} {q("mm · 远场半角", "mm · Far-field half-angle")} {number(w.divergence_half_mrad, 5)} mrad</span></article>) : <p className="oa-note">{q("当前范围内没有可报告的解析束腰。", "No analytic waist to report in the current range.")}</p>}</div><div className="oa-table"><table><thead><tr><th>{q("截面 / mm", "Plane / mm")}</th><th>{q("取值侧", "Evaluation side")}</th><th>n</th><th>w / μm</th><th>R / mm</th></tr></thead><tbody>{boundRows.map((p, i) => <tr key={i}><td>{data.markers.filter(m => Math.abs(m.z_mm - p.z_mm) < 1e-7).map(m => legacyChartMarker(m.label, q)).join(' / ') || q("截面", "Plane")} · {number(p.z_mm, 6)}</td><td>{legacyState(p.side, q)}</td><td>{number(p.n, 6)}</td><td>{number(p.w_mm * 1000, 6)}</td><td>{number(p.R_mm, 5)}</td></tr>)}</tbody></table></div></>}
      {detail === 'raw' && <><div className="oa-pagination"><span>{data.trace.sample_count} {q("个传播采样点 · 保留内部精度，显示 8 位小数", "propagation samples · display rounded to 8 decimals")}</span><button disabled={page === 0} onClick={() => setPage(page - 1)}>{q("上一页", "Previous page")}</button><span>{page + 1} / {Math.max(1, Math.ceil(data.trace.points.length / 50))}</span><button disabled={(page + 1) * 50 >= data.trace.points.length} onClick={() => setPage(page + 1)}>{q("下一页", "Next page")}</button></div><div className="oa-table oa-raw"><table><thead><tr><th>z / mm</th><th>w / μm</th><th>R / mm</th><th>Re(q) / mm</th><th>Im(q) / mm</th><th>n</th></tr></thead><tbody>{data.trace.points.slice(page * 50, (page + 1) * 50).map((p, i) => <tr key={i}>{[p.z_mm, p.w_mm * 1000, p.R_mm, p.q_real_mm, p.q_imag_mm, p.n].map((v, j) => <td key={j}>{number(v, 8)}</td>)}</tr>)}</tbody></table></div></>}
      {detail === 'model' && <div className="oa-model">
        <p>{q("真空波长", "Vacuum wavelength")} {number(data.wavelength_nm, 2)} {q("nm。模型使用物理坐标 z 和薄透镜近似，1/q = 1/R − iλ₀/(πnw²)。", "nm. The model uses physical z and the thin-lens approximation, 1/q = 1/R − iλ₀/(πnw²).")}</p>
        {data.notes.map((note, i) => <p key={i}>{legacyDiagnostic(note, q)}</p>)}
        {mode === 'pump' && <p>{q("等效 M² =", "Effective M² =")} {number(data.estimated_M2, 6)}{q("。由标称芯径和 NA 推算的尺寸依赖源填充假设。", ". Size estimates from the nominal fiber core diameter and NA depend on the source fill assumption.")}</p>}
        {data.scan?.cold_upper_exclusive_mm != null && <p>{q("此冷腔的稳定间隙上界为 d₂ <", "For this cold cavity, the upper stability bound is d₂ <")} {number(data.scan.cold_upper_exclusive_mm, 8)} {q('mm。', 'mm.')}</p>}
        {data.scan && <p>{q("每条热透镜曲线对应一个试算焦距。实际热焦距需要测量或热模型给出。", "Each thermal lens curve shows a trial focal length. Determine the actual thermal focal length by measurement or thermal modeling.")}</p>}
        <p>{q("此处调整间隙会重新计算 ABCD 预览。使用“将此间隙用于新设计”可保存另一份结果。", "Adjusting the gap recalculates the ABCD preview. Use this gap in a new design to save a separate result.")}</p>
      </div>}
    </div>}
  </section>;
}
