import React, {useEffect, useRef, useState} from 'react';
import {useLanguage, useUiText} from '../LanguageContext';
import {exportBomCsv, exportEngineeringReportHtml, exportSvgCanvas} from './exportEngine';
import {downloadJSON} from './downloadFile';
import './ExportHub.css';

export default function ExportHub({
  getSvg,
  filenameBase = 'beamweft',
  reportBuilder,
  bomRows = [],
  source = '',
  jsonPayload = null,
  jsonFilename = null,
  disabled = false,
}) {
  const {lang} = useLanguage();
  const ui = useUiText();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState('light'); // 'light' publication paper vs 'dark' presentation
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const root = useRef(null);
  const diagramUnavailable = ui('当前光路图尚不可用，请应用输入并等待复算完成。', 'Apply pending inputs and wait for the current diagram to finish recalculating.');
  function currentDiagram() {
    const svg = getSvg?.();
    if (!svg) throw Error(diagramUnavailable);
    return svg;
  }

  useEffect(() => {
    if (!open) return;
    const onOutside = e => { if (!root.current?.contains(e.target)) setOpen(false); };
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function runAction(fn, doneMsg) {
    setBusy(true);
    setStatus('');
    try {
      await fn();
      setStatus(doneMsg);
      setTimeout(() => setStatus(''), 2600);
    } catch (err) {
      setStatus(err?.message || ui('导出失败', 'Export failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="export-hub" ref={root}>
      <button
        type="button"
        className="btn btn-secondary export-hub-trigger"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(v => !v)}
      >
        <span aria-hidden="true">⤓</span> {ui('导出', 'Export')} <span className="export-hub-caret" aria-hidden="true">▾</span>
      </button>
      {open && !disabled && (
        <div className="export-hub-menu" role="menu" aria-label={ui('导出中心', 'Export hub')}>
          <div className="export-hub-theme">
            <span>{ui('图形主题', 'Figure theme')}</span>
            <div className="export-hub-pills" role="group" aria-label={ui('导出图形主题', 'Export figure theme')}>
              <button type="button" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
                {ui('论文白底', 'Paper Light')}
              </button>
              <button type="button" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
                {ui('深色演示', 'Slide Dark')}
              </button>
            </div>
          </div>

          <div className="export-hub-group">
            <span className="export-hub-label">{ui('高清光路图', 'Optical Diagram')}</span>
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              onClick={() => runAction(
                () => exportSvgCanvas(currentDiagram(), filenameBase, { format: 'svg', theme }),
                ui('已导出矢量 SVG', 'Exported SVG'),
              )}
            >
              <span>{ui('导出矢量图 SVG', 'Export vector SVG')}</span>
              <small>{theme === 'light' ? ui('论文出版级', 'Print-ready') : ui('深色幻灯', 'Dark slide')}</small>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              onClick={() => runAction(
                () => exportSvgCanvas(currentDiagram(), filenameBase, { format: 'png', theme, scale: 2 }),
                ui('已导出 2× 高清 PNG', 'Exported 2× PNG'),
              )}
            >
              <span>{ui('导出高清位图 2× PNG', 'Export Retina 2× PNG')}</span>
              <small>2× HiDPI</small>
            </button>
          </div>

          <div className="export-hub-group">
            <span className="export-hub-label">{ui('报告与工程清单', 'Report & Engineering Data')}</span>
            {reportBuilder && (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => runAction(
                  () => {
                    const spec = reportBuilder(getSvg?.());
                    if (!spec.svgElement) spec.subtitle += ui(' · 当前图不可用，已省略', ' · Current diagram unavailable and omitted');
                    exportEngineeringReportHtml({ ...spec, filenameBase, lang });
                  },
                  ui('已导出工程报告 HTML', 'Exported HTML report'),
                )}
              >
                <span>{ui('导出工程设计报告 HTML / PDF', 'Export engineering report HTML / PDF')}</span>
                <small>{bomRows.length ? ui('含矢量图 + BOM', 'Vector + BOM') : ui('当前视图', 'Current view')}</small>
              </button>
            )}
            {bomRows.length > 0 && (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => runAction(
                  () => exportBomCsv(bomRows, filenameBase, lang, source),
                  ui('已导出元件清单 CSV', 'Exported BOM CSV'),
                )}
              >
                <span>{ui('导出光学元件清单 BOM CSV', 'Export optical BOM CSV')}</span>
                <small>{bomRows.length} {ui('项', 'items')}</small>
              </button>
            )}
            {jsonPayload && (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => runAction(
                  () => downloadJSON(jsonFilename || `${filenameBase}.json`, jsonPayload()),
                  ui('已导出模型 JSON', 'Exported JSON'),
                )}
              >
                <span>{ui('导出结构化模型 JSON', 'Export structured JSON')}</span>
                <small>.json</small>
              </button>
            )}
          </div>

          {status && <p className="export-hub-status" role="status">{status}</p>}
        </div>
      )}
    </div>
  );
}
