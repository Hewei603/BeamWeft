import React, {useCallback, useEffect, useRef, useState} from 'react';
import api from '../api/client';
import {useLanguage} from '../LanguageContext';
import './ProductLicense.css';

export function useProductLicense() {
  const [status, setStatus] = useState(null);
  const pending = useRef(null);
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    try {
      const result = await api.get('/api/license/status', {signal:request.signal, timeout:8000});
      if (!request.signal.aborted) setStatus(result.data);
    } catch (cause) {
      if (request.signal.aborted) return;
      const packaged = document.querySelector('meta[name="beamweft-edition"]')?.content === 'commercial';
      setStatus(previous => packaged || previous?.edition === 'commercial'
        ? {edition:'commercial', reason:'status_unavailable', message:cause.message}
        : previous);
    }
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('beamweft-license-required', refresh);
    return () => {
      pending.current?.abort();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('beamweft-license-required', refresh);
    };
  }, [refresh]);
  function installed(result) {
    pending.current?.abort();
    setStatus(result);
  }
  return [status, installed, refresh];
}

export function LicenseNotice({open, status, retry}) {
  const {lang} = useLanguage();
  if (status?.edition !== 'commercial' || status.active) return null;
  if (status.reason === 'status_unavailable') {
    return <div className="bw-license-notice" role="status">
      <span>{copy[lang].unavailable} {status.message}</span>
      <button type="button" onClick={retry}>{copy[lang].retry}</button>
    </div>;
  }
  return <div className="bw-license-notice">
    <span>{lang === 'zh' ? '当前可查看和导出工程。激活桌面版后即可编辑、仿真和使用 Agent。' :
      'Projects are available to read and export. Activate Desktop to edit, simulate and use the Agent.'}</span>
    <button type="button" onClick={open}>{lang === 'zh' ? '激活桌面版' : 'Activate Desktop'}</button>
  </div>;
}

const copy = {
  zh: {title:'桌面版授权', done:'已激活', until:'有效至（UTC）', device:'本机设备码', close:'关闭',
    flow:'订购时提交本机设备码。收到签发的 .beamlicense 文件后，在这里导入即可离线使用。',
    copy:'复制设备码', copied:'已复制设备码。', select:'导入许可证', loading:'正在核验签名…',
    size:'请选择小于 16 KB 的 .beamlicense 文件。', installed:'此设备已激活，可开始工作。',
    manual:'请手工选中并复制完整设备码。', unavailable:'暂时无法读取本机授权状态。',retry:'重新读取授权'},
  en: {title:'Desktop license', done:'Activated', until:'Valid through (UTC)', device:'Device request code', close:'Close',
    flow:'Send this device code with your order. Import the signed .beamlicense file to work offline.',
    copy:'Copy device code', copied:'Device code copied.', select:'Import license', loading:'Checking signature…',
    size:'Select a .beamlicense file smaller than 16 KB.', installed:'This device is activated and ready to use.',
    manual:'Select and copy the full device code manually.', unavailable:'Could not read the local license status.',retry:'Retry license check'},
};

export default function ProductLicense({status, onChange, dismiss, retry}) {
  const {lang} = useLanguage(), words = copy[lang];
  const dialog = useRef(null), code = useRef(null), file = useRef(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  useEffect(() => {dialog.current?.showModal();}, []);
  async function copyRequest() {
    try {await navigator.clipboard.writeText(status.device); setMessage(words.copied);}
    catch {code.current.focus(); code.current.select(); setMessage(words.manual);}
  }
  async function activate(event) {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;
    setError(''); setMessage('');
    if (selected.size > 16384) {setError(words.size); return;}
    setBusy(true);
    try {
      const response = await api.post('/api/license/install', {certificate:await selected.text()});
      onChange(response.data); setMessage(words.installed);
    } catch (cause) {setError(cause.message);}
    finally {setBusy(false);}
  }
  return <dialog className="bw-license-dialog" ref={dialog} aria-labelledby="bw-license-title" onClose={dismiss}>
    <h2 id="bw-license-title">{words.title}</h2>
    {status.active ? <p><strong>{words.done}</strong> · {words.until} {status.valid_until}</p>
      : <p>{status.message}</p>}
    <p>{words.flow}</p>
    {status.device && <label>{words.device}<input ref={code} readOnly value={status.device} dir="ltr"
      onFocus={event=>event.target.select()}/></label>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <div className="bw-license-actions">
      {status.reason === 'status_unavailable' && <button type="button" onClick={retry}>{words.retry}</button>}
      {status.device && <button type="button" onClick={copyRequest}>{words.copy}</button>}
      <button type="button" disabled={busy} onClick={()=>file.current.click()}>{busy ? words.loading : words.select}</button>
      <input hidden aria-label={words.select} type="file" accept=".beamlicense,application/json" ref={file} onChange={activate}/>
      <button type="button" onClick={()=>dialog.current.close()}>{words.close}</button>
    </div>
  </dialog>;
}
