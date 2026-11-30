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

export default React.memo(function BeamLight({widths, bands, x, y, tolerance, palette}) {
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
    'data-beam-light':palette, 'aria-hidden':true, pointerEvents:'none', fill:colors[palette], stroke:'none',
  }, (bands ? layers.slice(1) : layers).map(([fraction,opacity])=>
    React.createElement('path', {key:fraction, fillOpacity:opacity, d:ribbonPath(spans,fraction)})));
});
