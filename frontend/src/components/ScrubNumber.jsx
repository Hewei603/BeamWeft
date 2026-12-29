import React, { useEffect, useRef, useState } from 'react';
import './ScrubNumber.css';

function smartStep(value, step, min, max) {
  if (Number.isFinite(step) && step > 0) return step;
  if (Number.isFinite(min) && Number.isFinite(max) && max > min && max - min <= 1e4) {
    return Number(((max - min) / 200).toPrecision(2));
  }
  const mag = Math.abs(Number.isFinite(value) ? value : 10);
  if (mag === 0) return 0.5;
  if (mag < 0.05) return 0.001;
  if (mag < 1) return 0.01;
  if (mag < 10) return 0.1;
  if (mag < 100) return 0.5;
  if (mag < 1000) return 1;
  return 5;
}

function roundSmart(value, step) {
  const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(Math.max(step, 1e-6))) + 1));
  return Number(value.toFixed(decimals));
}

export function sliderBounds(value, min, max, fallback = 10) {
  const v = Number.isFinite(value) ? value : fallback;
  const hasMin = Number.isFinite(min);
  const hasMax = Number.isFinite(max) && max < 1e4;
  if (hasMin && hasMax && max > min) {
    return { lo: min, hi: max, step: Number(((max - min) / 200).toPrecision(2)) };
  }
  const span = Math.max(Math.abs(v) * 1.2, hasMin && min === 0 ? 50 : 100);
  const lo = hasMin ? Math.min(min, v) : Math.floor(v - span);
  const hi = hasMax ? Math.max(max, v) : Math.ceil(v + span);
  const effectiveHi = hi <= lo ? lo + 100 : hi;
  return { lo, hi: effectiveHi, step: Number(((effectiveHi - lo) / 200).toPrecision(2)) };
}

export function splitLabelUnit(rawLabel) {
  const text = String(rawLabel || '');
  const idx = text.lastIndexOf(' / ');
  if (idx > 0) {
    return { title: text.slice(0, idx).trim(), unit: text.slice(idx + 3).trim() };
  }
  return { title: text, unit: '' };
}

export default function ScrubNumber({
  label,
  unit: explicitUnit,
  accessibleName,
  value,
  onChange,
  min,
  max,
  step,
  defaultScrubValue = 10,
  scrubRange,
  placeholder = '',
  disabled = false,
  dataField,
  className = '',
}) {
  const { title, unit: parsedUnit } = splitLabelUnit(label);
  const unit = explicitUnit ?? parsedUnit;
  const [scrubbing, setScrubbing] = useState(false);
  const [text, setText] = useState(null);
  const [dragRange, setDragRange] = useState(null);
  const stateRef = useRef({ onChange, min, max, value });
  useEffect(() => {
    stateRef.current = { onChange, min, max, value };
  }, [onChange, min, max, value]);

  const teardownRef = useRef(null);
  const activeRef = useRef(false);

  useEffect(() => () => {
    teardownRef.current?.();
  }, []);

  function startDrag(event) {
    if (disabled || event.button !== 0 || activeRef.current) return;
    event.preventDefault();
    activeRef.current = true;
    const startVal = Number.isFinite(stateRef.current.value) ? stateRef.current.value : defaultScrubValue;
    const baseStep = smartStep(startVal, step, stateRef.current.min, stateRef.current.max);
    const startX = event.clientX;
    let lastEmitted = startVal;
    setScrubbing(true);

    const onMove = moveEvent => {
      const dx = moveEvent.clientX - startX;
      const scale = moveEvent.shiftKey ? 0.1 : moveEvent.altKey ? 5 : 1;
      let clamped = startVal + (dx / 4) * baseStep * scale;
      if (Number.isFinite(stateRef.current.min)) clamped = Math.max(stateRef.current.min, clamped);
      if (Number.isFinite(stateRef.current.max)) clamped = Math.min(stateRef.current.max, clamped);
      const next = scrubRange ? Math.max(scrubRange.lo, Number(clamped.toPrecision(12))) : roundSmart(clamped, baseStep * scale);
      if (Object.is(next, lastEmitted)) return;
      lastEmitted = next;
      stateRef.current.onChange(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('mouseup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      teardownRef.current = null;
      activeRef.current = false;
    };

    const onEnd = () => {
      cleanup();
      setScrubbing(false);
    };

    teardownRef.current = cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('mouseup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
  }

  const displayValue = text !== null ? text : (value ?? '');
  const bounds = dragRange ?? scrubRange ?? sliderBounds(value, min, max, defaultScrubValue);
  const sliderVal = Number.isFinite(value) ? Math.min(bounds.hi, Math.max(bounds.lo, value)) : bounds.lo;
  const pct = bounds.hi > bounds.lo ? Math.max(0, Math.min(100, ((sliderVal - bounds.lo) / (bounds.hi - bounds.lo)) * 100)) : 0;

  return (
    <div
      className={`scrub-field${scrubbing ? ' is-scrubbing' : ''}${disabled ? ' is-disabled' : ''}${className ? ' ' + className : ''}`}
      style={{ '--scrub-pct': `${pct.toFixed(1)}%` }}
    >
      <span
        className="scrub-handle"
        title={disabled ? title : `${title}（按住左右拖动或拉动下方滑条微调，Shift 精细）`}
        onPointerDown={startDrag}
        onMouseDown={startDrag}
      >
        <span className="scrub-grip" aria-hidden="true">↔</span>
        <span className="scrub-label">{title}</span>
      </span>
      <span className="scrub-input-wrap">
        <input
          type="number"
          step="any"
          min={min}
          max={max}
          disabled={disabled}
          aria-label={accessibleName || label}
          data-element-field={dataField}
          value={displayValue}
          placeholder={placeholder}
          onChange={e => {
            const raw = e.target.value;
            setText(raw);
            if (raw === '') {
              onChange(null);
            } else {
              const num = Number(raw);
              if (Number.isFinite(num)) onChange(num);
            }
          }}
          onBlur={() => setText(null)}
          onKeyDown={e => {
            if (e.key === 'Enter') { setText(null); e.currentTarget.blur(); }
            if (e.key === 'Escape') { setText(null); e.currentTarget.blur(); }
          }}
        />
        {unit && <span className="scrub-unit">{unit}</span>}
      </span>
      {!disabled && (
        <input
          type="range"
          className="scrub-slider"
          tabIndex={-1}
          aria-hidden="true"
          min={bounds.lo}
          max={bounds.hi}
          step={dragRange?.step ?? (step && step > 0 ? step : bounds.step)}
          onPointerDown={scrubRange ? () => setDragRange({...scrubRange, step}) : undefined}
          onLostPointerCapture={scrubRange ? () => setDragRange(null) : undefined}
          onPointerUp={scrubRange ? () => setDragRange(null) : undefined}
          onPointerCancel={scrubRange ? () => setDragRange(null) : undefined}
          onBlur={scrubRange ? () => setDragRange(null) : undefined}
          value={sliderVal}
          onChange={e => {
            const num = Number(e.target.value);
            if (Number.isFinite(num)) onChange(scrubRange ? num : roundSmart(num, step && step > 0 ? step : bounds.step));
          }}
        />
      )}
    </div>
  );
}
