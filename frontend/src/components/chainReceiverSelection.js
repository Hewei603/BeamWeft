// A detector ID is stable across edits. A new snapshot replaces the measurement
// even when its detector ID and wavelength haven't changed.
export function receiverSelection(run, selection, choice) {
  const preview=run?.preview===true;
  const spatial=run?.spatial;
  const unavailable=preview&&(run.pending||run.error||spatial?.grid_convergence?.passed===false||
    [run.status,spatial?.status].some(status=>['failed','blocked','needs_input'].includes(status)));
  const rows=unavailable?[]:spatial?.receivers||[];
  const chosen=rows.find(row=>row.uid===choice?.uid);
  const onPlane=row=>selection?.kind==='plane'&&row.node_uid===selection.node&&
    row.field?.plane?.plane_uid===selection.uid;
  const keepChoice=chosen&&(choice.selection===selection||onPlane(chosen));
  const selected=keepChoice?chosen:rows.find(onPlane)||chosen||rows[0];
  const grid=preview&&selected?run.receiver_intensities?.[selected.uid]:null;
  const matches=grid?.intensity&&grid.wavelength_nm===selected.wavelength_nm&&
    grid.plane?.layout_uid===selected.node_uid&&grid.plane?.plane_uid===selected.field?.plane?.plane_uid&&
    grid.plane?.z_mm===selected.field?.plane?.z_mm;
  return {rows,selected,preview,measurement:matches?grid:null};
}
