import assert from 'node:assert/strict';
import {test} from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import BeamLight from '../src/components/BeamLight.js';

function render(props) {
  return renderToStaticMarkup(React.createElement(BeamLight, {
    x:z=>z, y:h=>100-h, tolerance:.01, palette:'primary', ...props,
  }));
}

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
