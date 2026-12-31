import React, { useMemo } from 'react';

const fmt = (v, digits = 3) => (Number.isFinite(v) ? Number(v.toPrecision(digits)) : '—');

export function wavelengthColor(nm) {
  if (!Number.isFinite(nm)) return '#5eead4';
  if (nm < 410) return '#b07cff';
  if (nm < 485) return '#38bdf8';
  if (nm < 565) return '#34d399';
  if (nm < 610) return '#eab308';
  if (nm < 720) return '#fb923c';
  if (nm < 860) return '#f472b6';
  if (nm < 1200) return '#f5b841';
  return '#fb7185';
}

export default function OpticalFlowBar({
  graph,
  summary,
  stageProgress,
  activeOp,
  spatialReceivers,
  focusedStage,
  fancy,
  onFocusStage,
  onOpenSpot,
}) {
  const nodes = useMemo(() => {
    if (!graph?.nodes?.length) return [];
    const layouts = graph.nodes.filter((n) => n.kind === 'layout');
    const osc = summary?.oscillator;
    const convBySection = new Map((summary?.conversions || []).map((c) => [c.section || c.node_uid, c]));
    const recBySection = new Map((summary?.receivers || []).map((r) => [r.section || r.node_uid, r]));
    const statusByUid = new Map((summary?.node_statuses || []).map((s) => [s.uid, s]));

    const items = [];

    const firstPump = layouts[0]?.project?.incident_paths?.[0];
    if (firstPump) {
      const pumpWl = Number(firstPump.wavelength_nm || 808);
      const pumpW = osc?.pump_w;
      const liveState = stageProgress?.[layouts[0].uid] === 'running' ? 'running' : (summary ? 'completed' : 'preview');
      items.push({
        key: '__pump__',
        stageUid: layouts[0].uid,
        shortLabel: `${fmt(pumpWl, 4)} nm`,
        metric: pumpW != null ? `${fmt(pumpW, 3)} W` : '泵浦',
        tooltip: `${fmt(pumpWl, 4)} nm 端泵光源`,
        color: wavelengthColor(pumpWl),
        status: liveState,
      });
    }

    for (let i = 0; i < layouts.length; i++) {
      const node = layouts[i];
      const wl = Number(node.project?.system?.wavelength_nm || 1064);
      const conv = convBySection.get(node.uid);
      const rec = recBySection.get(node.uid);
      const outWl = rec?.wavelength_nm || conv?.channels?.at(-1)?.wavelength_nm || wl;
      const liveState = stageProgress?.[node.uid];
      const nodeStat = statusByUid.get(node.uid)?.status;

      let status = liveState || nodeStat || (summary ? 'completed' : 'preview');
      if (activeOp?.status === 'running' && activeOp?.stage_uid === node.uid) {
        status = 'running';
      }

      let shortLabel = `${fmt(outWl, 4)} nm`;
      let metric = '';
      if (i === 0 && osc) {
        metric = osc.average_power_w != null ? `${fmt(osc.average_power_w, 3)} W` : '';
      } else if (conv) {
        shortLabel = `${(conv.material || '').toUpperCase()} ${fmt(outWl, 4)}`.trim();
        const ch = conv.channels?.at(-1);
        metric = ch?.average_power_w != null ? `${fmt(ch.average_power_w, 3)} W` : '';
      } else if (rec) {
        shortLabel = `${fmt(outWl, 4)} nm`;
        metric = rec.average_power_w != null ? `${fmt(rec.average_power_w, 3)} W` : '';
      }

      items.push({
        key: node.uid,
        stageUid: node.uid,
        shortLabel,
        metric,
        tooltip: `${node.label || node.uid}${metric ? ' · ' + metric : ''}`,
        color: wavelengthColor(outWl),
        status,
      });
    }

    if (spatialReceivers?.length || stageProgress?.__spatial__ === 'running') {
      const spState = stageProgress?.__spatial__ || (spatialReceivers?.length ? 'completed' : 'pending');
      const r0 = spatialReceivers?.at(-1);
      const wl = r0?.wavelength_nm || 355;
      const wt = r0?.field?.radii_mm?.tangential != null ? `${fmt(r0.field.radii_mm.tangential * 1000, 3)} µm` : '';
      items.push({
        key: '__spatial__',
        stageUid: null,
        isSpot: true,
        shortLabel: '接收面',
        metric: wt,
        tooltip: `2D 空间接收面${wt ? ' · w_T ' + wt : ''}`,
        color: wavelengthColor(wl),
        status: spState,
      });
    }

    return items;
  }, [graph, summary, stageProgress, activeOp, spatialReceivers]);

  if (!nodes.length) return null;

  return (
    <nav className={`lv-flow-line ${fancy ? 'is-fancy' : ''}`} aria-label="物理级联光路流">
      {nodes.map((item, idx) => {
        const isRunning = item.status === 'running';
        const isAlert = item.status === 'failed' || item.status === 'partial' || item.status === 'blocked';
        const isSelected = focusedStage && focusedStage === item.stageUid;
        return (
          <React.Fragment key={item.key}>
            {idx > 0 && (
              <span
                className={`lv-wire ${isRunning ? 'is-surging' : ''}`}
                style={{ '--beam': nodes[idx - 1].color, '--beam-next': item.color }}
                aria-hidden="true"
              >
                <i />
              </span>
            )}
            <button
              type="button"
              className={`lv-node ${isRunning ? 'is-running' : ''} ${isAlert ? 'is-alert' : ''} ${isSelected ? 'is-focused' : ''}`}
              style={{ '--beam': item.color }}
              title={item.tooltip}
              onClick={() => (item.isSpot ? onOpenSpot?.() : onFocusStage?.(item.stageUid))}
            >
              <span className="lv-node-orb" aria-hidden="true" />
              <span className="lv-node-text">
                <b>{item.shortLabel}</b>
                {item.metric && <small>{isRunning ? '…' : item.metric}</small>}
              </span>
            </button>
          </React.Fragment>
        );
      })}
    </nav>
  );
}
