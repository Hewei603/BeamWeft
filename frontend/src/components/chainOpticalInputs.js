const primaryPath = 'primary';
const layoutPort = 'v1/layout';
const elementLengthPort = /^v1\/([^/]+)\/element\/[^/]+\/length$/u;
const conversionMethods = new Set(['resolved_crystal_pulse', 'nonlinear_waveform_cascade']);

function pathExists(layout, uid) {
  return uid === primaryPath ? Boolean(layout?.project?.system) :
    Boolean(layout?.project?.incident_paths?.some(path => path.uid === uid));
}

/**
 * These roles describe where a section solve starts from its own declared
 * optical input. Geometry and waveform links do not transfer a transverse
 * field. The roles depend on the requested graph, including unsuccessful
 * calculations, so missing results cannot turn a downstream path into a source.
 */
export function chainOpticalInputRoles(graph) {
  const nodes = graph?.nodes || [];
  const links = graph?.physical_links || [];
  const layouts = new Map(nodes.filter(node => node.kind === 'layout').map(node => [node.uid, node]));
  const studies = new Map(nodes.filter(node => node.kind === 'study').map(node => [node.uid, node]));
  const inputs = new Map();
  const roles = new Map();

  for (const edge of graph?.edges || []) {
    const target = inputs.get(edge.to_node) || new Map();
    target.set(edge.to_input, target.has(edge.to_input) ? null : edge);
    inputs.set(edge.to_node, target);
  }
  const edgeTo = (nodeUid, input) => inputs.get(nodeUid)?.get(input);

  function mark(nodeUid, pathUid, role) {
    if (!pathExists(layouts.get(nodeUid), pathUid)) return;
    const byPath = roles.get(nodeUid) || new Map();
    const pathRoles = byPath.get(pathUid) || new Set();
    pathRoles.add(role);
    byPath.set(pathUid, pathRoles);
    roles.set(nodeUid, byPath);
  }

  for (const {to} of links) {
    if (to) mark(to.node, to.path_uid || primaryPath, 'geometry-handoff');
  }

  function conversionLayout(producer) {
    if (!conversionMethods.has(producer?.method)) return null;
    const boundLayout = producer.field_binding?.layout_uid;
    if (layouts.has(boundLayout)) return {node:boundLayout, path:primaryPath};
    const model = edgeTo(producer.uid, 'resolved_model');
    const length = model && edgeTo(model.from_node, 'length_mm');
    const path = length && elementLengthPort.exec(length.from_port)?.[1];
    return path && layouts.has(length.from_node) ? {node:length.from_node, path} :
      layouts.has(producer.section) ? {node:producer.section} : null;
  }

  function markWaveformReference(source, target, targetPath) {
    if (!source) return;
    const paths = new Set(links.filter(({from, to}) => from?.node === source.node && to?.node === target &&
      (!targetPath || (to.path_uid || primaryPath) === targetPath))
      .map(({from}) => from.path_uid || primaryPath));
    const [path] = paths;
    // Never identify a local seed by wavelength, label or among multiple
    // geometrically registered candidates.
    if (paths.size === 1 && path !== primaryPath) mark(source.node, path, 'waveform-reference');
  }

  for (const receiver of studies.values()) {
    const waveform = edgeTo(receiver.uid, 'waveform');
    const source = conversionLayout(studies.get(waveform?.from_node));
    if (receiver.method !== 'waveform_receiver_readout') {
      const target = conversionLayout(receiver);
      if (target) markWaveformReference(source, target.node, target.path);
      continue;
    }
    const layout = edgeTo(receiver.uid, 'layout');
    const archivedWaveform = receiver.connections?.waveform?.run_id;
    if (layout?.from_port !== layoutPort ||
        (!waveform && !(Number.isSafeInteger(archivedWaveform) && archivedWaveform > 0))) continue;

    const pathUid = receiver.inputs?.path_uid || primaryPath;
    mark(layout.from_node, pathUid, 'waveform-receiver');
    markWaveformReference(source, layout.from_node, pathUid);
  }
  return roles;
}
