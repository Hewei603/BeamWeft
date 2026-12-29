// Publication-grade SVG/2x-PNG, Optical BOM CSV, and standalone HTML/Print-PDF export engine.
import {downloadBlob} from './downloadFile.js';
import {formatQuantity, significant} from './formatQuantity.js';
import {benchPositions} from './benchGeometry.js';

const STYLE_PROPS = [
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray',
  'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-family', 'font-size', 'font-weight',
  'text-anchor', 'paint-order', 'vector-effect',
];

function csvCell(value) {
  // Finite numeric prescriptions are data. Keep the spreadsheet guard for text.
  if (Number.isFinite(value)) return String(value);
  const raw = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function parseRgb(color) {
  if (!color || color === 'none' || color === 'transparent') return null;
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(color);
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] == null ? 1 : Number(m[4]) };
}

function luminance(rgb) {
  return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
}

function mapColorForLightPaper(prop, value, tagName, className) {
  const rgb = parseRgb(value);
  if (!rgb || rgb.a < 0.02) return value;
  const lum = luminance(rgb);
  const isText = tagName === 'text' || tagName === 'tspan';
  const isGrid = /grid|axis|distance/i.test(className);
  const isBgRect = /stage|object-label|rail-band/i.test(className);
  if (isText) {
    if (prop === 'stroke') return '#ffffff';
    if (lum > 0.55) {
      // Keep hue identity on warm/colored wavelength callouts by darkening instead of flat black
      const sat = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
      if (sat > 42) {
        return `rgb(${Math.round(rgb.r * 0.52)}, ${Math.round(rgb.g * 0.46)}, ${Math.round(rgb.b * 0.44)})`;
      }
      return '#16202a';
    }
    return value;
  }
  if (isGrid) {
    if (prop === 'stroke') return `rgba(51, 65, 85, ${Math.min(0.42, Math.max(0.16, rgb.a))})`;
  }
  if (isBgRect && prop === 'fill' && lum < 0.28) {
    return '#f4f7f9';
  }
  if (prop === 'stroke' && lum > 0.62) {
    const sat = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
    if (sat > 40) {
      return `rgb(${Math.round(rgb.r * 0.62)}, ${Math.round(rgb.g * 0.58)}, ${Math.round(rgb.b * 0.54)})`;
    }
    return '#1e293b';
  }
  if (prop === 'fill' && lum > 0.72 && rgb.a > 0.4) {
    return `rgba(${Math.round(rgb.r * 0.55)}, ${Math.round(rgb.g * 0.52)}, ${Math.round(rgb.b * 0.5)}, ${rgb.a})`;
  }
  return value;
}

export function serializeSvgForExport(svgElement, { theme = 'dark' } = {}) {
  if (!svgElement) throw new Error('No SVG canvas is currently mounted.');
  const clone = svgElement.cloneNode(true);
  const rect = svgElement.getBoundingClientRect();
  const vb = svgElement.viewBox?.baseVal;
  const width = Math.max(640, Math.round(rect.width || vb?.width || 1100));
  const height = Math.max(320, Math.round(rect.height || vb?.height || 520));
  const viewBox = svgElement.getAttribute('viewBox') || `0 0 ${width} ${height}`;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', viewBox);

  const srcNodes = [svgElement, ...svgElement.querySelectorAll('*')];
  const dstNodes = [clone, ...clone.querySelectorAll('*')];
  for (let i = 0; i < Math.min(srcNodes.length, dstNodes.length); i++) {
    const src = srcNodes[i], dst = dstNodes[i];
    if (!(src instanceof Element) || !(dst instanceof Element)) continue;
    const tag = src.tagName.toLowerCase();
    if (tag === 'defs' || tag === 'clippath' || tag === 'lineargradient' || tag === 'radialgradient' || tag === 'stop' || tag === 'title') continue;
    const computed = window.getComputedStyle(src);
    const cls = typeof src.className === 'string' ? src.className : (src.className?.baseVal || '');
    const styleParts = [];
    for (const prop of STYLE_PROPS) {
      let val = computed.getPropertyValue(prop);
      if (!val) continue;
      if (theme === 'light' && (prop === 'fill' || prop === 'stroke')) {
        // Network labels turn dark on paper. Lighten their actual backing
        // rectangles, leaving the transparent port hit areas untouched.
        val = prop === 'fill' && tag === 'rect' && src.matches('.port-body > rect, .port-upstream > rect')
          ? '#f4f7f9' : mapColorForLightPaper(prop, val, tag, cls);
      }
      styleParts.push(`${prop}:${val}`);
    }
    if (styleParts.length) dst.setAttribute('style', styleParts.join(';'));
  }

  // Reference curves belong to the on-screen comparison. Its legend is outside
  // the SVG, so a single-model export must not silently include those curves.
  clone.querySelectorAll('[data-curve="baseline"], [data-saved="true"], [data-engineering-beam][data-layer="baseline"]').forEach(node => node.remove());

  // Replace <foreignObject> HTML pills (e.g. BeamBenchPlot labels) with native SVG <text>
  // so Chromium never taints the offscreen <canvas> during 2x PNG rasterization, and
  // exported .svg files stay 100% pure vector in Illustrator / PowerPoint / LaTeX.
  for (const fo of [...clone.querySelectorAll('foreignObject')]) {
    const x = Number(fo.getAttribute('x') || 0);
    const y = Number(fo.getAttribute('y') || 0);
    const w = Number(fo.getAttribute('width') || 0);
    const h = Number(fo.getAttribute('height') || 0);
    const label = (fo.textContent || '').trim();
    const textEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    textEl.setAttribute('x', String(x + w / 2));
    textEl.setAttribute('y', String(y + h * 0.68));
    textEl.setAttribute('text-anchor', 'middle');
    textEl.setAttribute('style', `fill:${theme === 'light' ? '#16202a' : '#dbe9ed'};font-family:Inter,'Segoe UI','Microsoft YaHei',sans-serif;font-size:11px;font-weight:500`);
    textEl.textContent = label;
    fo.parentNode?.replaceChild(textEl, fo);
  }

  // Insert solid publication background inside the SVG coordinate system
  const [vx = 0, vy = 0, vw = width, vh = height] = viewBox.split(/[\s,]+/).map(Number);
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', String(vx));
  bg.setAttribute('y', String(vy));
  bg.setAttribute('width', String(vw));
  bg.setAttribute('height', String(vh));
  bg.setAttribute('fill', theme === 'light' ? '#ffffff' : '#070c12');
  clone.insertBefore(bg, clone.firstChild);

  const markup = new XMLSerializer().serializeToString(clone);
  return { markup, width, height };
}

export async function exportSvgCanvas(svgElement, filenameBase, { format = 'svg', theme = 'dark', scale = 2 } = {}) {
  const { markup, width, height } = serializeSvgForExport(svgElement, { theme });
  const suffix = theme === 'light' ? '-paper' : '-dark';
  if (format === 'svg') {
    downloadBlob(`${filenameBase}${suffix}.svg`, new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
    return;
  }
  const svgBlob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to rasterize SVG diagram to PNG.'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = theme === 'light' ? '#ffffff' : '#070c12';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG encoding failed.'))), 'image/png');
    });
    downloadBlob(`${filenameBase}${suffix}.png`, blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function formatElementRadius(el) {
  if (Number.isFinite(el.radius_mm)) return el.radius_mm;
  if (el.kind === 'thick_lens') {
    const r1 = Number.isFinite(el.front_radius_mm) ? el.front_radius_mm : '∞';
    const r2 = Number.isFinite(el.back_radius_mm) ? el.back_radius_mm : '∞';
    return `${r1} / ${r2}`;
  }
  return el.kind === 'mirror' ? '∞' : '';
}

function formatElementFocal(el) {
  if (Number.isFinite(el.focal_mm)) return el.focal_mm;
  if (el.prescription?.study === 'aligned_lens_power' && el.prescription.parameters) {
    const { tangential_dpt, sagittal_dpt } = el.prescription.parameters;
    const toFocal = dpt => (Number.isFinite(dpt) && dpt !== 0 ? Number((1000 / dpt).toPrecision(5)) : '∞');
    return `${toFocal(tangential_dpt)} / ${toFocal(sagittal_dpt)} (${tangential_dpt ?? 0}/${sagittal_dpt ?? 0} dpt)`;
  }
  if (Number.isFinite(el.focal_t_mm)) return `${el.focal_t_mm}/${el.focal_s_mm}`;
  return '';
}

export function buildOpticalBomRows(project, analysis) {
  const elements = project?.system?.elements || [];
  const positions = benchPositions({ system: { elements } });
  const tPlane = analysis?.planes?.tangential;
  const sPlane = analysis?.planes?.sagittal;
  const tList = tPlane?.elements || [];
  const sList = sPlane?.elements || [];
  const tRadii = tPlane?.radii_mm || [];
  const sRadii = sPlane?.radii_mm || [];
  const materialReadings = analysis?.material_indices || [];
  return positions.map((row, idx) => {
    const el = row.element || {};
    const tRadiusMm = Number.isFinite(tList[idx]?.radius_mm) ? tList[idx].radius_mm : tRadii[idx];
    const sRadiusMm = Number.isFinite(sList[idx]?.radius_mm) ? sList[idx].radius_mm : sRadii[idx];
    const resolvedN = Number.isFinite(el.n)
      ? el.n
      : materialReadings.find(m => m.path_uid === 'primary' && m.element_uid === el.uid && Number.isFinite(m.n))?.n;
    return {
      stage: project?.title || 'Main path',
      index: idx + 1,
      name: el.name || el.uid || `Element ${idx + 1}`,
      kind: el.kind || '',
      z_start_mm: Number.isFinite(row.start) ? Number(row.start.toFixed(4)) : '',
      length_mm: Number.isFinite(el.length_mm) ? Number(el.length_mm.toFixed(4)) : 0,
      radius_mm: formatElementRadius(el),
      focal_mm: formatElementFocal(el),
      n: Number.isFinite(resolvedN) ? Number(resolvedN.toPrecision(6)) : '',
      aoi_deg: Number.isFinite(el.aoi_deg) ? el.aoi_deg : '',
      w_t_um: Number.isFinite(tRadiusMm) ? Number((tRadiusMm * 1000).toFixed(3)) : '',
      w_s_um: Number.isFinite(sRadiusMm) ? Number((sRadiusMm * 1000).toFixed(3)) : '',
    };
  });
}

export function buildChainBomRows(graph) {
  const rows = [];
  for (const node of graph?.nodes || []) {
    if (node.kind !== 'layout' || !node.project?.system?.elements) continue;
    const positions = benchPositions({ system: { elements: node.project.system.elements } });
    for (let idx = 0; idx < positions.length; idx++) {
      const row = positions[idx];
      const el = row.element || {};
      rows.push({
        stage: node.label || node.uid,
        index: idx + 1,
        name: el.name || el.uid || `Element ${idx + 1}`,
        kind: el.kind || '',
        z_start_mm: Number.isFinite(row.start) ? Number(row.start.toFixed(4)) : '',
        length_mm: Number.isFinite(el.length_mm) ? Number(el.length_mm.toFixed(4)) : 0,
        radius_mm: formatElementRadius(el),
        focal_mm: formatElementFocal(el),
        n: Number.isFinite(el.n) ? el.n : '',
        aoi_deg: Number.isFinite(el.aoi_deg) ? el.aoi_deg : '',
        w_t_um: '',
        w_s_um: '',
      });
    }
  }
  return rows;
}

export function exportBomCsv(rows, filenameBase, lang = 'zh', source = '') {
  const headers = lang === 'en'
    ? ['Stage', '#', 'Element', 'Kind', 'z_start (mm)', 'Length (mm)', 'Radius R (mm)', 'Focal f (mm)', 'Index n', 'AOI (deg)', 'w_T (um)', 'w_S (um)']
    : ['阶段', '序号', '光学元件', '类型', '起点 z (mm)', '长度 (mm)', '曲率半径 R (mm)', '焦距 f (mm)', '折射率 n', '入射角 (°)', '切向半径 w_T (µm)', '弧矢半径 w_S (µm)'];
  const keys = ['stage', 'index', 'name', 'kind', 'z_start_mm', 'length_mm', 'radius_mm', 'focal_mm', 'n', 'aoi_deg', 'w_t_um', 'w_s_um'];
  if (source) headers.push(lang === 'en' ? 'Source' : '数据来源');
  const lines = [headers.map(csvCell).join(','), ...rows.map(r => {
    const values = keys.map(k => r[k]);
    if (source) values.push(source);
    return values.map(csvCell).join(',');
  })];
  downloadBlob(`${filenameBase}-bom.csv`, new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
}

export function exportEngineeringReportHtml({
  title,
  subtitle = '',
  svgElement = null,
  kpis = [],
  bomRows = [],
  stageReceipts = [],
  filenameBase = 'beamweft-report',
  lang = 'zh',
}) {
  const zh = lang !== 'en';
  const svgMarkup = svgElement ? serializeSvgForExport(svgElement, { theme: 'light' }).markup : '';
  const now = new Date().toLocaleString(zh ? 'zh-CN' : 'en-US');
  const kpiHtml = kpis.length
    ? `<section class="kpi-grid">${kpis.map(k => `<div class="kpi"><span class="kpi-label">${escapeHtml(k.label)}</span><strong>${escapeHtml(k.value)}</strong></div>`).join('')}</section>`
    : '';
  const bomHtml = bomRows.length
    ? `<section><h2>${zh ? '光学元件清单 (BOM)' : 'Optical Bill of Materials (BOM)'}</h2><table><thead><tr>${
      (zh
        ? ['阶段', '#', '元件', '类型', 'z / mm', '长度 / mm', 'R / mm', 'f / mm', 'n', 'AOI / °', 'w_T / µm', 'w_S / µm']
        : ['Stage', '#', 'Element', 'Kind', 'z / mm', 'L / mm', 'R / mm', 'f / mm', 'n', 'AOI / °', 'w_T / µm', 'w_S / µm']
      ).map(h => `<th>${h}</th>`).join('')
    }</tr></thead><tbody>${bomRows.map(r => `<tr><td>${escapeHtml(r.stage)}</td><td>${escapeHtml(r.index)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.kind)}</td><td>${escapeHtml(r.z_start_mm)}</td><td>${escapeHtml(r.length_mm)}</td><td>${escapeHtml(r.radius_mm)}</td><td>${escapeHtml(r.focal_mm)}</td><td>${escapeHtml(r.n)}</td><td>${escapeHtml(r.aoi_deg)}</td><td>${escapeHtml(r.w_t_um)}</td><td>${escapeHtml(r.w_s_um)}</td></tr>`).join('')}</tbody></table></section>`
    : '';
  function stageNotes(stage) {
    const warnings = Array.isArray(stage.warnings) ? stage.warnings : [];
    return [stage.message, ...warnings]
      .filter(note => typeof note === 'string' && note.trim())
      .map(note => `<p class="stage-note">⚠ ${escapeHtml(note)}</p>`).join('');
  }
  const receiptsHtml = stageReceipts.length
    ? `<section><h2>${zh ? '逐阶段仿真回执与关键读数' : 'Stage Execution Receipts & Readings'}</h2>${stageReceipts.map(st => `<article class="stage-card"><header><strong>${escapeHtml(st.label)}</strong><span class="pill">${escapeHtml(st.status)}</span></header>${stageNotes(st)}${st.summary ? `<p>${escapeHtml(st.summary)}</p>` : ''}${st.metrics?.length ? `<dl class="stage-dl">${st.metrics.map(m => `<div><dt>${escapeHtml(m.label)}</dt><dd>${escapeHtml(m.value)}</dd></div>`).join('')}</dl>` : ''}</article>`).join('')}</section>`
    : '';

  const html = `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} · BeamWeft Report</title>
<style>
  @page { size: A4 landscape; margin: 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 36px; font: 13px/1.6 'Inter', 'Segoe UI', 'Microsoft YaHei', sans-serif; color: #131c24; background: #ffffff; }
  .report-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; border-bottom: 2px solid #0f766e; padding-bottom: 14px; margin-bottom: 20px; }
  .brand { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: #0f766e; font-weight: 700; }
  h1 { margin: 4px 0 2px; font-size: 22px; letter-spacing: -0.02em; color: #0c141c; }
  .sub { color: #475569; font-size: 12px; margin: 0; }
  .print-btn { padding: 7px 14px; border: 1px solid #0f766e; border-radius: 6px; background: #0f766e; color: #fff; font: 600 12px/1.2 inherit; cursor: pointer; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 20px; }
  .kpi { border: 1px solid #cbd5e1; border-top: 3px solid #0f766e; border-radius: 7px; padding: 10px 12px; background: #f8fafc; }
  .stage-note { color: #854600; font-weight: 600; overflow-wrap: anywhere; }
  .kpi-label { display: block; font-size: 11px; color: #475569; }
  .kpi strong { font-size: 16px; color: #0f172a; font-variant-numeric: tabular-nums; }
  .diagram-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; margin-bottom: 22px; background: #fff; break-inside: avoid; }
  .diagram-box svg { display: block; width: 100%; height: auto; max-height: 460px; }
  h2 { font-size: 15px; margin: 18px 0 10px; padding-bottom: 4px; border-bottom: 1px solid #e2e8f0; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; margin-bottom: 16px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; color: #334155; font-weight: 600; }
  .stage-card { border: 1px solid #e2e8f0; border-left: 3px solid #0f766e; border-radius: 6px; padding: 10px 14px; margin-bottom: 10px; break-inside: avoid; }
  .stage-card header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
  .pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
  .stage-dl { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 6px 0 0; }
  .stage-dl dt { font-size: 11px; color: #64748b; }
  .stage-dl dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
  footer { margin-top: 24px; padding-top: 10px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; display: flex; justify-content: space-between; }
  @media print { .print-btn { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <header class="report-head">
    <div>
      <div class="brand">BeamWeft · Precision Laser Engineering Report</div>
      <h1>${escapeHtml(title)}</h1>
      <p class="sub">${escapeHtml(subtitle)}${subtitle ? ' · ' : ''}${zh ? '生成时间：' : 'Generated: '}${escapeHtml(now)}</p>
    </div>
    <button class="print-btn" onclick="window.print()">${zh ? '打印 / 另存 PDF' : 'Print / Save PDF'}</button>
  </header>
  ${kpiHtml}
  ${svgMarkup ? `<section class="diagram-box">${svgMarkup}</section>` : ''}
  ${bomHtml}
  ${receiptsHtml}
  <footer><span>BeamWeft Deterministic Optical &amp; Laser Simulation</span><span>${escapeHtml(now)}</span></footer>
</body>
</html>`;
  downloadBlob(`${filenameBase}-report.html`, new Blob([html], { type: 'text/html;charset=utf-8' }));
}

export function formatStageMetrics(outputs) {
  return Object.entries(outputs || {})
    .filter(([, item]) => item && typeof item.value === 'number' && Number.isFinite(item.value))
    .slice(0, 8)
    .map(([key, item]) => ({
      label: item.port?.label || item.location || key,
      value: formatQuantity(item.value, item.port?.unit || '') + (Number.isFinite(item.port?.condition_values?.['optics.vacuum-wavelength.nm']) ? ` @ ${significant(item.port.condition_values['optics.vacuum-wavelength.nm'], 6)} nm` : ''),
    }));
}
