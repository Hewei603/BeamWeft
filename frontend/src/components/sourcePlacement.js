import { emptyProject, freeSpace, newIncidentPath } from './benchGeometry.js';
import { setMainSource } from './mainBeamSource.js';

const airAssumption = '自定义光源的初始空气段按无损传播计算。';

// The solver needs a propagation interval, not a lens, gain medium or cavity.
// Only this new air gap gets an assumed transmission. Future optics need their own data.
function sourcePower(wavelength_nm, power, gap, scope) {
  if (power == null) return null;
  return {
    wavelength_nm,
    input_w: {low: power},
    stages: gap ? [{scope, element_uid: gap.uid, law: {mode:'net',
      retained: {low:1, basis:'assumed', source:airAssumption}}}] : [],
  };
}

export function placeSource(project, {wavelength_nm, power_w, source, length_mm, target_uid, main}) {
  const empty = !project.system.elements.length;
  const gap = empty || !main ? freeSpace('自由传播', length_mm) : null;
  if (empty || main) {
    if (!empty && (project.system.mode !== 'single_pass' || project.single_pass_power)) return null;
    const system = setMainSource({...project.system, mode:'single_pass', wavelength_nm,
      elements:empty ? [gap] : project.system.elements}, source);
    return {project: {...project, system, single_pass_power: sourcePower(wavelength_nm, power_w, gap, 'host')}};
  }
  const path = newIncidentPath(project, target_uid);
  if (!path) return null;
  const arm = {...path, ...source, wavelength_nm, elements:[gap],
    power_budget: sourcePower(wavelength_nm, power_w, gap, 'arm')};
  return {project:{...project, incident_paths:[...(project.incident_paths || []), arm]}, pathUid:path.uid};
}

export function changeMainBeam(project, system) {
  return {...project, system, ...(project.single_pass_power && {single_pass_power:
    tuneSourcePower(project.single_pass_power,project.system.wavelength_nm,system.wavelength_nm,system.elements)})};
}

// On an injected CW stage the waveform study owns the single editable power.
// Copying it into a second optical budget would leave the waveform stale after edits.
export function injectedSourceSpec(settings, label) {
  const {project} = placeSource(emptyProject(), settings);
  return {operation:'injected', mode:'single_pass', label, wavelength_nm:settings.wavelength_nm,
    project:{...project,title:label,single_pass_power:null}, inputs:{power_w:settings.power_w}};
}

export function injectedSourceStudy(graph, layout) {
  if (layout?.project?.system?.mode !== 'single_pass' || !layout.stage_output?.node) return null;
  const wave = graph.nodes.find(node=>node.uid===layout.stage_output.node && node.section===layout.uid &&
    node.method==='continuous_power_waveform');
  if (!wave || wave.connections?.power_w || graph.edges.some(edge=>edge.to_node===wave.uid && edge.to_input==='power_w')) return null;
  return graph.edges.some(edge=>edge.to_node===wave.uid && edge.to_input==='wavelength_nm' &&
    edge.from_node===layout.uid && edge.from_port==='v1/primary/wavelength') ? wave : null;
}

// Never re-label measured or wavelength-specific loss data when the source is tuned.
export function tuneSourcePower(budget, oldWave, newWave, elements) {
  if (!budget || oldWave === newWave || budget.wavelength_nm !== oldWave ||
      budget.input_w?.high != null || (budget.input_w?.basis && budget.input_w.basis !== 'assumed') ||
      budget.input_w?.source || !Array.isArray(budget.stages)) return budget;
  // A main source placed after its optics starts with no loss entries. There
  // is no wavelength-specific element data to invalidate in that case.
  const generated = budget.stages.every(({element_uid, law}) => {
    const air = elements.find(el => el.uid === element_uid);
    return air?.index_reference?.model === 'air' && air.kind === 'space' && law?.mode === 'net' &&
      law.retained?.source === airAssumption && law.retained.basis === 'assumed' &&
      law.retained.low === 1 && law.retained.high == null;
  });
  return generated ? {...budget, wavelength_nm:newWave} : budget;
}
