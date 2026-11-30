import apiClient from './client';

export const chainsApi = {
  list: async (caseId,signal) => (await apiClient.get(`/api/cases/${caseId}/chains`,{signal})).data,
  read: async (caseId,id,signal) => (await apiClient.get(`/api/cases/${caseId}/chains/${id}`,{signal})).data,
  save: async (caseId,graph,parentId) => (await apiClient.post(`/api/cases/${caseId}/chains`,{graph,...(parentId && {parent_id:parentId})})).data,
  run: async (caseId,id) => (await apiClient.post(`/api/cases/${caseId}/chains/${id}/run`,{})).data,
  readRun: async (caseId,id,runId,signal) => (await apiClient.get(`/api/cases/${caseId}/chains/${id}/runs/${runId}`,{signal})).data,
  receiverIntensity: async (caseId,id,runId,receiverId,signal) => (await apiClient.get(
    `/api/cases/${caseId}/chains/${id}/runs/${runId}/receivers/${encodeURIComponent(receiverId)}/intensity`,{signal})).data,
  layoutPorts: async (caseId,project,signal) => (await apiClient.post(`/api/cases/${caseId}/chains/layout-ports`,project,{signal})).data,
};
