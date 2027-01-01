import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { chainOpticalGeometry, chainOutcouplingStates } from '../components/chainOpticalGeometry';
import { sectionView } from '../components/chainLab';
import { AgentFeed, CanvasScope } from '../components/CanvasActivity';
import {
  buildChainBomRows,
  exportBomCsv,
  exportEngineeringReportHtml,
  exportSvgCanvas,
} from '../components/exportEngine';
import { downloadBlob } from '../components/downloadFile';
import ChainLabSection from '../components/ChainLabSection';
import SystemChainOpticalPlot from '../components/SystemChainOpticalPlot';
import ChainReceiverSpot from '../components/ChainReceiverSpot';
import OpticalFlowBar, { wavelengthColor } from './OpticalFlowBar';
import OperationFlowPanel from './OperationFlowPanel';
import StudyOscilloscope from './StudyOscilloscope';
import '../components/ChainLab.css';
import '../components/SystemChainOpticalPlot.css';
import './LiveViewerApp.css';

const fmt = (v, digits = 4) => (Number.isFinite(v) ? Number(v.toPrecision(digits)) : '—');
const safeSlug = (title) => String(title || 'beamweft').replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'beamweft';

function useDeltaFlash(value) {
  const prevRef = useRef(value);
  const [delta, setDelta] = useState(null);
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = value;
    if (Number.isFinite(prev) && Number.isFinite(value) && Math.abs(value - prev) > 1e-6) {
      setDelta(value - prev);
      const timer = setTimeout(() => setDelta(null), 4000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [value]);
  return delta;
}

function ConvergenceSparkline({ historyIndex, activeSnapshotId, onSelectSnapshot, onReturnLive }) {
  const points = useMemo(() => {
    const solved = (historyIndex || []).filter((h) => h.tool === 'bench_solve' && Number.isFinite(h.out_w));
    if (solved.length < 2) return null;
    const vals = solved.map((s) => s.out_w);
    const min = Math.min(...vals), max = Math.max(...vals);
    const span = Math.max(1e-6, max - min);
    const w = 92, h = 22, pad = 3;
    const coords = solved.map((s, idx) => ({
      ...s,
      x: pad + (idx / (solved.length - 1)) * (w - 2 * pad),
      y: h - pad - ((s.out_w - min) / span) * (h - 2 * pad),
    }));
    return { w, h, coords, first: vals[0], last: vals.at(-1) };
  }, [historyIndex]);

  if (!points) return null;
  const d = points.coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const delta = points.last - points.first;
  return (
    <div className="lv-spark" title="AI 多轮调参目标功率收敛轨迹">
      <svg viewBox={`0 0 ${points.w} ${points.h}`} width={points.w} height={points.h} aria-hidden="true">
        <path d={d} className="lv-spark-path" />
        {points.coords.map((p, idx) => {
          const isCur = activeSnapshotId ? activeSnapshotId === p.snapshot_id : idx === points.coords.length - 1;
          return (
            <circle
              key={p.snapshot_id}
              cx={p.x}
              cy={p.y}
              r={isCur ? 2.6 : 1.7}
              className={`lv-spark-pt ${isCur ? 'is-cur' : ''}`}
              onClick={() => (idx === points.coords.length - 1 ? onReturnLive() : onSelectSnapshot(p.snapshot_id))}
            />
          );
        })}
      </svg>
      <span className={`lv-spark-delta ${delta >= 0 ? 'up' : 'down'}`}>
        {delta >= 0 ? '+' : ''}{fmt(delta, 2)}W
      </span>
    </div>
  );
}

export default function LiveViewerApp() {
  const [state, setState] = useState(null);
  const [connected, setConnected] = useState(false);
  const [view, setView] = useState('3d');
  const [veilOpen, setVeilOpen] = useState(false);
  const [veilTab, setVeilTab] = useState('flow');
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState(null);
  const [showCavityModes, setShowCavityModes] = useState(true);
  const [fancy, setFancy] = useState(true);
  const [focusedStage, setFocusedStage] = useState(null);
  const [focusRequest, setFocusRequest] = useState(null);
  const [scrubSnapshot, setScrubSnapshot] = useState(null);
  const [seenStudyCount, setSeenStudyCount] = useState(0);
  const snapshotExportRef = useRef(null);
  const plot2dRef = useRef(null);

  useEffect(() => {
    let active = true;
    fetch('/api/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) {
          setState(data);
          setSeenStudyCount((data.studies || []).length);
        }
      })
      .catch(() => {});

    const es = new EventSource('/api/events');
    es.onopen = () => {
      if (active) setConnected(true);
    };
    es.onmessage = (evt) => {
      if (!active) return;
      try {
        setState(JSON.parse(evt.data));
        setConnected(true);
      } catch {
        // Ignore malformed SSE heartbeats
      }
    };
    es.onerror = () => {
      if (active) setConnected(false);
    };
    return () => {
      active = false;
      es.close();
    };
  }, []);

  useEffect(() => {
    if (!veilOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setVeilOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [veilOpen]);

  const historyIndex = state?.historyIndex || [];
  const studies = state?.studies || [];
  const viewingStudies = view === 'studies' || (veilOpen && veilTab === 'studies');
  const unreadStudies = viewingStudies ? 0 : Math.max(0, studies.length - seenStudyCount);

  const loadSnapshot = useCallback(async (snapshotId) => {
    try {
      const resp = await fetch(`/api/snapshot/${encodeURIComponent(snapshotId)}`);
      if (!resp.ok) return null;
      const snap = await resp.json();
      setScrubSnapshot(snap);
      return snap;
    } catch {
      return null;
    }
  }, []);

  const returnLive = useCallback(() => {
    setScrubSnapshot(null);
  }, []);

  const displayed = scrubSnapshot || state;
  const graph = displayed?.graph || null;
  const analyses = displayed?.analysesByNode || {};
  const run = displayed?.run || null;
  const spatial = displayed?.spatial || run?.spatial || null;
  const summary = displayed?.summary || null;
  const receiverIntensity = displayed?.receiverIntensity || {};
  const activeProbe = displayed?.activeProbe || null;

  const activeOp = state?.activeOp || null;
  const operations = state?.operations || [];
  const canvasEvents = state?.canvasEvents || [];
  const stageProgress = state?.stageProgress || {};
  const clientName = state?.clientName || 'MCP';
  const revision = displayed?.revision || state?.version || 1;
  const ignitionSeq = state?.solveSeq || 0;

  const geometry = useMemo(
    () => (graph ? chainOpticalGeometry(graph, analyses, spatial) : null),
    [graph, analyses, spatial]
  );

  const scene = useMemo(() => {
    if (!geometry) return null;
    return {
      ...geometry,
      sections: geometry.sections.map((section) => ({
        ...section,
        traces: [
          ...(showCavityModes ? section.cavityModes : []),
          ...section.traces.filter((t) => t.field_basis !== 'cavity-mode'),
        ],
      })),
    };
  }, [geometry, showCavityModes]);

  const drawing = useMemo(() => (scene ? sectionView(scene, null) : null), [scene]);
  const outputStates = useMemo(
    () => (scene && graph ? chainOutcouplingStates(scene, graph, run, false) : []),
    [scene, graph, run]
  );

  const requests = useMemo(() => {
    if (!graph) return [];
    return (graph.nodes || [])
      .filter((n) => n.kind === 'layout')
      .map((node) => ({
        node,
        active: analyses[node.uid] ? { data: analyses[node.uid] } : null,
      }));
  }, [graph, analyses]);

  const handleFocusStage = useCallback((stageUid) => {
    if (!stageUid) return;
    setFocusedStage(stageUid);
    setView('3d');
    setFocusRequest({ seq: Date.now(), stageUid });
  }, []);

  const spatialReceivers = spatial?.receivers || [];
  const hasSpots = spatialReceivers.length > 0;
  const hasStudies = studies.length > 0;
  if ((view === 'spot' && !hasSpots) || (view === 'studies' && !hasStudies)) {
    setView('3d');
  }
  const osc = summary?.oscillator;
  const boundary = osc?.thermal_boundary_model;
  const conversions = summary?.conversions || [];
  const receivers = summary?.receivers || [];
  const lastRec = receivers.at(-1);

  const receiverSpots = useMemo(() => {
    if (!spatialReceivers.length) return [];
    return spatialReceivers
      .map((rec) => {
        const measurement = receiverIntensity[rec.uid];
        if (!measurement) return null;
        return {
          uid: rec.uid,
          stageUid: rec.node_uid || rec.field?.plane?.layout_uid || null,
          planeUid: rec.field?.plane?.plane_uid || null,
          wavelength_nm: rec.wavelength_nm,
          color: wavelengthColor(rec.wavelength_nm),
          measurement,
        };
      })
      .filter(Boolean);
  }, [spatialReceivers, receiverIntensity]);

  const remoteProbe = useMemo(() => {
    if (!activeProbe || !fancy) return null;
    const probes = activeProbe.cold_paraxial?.probes;
    if (!probes?.length) return null;
    const zVal = probes[Math.floor(probes.length / 2)].z_mm;
    const mm = activeProbe.mode_matching;
    const summaryBits = [
      `z ${fmt(zVal, 3)} mm`,
      mm?.pump_to_mode_ratio != null ? `w_p/w_c ${fmt(mm.pump_to_mode_ratio, 3)}` : null,
    ].filter(Boolean);
    return {
      stageUid: activeProbe.stage_uid,
      z: zVal,
      summary: summaryBits.join(' · '),
    };
  }, [activeProbe, fancy]);

  const registerSnapshot = useCallback((fn) => {
    snapshotExportRef.current = fn;
  }, []);

  const isWorking = Boolean(activeOp && activeOp.status === 'running');
  const activeOpLabel = isWorking ? `${activeOp.label || activeOp.tool}` : undefined;

  const missionFx = useMemo(
    () => ({
      darkroom: true,
      ignitionSeq,
      ambientFlow: fancy,
      focusRequest,
      remoteProbe,
      receiverSpots,
      inspectActive: isWorking,
      inspectStage: activeOp?.stage_uid || focusedStage,
      registerSnapshot,
    }),
    [ignitionSeq, fancy, focusRequest, remoteProbe, receiverSpots, isWorking, activeOp?.stage_uid, focusedStage, registerSnapshot]
  );

  // Publication-grade exports reusing Desktop's verified exportEngine.js
  const export2dDiagram = useCallback(async (format, theme = 'light') => {
    const svg = plot2dRef.current?.querySelector('svg.chain-optical-svg') || plot2dRef.current?.querySelector('svg');
    if (!svg) return;
    await exportSvgCanvas(svg, safeSlug(displayed?.title), { format, theme, scale: 2 });
  }, [displayed?.title]);

  const exportBom = useCallback(() => {
    if (!graph) return;
    const rows = buildChainBomRows(graph);
    exportBomCsv(rows, safeSlug(displayed?.title), 'zh', 'BeamWeft 2.0 Headless');
  }, [graph, displayed?.title]);

  const exportBeamProfileCsv = useCallback(() => {
    if (!scene?.sections?.length) return;
    const lines = ['Stage,Channel,Wavelength (nm),Axis,z (mm),Radius w (um),Diameter 2w (um),Basis'];
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    for (const sec of scene.sections) {
      const stLabel = sec.label || sec.uid;
      for (const tr of sec.traces || []) {
        for (const seg of tr.segments || []) {
          for (const pt of seg) {
            if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
            const zMm = Number(pt[0].toFixed(4));
            const rUm = Number((pt[1] * 1000).toFixed(4));
            const dUm = Number((pt[1] * 2000).toFixed(4));
            lines.push([
              esc(stLabel),
              esc(tr.name || tr.path_uid || 'primary'),
              Number.isFinite(tr.wavelength_nm) ? Number(tr.wavelength_nm.toFixed(3)) : '',
              esc(tr.axis || 'tangential'),
              zMm,
              rUm,
              dUm,
              esc(tr.field_basis || tr.solution_basis || ''),
            ].join(','));
          }
        }
      }
    }
    downloadBlob(
      `${safeSlug(displayed?.title)}-beam-radius-z.csv`,
      new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    );
  }, [scene, displayed?.title]);

  const exportReport = useCallback(() => {
    if (!graph) return;
    const svg = plot2dRef.current?.querySelector('svg.chain-optical-svg') || plot2dRef.current?.querySelector('svg') || null;
    const kpis = [];
    if (osc?.average_power_w != null) {
      kpis.push({ label: `振荡输出 (${fmt(osc.wavelength_nm, 4)} nm)`, value: `${fmt(osc.average_power_w, 4)} W` });
    }
    if (osc?.thermal_focal_mm != null) {
      kpis.push({ label: '等效热焦距 f_th', value: `${fmt(osc.thermal_focal_mm, 4)} mm` });
    }
    if (osc?.pulse_fwhm_ns != null) {
      kpis.push({ label: '调Q 脉宽 / 单脉冲', value: `${fmt(osc.pulse_fwhm_ns, 3)} ns · ${fmt(osc.pulse_energy_uj, 4)} µJ` });
    }
    if (lastRec?.average_power_w != null) {
      kpis.push({ label: `最终输出 (${fmt(lastRec.wavelength_nm, 4)} nm)`, value: `${fmt(lastRec.average_power_w, 4)} W` });
    }
    const stageReceipts = [];
    if (osc) {
      stageReceipts.push({
        label: `振荡级 (${osc.operation || 'oscillator'})`,
        status: osc.status || 'completed',
        summary: boundary?.note || '',
        metrics: [
          { label: '平均功率', value: `${fmt(osc.average_power_w, 4)} W` },
          { label: '热焦距', value: `${fmt(osc.thermal_focal_mm, 4)} mm` },
          { label: '腔模半径', value: `${fmt((osc.mode_radius_mm || 0) * 1000, 4)} µm` },
          { label: '轴心温度', value: `${fmt(osc.axis_temperature_k, 4)} K` },
        ],
      });
    }
    for (const c of conversions) {
      const chLast = c.channels?.at(-1);
      stageReceipts.push({
        label: `${(c.material || 'Crystal').toUpperCase()} · ${(c.process || 'NLO').toUpperCase()}`,
        status: 'completed',
        metrics: [
          ...(c.conversion_efficiency_pct != null ? [{ label: '转换效率', value: `${fmt(c.conversion_efficiency_pct, 3)} %` }] : []),
          ...(chLast?.average_power_w != null ? [{ label: `${fmt(chLast.wavelength_nm, 4)} nm 输出`, value: `${fmt(chLast.average_power_w, 4)} W` }] : []),
          ...(chLast?.fwhm_ns != null ? [{ label: '脉宽', value: `${fmt(chLast.fwhm_ns, 3)} ns` }] : []),
        ],
      });
    }
    for (const r of spatialReceivers) {
      stageReceipts.push({
        label: `2D 空间接收面 · ${r.uid} (${fmt(r.wavelength_nm, 4)} nm)`,
        status: spatial?.status || 'completed',
        metrics: [
          { label: '光斑半径 w_T × w_S', value: `${fmt((r.field?.radii_mm?.tangential || 0) * 1000, 4)} × ${fmt((r.field?.radii_mm?.sagittal || 0) * 1000, 4)} µm` },
          { label: '走离质心偏移 Δx', value: `${fmt((r.field?.centroid_mm?.tangential || 0) * 1000, 3)} µm` },
        ],
      });
    }
    exportEngineeringReportHtml({
      title: displayed?.title || 'BeamWeft Optical Simulation',
      subtitle: `BeamWeft 2.0 · ${clientName}`,
      svgElement: svg,
      kpis,
      bomRows: buildChainBomRows(graph),
      stageReceipts,
      filenameBase: safeSlug(displayed?.title),
      lang: 'zh',
    });
  }, [graph, osc, boundary, lastRec, conversions, spatialReceivers, spatial?.status, displayed?.title, clientName]);

  const oscDelta = useDeltaFlash(osc?.average_power_w);
  const outDelta = useDeltaFlash(lastRec?.average_power_w);
  const subtitleOps = useMemo(() => [...operations].reverse().slice(0, 3), [operations]);

  return (
    <AgentFeed external={fancy ? canvasEvents : []} label={fancy ? activeOpLabel : undefined} defaultFollow={true}>
      <CanvasScope kind="chain" version={revision} snapshot={graph} dirty={false} run={run}>
        <div
          className={`lv-stage-root ${fancy ? 'lv-fx-fancy' : 'lv-fx-quiet'} ${isWorking ? 'lv-is-working' : ''} ${view === '3d' ? 'is-3d-mode' : 'is-flat-mode'}`}
          onClick={() => menuOpen && setMenuOpen(false)}
        >
          {fancy && isWorking && <div className="lv-top-laser-thread" aria-hidden="true" />}

          {/* Full-Bleed Primary Stage (100% viewport) */}
          <main className="lv-viewport-full">
            {!graph || !geometry?.sections?.length ? (
              <div className="lv-standby">
                <div className="lv-standby-ring" aria-hidden="true">
                  <span />
                  <i />
                </div>
                <h1>BeamWeft</h1>
                <p>等待外部 Agent 接入光路 — Antigravity · Claude Code · Codex · DeepSeek Harness</p>
              </div>
            ) : view === '3d' ? (
              <div className="lv-3d-stage chain-show-lab">
                <ChainLabSection
                  graph={graph}
                  scene={geometry}
                  section={null}
                  analyses={analyses}
                  requests={requests}
                  changed={null}
                  reference={null}
                  currentRun={run}
                  selection={selection}
                  onSelect={setSelection}
                  onDragSelect={setSelection}
                  beginMove={() => ({ update() {}, finish() {}, cancel() {} })}
                  disabled
                  missionFx={missionFx}
                  onReceivers={hasSpots ? () => setView('spot') : undefined}
                  onReturn={() => setView('2d')}
                />
              </div>
            ) : view === '2d' ? (
              <div className="lv-flat-stage lv-2d-stage" ref={plot2dRef}>
                <SystemChainOpticalPlot
                  scene={drawing}
                  spatial={spatial}
                  run={run}
                  selection={selection}
                  onSelect={setSelection}
                  graph={graph}
                  editingDisabled
                  outputStates={outputStates}
                  showCavityModes={showCavityModes}
                  onShowCavityModes={setShowCavityModes}
                  onShowReceivers={hasSpots ? () => setView('spot') : undefined}
                />
              </div>
            ) : view === 'spot' ? (
              <div className="lv-flat-stage lv-spot-stage">
                {spatialReceivers.map((rec) => {
                  const meas = receiverIntensity[rec.uid];
                  return (
                    <div key={rec.uid} className="lv-spot-item">
                      <div className="lv-spot-caption">
                        <strong>{rec.uid} · {fmt(rec.wavelength_nm, 5)} nm</strong>
                        <span>
                          w_T {fmt((rec.field?.radii_mm?.tangential || 0) * 1000, 4)} µm · w_S{' '}
                          {fmt((rec.field?.radii_mm?.sagittal || 0) * 1000, 4)} µm · Δx{' '}
                          {fmt((rec.field?.centroid_mm?.tangential || 0) * 1000, 3)} µm
                        </span>
                      </div>
                      {meas ? (
                        <ChainReceiverSpot
                          receiverId={rec.uid}
                          wavelength={fmt(rec.wavelength_nm, 5)}
                          measurement={meas}
                          absolute
                        />
                      ) : (
                        <p className="lv-veil-empty">暂无光强栅格数据。</p>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="lv-flat-stage lv-studies-full">
                <StudyOscilloscope studies={studies} compact={false} />
              </div>
            )}
          </main>

          {/* Top Floating Frameless Bar */}
          <header className="lv-float-top">
            <div className="lv-top-left">
              <i className={`lv-status-dot ${connected ? (isWorking ? 'is-working' : 'is-live') : 'is-off'}`} />
              <span className="lv-title-text">{displayed?.title || 'BeamWeft'}</span>
              {isWorking && (
                <span className="lv-working-tag">{clientName} · {activeOp.label || activeOp.tool}</span>
              )}
              {scrubSnapshot && !isWorking && (
                <button type="button" className="lv-replay-return" onClick={returnLive}>
                  对比快照 #{scrubSnapshot.seq} · 返回实时
                </button>
              )}
            </div>

            <nav className="lv-nav-clean" role="tablist" aria-label="视图">
              <button type="button" role="tab" aria-selected={view === '3d'} onClick={() => setView('3d')}>
                3D
              </button>
              <button type="button" role="tab" aria-selected={view === '2d'} onClick={() => setView('2d')}>
                2D 光斑-z
              </button>
              {hasSpots && (
                <button type="button" role="tab" aria-selected={view === 'spot'} onClick={() => setView('spot')}>
                  光斑
                </button>
              )}
              {hasStudies && (
                <button
                  type="button"
                  role="tab"
                  className={unreadStudies > 0 ? 'has-dot' : undefined}
                  aria-selected={view === 'studies'}
                  onClick={() => {
                    setSeenStudyCount(studies.length);
                    setView('studies');
                  }}
                >
                  示波器
                </button>
              )}
            </nav>

            <div className="lv-top-right">
              <div className="lv-readout-inline">
                {osc?.average_power_w != null && (
                  <span className="lv-metric-gold">
                    {fmt(osc.wavelength_nm, 4)}nm <b>{fmt(osc.average_power_w, 3)}W</b>
                    {oscDelta != null && <em>{oscDelta > 0 ? '+' : ''}{fmt(oscDelta, 2)}</em>}
                  </span>
                )}
                {lastRec?.average_power_w != null && (
                  <span className="lv-metric-uv">
                    {fmt(lastRec.wavelength_nm, 4)}nm <b>{fmt(lastRec.average_power_w, 3)}W</b>
                    {outDelta != null && <em>{outDelta > 0 ? '+' : ''}{fmt(outDelta, 2)}</em>}
                  </span>
                )}
              </div>

              {view === '2d' && graph && (
                <>
                  <button
                    type="button"
                    className="lv-action-link"
                    title="导出出版级白底矢量 SVG 光斑-z 轴图"
                    onClick={() => export2dDiagram('svg', 'light')}
                  >
                    白底 SVG
                  </button>
                  <button
                    type="button"
                    className="lv-action-link"
                    title="导出光斑半径随 z 变化的原始 CSV 数据（可直接导入 Origin / MATLAB / Python）"
                    onClick={exportBeamProfileCsv}
                  >
                    w(z) CSV
                  </button>
                </>
              )}

              <button
                type="button"
                className={`lv-action-link ${veilOpen ? 'is-active' : ''}`}
                onClick={() => setVeilOpen((v) => !v)}
              >
                {veilOpen ? '关闭' : '细节'}
              </button>

              <div className="lv-more-wrap" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="lv-action-link"
                  aria-expanded={menuOpen}
                  aria-label="导出与更多"
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  ···
                </button>
                {menuOpen && (
                  <div className="lv-more-menu">
                    {view === '2d' && graph && (
                      <>
                        <button type="button" onClick={() => { export2dDiagram('svg', 'light'); setMenuOpen(false); }}>
                          论文白底矢量图 (SVG)
                        </button>
                        <button type="button" onClick={() => { export2dDiagram('png', 'light'); setMenuOpen(false); }}>
                          论文白底高清图 (2× PNG)
                        </button>
                        <button type="button" onClick={() => { export2dDiagram('png', 'dark'); setMenuOpen(false); }}>
                          暗色 2D 高清图 (2× PNG)
                        </button>
                      </>
                    )}
                    {view === '3d' && graph && (
                      <button type="button" onClick={() => { snapshotExportRef.current?.(); setMenuOpen(false); }}>
                        3D 暗房高清截图 (PNG)
                      </button>
                    )}
                    {graph && (
                      <>
                        <button type="button" onClick={() => { exportBeamProfileCsv(); setMenuOpen(false); }}>
                          光斑半径-z 原始数据 (CSV)
                        </button>
                        <button type="button" onClick={() => { exportBom(); setMenuOpen(false); }}>
                          光学元件清单 (BOM CSV)
                        </button>
                        <button type="button" onClick={() => { exportReport(); setMenuOpen(false); }}>
                          完整仿真报告 (HTML / PDF)
                        </button>
                        <a href="/api/export.json" download="beamweft-bench.beamweft.json" onClick={() => setMenuOpen(false)}>
                          工程源文件 (.beamweft.json)
                        </a>
                      </>
                    )}
                    <button type="button" onClick={() => { setFancy((v) => !v); setMenuOpen(false); }}>
                      {fancy ? '切为静默模式' : '开启暗房光感'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>

          {/* Bottom Natural Pitch-Black Atmospheric Floor (Zero Boxes) */}
          {view === '3d' && graph && (
            <footer className="lv-bottom-fade">
              <div className="lv-subtitles" onClick={() => { setVeilTab('flow'); setVeilOpen(true); }} title="点击展开透明操作细节">
                {subtitleOps.map((op, i) => (
                  <div key={op.op_id} className={`lv-sub-line depth-${i} ${op.status === 'running' ? 'is-running' : ''}`}>
                    <i />
                    <span>{op.label || op.tool}</span>
                    {op.result_summary && <em>{op.result_summary}</em>}
                  </div>
                ))}
              </div>

              <OpticalFlowBar
                graph={graph}
                summary={summary}
                stageProgress={stageProgress}
                activeOp={activeOp}
                spatialReceivers={spatialReceivers}
                focusedStage={focusedStage}
                fancy={fancy}
                onFocusStage={handleFocusStage}
                onOpenSpot={() => setView('spot')}
              />

              <div className="lv-bottom-right">
                <ConvergenceSparkline
                  historyIndex={historyIndex}
                  activeSnapshotId={scrubSnapshot?.snapshot_id || null}
                  onSelectSnapshot={loadSnapshot}
                  onReturnLive={returnLive}
                />
                {historyIndex.length >= 2 && (
                  <div className="lv-dot-scrubber" role="group" aria-label="历史步骤对比">
                    {historyIndex.map((item, idx) => {
                      const isCurrent = scrubSnapshot
                        ? scrubSnapshot.snapshot_id === item.snapshot_id
                        : idx === historyIndex.length - 1;
                      return (
                        <button
                          key={item.snapshot_id}
                          type="button"
                          className={`lv-dot ${isCurrent ? 'is-current' : ''} ${item.tool === 'bench_solve' ? 'is-solve' : ''}`}
                          title={`#${item.seq} ${item.label}${item.out_w != null ? ` · ${fmt(item.out_w, 3)} W` : ''}`}
                          onClick={() => (idx === historyIndex.length - 1 ? returnLive() : loadSnapshot(item.snapshot_id))}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            </footer>
          )}

          {/* On-Demand Frameless Frosted-Black Detail Veil */}
          {veilOpen && (
            <>
              <div className="lv-veil-backdrop" onClick={() => setVeilOpen(false)} aria-hidden="true" />
              <aside className="lv-veil" aria-label="实验细节">
                <div className="lv-veil-nav" role="tablist">
                  <button type="button" role="tab" aria-selected={veilTab === 'flow'} onClick={() => setVeilTab('flow')}>
                    操作流
                  </button>
                  <button type="button" role="tab" aria-selected={veilTab === 'telemetry'} onClick={() => setVeilTab('telemetry')}>
                    物理读数
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={veilTab === 'studies'}
                    onClick={() => {
                      setSeenStudyCount(studies.length);
                      setVeilTab('studies');
                    }}
                  >
                    示波器{studies.length ? ` · ${studies.length}` : ''}
                  </button>
                  <button type="button" className="lv-veil-close" aria-label="关闭细节" onClick={() => setVeilOpen(false)}>
                    ×
                  </button>
                </div>

                <div className="lv-veil-body">
                  {veilTab === 'flow' ? (
                    <OperationFlowPanel
                      clientName={clientName}
                      activeOp={activeOp}
                      operations={operations}
                      historyIndex={historyIndex}
                      activeSnapshotId={scrubSnapshot?.snapshot_id || null}
                      onSelectSnapshot={loadSnapshot}
                      onReturnLive={returnLive}
                      onFocusStage={handleFocusStage}
                    />
                  ) : veilTab === 'studies' ? (
                    <StudyOscilloscope studies={studies} compact={true} />
                  ) : (
                    <div className="lv-veil-metrics">
                      <section className="lv-metric-block">
                        <h4>振荡级与热边界</h4>
                        {osc ? (
                          <dl className="lv-clean-dl">
                            <div><dt>运转方式</dt><dd>{osc.operation} · {fmt(osc.wavelength_nm, 5)} nm</dd></div>
                            <div><dt>平均功率</dt><dd>{fmt(osc.average_power_w, 4)} W</dd></div>
                            {osc.pulse_energy_uj != null && (
                              <div><dt>单脉冲 / 脉宽</dt><dd>{fmt(osc.pulse_energy_uj, 4)} µJ · {fmt(osc.pulse_fwhm_ns, 3)} ns</dd></div>
                            )}
                            <div><dt>热光焦度 / 焦距</dt><dd>{fmt(osc.thermal_power_dioptres, 4)} D · {fmt(osc.thermal_focal_mm, 4)} mm</dd></div>
                            <div><dt>腔模 / 泵浦半径</dt><dd>{fmt((osc.mode_radius_mm || 0) * 1000, 4)} / {fmt((osc.pump_radius_mm || 0) * 1000, 4)} µm</dd></div>
                            <div><dt>轴心 / 侧壁温度</dt><dd>{fmt(osc.axis_temperature_k, 4)} / {fmt(osc.surface_temperature_k, 4)} K</dd></div>
                            {osc.output_m2 != null && <div><dt>横模 M²</dt><dd>{fmt(osc.output_m2, 3)}</dd></div>}
                          </dl>
                        ) : (
                          <p className="lv-veil-empty">尚未求解热腔。</p>
                        )}
                        {boundary && (
                          <p className="lv-boundary-note">
                            <b>{boundary.end_face_boundary === 'bonded_endcap' ? '键合无掺杂端帽约束' : '自由端面边界'}</b> — {boundary.note}
                          </p>
                        )}
                      </section>

                      {activeProbe?.mode_matching && (
                        <section className="lv-metric-block">
                          <h4>模式匹配探针</h4>
                          <dl className="lv-clean-dl">
                            <div><dt>泵浦 / 腔模</dt><dd>{fmt(activeProbe.mode_matching.pump_radius_um, 4)} / {fmt(activeProbe.mode_matching.cavity_mode_radius_um, 4)} µm</dd></div>
                            <div><dt>模式比 w_p/w_c</dt><dd>{fmt(activeProbe.mode_matching.pump_to_mode_ratio, 4)}</dd></div>
                          </dl>
                        </section>
                      )}

                      {conversions.length > 0 && (
                        <section className="lv-metric-block">
                          <h4>频率转换</h4>
                          {conversions.map((c) => (
                            <div key={c.node_uid} className="lv-conv-clean">
                              <div className="lv-conv-title">
                                <strong>{(c.material || 'Crystal').toUpperCase()} {(c.process || '').toUpperCase()}</strong>
                                {c.conversion_efficiency_pct != null && <span>η {fmt(c.conversion_efficiency_pct, 3)}%</span>}
                              </div>
                              {(c.channels || []).map((ch) => (
                                <div key={ch.channel} className="lv-conv-ch">
                                  <span>{fmt(ch.wavelength_nm, 5)} nm</span>
                                  <span>
                                    {ch.average_power_w != null ? `${fmt(ch.average_power_w, 3)} W` : ''}
                                    {ch.fwhm_ns != null ? ` · ${fmt(ch.fwhm_ns, 3)} ns` : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ))}
                        </section>
                      )}
                    </div>
                  )}
                </div>
              </aside>
            </>
          )}
        </div>
      </CanvasScope>
    </AgentFeed>
  );
}
