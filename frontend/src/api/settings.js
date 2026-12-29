import apiClient from './client';

export const getAgentSettings = () => apiClient.get('/api/settings/agent').then((res) => res.data);
export const saveAgentSettings = (settings) => apiClient.put('/api/settings/agent', settings).then((res) => res.data);
export const testApiConnection = settings => apiClient.post('/api/settings/agent/test', settings).then(res=>res.data);
