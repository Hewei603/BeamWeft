import test from 'node:test';
import assert from 'node:assert/strict';
import {fitsPort} from '../src/components/studyConnections.js';

test('a pulse peak requires an instantaneous consumer', () => {
  const base={quantity:'optics.power',unit:'W',scale:1,shape:'scalar'};
  const pump={...base,power_basis:'steady'};
  const peak={...base,power_basis:'peak'};
  assert.equal(fitsPort(pump,peak),false);
  assert.equal(fitsPort(base,peak),true);
  assert.equal(fitsPort(pump,base),true);
});
