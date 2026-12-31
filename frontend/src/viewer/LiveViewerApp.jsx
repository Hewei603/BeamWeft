import React, { useEffect, useMemo, useState } from 'react';
import { chainOpticalGeometry, chainOutcouplingStates } from '../components/chainOpticalGeometry';
import { sectionView } from '../components/chainLab';
import ChainLabSection from '../components/ChainLabSection';
import SystemChainOpticalPlot from '../components/SystemChainOpticalPlot';
import ChainReceiverSpot from '../components/ChainReceiverSpot';
import '../components/ChainLab.css';
import '../components/SystemChainOpticalPlot.css';
import './LiveViewerApp.css';

const fmt = (v, digits = 4) => (Number.isFinite(v) ? Number(v.toPrecision(digits)) : '—');

export default function LiveViewerApp() {
  const [state, setState] = useState(null);
  const [connected, setConnected] = useState(false);
  const [view, setView] = useState('3d');
  const [selection, setSelection] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [showCavityModes, setShowCavityModes] = useState(true);

  useEffect(() => {
    let active = true;
    fetch('/api/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setState(data);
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

  const graph = state?.graph || null;
  const analyses = state?.analysesByNode || {};
  const run = state?.run || null;
  const spatial = state?.spatial || run?.spatial || null;
  const summary = state?.summary || null;
  const receiverIntensity = state?.receiverIntensity || {};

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

  const spatialReceivers = spatial?.receivers || [];
  const osc = summary?.oscillator;
  const boundary = osc?.thermal_boundary_model;
  const conversions = summary?.conversions || [];
  const receivers = summary?.receivers || [];

  return (
    <div className="lv-shell">
      <header className="lv-topbar">
        <div className="lv-brand">
          <img src="/beamweft.png" alt="BeamWeft" className="lv-logo" />
          <div className="lv-title-block">
            <strong>{state?.title || 'BeamWeft 2.0 · Unified Optical Bench'}</strong>
            <span className={`lv-pill ${connected ? 'lv-live' : 'lv-offline'}`}>
              <i />
              {connected ? 'SSE Live' : 'Reconnecting'}
            </span>
          </div>
        </div>

        <nav className="lv-view-tabs" role="tablist" aria-label="视图切换">
          <button type="button" role="tab" aria-selected={view === '3d'} onClick={() => setView('3d')}>
            3D 实验台
          </button>
          <button type="button" role="tab" aria-selected={view === '2d'} onClick={() => setView('2d')}>
            2D 光路
          </button>
          {spatialReceivers.length > 0 && (
            <button type="button" role="tab" aria-selected={view === 'spot'} onClick={() => setView('spot')}>
              接收面光斑 ({spatialReceivers.length})
            </button>
          )}
        </nav>

        <div className="lv-kpis">
          {osc?.average_power_w != null && (
            <span className="lv-chip lv-chip-gold" title="1064 nm 振荡级平均输出">
              {fmt(osc.wavelength_nm, 4)} nm · <b>{fmt(osc.average_power_w, 3)} W</b>
            </span>
          )}
          {osc?.thermal_focal_mm != null && (
            <span className="lv-chip lv-chip-teal" title={boundary?.note || '等效热透镜焦距'}>
              f_th <b>{fmt(osc.thermal_focal_mm, 3)} mm</b>
              {boundary?.end_face_boundary === 'bonded_endcap' && ' · 端帽约束'}
            </span>
          )}
          {receivers.length > 0 && receivers.at(-1)?.average_power_w != null && (
            <span className="lv-chip lv-chip-uv" title="最终输出级">
              {fmt(receivers.at(-1).wavelength_nm, 4)} nm · <b>{fmt(receivers.at(-1).average_power_w, 3)} W</b>
            </span>
          )}
          <button
            type="button"
            className="lv-drawer-toggle"
            aria-pressed={drawerOpen}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            {drawerOpen ? '隐藏读数' : '物理读数'}
          </button>
        </div>
      </header>

      <main className={`lv-body ${drawerOpen ? 'with-drawer' : ''}`}>
        <section className="lv-canvas-pane">
          {!graph || !geometry?.sections?.length ? (
            <div className="lv-empty">
              <h2>等待 Headless MCP 或 CLI 推送光学实验台…</h2>
              <p>
                在 Claude Code / Antigravity / Cursor 中调用 <code>bench_create</code>、<code>bench_add_stage</code>、
                <code>bench_solve</code>，3D 光学面包板与彩色高斯光束会在此实时亮灯更新；也可直接运行{' '}
                <code>beamweft viewer --demo</code> 体验内置 355 nm 复合晶体主动调 Q 三倍频示例。
              </p>
            </div>
          ) : view === '3d' ? (
            <div className="lv-3d-wrap chain-show-lab">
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
                onReceivers={spatialReceivers.length ? () => setView('spot') : undefined}
                onReturn={() => setView('2d')}
              />
            </div>
          ) : view === '2d' ? (
            <div className="lv-2d-wrap">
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
                onShowReceivers={spatialReceivers.length ? () => setView('spot') : undefined}
              />
            </div>
          ) : (
            <div className="lv-spot-wrap">
              {spatialReceivers.map((rec) => {
                const meas = receiverIntensity[rec.uid];
                return (
                  <div key={rec.uid} className="lv-spot-card">
                    <div className="lv-spot-meta">
                      <strong>
                        {rec.uid} · {fmt(rec.wavelength_nm, 5)} nm ({rec.channel_uid})
                      </strong>
                      <span>
                        w_T = {fmt((rec.field?.radii_mm?.tangential || 0) * 1000, 4)} µm · w_S ={' '}
                        {fmt((rec.field?.radii_mm?.sagittal || 0) * 1000, 4)} µm · 质心偏移 Δx ={' '}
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
                      <p className="lv-muted">暂无高分辨率光强栅格数据。</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {drawerOpen && (
          <aside className="lv-drawer">
            <div className="lv-card">
              <h3>振荡级与热边界</h3>
              {osc ? (
                <dl className="lv-dl">
                  <div><dt>运转方式</dt><dd>{osc.operation} · {fmt(osc.wavelength_nm, 5)} nm</dd></div>
                  <div><dt>平均功率</dt><dd>{fmt(osc.average_power_w, 4)} W</dd></div>
                  {osc.pulse_energy_uj != null && (
                    <div><dt>单脉冲 / 脉宽</dt><dd>{fmt(osc.pulse_energy_uj, 4)} µJ · {fmt(osc.pulse_fwhm_ns, 3)} ns @ {fmt(osc.repetition_rate_khz, 3)} kHz</dd></div>
                  )}
                  {osc.peak_power_kw != null && (
                    <div><dt>脉冲峰值功率</dt><dd>{fmt(osc.peak_power_kw, 4)} kW</dd></div>
                  )}
                  <div><dt>热光焦度 / 焦距</dt><dd>{fmt(osc.thermal_power_dioptres, 4)} D / {fmt(osc.thermal_focal_mm, 4)} mm</dd></div>
                  <div><dt>腔模 / 泵浦半径</dt><dd>{fmt((osc.mode_radius_mm || 0) * 1000, 4)} µm / {fmt((osc.pump_radius_mm || 0) * 1000, 4)} µm</dd></div>
                  <div><dt>轴心 / 侧壁温度</dt><dd>{fmt(osc.axis_temperature_k, 4)} K / {fmt(osc.surface_temperature_k, 4)} K</dd></div>
                  {osc.output_m2 != null && <div><dt>输出横模 M²</dt><dd>{fmt(osc.output_m2, 3)}</dd></div>}
                </dl>
              ) : (
                <p className="lv-muted">尚未运行热腔求解。</p>
              )}
              {boundary && (
                <div className={`lv-boundary-badge ${boundary.end_face_boundary === 'bonded_endcap' ? 'bonded' : 'free'}`}>
                  <strong>{boundary.end_face_boundary === 'bonded_endcap' ? '键合无掺杂端帽约束' : '自由端面边界'}</strong>
                  <p>{boundary.note}</p>
                </div>
              )}
            </div>

            {conversions.length > 0 && (
              <div className="lv-card">
                <h3>频率转换与输出级</h3>
                {conversions.map((c) => (
                  <div key={c.node_uid} className="lv-conv-row">
                    <div className="lv-conv-head">
                      <strong>{(c.material || 'Crystal').toUpperCase()} · {(c.process || '').toUpperCase()}</strong>
                      {c.conversion_efficiency_pct != null && (
                        <span>η = {fmt(c.conversion_efficiency_pct, 3)}%</span>
                      )}
                    </div>
                    {(c.channels || []).map((ch) => (
                      <div key={ch.channel} className="lv-ch-line">
                        <span>{fmt(ch.wavelength_nm, 5)} nm ({ch.channel})</span>
                        <span>
                          {ch.average_power_w != null ? `${fmt(ch.average_power_w, 3)} W · ` : ''}
                          {ch.energy_uj != null ? `${fmt(ch.energy_uj, 4)} µJ` : ''}
                          {ch.fwhm_ns != null ? ` · ${fmt(ch.fwhm_ns, 3)} ns` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {spatialReceivers.length > 0 && (
              <div className="lv-card">
                <h3>二维空间走离与接收光斑</h3>
                {spatialReceivers.map((r) => (
                  <div key={r.uid} className="lv-conv-row">
                    <div className="lv-conv-head">
                      <strong>{r.uid} · {fmt(r.wavelength_nm, 5)} nm</strong>
                      <span>{fmt((r.field?.power_w || 0) / 1000, 4)} kW</span>
                    </div>
                    <div className="lv-ch-line">
                      <span>光斑半径 (T × S)</span>
                      <span>
                        {fmt((r.field?.radii_mm?.tangential || 0) * 1000, 4)} ×{' '}
                        {fmt((r.field?.radii_mm?.sagittal || 0) * 1000, 4)} µm
                      </span>
                    </div>
                    <div className="lv-ch-line">
                      <span>走离质心偏移 Δx</span>
                      <span>{fmt((r.field?.centroid_mm?.tangential || 0) * 1000, 3)} µm</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="lv-card">
              <h3>实时同步流 ({state?.events?.length || 0})</h3>
              <ul className="lv-events">
                {[...(state?.events || [])].reverse().slice(0, 10).map((ev, idx) => (
                  <li key={`${ev.ts}-${idx}`}>
                    <code>{ev.action}</code>
                    <span>{ev.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        )}
      </main>
    </div>
  );
}
