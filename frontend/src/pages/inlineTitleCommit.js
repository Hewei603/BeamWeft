export function createInlineTitleGuard() {
  let locked = false;
  return {
    beginEdit() {
      locked = false;
    },
    cancelEdit() {
      locked = true;
    },
    tryBeginCommit() {
      if (locked) return false;
      locked = true;
      return true;
    },
    get isLocked() {
      return locked;
    },
  };
}

export async function commitCaseTitleRename({
  guard,
  draft,
  currentTitle,
  caseId,
  updateDetails,
  onCloseEdit,
  onOptimistic,
  onRefresh,
  onRevert,
  onError,
}) {
  if (!guard.tryBeginCommit()) return { status: 'skipped_duplicate' };
  onCloseEdit?.();
  const trimmed = String(draft ?? '').trim();
  if (!trimmed || currentTitle == null || trimmed === currentTitle) {
    return { status: 'unchanged' };
  }
  onOptimistic?.(trimmed);
  try {
    const updated = await updateDetails(caseId, {
      changes: { title: trimmed },
      expected: { title: currentTitle },
    });
    if (updated?.title && updated.title !== trimmed) {
      onOptimistic?.(updated.title);
    }
    onRefresh?.();
    return { status: 'updated', title: updated?.title || trimmed };
  } catch (err) {
    onRevert?.();
    onError?.(err);
    return { status: 'failed', error: err };
  }
}
