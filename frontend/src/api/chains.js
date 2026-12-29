import apiClient from './client';

export const chainsApi = {
  promote: async (id,project) => (await apiClient.post(`/api/cases/${id}/optical-project/promote-to-chain`,{project})).data,
  appendStage: async (id,chain,type,options={}) => (await apiClient.post(`/api/cases/${id}/system-chains/append-stage`,{chain,stage:{...options,type}})).data,
  staticPorts: async (id,node,signal) => (await apiClient.post(`/api/cases/${id}/system-chains/ports`,node,{signal})).data,
  list: async (caseId,signal) => (await apiClient.get(`/api/cases/${caseId}/chains`,{signal})).data,
  read: async (caseId,id,signal) => (await apiClient.get(`/api/cases/${caseId}/chains/${id}`,{signal})).data,
  save: async (caseId,graph,parentId) => (await apiClient.post(`/api/cases/${caseId}/chains`,{graph,...(parentId && {parent_id:parentId})})).data,
  run: async (caseId,id,recompute=false) => (await apiClient.post(
    `/api/cases/${caseId}/chains/${id}/run${recompute?'?recompute=true':''}`,{})).data,
  preview: async (caseId,baseId,graph,signal) => (await apiClient.post(
    `/api/cases/${caseId}/chains/preview`,{base_id:baseId,graph},{signal})).data,
  readRun: async (caseId,id,runId,signal) => (await apiClient.get(`/api/cases/${caseId}/chains/${id}/runs/${runId}`,{signal})).data,
  receiverIntensity: async (caseId,id,runId,receiverId,signal) => (await apiClient.get(
    `/api/cases/${caseId}/chains/${id}/runs/${runId}/receivers/${encodeURIComponent(receiverId)}/intensity`,{signal})).data,
  layoutPorts: async (caseId,project,signal) => (await apiClient.post(`/api/cases/${caseId}/chains/layout-ports`,project,{signal})).data,
};
