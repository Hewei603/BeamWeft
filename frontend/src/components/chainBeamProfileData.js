import {differentAtSameZ, fitInterval, profileInView, transverseExtent} from './plotViewport.js';

const finite = Number.isFinite;
const axes = new Set(['tangential', 'sagittal']);
const isCavity = trace=>trace.field_basis==='cavity-mode';

// Different reference frames may use the same numerical z. Keep those frames separate
// so a gap or an unknown displacement cannot look like continuous propagation.
export function beamProfileFrames(scene) {
  const frames = new Map();
  for (const section of scene?.sections || []) {
    const local = section.placement_valid === false;
    const uid = scene.focusUid ? 'focus:' + section.uid : local ? 'section:' + section.uid : section.component || section.uid;
    const offset = local ? section.offset_mm : 0;
    let frame = frames.get(uid);
    if (!frame) {
      frame = {uid, label:section.label, traces:[], offsets:new Map(), start:Infinity, end:-Infinity, registered:false};
      frames.set(uid, frame);
    }
    frame.offsets.set(section.uid,offset);
    frame.registered ||= !local && section.registered === true;
    const include = z => {
      if (finite(z)) {
        frame.start = Math.min(frame.start, z);
        frame.end = Math.max(frame.end, z);
      }
    };
    include(section.x0_mm-offset);
    include(section.x1_mm-offset);
    for (const [index, trace] of (section.traces || []).entries()) {
      if (!axes.has(trace.axis) || trace.field_basis === 'conditional-input') continue;
      const segments = [];
      for (const segment of trace.segments || []) {
        let part;
        for (const [z, radius] of segment) {
          if (!finite(z) || !finite(radius) || radius < 0) {
            part = null;
            continue;
          }
          const position = z-offset;
          const previous = part?.at(-1);
          if (!previous || position < previous[0] || differentAtSameZ(position,radius,...previous)) {
            part = [];
            segments.push(part);
          }
          part.push([position,radius]);
          include(position);
        }
      }
      if (!segments.length) continue;
      const wavelength = finite(trace.wavelength_nm) && trace.wavelength_nm > 0
        ? Number(trace.wavelength_nm.toPrecision(9)) : null;
      frame.traces.push({...trace, sectionUid:section.uid, sectionLabel:section.label, key:section.uid+'/'+index,
        wavelength, wavelengthKey:wavelength === null ? 'unknown' : String(wavelength), segments});
    }
  }
  return [...frames.values()].filter(frame=>finite(frame.start) && finite(frame.end)).sort((a,b)=>
    Number(b.registered)-Number(a.registered) || Number(b.traces.length>0)-Number(a.traces.length>0));
}

export function beamProfileWindow(frame, requested) {
  const bounds = frame.start === frame.end
    ? {start:frame.start-.5, end:frame.end+.5}
    : {start:frame.start, end:frame.end};
  if (!requested || requested.uid !== frame.uid) return {bounds, view:bounds};
  return {bounds, view:fitInterval(requested.start, requested.end-requested.start, bounds)};
}

export function visibleBeamProfiles(traces, view) {
  return traces.map(trace=>({...trace, segments:trace.segments.flatMap(segment=>profileInView(segment,[],view))}));
}

export function beamProfileRadiusLimit(traces) {
  const peak = traces.reduce((max,trace)=>Math.max(max,transverseExtent(trace.segments)),0);
  // Give the largest visible reading headroom without reintroducing offscreen samples.
  return peak ? peak*1.12 : null;
}

export function beamProfileWavelengthGroups(traces) {
  const groups = new Map();
  for (const trace of traces) {
    const cavity = isCavity(trace);
    const key = trace.wavelengthKey+'/'+(cavity?'cavity':'propagation');
    const group = groups.get(key) || {key,cavity,wavelength:trace.wavelength,wavelengthKey:trace.wavelengthKey,segment:null};
    for (const part of trace.segments || []) {
      if (!part.length) continue;
      const length = part.at(-1)[0]-part[0][0];
      const current = group.segment;
      if (!current || length > current.at(-1)[0]-current[0][0]) group.segment=part;
    }
    groups.set(key,group);
  }
  return [...groups.values()].sort((a,b)=>(a.wavelength??Infinity)-(b.wavelength??Infinity) || Number(a.cavity)-Number(b.cavity));
}

export function beamRadiusReadings(traces, position) {
  const readings = new Map();
  for (const trace of traces) {
    for (const segment of trace.segments) {
      if (position < segment[0][0] || position > segment.at(-1)[0]) continue;
      const exact = segment.findIndex(([z])=>z >= position);
      if (exact < 0) continue;
      const [z,radius] = segment[exact];
      const interpolated = z !== position && exact > 0;
      const previous = segment[exact-1];
      const value = interpolated ? previous[1] + (radius-previous[1])*(position-previous[0])/(z-previous[0]) : radius;
      const key = trace.wavelengthKey+'/'+trace.axis+'/'+(trace.field_basis||'')+'/'+(trace.solution_basis||'');
      const reading = readings.get(key) || {key,wavelength:trace.wavelength,wavelengthKey:trace.wavelengthKey,
        axis:trace.axis,field_basis:trace.field_basis,solution_basis:trace.solution_basis,values:[]};
      if (!reading.values.some(sample=>Math.abs(sample.value-value) <= Math.max(sample.value,value)*1e-8)) {
        reading.values.push({value, interpolated});
        readings.set(key,reading);
      }
    }
  }
  return [...readings.values()];
}
