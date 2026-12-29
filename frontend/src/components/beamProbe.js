import {radiusAtZ} from './benchCursorSamples.js';
import {opticalMedia} from './opticalMedia.js';

const finite=Number.isFinite;

// The field solver may use unit-power sources to calculate a relative spot.
// Older snapshots with no power-basis metadata are also treated as relative.
export function absolutePowerAvailable(spatial) {
  return spatial?.grid_convergence?.passed===true&&Array.isArray(spatial.unit_power_sources)&&
    spatial.unit_power_sources.length===0;
}

// A lower-wavelength branch alone is insufficient evidence of pumping. Look
// for a pump absorption budget in the gain material, or an explicit role.
export function pumpInput(project,path) {
  if(!path)return false;
  if(path.role==='pump')return true;
  const stages=path.power_budget?.stages;
  if(!stages?.length)return false;
  const elements=project.system.elements;
  const media=opticalMedia(elements,project.component_context,project.parts);
  return stages.some(stage=>stage.scope==='host'&&stage.law?.mode==='bulk'&&
    media[elements.findIndex(el=>el.uid===stage.element_uid)]?.region==='active');
}

export function probeDistance(channel,z) {
  return Math.min(channel.end,Math.max(channel.start,finite(z)?z:(channel.start+channel.end)/2));
}

// Sample original solver data, never an enlarged guide or simplified mesh.
// Only unambiguous grid samples carry absolute density. In particular, do
// not apply a Gaussian peak formula to D4σ widths or interpolate through a lens.
export function readProbe(channel,z,stale=false) {
  if(!channel||stale||!finite(z)||z<channel.start||z>channel.end)return null;
  const local=z-(channel.offset||0);
  const {tangential:t,sagittal:s}=channel.axes||{};
  const near=sample=>Math.abs(sample.z_mm-local)<=1e-10+Number.EPSILON*Math.abs(local)*8;
  const measurements=t?.measurements?.filter(near)||[];
  const exact=measurements.length===1?measurements[0]:null;
  const coordinate=exact?.z_mm??local;
  const atStart=Math.abs(z-channel.start)<=1e-10;
  function read(axis,launch) {
    const value=radiusAtZ(axis,coordinate);
    if(value.kind==='missing'&&atStart&&finite(launch?.radius_mm))return {kind:'source',value:launch.radius_mm};
    return value;
  }
  const a=read(t,channel.launch?.tangential),b=read(s,channel.launch?.sagittal||channel.launch?.tangential);
  return {t:a,s:b,basis:t?.width_basis,otherBasis:s?.width_basis,
    interpolated:[a,b].some(value=>value.kind==='interpolated'),
    power:t?.relativePower?undefined:exact?.power_w,peak:t?.relativePower?undefined:exact?.grid_peak_w_per_mm2,
    relativePower:t?.relativePower,time:t?.time_ns};
}

// Resolve the closest visible segment in *screen* coordinates. A jump to an
// independent branch lane is deliberately not bridged by an imaginary segment.
export function nearestProbeZ(segments,x,y,previous) {
  let best=Infinity,z=previous;
  for(const [a,b] of segments){
    const dx=b.x-a.x,dy=b.y-a.y,n=dx*dx+dy*dy;
    if(n<1)continue;
    const t=Math.min(1,Math.max(0,((x-a.x)*dx+(y-a.y)*dy)/n));
    const candidate=a.z+t*(b.z-a.z);
    const distance=Math.hypot(a.x+t*dx-x,a.y+t*dy-y);
    if(distance<best-.01||Math.abs(distance-best)<.01&&Math.abs(candidate-previous)<Math.abs(z-previous)){
      best=distance;
      z=candidate;
    }
  }
  return z;
}

export function peakGridDensity(measurement){
  if(finite(measurement?.grid_peak_w_per_mm2))return {value:measurement.grid_peak_w_per_mm2,original:true};
  const raster=measurement?.intensity?.density_w_per_mm2;
  if(!raster?.length)return null;
  let peak=-Infinity;
  for(const row of raster)for(const value of row) {
    if(!finite(value)||value<0)return null;
    peak=Math.max(peak,value);
  }
  return finite(peak)?{value:peak,original:false}:null;
}
