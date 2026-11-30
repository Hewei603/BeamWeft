const positive = value => Number.isFinite(value) && value > 0;
const published = status => status === 'completed' || status === 'partial';
const elementLengthPort = /^v1\/([^/]+)\/element\/([^/]+)\/length$/u;
const findPath = (project, uid) => uid === 'primary' ? project?.system : project?.incident_paths?.find(path => path.uid === uid);

// Channel UIDs carry polarization/identity. Equal wavelength alone does not establish a connection.
function channels(waveform) {
  const known = new Map();
  const seen = new Set();
  const ambiguous = new Set();
  for (const entry of waveform?.channels || []) {
    if (typeof entry.uid !== 'string' || !entry.uid || !positive(entry.wavelength_nm)) continue;
    if (seen.has(entry.uid)) ambiguous.add(entry.uid);
    seen.add(entry.uid);
    if (Array.isArray(entry.power_w) && entry.power_w.some(positive)) known.set(entry.uid, entry.wavelength_nm);
  }
  for (const uid of ambiguous) known.delete(uid);
  return known;
}

function crystalData(record) {
  const output = record.output;
  if (output.converged !== true || output.stages?.length !== 1) return null;
  const ports = output.stages[0].ports;
  if (!Array.isArray(ports) || ports.length < 2) return null;
  return {ports, inputs:channels(record.inputs?.waveform), outputs:channels(output.waveform)};
}

export function chainWavelengthRecordIds(graph, run) {
  const requiredNodes = new Set((graph?.nodes || []).filter(node => node.kind === 'study' &&
    (node.method === 'resolved_crystal_pulse' || node.method === 'waveform_receiver_readout')).map(node => node.uid));
  for (const edge of graph?.edges || []) {
    if (edge.to_input === 'resolved_model') {
      requiredNodes.add(edge.to_node);
      requiredNodes.add(edge.from_node);
    }
  }
  return [...new Set((run?.nodes || []).filter(node => requiredNodes.has(node.uid) &&
    published(node.status) && positive(node.study_run_id)).map(node => node.study_run_id))];
}

/**
 * Markers and guides describe archived wavelength channels at bound components and planes.
 * They do not represent geometric rays, waist positions, beam radii, or a registration inference.
 * Supply the graph for this run and the scientific records named by its study_run_id values.
 */
export function chainOpticalWavelengths(graph, run, studies) {
  const nodes = new Map((graph?.nodes || []).map(node => [node.uid, node]));
  const executions = new Map((run?.nodes || []).filter(node => published(node.status)).map(node => [node.uid, node]));
  const records = new Map((studies || []).filter(record => published(record.output?.status)).map(record => [record.id, record]));
  const studiesByNode = new Map([...executions].flatMap(([uid, execution])=>{
    const node = nodes.get(uid);
    const record = records.get(execution.study_run_id);
    return node?.kind === 'study' && record?.definition?.name === node.method ? [[uid, {node, record}]] : [];
  }));
  const inputEdges = new Map();
  for (const edge of graph?.edges || []) {
    const edges = inputEdges.get(edge.to_node) || new Map();
    edges.set(edge.to_input, edges.has(edge.to_input) ? null : edge);
    inputEdges.set(edge.to_node, edges);
  }

  function linkedInput({node, record}, input, kind) {
    const edge = inputEdges.get(node.uid)?.get(input);
    const source = nodes.get(edge?.from_node);
    const ref = record.connections?.[input];
    if (source?.kind !== kind || !ref || ref.port !== edge.from_port) return null;
    const execution = executions.get(source.uid);
    const accepted = kind === 'study' ? ref.run_id === execution?.study_run_id && records.has(ref.run_id)
      : ref.revision_id === execution?.revision_id && Boolean(ref.revision_id);
    return accepted ? {source, edge} : null;
  }

  const crystalBindings = new Map();
  const markers = [];
  const guides = [];
  const mark = (record, channelUid, wavelengthNm, role, at) => {
    markers.push({key:JSON.stringify([record.id, role, channelUid]), channelUid, wavelengthNm, role, at, studyRunId:record.id});
  };

  for (const [uid, info] of studiesByNode) {
    const wave = crystalData(info.record);
    if (!wave) continue;
    const model = linkedInput(info, 'resolved_model', 'study');
    const material = studiesByNode.get(model?.source.uid);
    const binding = material && linkedInput(material, 'length_mm', 'layout');
    const port = binding && elementLengthPort.exec(binding.edge.from_port);
    if (!port) continue;
    const [, pathUid, elementUid] = port;
    const path = findPath(binding.source.project, pathUid);
    const elementIndex = path?.elements?.findIndex(element => element.uid === elementUid);
    if (elementIndex == null || elementIndex < 0) continue;
    const at = {nodeUid:binding.source.uid, pathUid, elementUid};
    crystalBindings.set(uid, {...wave, at, elementIndex});
    const targetUid = wave.ports.at(-1);
    for (const channelUid of new Set(wave.ports)) {
      if (wave.inputs.has(channelUid)) mark(info.record, channelUid, wave.inputs.get(channelUid), 'input', {...at, face:'entrance'});
    }
    if (wave.outputs.has(targetUid)) mark(info.record, targetUid, wave.outputs.get(targetUid), 'output', {...at, face:'exit'});
  }

  for (const [uid, target] of crystalBindings) {
    const info = studiesByNode.get(uid);
    const upstream = linkedInput(info, 'waveform', 'study');
    const source = crystalBindings.get(upstream?.source.uid);
    // A calculated waveform transfer across different local paths has no in-layout segment to draw.
    if (!source || upstream.edge.from_port !== 'waveform' || source.at.nodeUid !== target.at.nodeUid ||
        source.at.pathUid !== target.at.pathUid || source.elementIndex >= target.elementIndex) continue;
    const sourceStudyRunId = studiesByNode.get(upstream.source.uid).record.id;
    const targetStudyRunId = info.record.id;
    for (const channelUid of new Set(target.ports)) {
      const wavelengthNm = source.outputs.get(channelUid);
      if (!positive(wavelengthNm) || target.inputs.get(channelUid) !== wavelengthNm) continue;
      guides.push({key:JSON.stringify([sourceStudyRunId, targetStudyRunId, channelUid]), channelUid, wavelengthNm,
        from:{...source.at, face:'exit'}, to:{...target.at, face:'entrance'}, sourceStudyRunId, targetStudyRunId,
        evidence:'archived-waveform'});
    }
  }

  for (const info of studiesByNode.values()) {
    const {record} = info;
    const {location, channel_uid:channelUid, wavelength_nm:wavelengthNm, energy_j:energy} = record.output;
    const binding = linkedInput(info, 'layout', 'layout');
    const path = findPath(binding?.source.project, location?.path_uid);
    if (!positive(wavelengthNm) || !positive(energy) || path?.wavelength_nm !== wavelengthNm ||
        channels(record.inputs?.waveform).get(channelUid) !== wavelengthNm ||
        location?.wavelength_nm !== wavelengthNm ||
        !binding?.source.project.observation_planes?.some(plane => plane.uid === location.plane_uid)) continue;
    mark(record, channelUid, wavelengthNm, 'receiver',
      {nodeUid:binding.source.uid, pathUid:location.path_uid, planeUid:location.plane_uid});
  }

  return {markers, guides};
}
