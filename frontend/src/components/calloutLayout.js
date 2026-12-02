// Places horizontal text callouts in a few rows below an anchor line. Each label
// stays inside [left, right], keeps its order, and moves to another row before
// drifting far from its anchor. Presentation only.

export function textWidth(text, {wide = 12, narrow = 7, pad = 10} = {}) {
  return [...String(text ?? '')].reduce((width, char) => width + (char.codePointAt(0) > 255 ? wide : narrow), pad);
}

export function layoutCallouts(items, {left = 0, right = 1000, gap = 10, rows = 3} = {}) {
  const ends = Array.from({length: rows}, () => -Infinity);
  return [...items].sort((a, b) => a.anchor - b.anchor).map(item => {
    const half = Math.min((right - left) / 2, Math.max(24, item.width / 2));
    const desired = Math.max(left + half, Math.min(right - half, item.anchor));
    let row = ends.findIndex(end => end + gap <= desired - half);
    let center = desired;
    if (row < 0) {
      // No row is free at the anchor: take the row that frees up first.
      row = ends.indexOf(Math.min(...ends));
      center = Math.min(right - half, Math.max(desired, ends[row] + gap + half));
    }
    ends[row] = center + half;
    return {...item, x: center, row, half};
  });
}
