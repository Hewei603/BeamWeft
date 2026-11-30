import {adjustmentView} from './studyAdjustmentRoles.js';

export function candidateComparison(output) {
  return output?.id && output.baseline_id && Array.isArray(output.recipe?.axes) && Array.isArray(output.rows);
}

// New calls carry an exact navigation receipt. Earlier records retain the
// frozen IDs and selections from which the equivalent view can be recovered.
export function studyViewForCall(call) {
  const output=call?.output;
  if (!output) return null;
  if (output.workbench_view?.run_id) return output.workbench_view;
  const {baseline_id,search_id}=output;
  if (baseline_id && search_id && call.name==='inspect_adjustment_policy' && Array.isArray(output.roles)) {
    return {run_id:baseline_id,comparison_id:search_id,selection:adjustmentView(output),label:'查看比较 #'+search_id+' 的调节策略'};
  }
  if (baseline_id && search_id && call.name==='inspect_study_tolerance' && output.nominal) {
    const {row_index,axis_index,coordinate_index,scope}=output;
    return {run_id:baseline_id,comparison_id:search_id,selection:{row_index,axis_index,coordinate_index,scope},
      label:'查看比较 #'+search_id+' 的装调余量'};
  }
  if (candidateComparison(output)) return {run_id:baseline_id,comparison_id:output.id,label:'查看候选比较 #'+output.id};
  const id=output.study_record?.id;
  return id ? {run_id:id,label:'查看计算记录 #'+id+' 与输入来源'} : null;
}
