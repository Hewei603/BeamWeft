import axios from 'axios';
import {requestError} from '../uiErrors';

export const openedCase = globalThis.document?.querySelector('meta[name="beamweft-case-copy"]')?.content;
const nativeTag = globalThis.document?.querySelector('meta[name="beamweft-native-file"]');
export const nativeFileId = nativeTag?.content;
export const nativeRequiresSaveAs = nativeTag?.dataset.saveAs === 'true';
export const nativeFileSource = nativeTag?.dataset.path ? {
  caseId: nativeTag.content, label: nativeTag.dataset.label, path: nativeTag.dataset.path,
} : null;
const libraryOrigin = globalThis.document?.querySelector('meta[name="beamweft-api-origin"]')?.content;
export const API_BASE_URL = openedCase ? window.location.origin : (libraryOrigin || import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000');

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

const formatErrorDetail = (detail) => {
  if (!detail) {
    return 'Request failed';
  }
  if (typeof detail === 'string') {
    return detail;
  }
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        const path=Array.isArray(item?.loc) ? item.loc.filter(key=>key!=='body').join('.') : '';
        const message=item?.msg || item?.message || JSON.stringify(item);
        return path ? path+' · '+message : message;
      })
      .join('; ');
  }
  return detail.message || detail.error || JSON.stringify(detail);
};

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (axios.isCancel(error)) return Promise.reject(error);
    if (error.response) {
      if (error.response.status === 402 && error.response.data?.code === 'license_required') {
        window.dispatchEvent(new Event('beamweft-license-required'));
      }
      let responseData=error.response.data;
      if(responseData instanceof Blob && /json/i.test(responseData.type)){
        try {responseData=JSON.parse(await responseData.text());}catch{/* Fall back to the status for a malformed error body. */}
      }
      const explanation = responseData?.detail;
      const detail = formatErrorDetail(explanation || error.response.statusText);
      const status = error.response.status;
      const requestId = responseData?.request_id;
      const validationIssues = status === 422 && Array.isArray(explanation) ? explanation : undefined;
      console.error('API error',status,requestId || '');
      return Promise.reject(requestError({kind:'http', status, detail, requestId, validationIssues}));
    }

    if (error.request) {
      console.error('API unreachable', API_BASE_URL);
      return Promise.reject(requestError({kind:'network',origin:API_BASE_URL}));
    }

    return Promise.reject(new Error(error.message || 'Unexpected API error'));
  },
);

export default apiClient;
