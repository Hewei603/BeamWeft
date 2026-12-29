export const canArchive = file => file.status === 'new' || file.status === 'changed';
export const archivedId = file =>
  file.status === 'synced' && Number.isSafeInteger(file.attachment_id) ? file.attachment_id : null;

export function workspaceFiles(files, category, query) {
  const words = query.trim().toLowerCase().replaceAll('\\', '/').split(/\s+/).filter(Boolean);
  return files.filter(file => {
    if (category === 'pending' && !canArchive(file)) return false;
    if (category === 'reports' && !file.path.startsWith('结果/')) return false;
    if (category === 'inventory' && !file.path.startsWith('元件库/')) return false;
    const path = file.path.toLowerCase();
    return words.every(word => path.includes(word));
  });
}

// A changed file may still point to the previous archived bytes. Only offer
// the draft an exact receipt. The workspace path itself is mutable.
export function workspaceReferences(files) {
  return [...new Set(files.map(archivedId).filter(id => id !== null))];
}
