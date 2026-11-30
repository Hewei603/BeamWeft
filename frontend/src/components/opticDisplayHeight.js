import {sampleAtZ} from './benchCursorSamples.js';

// The rendered traces are already split at gaps and coincident-face jumps
// and clipped to the camera. The maximum on a linear segment is at an end.
function extentOnRun(run, start, end) {
  const lo = Math.max(start, run[0][0]);
  const hi = Math.min(end, run.at(-1)[0]);
  if (lo > hi) return 0;
  const first = sampleAtZ(run, undefined, lo).value ?? 0;
  if (lo === hi) return Math.abs(first);
  const last = sampleAtZ(run, undefined, hi).value ?? 0;
  let extent = Math.max(Math.abs(first), Math.abs(last));
  let a = 0, b = run.length;
  while (a < b) {
    const middle = Math.floor((a+b)/2);
    if (run[middle][0] <= lo) a = middle+1;
    else b = middle;
  }
  for (let i = a; i < run.length && run[i][0] < hi; i++) {
    if (Number.isFinite(run[i][1])) extent = Math.max(extent, Math.abs(run[i][1]));
  }
  return extent;
}

// The returned function sizes a schematic around the engineering axis. A known
// clear aperture is a physical quantity and is drawn separately by the caller.
export function opticDisplayHeight(visibleWidths, visibleProjections, pixelsPerMm) {
  const runs = [];
  for (const parts of visibleWidths.values()) runs.push(...parts);
  for (const {centers,bands} of visibleProjections) {
    runs.push(...centers);
    for (const {upper,lower} of bands) runs.push(upper,lower);
  }
  return (start,end,minimum) => {
    let extent = 0;
    for (const run of runs) {
      if (run.length) extent = Math.max(extent, extentOnRun(run,start,end));
    }
    // Leave room for the rim and thin-lens arrowheads beyond the beam stroke.
    if (!(extent > 0)) return minimum;
    const beam = extent*pixelsPerMm;
    const rim = Math.min(14,Math.max(9,.15*beam));
    return Math.max(minimum, beam+rim);
  };
}
