import {buildChainBomRows, buildOpticalBomRows} from './exportEngine.js';
import {runHighlights} from './chainRunSummary.js';

// The caller supplies only the preview for the exact model being displayed.
// A dimmed previous envelope is a UI aid, never a substitute for missing data.
export function benchExportSnapshot({draft, revision, dirty, pending, result, needsPreview}, ui) {
  const saved = revision != null && !dirty && !pending;
  const analysis = pending ? null : result;
  const label = saved ? ui('工程版本', 'Revision') + ' #' + revision : ui('草稿', 'Draft');
  const source = pending ? ui('仅含已应用的设计参数', 'Applied design inputs only')
    : !analysis ? ui('仅含设计参数，当前计算不可用', 'Design only, current calculation unavailable')
    : saved && !needsPreview ? ui('已存计算', 'Saved calculation') : ui('预览计算', 'Preview calculation');
  return {
    tag: (saved ? 'rev' + revision : 'draft') + (!analysis ? '-design' : saved && !needsPreview ? '' : '-preview'),
    source: label + ' · ' + source,
    analysis,
    bomRows: buildOpticalBomRows(draft, analysis),
  };
}

export function chainExportSnapshot({graph, head, dirty, pending, run}, ui) {
  const saved = head != null && !dirty && !pending;
  const receipt = saved && run?.chain_id === head ? run : null;
  const label = saved ? ui('系统版本', 'System revision') + ' #' + head : ui('草稿', 'Draft');
  const source = receipt ? ui('执行', 'Run') + ' #' + receipt.id
    : pending ? ui('仅含已应用的设计参数', 'Applied design inputs only')
    : ui('仅含设计，当前版本无匹配的执行结果', 'Design only, no matching run for this version');
  return {
    tag: (saved ? 'v' + head : 'draft') + (receipt ? '-run' + receipt.id : '-design'),
    source: label + ' · ' + source,
    run: receipt,
    receivers: runHighlights(receipt, graph).receivers,
    bomRows: buildChainBomRows(graph),
  };
}

// The optical section previews refresh independently of the chain receipt.
export function exportableDiagram(svg) {
  return !svg || svg.closest('[data-export-pending]') || svg.querySelector('[data-previous-profile="true"]')
    ? null : svg;
}
