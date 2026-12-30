import {t} from './i18n.js';

// Distances are in mm. Radii are positive for mirrors concave toward the cavity.
const wavelength = 1.064e-3;
const halfLightSpeed = 149896.229; // mm per microsecond, divided by two
export const DEMO_CRYSTAL = Object.freeze({thickness:18, index:1.8});

export function cavityMode(length, r1, r2, lambda = wavelength) {
  const validRadius = r => r === Infinity || (Number.isFinite(r) && r !== 0);
  if (!(Number.isFinite(length) && length > 0 && Number.isFinite(lambda) && lambda > 0 &&
        validRadius(r1) && validRadius(r2))) throw new RangeError(t(
          '腔长和波长必须为正，镜面曲率半径不能为零。平面镜的半径取无穷大。',
          'Expected positive length and wavelength, nonzero signed mirror radii (Infinity for a plane).',
          '共振器長と波長は正の値、ミラーの符号付き曲率半径は 0 以外の値にしてください。平面鏡では無限大を指定します。',
          'Resonatorlänge und Wellenlänge müssen positiv sein. Die Krümmungsradien dürfen nicht null sein. Für Planspiegel gilt ein unendlicher Radius.'));
  const g1 = 1 - length / r1, g2 = 1 - length / r2, product = g1 * g2;
  const base = {length, r1, r2, g1, g2, product, fsrMHz:halfLightSpeed / length};
  const confocal = length === r1 && length === r2;
  if (!confocal) {
    if (product === 0 || product === 1 || length === r1 + r2) return {...base, state:'boundary'};
    if (product < 0 || product > 1) return {...base, state:'unstable'};
  }
  const denominator = g1 + g2 - 2 * product;
  const waistZ = confocal ? length / 2 : length * g2 * (1 - g1) / denominator;
  const rayleigh = confocal ? length / 2 : Math.abs(length * Math.sqrt(product * (1 - product)) / denominator);
  const waist = Math.sqrt(lambda * rayleigh / Math.PI);
  const radiusAt = z => waist * Math.hypot(1, (z - waistZ) / rayleigh);
  return {...base, state:confocal ? 'confocal' : 'stable', waistZ, rayleigh, waist, radiusAt};
}

export function traceCavity(length, r1, r2, {height, angle, roundTrips} = {height:.05, angle:0, roundTrips:6}) {
  const segments = [];
  for (let i = 0; i < roundTrips * 2; i++) {
    const forward = i % 2 === 0;
    const next = height + length * angle;
    segments.push({z0:forward ? 0 : length, z1:forward ? length : 0, y0:height, y1:next});
    height = next;
    angle -= 2 * height / (forward ? r2 : r1);
  }
  return segments;
}

export function reductionOffset({thickness, index} = DEMO_CRYSTAL) {
  if (!Number.isFinite(thickness) || thickness < 0 || !Number.isFinite(index) || index < 1) {
    throw new RangeError(t('厚度不能为负，折射率不能小于 1。', 'Expected a nonnegative thickness and a refractive index of at least one.',
      '厚さは 0 以上、屈折率は 1 以上にしてください。', 'Die Dicke muss mindestens 0 und der Brechungsindex mindestens 1 betragen.'));
  }
  return thickness - thickness / index;
}

export function crystalGeometry(length, crystal = DEMO_CRYSTAL) {
  const offset = reductionOffset(crystal);
  const {thickness, index} = crystal;
  if (!Number.isFinite(length) || length <= thickness) {
    throw new RangeError(t('两镜间距必须大于居中晶体的厚度。', 'The mirror spacing must exceed the centered slab thickness.',
      'ミラー間隔は中央の結晶の厚さよりも大きくしてください。', 'Der Spiegelabstand muss größer sein als die Dicke des mittig eingesetzten Kristalls.'));
  }
  const front = (length - thickness) / 2, back = front + thickness;
  const reducedLength = length - offset, opticalLength = length + thickness * (index - 1);
  // The same piecewise linear map also extends an external waist into the surrounding air.
  function toReduced(z) {
    if (z <= front) return z;
    if (z >= back) return z - offset;
    return front + (z - front) / index;
  }
  function toPhysical(u) {
    if (u <= front) return u;
    if (u >= front + thickness / index) return u + offset;
    return front + (u - front) * index;
  }
  function fromOpticalDistance(distance) {
    if (distance <= front) return distance;
    if (distance >= front + thickness * index) return distance - thickness * (index - 1);
    return front + (distance - front) / index;
  }
  return {length, thickness, index, front, back, reducedLength, opticalLength, toReduced, toPhysical, fromOpticalDistance};
}

export function crystalMode(length, r1, r2, lambda = wavelength, crystal = DEMO_CRYSTAL) {
  const geometry = crystalGeometry(length, crystal);
  const airMode = cavityMode(geometry.reducedLength, r1, r2, lambda);
  const model = {...airMode, length, geometry, fsrMHz:halfLightSpeed / geometry.opticalLength};
  if (airMode.radiusAt) {
    model.waistZ = geometry.toPhysical(airMode.waistZ);
    model.radiusAt = z => airMode.radiusAt(geometry.toReduced(z));
  }
  return model;
}

export function traceCrystal(length, r1, r2, rayOptions, crystal = DEMO_CRYSTAL) {
  const g = crystalGeometry(length, crystal);
  return traceCavity(g.reducedLength, r1, r2, rayOptions).map(pass => {
    const forward = pass.z0 === 0;
    const z0 = forward ? 0 : length, z1 = forward ? length : 0;
    const slope = (pass.y1 - pass.y0) / (pass.z1 - pass.z0);
    const yAt = z => pass.y0 + slope * (g.toReduced(z) - pass.z0);
    const faces = forward ? [g.front, g.back] : [g.back, g.front];
    const stops = g.thickness ? [z0, ...faces, z1] : [z0, z1];
    const segments = stops.slice(1).map((end, i) => ({
      z0:stops[i], z1:end, y0:yAt(stops[i]), y1:yAt(end),
    }));
    // Preserve mirror-to-mirror stepping while slowing the visual packet in the slab.
    function at(fraction) {
      if (fraction <= 0) return {z:z0, y:pass.y0};
      if (fraction >= 1) return {z:z1, y:pass.y1};
      const z = g.fromOpticalDistance((forward ? fraction : 1 - fraction) * g.opticalLength);
      return {z, y:yAt(z)};
    }
    return {...pass, z0, z1, segments, at};
  });
}
