import {chineseStudyText} from './studyTerms.js';

export function inputBindingSummary(definition,connections={},revision,ui=chineseStudyText) {
  const entries=Object.entries(connections).map(([key,ref])=>({
    key,label:definition.inputs?.properties?.[key]?.title || key,
    source:ref.revision_id?ui('工程 #','Project #')+ref.revision_id+' · '+ref.port:ref.run_id?ui('计算 #','Calculation #')+ref.run_id+' · '+ref.port:ui('资料 #','Source file #')+ref.table?.attachment_id,
    layout:definition.input_ports?.[key]?.quantity==='optics.ordered-layout.v1',revision:ref.revision_id,
  }));
  return {entries,independent:!entries.length,catalogOnly:Boolean(revision && !entries.some(entry=>entry.revision===revision))};
}
