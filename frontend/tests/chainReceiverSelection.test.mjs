import assert from 'node:assert/strict';
import test from 'node:test';
import {receiverSelection} from '../src/components/chainReceiverSelection.js';

function snapshot(z=20) {
  const receivers=[['ir',1064,'A'],['green',532,'A'],['aux',532,'B']].map(([uid,wavelength_nm,node_uid])=>({
    uid,node_uid,wavelength_nm,field:{plane:{layout_uid:node_uid,plane_uid:'out',z_mm:z}},
  }));
  const receiver_intensities=Object.fromEntries(receivers.map(row=>[row.uid,{
    wavelength_nm:row.wavelength_nm,plane:{...row.field.plane},
    intensity:{edges_mm:[0,1],density_w_per_mm2:[[1]]},
  }]));
  return {preview:true,status:'completed',spatial:{status:'completed',receivers},receiver_intensities};
}

test('preview retains the detector channel while replacing the grid and follows a newly selected plane',()=>{
  const selection={kind:'plane',node:'A',uid:'out'},choice={uid:'green',selection};
  const next=snapshot(30);
  const result=receiverSelection(next,{...selection},choice);
  assert.equal(result.selected.uid,'green');
  assert.equal(result.measurement,next.receiver_intensities.green);
  assert.equal(receiverSelection(next,{...selection,node:'B'},choice).measurement,next.receiver_intensities.aux);
  assert.equal(receiverSelection(next,{kind:'element'},choice).selected.uid,'green');
});

test('pending and failed previews cannot reuse a previous grid or its radius',()=>{
  const run=snapshot();
  for(const patch of [{pending:true},{error:'offline'},{status:'blocked'},
    {spatial:{...run.spatial,status:'failed'}},{spatial:{...run.spatial,grid_convergence:{passed:false}}}]){
    const result=receiverSelection({...run,...patch});
    assert.equal(result.measurement,null);
    assert.equal(result.selected,undefined);
  }
});

test('a changed wavelength, plane, coordinate or missing raster cannot silently borrow a grid',()=>{
  const run=snapshot(),grids=run.receiver_intensities;
  for(const mismatch of [grids.green,grids.aux,snapshot(30).receiver_intensities.ir,undefined]){
    const result=receiverSelection({...run,receiver_intensities:{ir:mismatch}});
    assert.equal(result.selected.uid,'ir');
    assert.equal(result.measurement,null);
  }
});

test('archived receivers still load their grid separately from preview data',()=>{
  const run=snapshot();
  const result=receiverSelection({...run,preview:false,id:12,chain_id:3});
  assert.equal(result.preview,false);
  assert.equal(result.selected.uid,'ir');
  assert.equal(result.measurement,null);
});
