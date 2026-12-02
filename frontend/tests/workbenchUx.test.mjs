import assert from 'node:assert/strict';
import test from 'node:test';
import {formatQuantity, significant, tidyNumbers} from '../src/components/formatQuantity.js';
import {layoutCallouts, textWidth} from '../src/components/calloutLayout.js';
import {runHighlights, scalarPorts} from '../src/components/chainRunSummary.js';

test('formatQuantity scales SI units cleanly without altering dimensionless or length conventions', () => {
  assert.equal(formatQuantity(2.4898784987e-5, 'J'), '24.90 µJ');
  assert.equal(formatQuantity(0.2489878, 'W'), '249.0 mW');
  assert.equal(formatQuantity(6.23479, 'W'), '6.235 W');
  assert.equal(formatQuantity(6.6759955e-10, 'J'), '667.6 pJ');
  assert.equal(formatQuantity(0.32257, 'mm'), '0.3226 mm');
  assert.equal(significant(354.6666666666667, 6), '354.667');
  assert.equal(tidyNumbers('紫外 354.6666666666667 nm 输出'), '紫外 354.6667 nm 输出');
});

test('layoutCallouts keeps left-edge and dense wavelength labels inside viewport bounds across rows', () => {
  const placed = layoutCallouts([
    {key: 'pump', anchor: 10, width: textWidth('808 nm')},
    {key: 'mode', anchor: 450, width: textWidth('1064 nm · 腔模预览')},
    {key: 'out', anchor: 470, width: textWidth('1064 nm · 出光 · 包络待计算')},
    {key: 'shg', anchor: 490, width: textWidth('532 nm')},
    {key: 'sfg', anchor: 995, width: textWidth('354.67 nm')},
  ], {left: 20, right: 1000, gap: 12, rows: 3});

  for (const item of placed) {
    assert.ok(item.x - item.half >= 20 - 1e-9, `${item.key} stays inside left bound`);
    assert.ok(item.x + item.half <= 1000 + 1e-9, `${item.key} stays inside right bound`);
  }
  // Overlapping anchors at 450/470/490 separate onto distinct rows instead of colliding.
  const middleRows = new Set(placed.filter(item => ['mode', 'out', 'shg'].includes(item.key)).map(item => item.row));
  assert.equal(middleRows.size, 3);
});

test('runHighlights extracts published receiver channels and flags non-completed stages without inventing values', () => {
  const graph = {
    nodes: [
      {uid: 'thermal', label: '光热与主动调 Q', kind: 'study'},
      {uid: 'uv_read', label: '紫外接收', kind: 'study', inputs: {channel_uid: 'uv', wavelength_nm: 354.6667}},
    ],
  };
  const run = {
    id: 69,
    chain_id: 56,
    status: 'completed',
    nodes: [
      {uid: 'thermal', status: 'partial', study_run_id: 64, outputs: {}},
      {
        uid: 'uv_read',
        status: 'completed',
        study_run_id: 68,
        outputs: {
          energy_j: {
            port: {quantity: 'optics.time-window-energy', label: '接收窗口光能', unit: 'J', condition_values: {'optics.vacuum-wavelength.nm': 354.6667}},
            value: 2.48988e-5,
          },
          average_power_w: {
            port: {quantity: 'laser.time-averaged-output-power', label: '接收周期平均功率', unit: 'W'},
            value: 0.248988,
          },
          waveform: {
            port: {quantity: 'laser.power-waveform', label: '波形', unit: 'W'},
            value: null,
          },
        },
      },
    ],
  };

  const summary = runHighlights(run, graph);
  assert.equal(summary.receivers.length, 1);
  assert.equal(summary.receivers[0].energyJ, 2.48988e-5);
  assert.equal(summary.receivers[0].averagePowerW, 0.248988);
  assert.equal(summary.issues.length, 1);
  assert.equal(summary.issues[0].nodeUid, 'thermal');

  const scalars = scalarPorts(run.nodes[1].outputs);
  assert.equal(scalars.length, 2);
});
