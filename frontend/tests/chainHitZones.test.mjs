import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pointOpticPlanes, opticHitZone} from '../src/components/chainHitZones.js';

const row = (kind, start, end) => ({element: {kind}, start, end});
test('the output mirror at 80 mm is not covered by the following 80–90 mm gain body', () => {
  const trains = [
    {section: {positions: [row('mirror', 80, 80)]}},
    {section: {positions: [row('space', 80, 90)]}},
  ];
  const planes = pointOpticPlanes(trains);
  const x = 260.61611374407585;
  const end = x + 21.32701421800948;
  const mirror = opticHitZone(planes, 80, 80, x, x);
  const gain = opticHitZone(planes, 80, 90, x, end);
  assert.equal(mirror.x + mirror.width / 2, x);
  assert.equal(mirror.width, 16);
  assert.equal(gain.contact, true);
  assert.ok(gain.x > x && gain.x < (x + end) / 2 && gain.x + gain.width > end);
  assert.deepEqual(opticHitZone(new Set(), 80, 90, 100, 120), {x: 92, width: 36, contact: false});
});

test('inline boundaries protect both faces of a short optic while leaving a usable center', () => {
  const route = {rows: [row('lens', 0, 0), row('mirror', 2, 2), row('space', 4, 4)]};
  const planes = pointOpticPlanes([{route, section: {positions: [row('lens', 10, 10)]}}]);
  assert.deepEqual([...planes], [0, 2]);
  for (const size of [0.25, 2, 9, 40]) {
    const {x, width} = opticHitZone(planes, 0, 2, 0, size);
    assert.ok(x > 0 && x + width < size);
    assert.ok(x < size/2 && x + width > size/2 && width >= size/2);
  }
});
