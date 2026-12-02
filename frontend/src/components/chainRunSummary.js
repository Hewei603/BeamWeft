// Presentation summary of an archived system run. It only selects values that a
// solver already published; it never derives or extrapolates a quantity.

const ENERGY = 'optics.time-window-energy';
const AVERAGE = 'laser.time-averaged-output-power';
const PEAK = 'laser.peak-power';
const WIDTH = 'laser.pulse-duration';
const WAVELENGTH_KEYS = ['optics.vacuum-wavelength.nm', 'optics.vacuum-wavelength'];

function wavelengthOf(item) {
  const values = item?.port?.condition_values || {};
  for (const key of WAVELENGTH_KEYS) if (Number.isFinite(values[key])) return values[key];
  return null;
}

function scalar(item) {
  return item && typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : null;
}

// Receivers are stages that publish a time-window energy. Their average power,
// peak and width ports are reported alongside when present.
export function runHighlights(run, graph) {
  if (!run?.nodes?.length) return {receivers: [], issues: [], status: run?.status || null};
  const labels = new Map((graph?.nodes || []).map(node => [node.uid, node.label]));
  const inputs = new Map((graph?.nodes || []).map(node => [node.uid, node.inputs || {}]));
  const receivers = [];
  for (const node of run.nodes) {
    const outputs = Object.values(node.outputs || {});
    const energy = outputs.find(item => item?.port?.quantity === ENERGY && scalar(item) !== null);
    if (!energy) continue;
    const pick = quantity => outputs.find(item => item?.port?.quantity === quantity && scalar(item) !== null);
    const wavelength = wavelengthOf(energy) ?? (Number.isFinite(inputs.get(node.uid)?.wavelength_nm) ? inputs.get(node.uid).wavelength_nm : null);
    receivers.push({
      key: node.uid,
      nodeUid: node.uid,
      label: labels.get(node.uid) || node.uid,
      channel: inputs.get(node.uid)?.channel_uid || null,
      wavelengthNm: wavelength,
      energyJ: scalar(energy),
      averagePowerW: scalar(pick(AVERAGE)),
      peakPowerW: scalar(pick(PEAK)),
      pulseWidthS: scalar(pick(WIDTH)),
      studyRunId: node.study_run_id || null,
      status: node.status,
    });
  }
  receivers.sort((a, b) => (b.wavelengthNm ?? 0) - (a.wavelengthNm ?? 0));
  const issues = run.nodes.filter(node => ['partial', 'failed', 'blocked', 'needs_input'].includes(node.status))
    .map(node => ({key: node.uid, nodeUid: node.uid, label: labels.get(node.uid) || node.uid, status: node.status,
      studyRunId: node.study_run_id || null}));
  return {receivers, issues, status: run.status};
}

// Scalar ports become a compact reading table; structured ports stay in the raw list.
export function scalarPorts(ports) {
  return Object.entries(ports || {}).filter(([, item]) => scalar(item) !== null)
    .map(([key, item]) => ({key, label: item.location || item.port?.label || key, quantityLabel: item.port?.label || '',
      unit: item.port?.unit || '', value: item.value, wavelengthNm: wavelengthOf(item)}));
}
