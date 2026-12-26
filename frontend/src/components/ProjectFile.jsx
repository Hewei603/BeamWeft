import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import { Link } from 'react-router-dom';
import {casesApi} from '../api/cases';
import {useErrorText,useLanguage,useUiText} from '../LanguageContext';
import {useMenuAction} from './menuCommands';
import {parseContentDispositionFilename, projectFileUrl, shouldUseNativeDocumentPicker} from './projectFileReceipt';

import {API_BASE_URL, nativeFileId, nativeRequiresSaveAs} from '../api/client';
import './ProjectFile.css';

function BrowserProjectImport({onClose,available,initialError=''}) {
  const ui=useUiText();
  const errorLabel=useErrorText();
  const dialog=useRef(null);
  const [file,setFile]=useState(null),[busy,setBusy]=useState(false),[progress,setProgress]=useState(null);
  const [receipt,setReceipt]=useState(null),[error,setError]=useState(initialError);
  async function submit(event){
    event.preventDefault();if(!file || busy)return;
    setBusy(true);setError('');setProgress(null);
    try{
      const result=await casesApi.importProjectFile(file,event=>{
        if(event.total)setProgress(Math.min(100,Math.floor(100*event.loaded/event.total)));
      });
      setReceipt({...result,url:projectFileUrl(result.url)});
    }catch(cause){setError(cause);}finally{setBusy(false);}
  }
  useEffect(()=>{if (dialog.current && !dialog.current.open) dialog.current.showModal?.();},[]);
  return createPortal(<dialog ref={dialog} className="project-open-dialog" onClose={onClose} onCancel={e=>{if(busy)e.preventDefault();}}>
    <h2>{ui('打开已保存的工程文件','Open a saved project file')}</h2>
    <p>{ui('将 .beamweft 文件恢复为独立工作副本，保留其中的光路、计算与资料。当前工程和本标签页的待发草稿保持不变。','Restore a .beamweft file as an independent working copy, retaining its paths, calculations and evidence. This project and the message draft in this tab stay unchanged.')}</p>
    {available ? <>{!receipt ? <form onSubmit={submit}>
      <label>{ui('选择工程文件','Choose a project file')} <input type="file" accept=".beamweft" disabled={busy} onChange={event=>{setFile(event.target.files[0] || null);setError('');}}/></label>
      <p>{ui('文件会上传到本机工作台服务，不会合并到工程库；同一文件再次打开会继续其已保存的工作副本。磁盘原文件保持不变。','The file is uploaded to the local workbench service and stays separate from the project library. Reopening the same file resumes its saved working copy. The original disk file is unchanged.')}</p>
      <button type="submit" className="btn btn-primary" disabled={!file || busy}>{busy?ui('正在打开工程…','Opening project…'):ui('打开独立工作副本','Open independent working copy')}</button>
    </form> : <div role="status"><p>{ui('工程工作副本已就绪。继续编辑不会改动当前工程或磁盘原文件。','The working copy is ready. Editing it does not change this project or the original disk file.')}</p>
      <a className="btn btn-primary" target="_blank" rel="noopener" href={receipt.url}>{ui('在新标签页打开工程','Open project in a new tab')}</a></div>}
    {busy && <p role="status">{progress===100?ui('上传完成，正在校验文件与恢复记录…','Upload complete. Verifying the file and restoring records…'):progress==null?ui('正在上传文件…','Uploading file…'):ui('正在上传文件 ','Uploading file ')+progress+'%'}</p>}
    {error && <p role="alert">{errorLabel(error)} {ui('当前工程和待发草稿未被替换。','The current project and message draft have not been replaced.')}</p>}</> :
      <p>{ui('此服务当前未启用浏览器文件打开。请在本机启动 BeamWeft 后重试，或在桌面版双击 .beamweft 文件；远程服务不会启动你电脑上的工作副本。','Browser file opening is unavailable on this service. Start BeamWeft locally and retry, or open the .beamweft file with the desktop app. A remote service cannot start a working copy on your computer.')}</p>}
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>dialog.current?.close ? dialog.current.close() : onClose?.()}>{receipt?ui('关闭回执','Close receipt'):ui('取消','Cancel')}</button>
  </dialog>,document.body);
}

export function OpenProjectFile() {
  const errorLabel=useErrorText();
  const ui=useUiText();
  const {t} = useLanguage();
  const [available, setAvailable] = useState(null);
  const [help,setHelp]=useState(false),[attempt,setAttempt]=useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    casesApi.documentPicker().then(value => {if (current){setAvailable(value);setError('');}}).catch(cause => {if(current)setError(cause);});
    return () => {current = false;};
  }, [attempt]);
  async function open() {
    if (!shouldUseNativeDocumentPicker(available, { apiOrigin: API_BASE_URL })) {
      setError('');
      setHelp(true);
      return;
    }
    setBusy(true); setError('');
    try {
      const url = await casesApi.openDocument();
      if (url) window.location.assign(url);
    } catch (cause) {
      setError(cause);
      if (available?.browser_upload_available) setHelp(true);
    } finally {setBusy(false);}
  }
  return <><button type="button" className="btn btn-secondary" onClick={open} disabled={busy || available===null}>{busy?ui('正在打开…','Opening…'):t('caseDetail.fileOpen')}</button>
    {error && !help && <span role="alert">{errorLabel(error)} {available===null ? <button type="button" onClick={()=>setAttempt(n=>n+1)}>{ui('重新检查打开方式','Check opening options again')}</button>
      : available?.browser_upload_available && <button type="button" onClick={()=>setHelp(true)}>{ui('改用浏览器选择文件','Choose file in browser')}</button>}</span>}
    {help && <BrowserProjectImport available={Boolean(available?.browser_upload_available)} initialError={error} onClose={()=>setHelp(false)}/>}</>;
}

export function ProjectFileActions({id, createdAt, editor, transfers, onDelete, onRepairInput,agentActive=false}) {
  const errorLabel=useErrorText();
  const ui=useUiText();
  const {t} = useLanguage();
  const [status, setStatus] = useState(null);
  const writing = useRef(false);
  const isNative = String(id) === nativeFileId;
  async function save(format = 'project', omit = []) {
    if (writing.current) return;
    if(agentActive){setStatus({error:true,text:t('caseDetail.fileAwaitAgent')});return;}
    writing.current = true;
    setStatus({busy:true, text:t('common.saving')});
    const activity = new AbortController();
    const from = window.location.href;
    let stayHere = false;
    try {
      if (!transfers) throw Error(ui('尚未读到当前工程的归档身份。请重试读取工程。','The project archive identity has not loaded. Reload the project and retry.'));
      const legacy = format === 'zip';
      const nativeSave = isNative && !legacy;
      if (!legacy) {
        if (!editor.current) throw Error(ui('工作台正在读取，请稍后保存。','The workbench is loading. Save after it finishes.'));
        editor.current.checkFileInputs();
      }
      const archivesReady = async () => {
        if (transfers.pending.size) setStatus({busy:true, text:t('caseDetail.waitingForFiles')});
        const missing = (await transfers.wait()).filter(item => !omit.includes(item.key));
        if (!missing.length) return true;
        setStatus({error:true, missing, format, text:t('caseDetail.filesUnconfirmed')+' '+missing.map(item=>item.label).join('、')});
        return false;
      };
      if (!await archivesReady()) return;
      setStatus({busy:true, text:t('common.saving')});
      if (!legacy && !editor.current) throw Error(ui('工作台正在读取，请稍后保存。','The workbench is loading. Save after it finishes.'));
      let selection;
      if (nativeSave && (format === 'as' || nativeRequiresSaveAs)) {
        selection = await casesApi.chooseSaveLocation();
        if (!selection) {setStatus(null); return;}
        // Keep later source edits visible if preparing or opening the snapshot takes time.
        for (const event of ['input', 'pointerdown', 'keydown', 'popstate']) {
          window.addEventListener(event, () => {stayHere = true;}, {capture:true, signal:activity.signal});
        }
      }
      if (window.location.href !== from) throw Error(t('caseDetail.saveViewChanged'));
      const revision = legacy ? null : await editor.current.prepareFileSave();
      if (!legacy && !await archivesReady()) return;
      if (nativeSave) {
        const receipt = await casesApi.saveOpenedFile(revision, selection);
        if (receipt.open_error) throw Error(receipt.open_error);
        if (receipt.url) {
          if (stayHere || window.location.href !== from) {
            setStatus({text:t('caseDetail.savedSeparateFile')+' · '+receipt.filename, open:receipt.url});
          } else {
            window.location.assign(receipt.url);
          }
          return;
        }
        setStatus({text:t('caseDetail.fileSaved')+' · '+receipt.filename});
      } else {
        const fallbackName = `beamweft-case-${id}.${legacy ? 'zip' : 'beamweft'}`;
        const { blob, contentDisposition } = await casesApi.downloadProjectFile(id, { revision, legacy });
        const filename = parseContentDispositionFilename(contentDisposition, fallbackName);
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = filename;
        document.body.appendChild(link);
        try {
          link.click();
        } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        }
        setStatus({text:t('caseDetail.downloadStarted') + ' · ' + filename});
      }
    } catch (cause) {
      setStatus(cause.name === 'AbortError' ? null : {error:true, cause, repair:cause.code==='unapplied_input'});
    } finally {activity.abort(); writing.current = false;}
  }
  useMenuAction('save', !status?.busy && !agentActive, () => save());
  useMenuAction('saveAs', isNative && !nativeRequiresSaveAs && !status?.busy && !agentActive, () => save('as'));
  useEffect(() => {
    const key = event => {
      if (event.defaultPrevented) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault(); save(event.shiftKey ? 'as' : 'project');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return <>
    <div className="case-file-actions">
      <button type="button" className="btn btn-secondary case-file-save" onClick={() => save()} disabled={status?.busy || agentActive} aria-describedby={agentActive?'project-file-waits-for-task':undefined}>{t(isNative && nativeRequiresSaveAs ? 'caseDetail.fileCopy' : 'caseDetail.fileSave')}</button>
      {agentActive && <small id="project-file-waits-for-task">{t('caseDetail.fileAwaitAgent')}</small>}
      <details className="case-manage" onKeyDown={event=>{
        if (event.key === 'Escape') {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary').focus();
        }
      }} onBlur={event=>{if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;}}>
        <summary aria-label={t('caseDetail.operations')} title={t('caseDetail.operations')}><span aria-hidden="true">⋯</span></summary>
        <div className="case-manage-menu">
          <small>{t('caseDetail.created')}{new Date(createdAt).toLocaleString()}</small>
          {isNative && !nativeRequiresSaveAs && <button type="button" className="btn btn-secondary" onClick={()=>save('as')} disabled={status?.busy || agentActive}>{t('caseDetail.fileCopy')}</button>}
          <Link to={`/cases/${id}/edit`} className="btn btn-secondary">{t('common.edit')}</Link>
          <button type="button" onClick={()=>save('zip')} disabled={status?.busy || agentActive} className="btn btn-secondary">{t('caseDetail.exportBundle')}</button>
          {onDelete && <button type="button" onClick={onDelete} className="btn btn-danger">{t('common.delete')}</button>}
        </div>
      </details>
    </div>
    {status && <div className="case-file-feedback">
      <small role={status.error ? 'alert' : 'status'}>{status.cause ? errorLabel(status.cause) : status.text}</small>
      {!isNative && !status.error && !status.busy && <small>{ui('保存的工程文件可通过“打开工程文件”继续编辑独立工作副本；不会自动合并到工程库或覆盖当前工程。','Use Open project file to continue editing an independent working copy. It is not automatically merged into the library and does not replace this project.')}</small>}
      {status.open && <a className="btn btn-secondary" href={status.open} target="_blank" rel="noopener">{t('caseDetail.openSavedFile')}</a>}
      {status.repair && <button type="button" className="btn btn-secondary" onClick={()=>{setStatus(null);onRepairInput();}}>{t('caseDetail.returnToEditor')}</button>}
      {status.missing && <button type="button" className="btn btn-secondary"
        onClick={()=>save(status.format, status.missing.map(item=>item.key))}>{t('caseDetail.saveArchivedOnly')}</button>}
    </div>}
  </>;
}
