import React, { useEffect, useState } from 'react';

function ElapsedTicker({ startedAtMs }) {
  const [origin] = useState(() => startedAtMs ?? Date.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const base = startedAtMs ?? origin;
    const id = setInterval(() => setElapsed(Math.max(0, Date.now() - base)), 80);
    return () => clearInterval(id);
  }, [startedAtMs, origin]);
  return <span className="lv-mono-dim">{(elapsed / 1000).toFixed(2)}s</span>;
}

export default function OperationFlowPanel({
  clientName,
  activeOp,
  operations,
  historyIndex,
  activeSnapshotId,
  onSelectSnapshot,
  onReturnLive,
  onFocusStage,
}) {
  const [expanded, setExpanded] = useState(() => new Set());

  const toggle = (opId) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(opId)) next.delete(opId);
      else next.add(opId);
      return next;
    });
  };

  const ordered = [...(operations || [])].reverse();

  return (
    <div className="lv-veil-flow">
      {activeSnapshotId && historyIndex?.length > 0 && (
        <div className="lv-veil-replay">
          <span className="lv-veil-status">对比历史快照 · {activeSnapshotId}</span>
          <div className="lv-veil-actions">
            <button type="button" className="lv-ghost-text is-accent" onClick={onReturnLive}>
              回到实时
            </button>
          </div>
        </div>
      )}

      {activeOp && activeOp.status === 'running' && (
        <div className="lv-veil-live" role="status" aria-live="polite">
          <i className="lv-live-pulse" aria-hidden="true" />
          <div className="lv-veil-live-copy">
            <strong>{activeOp.label || activeOp.tool}</strong>
            <span>{activeOp.client || clientName}</span>
          </div>
          <ElapsedTicker startedAtMs={activeOp.started_at_ms} />
        </div>
      )}

      {ordered.length === 0 ? (
        <p className="lv-veil-empty">等待外部 Agent 触发光学计算…</p>
      ) : (
        <ol className="lv-stream-list">
          {ordered.map((op) => {
            const isOpen = expanded.has(op.op_id);
            const isRunning = op.status === 'running';
            const isFail = op.status === 'failed';
            const isViewingSnap = Boolean(op.snapshot_id && activeSnapshotId === op.snapshot_id);
            return (
              <li
                key={op.op_id}
                className={`lv-stream-row ${isRunning ? 'is-running' : ''} ${isFail ? 'is-failed' : ''} ${isViewingSnap ? 'is-viewing' : ''}`}
              >
                <span className="lv-stream-dot" aria-hidden="true" />
                <div className="lv-stream-main">
                  <div className="lv-stream-top" onClick={() => toggle(op.op_id)}>
                    <strong>{op.label || op.tool}</strong>
                    <span className="lv-mono-dim">
                      {isRunning ? '运行中' : op.duration_ms != null ? `${op.duration_ms}ms` : ''}
                    </span>
                  </div>

                  {op.result_summary && <p className="lv-stream-sub">{op.result_summary}</p>}

                  {Array.isArray(op.diff) && op.diff.length > 0 && (
                    <div className="lv-diff-inline">
                      {op.diff.slice(0, isOpen ? 16 : 2).map((d, i) => (
                        <span key={i} className={`lv-diff-token diff-${d.kind}`}>
                          {d.kind === 'added'
                            ? `+ ${d.target}`
                            : d.kind === 'removed'
                              ? `− ${d.target}`
                              : `${d.target} ${d.field}: ${d.before} → ${d.after}`}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="lv-stream-links">
                    {op.stage_uid && (
                      <button type="button" className="lv-ghost-text" onClick={() => onFocusStage?.(op.stage_uid)}>
                        聚焦
                      </button>
                    )}
                    {op.snapshot_id && (
                      <button
                        type="button"
                        className="lv-ghost-text"
                        onClick={() => (isViewingSnap ? onReturnLive?.() : onSelectSnapshot?.(op.snapshot_id))}
                      >
                        {isViewingSnap ? '返回实时' : '回看'}
                      </button>
                    )}
                    <button type="button" className="lv-ghost-text" onClick={() => toggle(op.op_id)}>
                      {isOpen ? '收起' : '详情'}
                    </button>
                  </div>

                  {isOpen && op.args_preview && Object.keys(op.args_preview).length > 0 && (
                    <pre className="lv-args-clean">{JSON.stringify(op.args_preview, null, 2)}</pre>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
