// Collect point optics across the entire displayed lane, including adjoining stages.
// Use physical z only for matching. The hit rectangle is in SVG view units.
export function pointOpticPlanes(trains) {
  const planes = new Set();
  for (const {section, route} of trains) {
    for (const {start, end, element} of route ? route.rows : section.positions) {
      if (element && start === end && Number.isFinite(start) &&
          (element.kind !== 'space' || element.clear_aperture)) planes.add(start);
    }
  }
  return planes;
}

export function opticHitZone(planes, start, end, left, right) {
  const contactLeft = right > left && planes.has(start);
  const contactRight = right > left && planes.has(end);
  // Preserve padding on free faces. At shared faces reserve space for the
  // mirror/lens, always keeping at least half the body available to pick.
  const inset = Math.min(8, (right - left) / 4);
  const x = left + (contactLeft ? inset : -8);
  const far = right - (contactRight ? inset : -8);
  return {x, width: far - x, contact: contactLeft || contactRight};
}
