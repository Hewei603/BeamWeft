import React, {useEffect, useState} from 'react';
import {researchWorkspaceApi as api} from '../api/researchWorkspace';
import {assistantName} from '../brand';
import {useErrorText, useUiText} from '../LanguageContext';
import {useCaseRead} from '../pages/useCaseRead';
import {ArchiveList} from './CaseFiles';
import {archivedId, canArchive, workspaceFiles, workspaceReferences} from './researchFiles';
import './ResearchWorkspace.css';

function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
}

export default function ResearchWorkspace({caseId, active, attachments, refreshFiles, onAsk, onPreview, onUpload}) {
  const ui = useUiText();
  const errorText = useErrorText();
  const {data, error, pending, refresh} = useCaseRead(caseId, api.list, active);
  const [operation, setOperation] = useState('');
  const [notice, setNotice] = useState('');
  const [issues, setIssues] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [picked, setPicked] = useState([]);
  const [choosing, setChoosing] = useState(false);
  const files = data?.files || [];
  const visible = workspaceFiles(files, category, query);
  const paths = visible.filter(canArchive).map(file => file.path);
  const referenced = new Set(workspaceReferences(files));
  const candidates = attachments.filter(item => !referenced.has(item.id));
  const chosen = candidates.filter(item => picked.includes(item.id)).map(item => item.id);
  const known = new Set(attachments.map(item => item.id));
  const busy = Boolean(operation || pending);
  const disabled = busy || Boolean(error);
  const labels = {
    new:ui('待归档','New'), changed:ui('已修改','Modified'), synced:ui('已归档','Archived'),
    too_large:ui('超出大小限制','Too large'), unsupported:ui('不支持归档','Unsupported'),
  };

  useEffect(() => {
    if (active) refreshFiles();
  }, [active, refreshFiles]);

  function reload() {
    refresh();
    refreshFiles();
  }

  function showGroup(group) {
    setCategory(group);
    setQuery('');
  }

  async function run(action, targets) {
    if (disabled) return;
    setOperation(action);
    setNotice('');
    setIssues([]);
    try {
      const result = await api[action](caseId, targets);
      const errors = result.errors || [];
      const receipts = result.files || [];
      const count = receipts.length;
      const problems = errors.map(item => [item.path || (item.attachment_id && '#' + item.attachment_id), item.error].filter(Boolean).join(' · '));
      if (result.truncated) problems.push(ui('本次只处理了部分文件，请刷新后核对。','Some files were skipped. Refresh to check.'));
      setIssues(problems);
      if (action === 'include') {
        const copied = new Set(receipts.map(file => file.attachment_id));
        setPicked(chosen.filter(id => !copied.has(id)));
        setChoosing(problems.length > 0);
        setNotice(ui(`已确认工作区内有 ${count} 份所选文件。`, `${count} selected files confirmed in the folder.`));
        showGroup('all');
      } else if (action === 'inventory') {
        showGroup('inventory');
        setNotice(ui(`元件库快照 · ${result.count} 项 · ${result.path}`, `Inventory snapshot · ${result.count} items · ${result.path}`));
      } else if (action === 'sync') {
        setNotice(ui(`已确认归档 ${count} 份文件。`, `${count} files confirmed in the archive.`));
        if (category === 'pending' && !problems.length) setCategory('all');
      } else if (action === 'open') {
        setNotice(ui('放入文件后，点击「刷新」查看。','Refresh after adding files to the folder.'));
      }
      reload();
    } catch (cause) {
      setIssues([errorText(cause)]);
      if (action !== 'open') reload();
    } finally {
      setOperation('');
    }
  }

  return <section className="research-workspace" id="case-research-workspace" tabIndex={-1} aria-labelledby="rw-heading">
    <div className="rw-row">
      <h2 id="rw-heading">{ui('本地科研工作区','Local research workspace')}</h2>
      {data?.enabled && <button type="button" disabled={disabled} onClick={() => run('open')}>{ui('打开文件夹','Open folder')} ↗</button>}
      <button type="button" disabled={busy} onClick={() => {setNotice('');setIssues([]);reload();}}>{ui('刷新','Refresh')}</button>
    </div>
    {error && <p role="alert">{errorText(error)}</p>}
    {pending && !data && <p role="status">{ui('正在读取工作区…','Loading workspace…')}</p>}
    {data && !data.available && <p>{ui('请在本机桌面版使用工作区，当前仍可上传和查阅工程归档。','The workspace requires the local desktop app. Project uploads and archives remain available here.')}</p>}
    {data?.available && !data.enabled && <div className="rw-row">
      <p>{ui(`为此工程创建专用文件夹。${assistantName} 可读取其中的资料并写入结果。使用外部模型时，读取的内容可能发送给模型服务。`,
        `Create a folder for this project. ${assistantName} can read files and save results. Files read by an external model may be sent to its provider.`)}</p>
      <button type="button" className="rw-primary" disabled={disabled} onClick={() => run('enable')}>{ui('启用工作区','Enable workspace')}</button>
    </div>}
    {data?.available && data.enabled && <>
      <bdi className="rw-path" dir="ltr">{data.root}</bdi>
      <div className="rw-row">
        <button type="button" aria-expanded={choosing} disabled={disabled} onClick={() => setChoosing(!choosing)}>
          {ui('从工程归档复制','Copy from archive')}
        </button>
        <button type="button" disabled={disabled} onClick={() => run('inventory')}>
          {ui('导出元件库快照','Export inventory snapshot')}
        </button>
        <p>{ui('外部修改后请刷新。归档保留当前版本，引用会加入对话草稿。','Refresh after external edits. Archive a snapshot to reference it in your draft.')}</p>
      </div>
      {choosing && <div className="rw-import">
        <button type="button" disabled={disabled} onClick={onUpload}>{ui('上传文件或文件夹到工程归档','Upload files or a folder to the archive')} ↑</button>
        {candidates.length ? <>
          <div className="rw-row">
            <button type="button" className="rw-primary" disabled={disabled || !chosen.length} onClick={() => run('include', chosen)}>
              {ui('复制到工作区','Copy to workspace')} · {chosen.length}
            </button>
            {candidates.length <= 256 && <button type="button" disabled={disabled || chosen.length === candidates.length}
              onClick={() => setPicked(candidates.map(item => item.id))}>
              {ui('选择全部未复制的归档','Select all uncopied files')} · {candidates.length}
            </button>}
            <button type="button" disabled={disabled || !chosen.length} onClick={() => setPicked([])}>{ui('清空选择','Clear selection')}</button>
            {chosen.length >= 256 && <p>{ui('每次最多复制 256 份。','Copy up to 256 at a time.')}</p>}
          </div>
          <ArchiveList files={candidates} label={ui('选择要复制的归档','Choose archived files')}>{item =>
            <label key={item.id} className="rw-choice">
              <input type="checkbox" checked={picked.includes(item.id)} disabled={disabled || (!picked.includes(item.id) && chosen.length >= 256)}
                onChange={() => setPicked(previous => previous.includes(item.id) ? previous.filter(id => id !== item.id) : [...previous,item.id])}/>
              <bdi>{item.relative_path || item.filename}</bdi><small>#{item.id}</small>
            </label>}
          </ArchiveList>
        </> : <p>{attachments.length ? ui('当前归档均已在工作区中。','All archived files are in the workspace.')
          : ui('可先选择文件或文件夹上传到工程归档。','Upload files or a folder to the project archive first.')}</p>}
      </div>}
      <div className="rw-row rw-filters">
        <input type="search" aria-label={ui('筛选工作区文件','Filter workspace files')} value={query}
          onChange={event => setQuery(event.target.value)} placeholder={ui('搜索文件或目录','Search files or folders')}/>
        <select aria-label={ui('工作区范围','Workspace view')} value={category} onChange={event => setCategory(event.target.value)}>
          <option value="all">{ui('全部文件','All files')}</option>
          <option value="pending">{ui('新增与修改','New or modified')}</option>
          <option value="reports">{ui('结果与报告','Results and reports')}</option>
          <option value="inventory">{ui('元件库快照','Inventory snapshots')}</option>
        </select>
        <small>{visible.length} / {files.length}</small>
        <button type="button" disabled={disabled || !paths.length} onClick={() => run('sync', paths)}>
          {ui('归档当前列表变更','Archive visible changes')} · {paths.length}
        </button>
      </div>
      {data.truncated && <p role="alert">{ui('目录较大，只显示部分文件。请在本地文件夹中核对其余内容。','Only part of this large folder is listed. Check the folder for other files.')}</p>}
      {!visible.length ? <p>{files.length ? ui('没有符合筛选条件的文件。','No matching files.')
        : ui('打开文件夹放入数据并刷新，或从工程归档复制文件。','Add files to the folder and refresh, or copy from the project archive.')}</p>
        : <ul className="rw-list" aria-label={ui('工作区文件','Workspace files')}>{visible.map(file => {
          const id = archivedId(file);
          return <li key={file.path}>
            <bdi dir="ltr">{file.path}</bdi>
            <small>{fileSize(file.size)}</small>
            <small className={canArchive(file) ? 'rw-pending' : ''}>{labels[file.status] || file.status}{id ? ' #' + id : ''}</small>
            <div className="rw-row">
              {canArchive(file) && <button type="button" disabled={disabled} onClick={() => run('sync',[file.path])}>{ui('归档此文件','Archive file')}</button>}
              {id && <>
                <button type="button" disabled={disabled || !known.has(id)} onClick={() => onPreview(id)}>{ui('查看','View')}</button>
                <button type="button" disabled={disabled || !known.has(id)} onClick={() => onAsk(ui(`关于工作区附件 #${id}，`,`Regarding workspace attachment #${id}, `), {attachment_ids:[id]})}>
                  {ui('引用并提问','Ask with file')}
                </button>
              </>}
            </div>
          </li>;
        })}</ul>}
    </>}
    {(notice || operation || (pending && data)) && <p role="status">{busy ? ui('处理中…','Working…') : notice}</p>}
    {!!issues.length && <ul role="alert">{issues.map((issue,index) => <li key={index}>{issue}</li>)}</ul>}
  </section>;
}
