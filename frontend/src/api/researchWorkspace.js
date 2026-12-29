import apiClient from './client';

const endpoint = caseId => `/api/cases/${caseId}/workspace`;
const post = async (caseId, operation, body = {}) =>
  (await apiClient.post(`${endpoint(caseId)}/${operation}`, body)).data;

export const WORKSPACE_BATCH = 256;

export const researchWorkspaceApi = {
  list: async caseId => (await apiClient.get(endpoint(caseId))).data,
  open: caseId => post(caseId, 'open'),
  // The local chooser waits for the user. Closing it returns selected:false.
  choose: async caseId => (await apiClient.post(`${endpoint(caseId)}/choose`, {}, {timeout:0})).data,
  disconnect: caseId => post(caseId, 'disconnect'),
  // An omitted paths field requests a full import. Enabling only creates the folder.
  enable: caseId => post(caseId, 'sync', {paths:[]}),
  sync: (caseId, paths) => post(caseId, 'sync', {paths}),
  include: (caseId, ids) => post(caseId, 'include', {attachment_ids:ids}),
  inventory: caseId => post(caseId, 'inventory'),
};
