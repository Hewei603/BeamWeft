import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveObjectURL} from 'node:buffer';
import {chainExportSnapshot} from '../src/components/exportSnapshot.js';
import {runHighlights} from '../src/components/chainRunSummary.js';
import {exportEngineeringReportHtml} from '../src/components/exportEngine.js';

const note = 'glass 在 -63 °C 时缺少热光修正，未核实该温区的标定，仅供试算。';
const en = (zh, english) => english;
const graph = {
  nodes: [
    {uid:'a', method:'ultrafast_dispersion_compressor', inputs:{elements:[{kind:'prism_pair',temperature_c:-63}]}},
    ...['near','far','other'].map(uid => ({uid,label:uid,inputs:{channel_uid:'pulse',wavelength_nm:970}})),
  ],
};

function makeRun() {
  const from = (run_id, port) => ({waveform:{run_id,port}});
  const detector = (uid, study_run_id, connections) => ({
    uid, study_run_id, connections, status:'completed', outputs:{
      energy_j:{value:3e-12,port:{quantity:'optics.time-window-energy',unit:'J'}},
      peak_power_w:{value:9,port:{quantity:'laser.peak-power',unit:'W'}},
      waveform:{port:{quantity:'laser.power-waveform'}},
    },
  });
  return {id:42,chain_id:311,status:'completed',nodes:[
    detector('far', 15, from(14,'waveform')),
    detector('other', 16, {}),
    {uid:'a',status:'completed',study_run_id:13,outputs:{power_waveform:{port:{quantity:'laser.power-waveform'}}}},
    detector('near', 14, from(13,'power_waveform')),
  ]};
}

test('a scoped reading is qualified even when the source is outside this archived run', () => {
  const run=makeRun();
  run.nodes[0].outputs.peak_power_w.port.scope_warnings=[note];
  run.nodes[0].connections.waveform.run_id=8;
  run.nodes[3].outputs.peak_power_w.port.scope_warnings=[];
  run.nodes[3].connections={};
  const summary=runHighlights(run,graph,en);
  assert.equal(summary.status,'completed');
  assert.deepEqual(summary.issues,[]);
  const [far,other,near]=summary.receivers;
  assert.equal(far.peakPowerW,9);
  assert.deepEqual(other.warnings,[]);
  assert.deepEqual(near.warnings,[]);
  assert.equal(far.warnings.length,1);
  assert.match(far.warnings[0],/Unverified temperature/);
  assert.ok(far.warnings[0].includes(note));
});

test('historical references use the actual upstream run and port across two edges', () => {
  const run=makeRun();
  run.nodes[2].warnings=[note];
  const orig=globalThis.structuredClone(run);
  const snapshot=chainExportSnapshot({graph,head:311,run},en);
  for (const key of ['a','near','far']) {
    assert.equal(snapshot.warnings.get(key).length,1);
    assert.ok(snapshot.warnings.get(key)[0].includes(note));
  }
  assert.deepEqual(snapshot.warnings.get('other'),[]);
  assert.deepEqual(run,orig);
  delete run.nodes[2].warnings;
  assert.match(runHighlights(run,graph,en).receivers[0].warnings[0], /Recompute/);
  run.nodes[3].connections.waveform.port='missing';
  assert.deepEqual(runHighlights(run,graph,en).receivers[0].warnings,[]);
});

test('archive without qualifications remains distinguishable from a current declared scope', () => {
  const run=makeRun();
  run.nodes[2].outputs.power_waveform.port.scope_warnings=[];
  run.nodes[2].warnings=['Local diagnostic only'];
  const snapshot=chainExportSnapshot({graph,head:311,run},en);
  assert.deepEqual(snapshot.warnings.get('a'),['Local diagnostic only']);
  for (const row of snapshot.receivers) assert.deepEqual(row.warnings,[]);
  for (const changed of [{head:320},{dirty:true},{pending:true}]) {
    const hidden=chainExportSnapshot({graph,head:311,run,...changed},en);
    assert.deepEqual(hidden.receivers,[]);
    assert.equal(hidden.warnings.size,0);
  }
});

test('saved limitations in both standalone HTML reports stay visible as plain text', async () => {
  const original=Object.getOwnPropertyDescriptor(globalThis,'document');
  try {
    let blob;
    globalThis.document={createElement:() => ({click(){blob=resolveObjectURL(this.href);}})};
    for (const lang of ['zh','en']) {
      exportEngineeringReportHtml({title:'Run',lang,stageReceipts:[
        {label:'Limit',status:'Completed',warnings:['Trial < 55 & 70 > 3']},
        {label:'Stopped',status:'Failed',message:'No field <here>'},
        {label:'Unaffected',status:'Completed'},
      ]});
      const html=await blob.text();
      const blocks=html.split('<article class="stage-card">').slice(1);
      assert.equal(blocks.length,3);
      assert.match(blocks[0],/Trial &lt; 55 &amp; 70 &gt; 3/);
      assert.match(blocks[1],/No field &lt;here&gt;/);
      assert.doesNotMatch(blocks[2],/Trial|No field|⚠/);
    }
  } finally {
    if (original) Object.defineProperty(globalThis,'document',original);
    else delete globalThis.document;
  }
});

