import React from 'react';
import {displayProfile} from './plotViewport.js';

// Each nested fill follows the calculated axis and radius. Its opacity is schematic;
// the unaltered outline and numerical probe remain the quantitative reading.
const layerCount = 32;
const layers = Array.from({length:layerCount}, (_,i)=>{
  const fraction = 1-i/layerCount;
  // Alpha compositing adds a soft central highlight without widening the beam.
  const opacityAt = r => .39*Math.exp(-2.7*r*r) + .12*Math.exp(-28*r*r);
  const previous = i ? opacityAt(fraction+1/layerCount) : 0;
  return [fraction,(opacityAt(fraction)-previous)/(1-previous)];
});
const colors = {
  primary:'var(--bench-beam-primary, #72d7ce)',
  incident:'var(--bench-beam-incident, #f3b97f)',
  sagittal:'var(--bench-beam-sagittal, #f0ba79)',
};

export const cavityModeColor = '#e4e9ee';

// Display colors approximate spectral hues at a readable brightness on the optical plots.
// UV and IR use the same pseudo-colour anchors as the toolkit's dark plots.
const spectralStops = [
  [266, [114, 111, 249]],
  [355, [165, 93, 225]],
  [380, [180, 149, 250]],
  [440, [161, 151, 255]],
  [470, [115, 159, 246]],
  [485, [103, 207, 239]],
  [500, [89, 228, 206]],
  [530, [112, 228, 150]],
  [555, [165, 228, 118]],
  [580, [244, 222, 120]],
  [605, [248, 171, 112]],
  [640, [247, 133, 127]],
  [780, [242, 113, 121]],
  [808, [244, 114, 182]],
  [940, [251, 146, 60]],
  [976, [248, 164, 67]],
  [1030, [203, 214, 76]],
  [1064, [251, 191, 36]],
  [1177, [251, 113, 133]],
  [1550, [217, 70, 239]],
  [2000, [214, 211, 209]],
];

export function wavelengthColor(wavelengthNm) {
  if (!Number.isFinite(wavelengthNm) || wavelengthNm <= 0) return '#c4d3db';
  const nm = Math.max(spectralStops[0][0], Math.min(spectralStops.at(-1)[0], wavelengthNm));
  const high = spectralStops.findIndex(([wavelength]) => wavelength >= nm);
  const [rightNm, right] = spectralStops[high];
  const [leftNm, left] = spectralStops[Math.max(0, high - 1)];
  const fraction = high === 0 ? 0 : (nm - leftNm) / (rightNm - leftNm);
  return '#' + left.map((channel, i) =>
    Math.round(channel + fraction * (right[i] - channel)).toString(16).padStart(2, '0'),
  ).join('');
}

function projectedSpan({upper,lower}, x, y, tolerance) {
  // The two projected bounds share the axial knots. Preserve bends on either
  // side when decimating so a displaced or tilted beam keeps its true shape.
  const knots = new Set([...displayProfile(upper,tolerance), ...displayProfile(lower,tolerance)].map(([z])=>z));
  return upper.flatMap(([z,top],i)=>{
    if (!knots.has(z)) return [];
    const a=y(top), b=y(lower[i][1]);
    return [[x(z).toFixed(2), (a+b)/2, (b-a)/2]];
  });
}

function ribbonPath(spans, fraction) {
  return spans.map(points=>{
    const edge = sign => points.map(([px,center,radius])=>px+' '+(center+sign*fraction*radius).toFixed(2));
    return 'M'+edge(-1).join('L')+'L'+edge(1).reverse().join('L')+'Z';
  }).join('');
}

export default React.memo(function BeamLight({widths, bands, x, y, tolerance, palette, color}) {
  const mid = y(0);
  const spans = bands
    ? bands.filter(band=>band.upper.length>1).map(band=>projectedSpan(band,x,y,tolerance))
    : (widths || []).filter(part=>part.length>1).map(part=>displayProfile(part,tolerance).map(([z,r])=>[
      x(z).toFixed(2), mid, mid-y(r),
    ]));
  if (!spans.length) return null;
  // An engineering projection already has its base tint on the original
  // polygon; add just its inner light. Separate subpaths preserve missing data.
  return React.createElement('g', {
    'data-beam-light':palette, 'aria-hidden':true, pointerEvents:'none', fill:color ?? colors[palette], stroke:'none',
  }, (bands ? layers.slice(1) : layers).map(([fraction,opacity])=>
    React.createElement('path', {key:fraction, fillOpacity:opacity, d:ribbonPath(spans,fraction)})));
});
