import assert from 'node:assert/strict';
import {test} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import BeamLight, {cavityModeColor,wavelengthColor} from '../src/components/BeamLight.js';

function render(props) {
  return renderToStaticMarkup(React.createElement(BeamLight, {
    x:z=>z, y:h=>100-h, tolerance:.01, palette:'primary', ...props,
  }));
}

test('spectral display distinguishes UV and IR channels and preserves visible hues', () => {
  const channelsNm=[266,355,380,780,808,940,976,1030,1064,1177,1550,2000];
  assert.equal(new Set(channelsNm.map(wavelengthColor)).size,channelsNm.length);
  assert.equal(wavelengthColor(2500),wavelengthColor(2000));
  const channels = nm => wavelengthColor(nm).slice(1).match(/../g).map(channel => parseInt(channel,16));
  const [uvRed,uvGreen,uvBlue] = channels(355);
  const [greenRed,greenGreen,greenBlue] = channels(532);
  const [irRed,irGreen,irBlue] = channels(1064);
  assert.ok(uvBlue > uvRed && uvRed > uvGreen);
  assert.ok(greenGreen > Math.max(greenRed,greenBlue));
  assert.ok(irRed > Math.max(irGreen,irBlue));
  assert.notEqual(wavelengthColor(null),wavelengthColor(380));
  assert.notEqual(cavityModeColor,wavelengthColor(1064));
});

test('an explicit beam color overrides the role tint without changing preset rendering', () => {
  const widths = [[[0,2],[5,3]]];
  assert.match(render({widths,palette:'incident'}),/fill="var\(--bench-beam-incident, #f3b97f\)"/);
  const color = wavelengthColor(1064);
  assert.ok(render({widths,palette:'incident',color}).includes(`fill="${color}"`));
});

test('beam lighting leaves gaps open and never enlarges a subpixel waist', () => {
  const result = render({widths:[[[0,12],[4,.05],[8,10]],[[15,3],[18,4]],[[21,3]]]});
  const paths = [...result.matchAll(/ d="([^"]+)"/g)].map(match=>match[1]);
  assert.ok(paths.length>1);
  assert.match(paths[0],/^M0.00 88.00L4.00 99.95L8.00 90.00L8.00 110.00L4.00 100.05L0.00 112.00Z/);
  for (const path of paths) {
    assert.equal(path.split('M').length-1,2);
    assert.equal(path.includes('21.00'),false);
    const waist=[...path.matchAll(/L4\.00 ([\d.]+)/g)].map(match=>Number(match[1]));
    assert.equal(waist.length,2);
    assert.ok(waist.every(h=>h>=99.95 && h<=100.05));
  }
  assert.equal(render({widths:[[[0,2]]]}),'');
});

test('projected light tracks the displaced center with asymmetric bends and no document-global IDs', () => {
  const band={upper:[[0,1],[10,10],[20,6]],lower:[[0,-1],[10,6],[20,2]]};
  const svg=render({bands:[band],palette:'incident'});
  assert.match(svg,/data-beam-light="incident"/);
  assert.equal(/\sid=|filter=/.test(svg),false);
  for (const match of svg.matchAll(/ d="([^"]+)"/g)) {
    const atTen=[...match[1].matchAll(/L10\.00 ([\d.]+)/g)].map(point=>Number(point[1]));
    assert.equal(atTen.length,2);
    assert.ok(atTen[0]>=90 && atTen[1]<=94);
    // Each SVG edge is serialized independently to a hundredth of a pixel.
    assert.ok(Math.abs((atTen[0]+atTen[1])/2-92)<=.0050001);
  }
  assert.equal(render({bands:[{upper:[[1,4]],lower:[[1,-2]]}]}),'');
});
