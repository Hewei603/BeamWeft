import {useErrorText,useUiText} from '../LanguageContext';
import {plotlyTheme, useTheme} from '../ThemeContext';
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

let library;
const loadPlotly = () => library ||= import('plotly.js-cartesian-dist-min').then(module => module.default).catch(error => { library = null; throw error; });

const LIGHT_COLOR_MAP = {
  '#5eead4': '#0d746b',
  '#72d7ce': '#0d746b',
  '#7ee5d5': '#0d746b',
  '#8ef2e2': '#0d746b',
  '#76dcd2': '#0d746b',
  '#9ee0d4': '#0d746b',
  '#a6e3d6': '#0d746b',
  '#d8b98a': '#b45309',
  '#f0ba79': '#b45309',
  '#f3b97f': '#b45309',
  '#e8c389': '#b45309',
  '#e6ca91': '#a16207',
  '#7dd3fc': '#0369a1',
  '#f472b6': '#be185d',
  '#a78bfa': '#6d28d9',
  '#fb923c': '#c2410c',
  '#d7e6ec': '#16202a',
  '#dbe9ed': '#16202a',
  '#e7eff2': '#16202a',
  '#eaf2f5': '#16202a',
};

function remapColorForLight(color) {
  if (typeof color !== 'string') return color;
  const key = color.trim().toLowerCase();
  if (LIGHT_COLOR_MAP[key]) return LIGHT_COLOR_MAP[key];
  if (key.startsWith('rgba(94, 234, 212') || key.startsWith('rgba(94,234,212')) {
    return key.replace(/rgba\(94,\s*234,\s*212/i, 'rgba(13, 116, 107');
  }
  if (key.startsWith('rgba(216, 185, 138') || key.startsWith('rgba(216,185,138')) {
    return key.replace(/rgba\(216,\s*185,\s*138/i, 'rgba(180, 83, 9');
  }
  return color;
}

function adaptTraceForTheme(trace, theme) {
  if (theme !== 'light' || !trace || typeof trace !== 'object') return trace;
  const next = { ...trace };
  if (trace.line && typeof trace.line === 'object') {
    next.line = { ...trace.line, ...(trace.line.color ? { color: remapColorForLight(trace.line.color) } : {}) };
  }
  if (trace.marker && typeof trace.marker === 'object') {
    next.marker = {
      ...trace.marker,
      ...(typeof trace.marker.color === 'string' ? { color: remapColorForLight(trace.marker.color) } : {}),
      ...(trace.marker.line?.color ? { line: { ...trace.marker.line, color: remapColorForLight(trace.marker.line.color) } } : {}),
      ...(trace.marker.colorbar ? { colorbar: { ...trace.marker.colorbar, tickfont: { ...(trace.marker.colorbar.tickfont || {}), color: '#243442' }, title: typeof trace.marker.colorbar.title === 'object' ? { ...trace.marker.colorbar.title, font: { ...(trace.marker.colorbar.title.font || {}), color: '#16202a' } } : trace.marker.colorbar.title } } : {}),
    };
  }
  if (typeof trace.fillcolor === 'string') {
    next.fillcolor = remapColorForLight(trace.fillcolor);
  }
  if (trace.colorbar && typeof trace.colorbar === 'object') {
    next.colorbar = {
      ...trace.colorbar,
      tickfont: { ...(trace.colorbar.tickfont || {}), color: '#243442' },
      title: typeof trace.colorbar.title === 'object'
        ? { ...trace.colorbar.title, font: { ...(trace.colorbar.title.font || {}), color: '#16202a' } }
        : trace.colorbar.title,
    };
  }
  return next;
}

function adaptAxisForTheme(axis, palette) {
  if (!axis || typeof axis !== 'object') return axis;
  return {
    ...axis,
    gridcolor: palette.gridColor,
    zerolinecolor: palette.zeroColor,
    linecolor: palette.zeroColor,
    tickfont: { ...(axis.tickfont || {}), color: palette.fontColor },
    ...(axis.title && typeof axis.title === 'object'
      ? { title: { ...axis.title, font: { ...(axis.title.font || {}), color: palette.fontColor } } }
      : {}),
  };
}

function adaptLayoutForTheme(layout, theme) {
  if (!layout || typeof layout !== 'object') return layout;
  const palette = plotlyTheme(theme);
  const next = {
    ...layout,
    paper_bgcolor: palette.paper_bgcolor,
    plot_bgcolor: palette.plot_bgcolor,
    font: { ...(layout.font || {}), color: palette.fontColor },
    colorway: layout.colorway && theme === 'dark' ? layout.colorway : palette.tracePalette,
  };
  for (const key of Object.keys(layout)) {
    if (/^[xy]axis\d*$/.test(key)) {
      next[key] = adaptAxisForTheme(layout[key], palette);
    }
  }
  if (!next.xaxis) next.xaxis = { gridcolor: palette.gridColor, zerolinecolor: palette.zeroColor };
  if (!next.yaxis) next.yaxis = { gridcolor: palette.gridColor, zerolinecolor: palette.zeroColor };
  if (layout.legend && typeof layout.legend === 'object') {
    next.legend = {
      ...layout.legend,
      bgcolor: theme === 'light' ? 'rgba(252,248,239,0.88)' : (layout.legend.bgcolor || 'rgba(28,28,28,0.72)'),
      font: { ...(layout.legend.font || {}), color: palette.fontColor },
    };
  }
  if (Array.isArray(layout.shapes) && theme === 'light') {
    next.shapes = layout.shapes.map(shape => shape?.line?.color
      ? { ...shape, line: { ...shape.line, color: remapColorForLight(shape.line.color) } }
      : shape);
  }
  if (Array.isArray(layout.annotations) && theme === 'light') {
    next.annotations = layout.annotations.map(note => ({
      ...note,
      font: { ...(note.font || {}), color: remapColorForLight(note.font?.color || palette.fontColor) },
    }));
  }
  return next;
}

const ScientificPlot = forwardRef(function ScientificPlot({ data, layout, onPoint, onXRange, onViewport, onResetViewport, wheelZoom=false, showToolbar=true, filename, ariaLabel, defer = false }, ref) {
  const ui=useUiText(), errorText=useErrorText();
  const { theme } = useTheme();
  const themedData = useMemo(() => (Array.isArray(data) ? data.map(t => adaptTraceForTheme(t, theme)) : data), [data, theme]);
  const themedLayout = useMemo(() => adaptLayoutForTheme(layout, theme), [layout, theme]);
  const host = useRef(null);
  const plotly = useRef(null);
  const draw = useRef(null);
  const callback = useRef(onPoint);
  const rangeCallback = useRef(onXRange);
  const viewportCallback = useRef(onViewport);
  const resetCallback = useRef(onResetViewport);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  callback.current = onPoint;
  rangeCallback.current = onXRange;
  viewportCallback.current = onViewport;
  resetCallback.current = onResetViewport;
  useImperativeHandle(ref, () => ({
    async exportImage(format) {
      const current = draw.current;
      await current?.();
      if (current !== draw.current) throw new Error('图表已切换，请从当前结果重新导出。');
      if (!plotly.current || !host.current?._fullLayout) throw new Error('图表尚未加载完成，请稍后导出。');
      await plotly.current.downloadImage(host.current, { format, filename, width: 1600, height: 850, scale: 2 });
    },
  }), [filename]);
  useEffect(() => {
    const element = host.current;
    let alive = true;
    let render;
    const start = () => render ||= loadPlotly().then(async Plotly => {
      if (!alive) return;
      plotly.current = Plotly;
      await Plotly.react(element, themedData, themedLayout, {
        responsive: true, displaylogo: false, scrollZoom: wheelZoom, showTips: false,
        displayModeBar: showToolbar, doubleClick: 'reset',
        modeBarButtonsToRemove: ['select2d', 'lasso2d', 'toImage'],
        edits: {},
      });
      if (!alive) return;
      setError('');
      element.removeAllListeners('plotly_click');
      element.on('plotly_click', event => {
        const point = event.points?.[0];
        if (point) callback.current?.(point.x, point.customdata, point.y);
      });
      element.removeAllListeners('plotly_relayout');
      element.removeAllListeners('plotly_doubleclick');
      element.on('plotly_doubleclick',()=>{
        if(resetCallback.current){resetCallback.current();return false;}
      });
      element.on('plotly_relayout', event=>{
        if (viewportCallback.current && Object.keys(event).some(key=>/^[xy]axis\.(range|autorange)/.test(key))) {
          const {xaxis,yaxis}=element._fullLayout;
          viewportCallback.current(event['xaxis.autorange'] || event['yaxis.autorange'] ? null : {x:[...xaxis.range],y:[...yaxis.range]});
        }
        if(!rangeCallback.current) return;
        const bounds=event['xaxis.range'] || [event['xaxis.range[0]'],event['xaxis.range[1]']];
        if(bounds.every(Number.isFinite)) rangeCallback.current([Math.min(...bounds),Math.max(...bounds)]);
        else if(event['xaxis.autorange']) rangeCallback.current(null);
      });
    });
    draw.current = start;
    const paint = () => start().catch(err => { if (alive) setError(err); });
    let observer;
    if (defer && !element._fullLayout && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry=>entry.isIntersecting)) { observer.disconnect(); paint(); }
      }, {rootMargin:'200px'});
      observer.observe(element);
    } else paint();
    return () => { alive = false; observer?.disconnect(); draw.current = null; };
  }, [themedData, themedLayout, attempt, defer, wheelZoom, showToolbar]);
  useEffect(() => {
    const element = host.current;
    const observer = new ResizeObserver(() => {
      if (element._fullLayout && element.clientWidth) plotly.current?.Plots.resize(element);
    });
    observer.observe(element);
    return () => { observer.disconnect(); plotly.current?.purge(element); };
  }, []);
  return <div className="oa-plot-host">{error && <p role="alert">{ui('绘图加载失败。','The chart failed to load. ')}{errorText(error)} <button className="btn btn-secondary" onClick={() => { setError(''); setAttempt(value => value + 1); }}>{ui('重新加载图表','Reload chart')}</button></p>}<div ref={host} className="oa-plot" role="img" aria-label={ariaLabel || (onPoint ? ui('可缩放光学分析图，点击曲线选择精确游标位置','Zoomable optical analysis chart. Select a curve point to place the cursor.') : ui('可缩放光学分析图','Zoomable optical analysis chart'))} /></div>;
});

export default ScientificPlot;
