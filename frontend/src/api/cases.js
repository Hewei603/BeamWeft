/**
 * 实验案例API
 */
import apiClient, { API_BASE_URL } from './client';

export function caseWorkspaceUrl(item) {
  const url = '/cases/' + item.id;
  return item.opening_revision_id == null ? url : url + '?model_revision=' + item.opening_revision_id;
}

export const casesApi = {
  generationBasis: async caseId => (await apiClient.get(`/api/cases/${caseId}/generation-basis`)).data,
  importProjectFile: async (file,onUploadProgress) => {
    const form=new FormData();form.append('file',file);
    return (await apiClient.post('/api/cases/import-project-file',form,{
      headers:{'Content-Type':'multipart/form-data'},onUploadProgress,
    })).data;
  },
  library: async (params = {}, signal) => {
    const response = await apiClient.get('/api/cases/library', { params, signal });
    return response.data;
  },
  // 获取所有案例
  list: async (params = {}) => {
    const response = await apiClient.get('/api/cases', { params });
    return response.data;
  },

  // 获取单个案例
  get: async (id) => {
    const response = await apiClient.get(`/api/cases/${id}`);
    return response.data;
  },

  // 创建案例
  create: async (data) => {
    const response = await apiClient.post('/api/cases', data);
    return response.data;
  },

  // 更新案例
  update: async (id, data) => {
    const response = await apiClient.put(`/api/cases/${id}`, data);
    return response.data;
  },
  updateDetails: async (id, data) => (await apiClient.patch(`/api/cases/${id}/details`, data)).data,

  // 删除案例
  delete: async (id) => {
    await apiClient.delete(`/api/cases/${id}`);
  },

  // 生成实验计划
  generatePlan: async (id) => {
    const response = await apiClient.post(`/api/cases/${id}/generate-plan`);
    return response.data;
  },


  // 生成故障排查
  generateTroubleshooting: async (id) => {
    const response = await apiClient.post(`/api/cases/${id}/generate-troubleshooting`);
    return response.data;
  },

  // 生成报告
  generateReport: async (id) => {
    const response = await apiClient.post(`/api/cases/${id}/generate-report`);
    return response.data;
  },

  // 获取生成的内容
  getGeneratedContents: async (id, contentType = null, limit = null) => {
    const params = contentType ? { content_type: contentType } : {};
    if (limit != null) params.limit = limit;
    const response = await apiClient.get(`/api/cases/${id}/generated-contents`, { params });
    return response.data;
  },

  // 上传附件
  uploadAttachment: async (id, file, uploadId, path = file.webkitRelativePath || file.name, scope) => {
    const formData = new FormData();
    formData.append('file', file, path.split('/').pop());
    formData.append('relative_path', path);
    if (uploadId) formData.append('upload_id', uploadId);
    if (scope) formData.append('expected_scope', scope);
    const response = await apiClient.post(`/api/cases/${id}/attachments`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  },

  // 获取附件列表
  listAttachments: async (id, params) => {
    const response = await apiClient.get(`/api/cases/${id}/attachments`, {params});
    return response.data;
  },

  previewAttachment: async (id, offset = 0) => {
    const response = await apiClient.get(`/api/attachments/${id}/preview`, { params: { offset } });
    return response.data;
  },

  restoreOriginal: async (id, file) => {
    const data = new FormData();
    data.append('file', file);
    const response = await apiClient.put(`/api/attachments/${id}/original`, data, {
      headers: {'Content-Type':'multipart/form-data'},
    });
    return response.data;
  },

  // 删除附件
  deleteAttachment: async (attachmentId) => {
    await apiClient.delete(`/api/attachments/${attachmentId}`);
  },

  analyzeAttachment: async (attachmentId) => {
    const response = await apiClient.post(`/api/attachments/${attachmentId}/analyze`);
    return response.data;
  },

  listModules: async (id) => {
    const response = await apiClient.get(`/api/cases/${id}/modules`);
    return response.data;
  },

  createModule: async (id, data) => {
    const response = await apiClient.post(`/api/cases/${id}/modules`, data);
    return response.data;
  },

  updateModule: async (moduleId, data) => {
    const response = await apiClient.patch(`/api/cases/modules/${moduleId}`, data);
    return response.data;
  },

  deleteModule: async (moduleId) => {
    await apiClient.delete(`/api/cases/modules/${moduleId}`);
  },

  uploadModuleFile: async (moduleId, file, fileRole = 'input') => {
    const formData = new FormData();
    formData.append('file', file);
    const response = await apiClient.post(`/api/cases/modules/${moduleId}/files`, formData, {
      params: { file_role: fileRole },
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },

  runModule: async (moduleId, data = {}) => {
    const response = await apiClient.post(`/api/cases/modules/${moduleId}/run`, data);
    return response.data;
  },

  listComponents: async (id, moduleId = null) => {
    const params = moduleId ? { module_id: moduleId } : {};
    const response = await apiClient.get(`/api/cases/${id}/components`, { params });
    return response.data;
  },

  createComponent: async (id, data) => {
    const response = await apiClient.post(`/api/cases/${id}/components`, data);
    return response.data;
  },

  updateComponent: async (itemId, data) => {
    const response = await apiClient.patch(`/api/cases/components/${itemId}`, data);
    return response.data;
  },

  deleteComponent: async (itemId) => {
    await apiClient.delete(`/api/cases/components/${itemId}`);
  },

  bundleUrl: (id) => `${API_BASE_URL}/api/cases/${id}/bundle`,
  projectFileUrl: (id, revision) => `${API_BASE_URL}/api/cases/${id}/project-file` +
    (revision == null ? '' : '?revision_id=' + encodeURIComponent(revision)),
  downloadProjectFile: async (id, { revision = null, legacy = false } = {}) => {
    const path = legacy ? `/api/cases/${id}/bundle` : `/api/cases/${id}/project-file`;
    const params = !legacy && revision != null ? { revision_id: revision } : undefined;
    const response = await apiClient.get(path, { params, responseType: 'blob' });
    return {
      blob: response.data,
      contentDisposition: response.headers?.['content-disposition'] || '',
    };
  },
  chooseSaveLocation: async () => (await apiClient.post('/api/document/save-location')).data.selection,
  saveOpenedFile: async (revision, selection) =>
    (await apiClient.post('/api/document/save', null, {params:{revision_id:revision, selection}})).data,
  documentPicker: async () => (await apiClient.get('/api/desktop/document-picker')).data,
  openDocument: async () => (await apiClient.post('/api/desktop/document-picker')).data.url,
  downloadModuleFile: async id => (await apiClient.get(`/api/cases/module-files/${id}`, {responseType:'blob'})).data,
  restoreModuleFile: async (id, file) => {
    const body = new FormData();
    body.append('file', file);
    return (await apiClient.put(`/api/cases/module-files/${id}/original`, body,
      {headers:{'Content-Type':'multipart/form-data'}})).data;
  },
  procurementUrl: (id) => `${API_BASE_URL}/api/cases/${id}/components/procurement.csv`,
  bomUrl: (id) => `${API_BASE_URL}/api/cases/${id}/components/bom.csv`,
};
