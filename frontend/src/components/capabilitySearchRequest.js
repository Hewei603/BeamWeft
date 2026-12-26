export function buildCapabilitySearchRequest({
  query = '',
  limit = 200,
  onSelect = false,
  originals = false,
  wholeFileOnly = false,
  attachmentId = null,
  source = null,
} = {}) {
  const hasAttachment = Number.isInteger(attachmentId) && attachmentId > 0;
  return {
    query,
    limit,
    ...(onSelect ? { kind: 'study' } : {}),
    original_files: hasAttachment ? Boolean(wholeFileOnly) : Boolean(originals),
    ...(hasAttachment ? { attachment_id: attachmentId } : {}),
    ...(source ? { source } : {}),
  };
}
