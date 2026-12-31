import React, { useMemo } from 'react';
import ScientificPlot from '../components/ScientificPlot';

const fmt = (v, d = 4) => (Number.isFinite(v) ? Number(v.toPrecision(d)) : '—');

function StudyCard({ study, compact = false }) {
  const { plotData, plotLayout } = useMemo(() => {
    // 2D Stability Atlas Heatmap
    if (study?.heatmap?.z?.length && study?.heatmap?.x?.length && study?.heatmap?.y?.length) {
      const hm = study.heatmap;
      return {
        plotData: [{
          type: 'heatmap',
          x: hm.x,
          y: hm.y,
          z: hm.z,
          colorscale: [
            [0.0, '#090e15'],
            [0.45, '#132030'],
            [0.5, '#164e4a'],
            [1.0, '#5eead4'],
          ],
          zmin: 0,
          zmax: 1,
          showscale: false,
          hovertemplate: `${hm.xLabel || 'X'}: %{x}<br>${hm.yLabel || 'Y'}: %{y}<br>稳定: %{z}<extra></extra>`,
        }],
        plotLayout: {
          height: compact ? 230 : 360,
          margin: { l: 54, r: 18, t: 16, b: 44 },
          paper_bgcolor: 'rgba(0,0,0,0)',
          plot_bgcolor: '#090e15',
          font: { color: 'rgba(232,240,248,0.78)', size: 11 },
          xaxis: { title: { text: hm.xLabel || '', font: { size: 11 } }, gridcolor: 'rgba(255,255,255,0.05)' },
          yaxis: { title: { text: hm.yLabel || '', font: { size: 11 } }, gridcolor: 'rgba(255,255,255,0.05)' },
        },
      };
    }
    if (!study?.x?.length || !study?.series?.length) {
      return { plotData: null, plotLayout: null };
    }
    const traces = study.series.map((s) => ({
      type: 'scatter',
      mode: study.x.length <= 32 ? 'lines+markers' : 'lines',
      name: s.name,
      x: study.x,
      y: s.y,
      yaxis: s.yaxis || 'y',
      line: { color: s.color || '#5eead4', width: 2, dash: s.dash || 'solid' },
      marker: { size: 4.5, color: s.color || '#5eead4' },
      connectgaps: false,
    }));

    const hasY2 = study.series.some((s) => s.yaxis === 'y2');
    const shapes = [];
    if (Array.isArray(study.intervals)) {
      for (const iv of study.intervals) {
        if (Array.isArray(iv) && iv.length === 2 && Number.isFinite(iv[0]) && Number.isFinite(iv[1])) {
          shapes.push({
            type: 'rect',
            xref: 'x',
            yref: 'paper',
            x0: iv[0],
            x1: iv[1],
            y0: 0,
            y1: 1,
            fillcolor: 'rgba(94, 234, 212, 0.06)',
            line: { width: 0 },
          });
        }
      }
    }

    const layout = {
      height: compact ? 210 : 340,
      margin: { l: 50, r: hasY2 ? 50 : 16, t: 16, b: 40 },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: 'rgba(255,255,255,0.015)',
      font: { color: 'rgba(232,240,248,0.78)', size: 11 },
      xaxis: { title: { text: study.xLabel || '', font: { size: 11 } }, gridcolor: 'rgba(255,255,255,0.05)', zerolinecolor: 'rgba(255,255,255,0.12)' },
      yaxis: { title: { text: study.yLabel || '', font: { size: 11 } }, gridcolor: 'rgba(255,255,255,0.05)', zerolinecolor: 'rgba(255,255,255,0.12)' },
      ...(hasY2 ? { yaxis2: { overlaying: 'y', side: 'right', gridcolor: 'transparent', tickfont: { color: 'rgba(232,240,248,0.58)' } } } : {}),
      legend: { orientation: 'h', y: 1.12, x: 0, bgcolor: 'transparent', font: { size: 10.5 } },
      shapes,
    };
    return { plotData: traces, plotLayout: layout };
  }, [study, compact]);

  return (
    <article className="lv-study-section">
      <header className="lv-study-head">
        <strong>{study.title}</strong>
        {study.subtitle && <span>{study.subtitle}</span>}
      </header>

      {plotData && (
        <div className="lv-osc-plot">
          <ScientificPlot data={plotData} layout={plotLayout} showToolbar={!compact} ariaLabel={study.title} />
        </div>
      )}

      {Array.isArray(study.table) && study.table.length > 0 && (
        <div className="lv-study-table-wrap">
          <table className="lv-study-table">
            <thead>
              <tr>
                {Object.keys(study.table[0]).map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {study.table.map((row, idx) => (
                <tr key={idx}>
                  {Object.values(row).map((v, j) => (
                    <td key={j}>{typeof v === 'number' ? fmt(v, 4) : (v ?? '—')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(study.materials?.length || study.gain_media?.length || study.nonlinear_crystals?.length) ? (
        <div className="lv-mat-rows">
          {(study.gain_media || []).map((g) => (
            <div key={g.preset} className="lv-mat-line">
              <strong>{g.preset}</strong>
              <span>
                {fmt(g.signal_nm, 4)} nm · n={fmt(g.crystal_index, 4)}
                {g.conductivity_w_mk != null ? ` · k=${fmt(g.conductivity_w_mk, 3)}` : ''}
              </span>
            </div>
          ))}
          {(study.nonlinear_crystals || []).map((n) => (
            <div key={n.crystal} className="lv-mat-line">
              <strong>{n.crystal}</strong>
              <span>{n.point_group} · {n.axes || 'birefringent'}</span>
            </div>
          ))}
          {(study.materials || []).slice(0, 5).map((m) => (
            <div key={m.key} className="lv-mat-line">
              <strong>{m.name || m.key}</strong>
              <span>{m.n != null ? `n = ${fmt(m.n, 5)}` : `${m.valid_range_nm?.[0] ?? ''}–${m.valid_range_nm?.[1] ?? ''} nm`}</span>
            </div>
          ))}
        </div>
      ) : null}
    </article>
  );
}

export default function StudyOscilloscope({ studies, compact = false }) {
  const ordered = [...(studies || [])].reverse();
  if (!ordered.length) {
    return <p className="lv-veil-empty">调用扫参、镀膜或相位匹配后，曲线会自动浮现于此。</p>;
  }
  return (
    <div className={`lv-study-list ${compact ? 'is-compact' : 'is-full'}`}>
      {ordered.map((study, idx) => (
        <StudyCard key={`${study.op_id || study.kind}-${idx}`} study={study} compact={compact} />
      ))}
    </div>
  );
}
