// Glyphs use a common meridional reference for comparing radii. Neither the
// paraxial power nor an entrance pupil specifies the outside diameter of glass.
const referenceHalfChordMm = 25;
const intervals = 24;

export function mirrorOrientation(mode, index) {
  // In the unfolded layout the first standing-wave mirror faces downstream.
  // The incident side of any later reflection is upstream.
  return mode === 'standing_wave' && index === 0 ? 1 : -1;
}

const validRadius = r => r == null || (typeof r === 'number' && !Number.isNaN(r) && r !== 0);

// A small sphere needs a correspondingly shorter reference chord. The smooth
// limit keeps the sample in the domain of its circle, including during edits.
function halfChord(radius) {
  const r = Math.abs(radius ?? Infinity);
  if (r >= 2 * referenceHalfChordMm) return referenceHalfChordMm;
  return r * (1 - r / (4 * referenceHalfChordMm));
}

// s/a = (a/R)t² / (1 + sqrt(1-(a/R)²t²)); t is height / half-chord a.
// The rationalized sagitta also retains shallow curvature on long-radius optics.
function normalizedSag(r, a, t) {
  if (r == null || !Number.isFinite(r)) return 0;
  const ratio = Math.max(-1, Math.min(1, a / r));
  const u = ratio * t;
  return ratio * t * t / (1 + Math.sqrt((1-u)*(1+u)));
}

function surfacePoints(x, y, halfHeight, r, chord, gain) {
  const at = t => [x + gain * normalizedSag(r,chord,t), y + t * halfHeight];
  if (r == null || !Number.isFinite(r)) return [at(-1), at(0), at(1)];
  return Array.from({length:intervals+1}, (_, i) => at(2*i/intervals-1));
}

const coordinates = points => points.map(([x,y]) => x+' '+y).join(' L');

export function surfacePath({x, y, halfHeight, radiusMm, orientation=1}) {
  if (!validRadius(radiusMm)) return '';
  return 'M'+coordinates(surfacePoints(x,y,halfHeight,radiusMm,halfChord(radiusMm),orientation*halfHeight));
}

export function lensBodyPath({x1, x2, y, halfHeight, frontRadiusMm, backRadiusMm}) {
  const radii = [frontRadiusMm,backRadiusMm];
  if (!radii.every(validRadius) || x2 < x1) return '';
  const thickness = x2-x1;
  // Each curve retains its vertices and spherical profile, with rim sag
  // bounded below half the displayed thickness. The same display rule applies
  // independently at both faces, including on a meniscus or a subpixel lens.
  function face(x,r) {
    const chord = halfChord(r);
    const sag = Math.abs(halfHeight * normalizedSag(r,chord,1));
    const gain = thickness > 0 ? halfHeight * thickness / (thickness + 2*sag) : 0;
    return surfacePoints(x,y,halfHeight,r,chord,gain);
  }
  const front = face(x1,frontRadiusMm);
  const back = face(x2,backRadiusMm);
  return 'M'+coordinates(front.concat(back.reverse()))+' Z';
}

export function pupilProjection(aperture, axis='tangential') {
  if (!(aperture?.width_mm > 0)) return null;
  const height = aperture.height_mm ?? aperture.width_mm;
  if (!(height > 0)) return null;
  const theta = (aperture.angle_deg || 0) * Math.PI / 180;
  const sagittal = axis === 'sagittal';
  const a = aperture.width_mm * Math.abs(sagittal ? Math.sin(theta) : Math.cos(theta)) / 2;
  const b = height * Math.abs(sagittal ? Math.cos(theta) : Math.sin(theta)) / 2;
  const radius = aperture.shape === 'rectangle' ? a+b : Math.hypot(a,b);
  const center = (sagittal ? aperture.center_s_mm : aperture.center_t_mm) ?? 0;
  return {min:center-radius, max:center+radius};
}
