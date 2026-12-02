import React, { useEffect, useRef, useState } from 'react';
import { knowledgeApi } from '../api/knowledge';
import { useLanguage, useUiText } from '../LanguageContext';
import {createLatestRead} from '../components/latestRead';

const ACCEPTED_TYPES = '.pdf,.txt,.md,.csv,.json,.log';

function formatDate(iso,lang) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString(lang==='en'?'en':'zh-CN', { dateStyle: 'short', timeStyle: 'short' });
}

export default function LabDocuments() {
  const { t, lang } = useLanguage();
  const q=useUiText();
  const [sources, setSources] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const [notice, setNotice] = useState('');
  const [reads] = useState(createLatestRead);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef(null);

  useEffect(() => {
    loadSources();
    return () => reads.cancel();
  }, []);

  const loadSources = async () => {
    setLoading(true); setLoadError(null);
    await reads.run(() => knowledgeApi.listSources(), {
      success: data => setSources(data.filter(source => !source.case_id)),
      failure: err => setLoadError(err.message), settled: () => setLoading(false),
    });
  };

  const handleFiles = async (files) => {
    if (uploading || !files || files.length === 0) return;
    setUploadError(null);
    setNotice('');
    setUploading(true);
    const errors = [];
    for (const file of Array.from(files)) {
      try {
        await knowledgeApi.uploadGlobalSource(file);
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`);
      }
    }
    setUploading(false);
    if (errors.length > 0) setUploadError(errors.join('\n'));
    setNotice([`已上传 ${files.length-errors.length}/${files.length} 份文档。`,`Uploaded ${files.length-errors.length}/${files.length} documents.`]);
    await loadSources();
  };

  const handleFileInput = (event) => {const files=Array.from(event.target.files);event.target.value='';handleFiles(files);};

  const handleDrop = (event) => {
    event.preventDefault();
    setDragOver(false);
    handleFiles(event.dataTransfer.files);
  };

  const handleDelete = async (source) => {
    if (!window.confirm(t('labDocsPage.deleteConfirm'))) return;
    setDeleteError(null); setNotice('');
    setDeletingId(source.id);
    try {
      await knowledgeApi.deleteSource(source.id);
      setSources((prev) => prev.filter((item) => item.id !== source.id));
      setNotice([`已删除「${source.title}」。`,`Deleted “${source.title}”.`]);
      await loadSources();
    } catch (err) {
      setDeleteError({source, message:err.message});
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="lab-docs-page">
      <div className="lab-docs-header">
        <h1>{t('labDocsPage.title')}</h1>
        <p className="lab-docs-subtitle">{t('labDocsPage.subtitle')}</p>
      </div>

      <div
        className={`lab-docs-dropzone${dragOver ? ' dragover' : ''}`}
        onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => !uploading && fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={event=>{
          if (!['Enter',' '].includes(event.key)) return;
          event.preventDefault();
          if (!uploading && !event.repeat) fileInputRef.current?.click();
        }}
        aria-label={t('labDocsPage.dropzone')}
        aria-disabled={uploading}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_TYPES}
          multiple
          disabled={uploading}
          style={{ display: 'none' }}
          onChange={handleFileInput}
        />
        {uploading ? (
          <span className="lab-docs-uploading">{t('labDocsPage.uploading')}</span>
        ) : (
          <>
            <span className="lab-docs-dropzone-icon">+</span>
            <span className="lab-docs-dropzone-text">{t('labDocsPage.dropzone')}</span>
            <span className="lab-docs-dropzone-hint">{t('labDocsPage.dropzoneHint')}</span>
          </>
        )}
      </div>

      {uploadError && (
        <div className="lab-docs-error" role="alert">
          <strong>{t('labDocsPage.uploadFailed')}</strong>
          <pre>{uploadError}</pre>
        </div>
      )}
      {notice && <p role="status">{q(...notice)}</p>}
      {deleteError && <div className="lab-docs-error" role="alert"><strong>{t('labDocsPage.deleteFailed')}</strong>
        {deleteError.source.title} · {deleteError.message}
        <button type="button" className="btn btn-secondary" disabled={deletingId!=null} onClick={()=>handleDelete(deleteError.source)}>{q('重试删除','Retry deletion')}</button></div>}
      {loadError && <div className="lab-docs-error" role="alert"><strong>{q('文档列表读取失败：','Could not load document list: ')}</strong>{loadError}
        {sources && <p>{q('下方保留上次读到的列表，尚未确认最新状态.','The last loaded list is shown below. Its current status is unconfirmed.')}</p>}
        <button type="button" className="btn btn-secondary" onClick={loadSources}>{q('重新读取文档列表','Reload document list')}</button></div>}

      <div className="lab-docs-list-header">
        <h2>{t('labDocsPage.listTitle')} <span className="lab-docs-count">{sources?.length ?? '—'}</span></h2>
      </div>

      {loading && <p role="status">{q('正在读取文档列表…','Loading document list…')}</p>}
      {!loading && !loadError && sources?.length === 0 ? (
        <div className="lab-docs-empty">{t('labDocsPage.empty')}</div>
      ) : sources?.length > 0 ? (
        <table className="lab-docs-table" aria-label={t('labDocsPage.listTitle')}>
          <thead>
            <tr>
              <th>{t('labDocsPage.colName')}</th>
              <th>{t('labDocsPage.colType')}</th>
              <th>{t('labDocsPage.colChunks')}</th>
              <th>{t('labDocsPage.colDate')}</th>
              <th aria-label={t('labDocsPage.colAction')}></th>
            </tr>
          </thead>
          <tbody>
            {sources.map((source) => (
              <tr key={source.id}>
                <td className="lab-docs-title">
                  <span className="lab-docs-filename">{source.title}</span>
                </td>
                <td>
                  <span className="lab-docs-badge">{source.source_type}</span>
                </td>
                <td>{source.chunk_count ?? '-'}</td>
                <td>{formatDate(source.created_at,lang)}</td>
                <td>
                  <button
                    className="lab-docs-delete-btn"
                    onClick={() => handleDelete(source)}
                    disabled={deletingId!=null || loading || Boolean(loadError)}
                    aria-label={`${t('common.delete')} ${source.title}`}
                  >
                    {deletingId === source.id ? `${t('common.delete')}...` : t('common.delete')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
