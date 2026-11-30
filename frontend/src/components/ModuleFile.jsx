import React, {useRef, useState} from 'react';
import {casesApi} from '../api/cases';
import {useErrorText, useLanguage, useUiText} from '../LanguageContext';
import {downloadBlob} from './downloadFile';
import {legacyState} from './legacyLabels';

export function ModuleFile({file}) {
  const {t} = useLanguage();
  const q = useUiText();
  const errorText = useErrorText();
  const picker = useRef(null);
  const details = useRef(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  async function readOrRestore(backup) {
    setBusy(true);
    setFeedback(null);
    try {
      if (backup) {
        await casesApi.restoreModuleFile(file.id, backup);
        setFeedback({restored:true});
      } else {
        downloadBlob(file.filename, await casesApi.downloadModuleFile(file.id));
      }
    } catch (cause) {
      setFeedback({error:cause});
      if (details.current) details.current.open = true;
    } finally {
      setBusy(false);
    }
  }

  return <div className="source-row">
    <div>
      <span>{file.filename} · #{file.id}</span>
      <details ref={details}>
        <summary>{t('caseDetail.modulesTab.fileInfo')}</summary>
        {file.content_hash ? <>
          <p className="field-note mono" style={{overflowWrap:'anywhere'}}>SHA-256 · {file.content_hash}</p>
          <input type="file" hidden ref={picker} aria-label={t('caseDetail.modulesTab.restoreFile')}
            onChange={event => {
              const backup = event.target.files[0];
              event.target.value = '';
              if (backup) readOrRestore(backup);
            }}/>
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => picker.current.click()}>{t('caseDetail.modulesTab.restoreFile')}</button>
        </> : <p>{t('caseDetail.modulesTab.noFileDigest')}</p>}
      </details>
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>
        {feedback.error ? errorText(feedback.error) : t('caseDetail.modulesTab.fileRestored') + ' #' + file.id}
      </p>}
    </div>
    <div className="action-row">
      <span className="meta-pill">{legacyState(file.file_role, q)}</span>
      <button type="button" className="btn btn-secondary" disabled={busy}
        onClick={() => readOrRestore()}>{t('common.download')}</button>
    </div>
  </div>;
}
