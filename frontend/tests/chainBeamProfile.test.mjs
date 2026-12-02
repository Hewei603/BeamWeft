import assert from 'node:assert/strict';
import test from 'node:test';
import {beamProfileFrames,beamProfileRadiusLimit,beamProfileWavelengthGroups,beamProfileWindow,beamRadiusReadings,visibleBeamProfiles} from '../src/components/chainBeamProfileData.js';

const curve=(wavelength_nm,segments,field_basis='solved-field')=>({axis:'tangential',wavelength_nm,segments,field_basis});
const section=(uid,component,x0_mm,x1_mm,traces,extra={})=>({uid,label:uid,component,x0_mm,x1_mm,traces,...extra});

test('the registered frame includes pump-to-receiver geometry and skips uncomputed launch fields',()=>{
  const frames=beamProfileFrames({sections:[
    section('unregistered','other',0,15,[curve(1064,[[[0,1],[15,2]]])]),
    section('pump','registered',-100,0,[curve(808,[[[-100,3],[0,.5]]])],{registered:true}),
    section('convert','registered',0,100,[curve(532,[[[25,.4],[90,.5]]]),curve(355,[[[90,4],[100,5]]],'conditional-input')],{registered:true}),
    section('receiver','registered',100,130,[],{registered:true}),
  ]});
  assert.deepEqual(frames.map(frame=>[frame.uid,frame.start,frame.end]),[['registered',-100,130],['other',0,15]]);
  assert.deepEqual(frames[0].traces.map(trace=>trace.wavelength),[808,532]);
  assert.equal(beamProfileWindow(frames[0],null).view.end,130);
  assert.deepEqual(beamProfileWindow(frames[0],{uid:'registered',start:120,end:170}).view,{start:80,end:130});
});

test('the local vertical scale includes clipped endpoints and never reads across missing propagation',()=>{
  const [frame]=beamProfileFrames({sections:[
    section('pump','chain',0,400,[curve(808,[[[0,3],[100,1]]]),curve(355,[[[300,.15],[400,.25]]])]),
  ]});
  const uv=visibleBeamProfiles(frame.traces,{start:320,end:340});
  assert.equal(uv[0].segments.length,0);
  assert.deepEqual(uv[1].segments[0].map(([z])=>z),[320,340]);
  assert.ok(Math.abs(uv[1].segments[0][0][1]-.17)<1e-15);
  assert.ok(Math.abs(uv[1].segments[0][1][1]-.19)<1e-15);
  assert.ok(Math.abs(beamProfileRadiusLimit(uv)-.19*1.12)<1e-15);
  assert.equal(beamProfileRadiusLimit(visibleBeamProfiles(frame.traces,{start:110,end:290})),null);
});

test('conflicting registrations remain local and radius jumps retain both values at the same plane',()=>{
  const frames=beamProfileFrames({sections:[
    section('first','broken',10,25,[curve(532,[[[10,.2],[15,.5],[15,.8],[25,.9]]])],{placement_valid:false,offset_mm:10}),
    section('second','broken',10,20,[curve(532,[[[10,.1],[20,.2]]])],{placement_valid:false,offset_mm:10}),
  ]});
  assert.deepEqual(frames.map(frame=>[frame.start,frame.end]),[[0,15],[0,10]]);
  assert.deepEqual(frames[0].traces[0].segments,[[[0,.2],[5,.5]],[[5,.8],[15,.9]]]);
  assert.deepEqual(beamRadiusReadings(frames[0].traces,5)[0].values,[{value:.5,interpolated:false},{value:.8,interpolated:false}]);
  assert.equal(beamRadiusReadings(frames[0].traces,2)[0].values[0].interpolated,true);
});

test('wavelength labels and cursor readings keep cavity previews separate from current beams',()=>{
  const [frame]=beamProfileFrames({sections:[section('oscillator','chain',0,60,[
    curve(808,[[[0,1],[60,.5]]],'specified-source'),
    curve(1064,[[[0,.15],[10,.14]]],'solved-field'),
    {...curve(1064,[[[0,.15],[40,.15]]],'solved-field'),solution_basis:'hot-cavity-mode'},
    curve(1064,[[[0,.15],[40,.16]]],'cavity-mode'),
  ])]});
  const groups=beamProfileWavelengthGroups(frame.traces);
  assert.deepEqual(groups.map(group=>[group.wavelength,group.cavity]),[[808,false],[1064,false],[1064,true]]);
  assert.equal(groups[1].segment.at(-1)[0],40);
  assert.deepEqual(beamRadiusReadings(frame.traces,0).filter(reading=>reading.wavelength===1064)
    .map(reading=>[reading.field_basis,reading.solution_basis,reading.values[0].value]),[
    ['solved-field',undefined,.15],['solved-field','hot-cavity-mode',.15],['cavity-mode',undefined,.15],
  ]);
});
