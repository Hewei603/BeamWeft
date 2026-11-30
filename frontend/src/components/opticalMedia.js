export function inMountedCrystal(context, ...uids) {
  if (!context || uids.some(uid=>!uid)) return false;
  const contains = members=>members && uids.every(uid=>members.includes(uid));
  return Boolean(contains(context.crystal_element_uids) ||
    context.crystal_groups?.some(group=>contains(group.element_uids)));
}

// The model defaults omitted indices to air. An explicit null, a declared
// medium, or an identified mounted crystal must keep its material identity.
export function materialSpace(element, part, context) {
  if (element?.kind !== 'space') return false;
  if (element.medium_role || part?.role === 'medium' || part?.role === 'crystal') return true;
  if (inMountedCrystal(context,element.uid)) return true;
  if (element.index_reference?.model === 'air') return element.n != null && element.n !== 1;
  return Boolean(element.index_reference) || (element.n !== undefined && element.n !== 1);
}

const roleRegions = new Map([['gain','active'],['undoped','cap'],['saturable_absorber','absorber']]);
// Imported assemblies can carry the material identity in the mounted snapshot
// even when an older solver element only records an index and a length.
export function opticalMedia(elements = [], context, parts = []) {
  const bindings = new Map((parts || []).map(part => [part.element_index, part]));
  const crystalRoles = new Map();
  const groups = [...(context?.crystal_groups || []),
    {element_uids:context?.crystal_element_uids, spec:context?.crystal_spec}];
  for (const {element_uids:ids = [], spec} of groups) {
    (ids || []).forEach((uid, i) => {
      if (!uid) return;
      const role = spec?.segments?.length === ids.length ? spec.segments[i]?.role : null;
      crystalRoles.set(uid, role || crystalRoles.get(uid));
    });
  }
  return elements.map((element, index) => {
    const part = bindings.get(index);
    const role = crystalRoles.get(element.uid) || element.medium_role;
    const crystal = crystalRoles.has(element.uid) || part?.role === 'crystal' || role === 'crystal';
    const material = crystal || role || materialSpace(element, part) || ['thick_lens','grin'].includes(element.kind);
    if (!material || !(element.length_mm > 0)) return {region:'air', crystal:false};
    const region = roleRegions.get(role) || 'medium';
    return {region, crystal};
  });
}
