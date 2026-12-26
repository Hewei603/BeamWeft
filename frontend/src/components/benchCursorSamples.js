import {differentAtSameZ} from './plotViewport.js';
import {declaredRadiusBasis} from './beamWidths.js';

// Use the solver's original axial samples, before viewport clipping or display
// simplification. A face transfer may have distinct values at precisely one z.
export function sampleAtZ(points, breaks, z) {
  if (!Number.isFinite(z) || !points?.length) return {kind:'missing'};
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid][0] < z) lo = mid + 1;
    else hi = mid;
  }
  const right = points[lo];
  if (!right) return {kind:'missing'};
  if (right[0] === z) {
    const value = right[1];
    if (!Number.isFinite(value)) return {kind:'missing'};
    for (let i = lo + 1; i < points.length && points[i][0] === z; i++) {
      if (!Number.isFinite(points[i][1])) return {kind:'missing'};
      if (differentAtSameZ(z, value, z, points[i][1])) return {kind:'multiple'};
    }
    return {kind:'sample', value};
  }
  const left = points[lo - 1];
  if (!left || breaks?.includes(lo) || !Number.isFinite(left[1]) || !Number.isFinite(right[1])) return {kind:'missing'};
  const t = (z - left[0]) / (right[0] - left[0]);
  return {kind:'interpolated', value:left[1] + t * (right[1] - left[1])};
}

export function radiusAtZ(plane, z) {
  if (plane?.profile_omissions?.some(item => item.start_mm < z && z < item.end_mm)) return {kind:'missing'};
  return sampleAtZ(plane?.profile, plane?.profile_breaks, z);
}

function sourceBasis(axis) {
  if (!axis) return null;
  const declared=declaredRadiusBasis(axis);
  if (declared!=='model') return declared;
  return axis.m2===1 && !axis.fit_origin ? 'gaussian' : 'equivalent';
}

// All profiles are in registered unfolded millimetres, including a branch's
// private path upstream. Missing coverage at z must not borrow the other beam.
export function cursorBeamReadings(analysis, mode, path, z, ui = zh => zh) {
  const directions=['tangential','sagittal'];
  const row=(uid,name,axes,basis)=>({uid,name,
    radii:directions.map(axis=>radiusAtZ(axes?.[axis],z)),
    bases:directions.map(axis=>axes?.[axis]?.width_basis ?? basis(axis)),
  });
  const single=mode==='single_pass';
  const rows=[row('primary',single?ui('主光束','Main beam'):ui('腔模','Cavity mode'),analysis?.planes,()=>single ? null : 'gaussian')];
  if (path) {
    const trace=analysis?.sections?.paths?.find(p=>p.uid===path.uid);
    rows.push({...row(path.uid,path.name || ui('入射光束','Incident beam'),trace?.axes,
      axis=>sourceBasis(path[axis] ?? path.tangential)),
      beforeJoin:Number.isFinite(trace?.entrance_z_mm) && z<trace.entrance_z_mm});
  }
  return rows;
}
