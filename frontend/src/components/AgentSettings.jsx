import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getAgentSettings, saveAgentSettings, testApiConnection } from '../api/settings';
import apiClient from '../api/client';
import { useErrorText, useLanguage } from '../LanguageContext';
import AgentAvatar from './AgentAvatar';
import './AgentSettings.css';

function mcpSnippet(info, method) {
  const {command, args, env, windows} = info;
  const variables = Object.entries(env);
  if (method === 'json') {
    const entry = {command, args, ...(variables.length ? {env} : {})};
    return JSON.stringify({mcpServers: {'beamweft-workbench': entry}}, null, 2);
  }
  const quote = value => "'" + value.replaceAll("'", windows ? "''" : "'\\''") + "'";
  const executable = (windows ? '& ' : '') + [command, ...args].map(quote).join(' ');
  if (method === 'codex' || method === 'claude') return executable + ' --register ' + method;
  if (!variables.length) return executable;
  // Custom library paths apply to this launch only.
  if (!windows) return variables.map(([key,value]) => key + '=' + quote(value)).join(' ') + ' ' + executable;
  return "powershell.exe -NoProfile -Command " + quote(
    [...variables.map(([key,value]) => '$env:' + key + '=' + quote(value)), executable].join('; ')
  );
}

function McpConnection() {
  const {t, lang} = useLanguage();
  const [info, setInfo] = useState(null);
  const [clients, setClients] = useState([]);
  const [clientBusy, setClientBusy] = useState('');
  const [clientMsg, setClientMsg] = useState('');
  const [method, setMethod] = useState('json');
  const [feedback, setFeedback] = useState('');
  const preview = useRef(null);
  const reloadClients = (signal) => {
    apiClient.get('/api/settings/mcp-clients', {signal}).then(({data}) => {
      if (!signal?.aborted) setClients(data?.clients || []);
    }).catch(() => {});
  };
  useEffect(() => {
    const controller = new AbortController();
    apiClient.get('/api/settings/mcp', {signal:controller.signal}).then(({data}) => {
      if (!controller.signal.aborted) setInfo(data);
    }).catch(() => {
      if (!controller.signal.aborted) setInfo({enabled:false, reason:'unavailable'});
    });
    reloadClients(controller.signal);
    return () => controller.abort();
  }, []);
  const toggleClient = async (client, action) => {
    setClientBusy(client.id);
    setClientMsg('');
    try {
      const {data} = await apiClient.post(`/api/settings/mcp-clients/${action}`, {client: client.id});
      setClientMsg(
        action === 'install'
          ? (lang === 'zh'
            ? `已一键写入 ${client.label} MCP 配置${data.backup ? '（已自动备份原配置）' : ''}，重启客户端即可生效。`
            : `Registered BeamWeft MCP in ${client.label}${data.backup ? ' (backup saved)' : ''}. Restart the client to apply.`)
          : (lang === 'zh'
            ? `已从 ${client.label} 移除 BeamWeft MCP 配置。`
            : `Removed BeamWeft MCP from ${client.label}.`)
      );
      reloadClients();
    } catch (err) {
      setClientMsg(err?.response?.data?.detail || err?.message || String(err));
    } finally {
      setClientBusy('');
    }
  };
  const oneClickClientsBlock = clients.length > 0 && (
    <div className="agent-mcp-clients" style={{marginBottom:'0.85rem',padding:'0.65rem 0.75rem',border:'1px solid var(--ui-border)',borderRadius:'8px',background:'var(--ui-inset)'}}>
      <strong style={{display:'block',marginBottom:'0.45rem',fontSize:'0.82rem'}}>
        {lang === 'zh' ? '一键自动接入本地 AI 客户端（BeamWeft 2.1 Headless MCP · 自动备份原配置）' : 'One-Click Local AI Client Setup (BeamWeft 2.1 Headless MCP · auto-backup)'}
      </strong>
      <div style={{display:'grid',gap:'0.38rem'}}>
        {clients.map(c => (
          <div key={c.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:'0.5rem',fontSize:'0.8rem'}}>
            <div>
              <strong>{c.label}</strong>
              <span style={{marginLeft:'0.45rem',fontSize:'0.74rem',color:c.installed ? 'var(--ui-success, #5eead4)' : 'var(--ui-muted)'}}>
                {c.installed ? (lang === 'zh' ? '● 已接入' : '● Connected') : c.config_exists ? (lang === 'zh' ? '已检测到配置' : 'Config detected') : (lang === 'zh' ? '未配置' : 'Not configured')}
              </span>
            </div>
            <button
              type="button"
              className={c.installed ? 'btn btn-secondary' : 'btn btn-primary'}
              disabled={clientBusy === c.id}
              style={{padding:'0.22rem 0.6rem',fontSize:'0.76rem',minHeight:'28px'}}
              onClick={() => toggleClient(c, c.installed ? 'uninstall' : 'install')}
            >
              {clientBusy === c.id
                ? (lang === 'zh' ? '处理中…' : 'Working…')
                : c.installed
                  ? (lang === 'zh' ? '卸载接入' : 'Disconnect')
                  : (lang === 'zh' ? '一键接入' : 'Connect')}
            </button>
          </div>
        ))}
      </div>
      {clientMsg && <p className="agent-mcp-feedback" role="status" style={{marginTop:'0.5rem'}}>{clientMsg}</p>}
    </div>
  );
  if (!info) return <div className="agent-mcp-body">{oneClickClientsBlock}<p className="agent-settings-hint" role="status">{t('common.loading')}</p></div>;
  if (!info.enabled) return <div className="agent-mcp-body">{oneClickClientsBlock}<p className="agent-settings-hint" role="status">{
    t(info.reason === 'disabled' ? 'mcpSettings.disabled' : 'mcpSettings.unavailable')
  }</p></div>;
  const custom = Object.keys(info.env).length > 0;
  const canRegister = info.installed && !custom;
  const text = mcpSnippet(info, method);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('copied');
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setFeedback('manual');
    }
  };
  return <div className="agent-mcp-body">
    {oneClickClientsBlock}
    <div className="agent-mcp-actions">
      <select className="form-select" aria-label={t('mcpSettings.format')} value={method}
        onChange={event => { setMethod(event.target.value); setFeedback(''); }}>
        <option value="json">{t('mcpSettings.json')}</option>
        <option value="launch">{t(info.windows ? 'mcpSettings.powershell' : 'mcpSettings.shell')}</option>
        {canRegister && <option value="codex">{t('mcpSettings.codex')}</option>}
        {canRegister && <option value="claude">{t('mcpSettings.claude')}</option>}
      </select>
      <button className="btn btn-secondary" type="button" onClick={copy}>
        {t(method === 'json' ? 'mcpSettings.copyConfig' : 'mcpSettings.copyCommand')}
      </button>
    </div>
    <textarea className="agent-mcp-preview" aria-label={t('mcpSettings.preview')} spellCheck={false}
      readOnly ref={preview} rows={Math.min(10, Math.max(3, text.split('\n').length + 1))} value={text}/>
    {feedback && <p className="agent-mcp-feedback" role="status">{t('mcpSettings.' + feedback)}</p>}
    <p>{t(method === 'json' ? 'mcpSettings.merge' : method === 'launch' ? 'mcpSettings.launchHint' : 'mcpSettings.registerHint')}</p>
    {custom && <p>{t('mcpSettings.custom')}</p>}
    <p>{t('mcpSettings.verify')} <code>beamweft_workspaces</code> {t('mcpSettings.verifyEnd')}</p>
  </div>;
}

function ExternalAgentSettings() {
  const {t} = useLanguage();
  const [open, setOpen] = useState(false);
  return <details className="agent-mcp" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('mcpSettings.title')}</summary>
    <p className="agent-settings-hint">{t('mcpSettings.intro')}</p>
    {open && <McpConnection/>}
  </details>;
}

export function AgentRunProfile({profile}) {
  const {t} = useLanguage();
  if (!profile.model) return null;
  const effort = profile.reasoning_effort === 'auto' ? t('agentSettings.autoEffort') : profile.reasoning_effort;
  return <p className="wb-agent-profile">{t('agentSettings.runModel')} {profile.provider} · {profile.model}
    {effort && <> · {t('agentSettings.reasoning')} {effort}</>}</p>;
}

export function AgentSettingsLauncher({children, className, label}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-label={label} aria-haspopup="dialog" className={className} onClick={() => setOpen(true)}>
      {children || t('agentSettings.open')}
    </button>
    {open && createPortal(<AgentSettings onDismiss={() => setOpen(false)} />, document.body)}
  </>;
}

export default function AgentSettings({onDismiss}) {
  const errorLabel=useErrorText();
  const { t } = useLanguage();
  const [config, setConfig] = useState(null);
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const [reasoning, setReasoning] = useState('auto');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const dialog = useRef(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  const selectProvider = (data, name) => {
    const option = data.providers.find((item) => item.id === name);
    setProvider(option && name !== 'mock' ? name : '');
    setModel(option?.model || '');
    setBaseUrl(option?.base_url || '');
    setApiKey('');
    setShowKey(false);
    setSaved(false);
    setError('');
    setTestResult('');
    setReasoning(option?.reasoning_effort || 'auto');
  };

  useEffect(() => {
    let active = true;
    getAgentSettings().then((data) => {
      if (!active) return;
      setConfig(data);
      selectProvider(data, data.provider);
    }).catch((err) => {
      if (active) setError(err);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [reload]);

  const option = config?.providers.find((item) => item.id === provider);
  const current = config?.providers.find((item) => item.id === config.provider);
  const demo = config?.status.is_mock;
  const efforts = option?.reasoning_efforts || [];
  const currentEffort = current?.reasoning_effort;
  const effortLabel = (value) => value === 'auto' ? t('agentSettings.autoEffort') : value;
  const busy = saving || testing;
  const edit = (setter) => (event) => {
    setter(event.target.value);
    setSaved(false);
    setError('');
    setTestResult('');
  };

  const payload = () => ({
    provider, model: model.trim(),
    ...(efforts.length ? { reasoning_effort: reasoning } : {}),
    ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
    ...(option?.base_url !== null && baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
  });

  const testConnection = async () => {
    if (!model.trim()) { setError({key:'agentSettings.modelRequired'}); return; }
    setTesting(true); setError(''); setTestResult('');
    try {
      const result = await testApiConnection(payload());
      setTestResult(t('agentSettings.testSucceeded') + ' · ' + result.model);
    } catch (err) { setError(err); }
    finally { setTesting(false); }
  };

  const submit = async (event) => {
    event.preventDefault();
    if (busy || !provider) return;
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      const data = await saveAgentSettings(payload());
      setConfig(data);
      selectProvider(data, data.provider);
      setSaved(true);
      window.dispatchEvent(new CustomEvent('agent-settings-updated', { detail: data.status }));
    } catch (err) {
      setError(err);
      setShowKey(false);
    } finally {
      setSaving(false);
    }
  };

  const form = (
    <section id="agent-settings" tabIndex={-1} className="agent-settings" aria-labelledby="agent-settings-title">
      <div className="agent-settings-heading">
        <div>
          <h2 id="agent-settings-title"><AgentAvatar size={38}/> {t('agentSettings.title')}</h2>
          <p className="agent-settings-hint">{t(onDismiss ? 'agentSettings.newTaskScope' : 'agentSettings.description')}</p>
        </div>
        {config && (
          <span className={`agent-settings-status${demo || config.status.error ? ' is-demo' : ''}`}>
            {demo ? t('agentSettings.demo') : config.status.error ? t('agentSettings.unavailable') : t('agentSettings.configured')}
          </span>
        )}
        {onDismiss && <button type="button" className="btn btn-secondary agent-settings-close"
          disabled={busy} onClick={() => dialog.current.close()}>{t('agentSettings.close')}</button>}
      </div>

      {loading && <p role="status">{t('common.loading')}</p>}
      {error && <p className="error" role="alert">{error.key ? t(error.key) : errorLabel(error)}</p>}
      {!loading && !config && (
        <button className="btn btn-secondary" type="button" onClick={() => {
          setLoading(true); setError(''); setReload((value) => value + 1);
        }}>{t('agentSettings.retry')}</button>
      )}

      {config && (
        <form onSubmit={submit}>
          <fieldset className="agent-settings-fields" disabled={busy}>
            {!config.provider && <p className="agent-settings-hint" role="status">{t('agentSettings.selectAfterUpgrade')}</p>}
            <div>
              <label className="form-label" htmlFor="agent-provider">{t('agentSettings.provider')}</label>
              <select id="agent-provider" className="form-select" value={provider} required
                onChange={(event) => selectProvider(config, event.target.value)}>
                <option value="" disabled>{t('agentSettings.chooseProvider')}</option>
                {config.providers.filter((item) => item.id !== 'mock').map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </div>
            {provider && <>
              <div className="agent-settings-grid">
                <div>
                  <label className="form-label" htmlFor="agent-model">{t('agentSettings.model')}</label>
                  <div className="agent-model-picker"><input id="agent-model" className="form-input" value={model}
                    onChange={edit(setModel)} required maxLength={200} autoComplete="off"
                    aria-describedby="agent-model-hint" />
                  {option?.models?.length > 0 && <span className="agent-model-options"><span aria-hidden="true">▾</span>
                    <select aria-label={t('agentSettings.suggestedModels')} title={t('agentSettings.suggestedModels')}
                    value={option.models.includes(model) ? model : ''} onChange={edit(setModel)}>
                    <option value="" disabled>{t('agentSettings.suggestedModels')}</option>
                    {option.models.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select></span>}</div>
                  <p className="agent-settings-hint" id="agent-model-hint">{t('agentSettings.modelHint')}</p>
                </div>
                {efforts.length > 0 && <div>
                  <label className="form-label" htmlFor="agent-reasoning">{t('agentSettings.reasoning')}</label>
                  <select id="agent-reasoning" className="form-select" value={reasoning} onChange={edit(setReasoning)}
                    aria-describedby="agent-reasoning-hint">
                    {efforts.map(value => <option key={value} value={value}>{effortLabel(value)}</option>)}
                  </select>
                  <p className="agent-settings-hint" id="agent-reasoning-hint">{t('agentSettings.effortHint')}</p>
                </div>}
              </div>
              <div>
                <label className="form-label" htmlFor="agent-api-key">API Key</label>
                <div className="agent-settings-key">
                  <input id="agent-api-key" className="form-input" type={showKey ? 'text' : 'password'}
                    value={apiKey} onChange={edit(setApiKey)} autoComplete="new-password" spellCheck={false}
                    maxLength={8192} required={!option?.api_key_configured}
                    placeholder={t(option?.api_key_configured ? 'agentSettings.keySaved' : 'agentSettings.keyPlaceholder')}
                    aria-describedby="agent-key-hint" />
                  <button className="btn btn-secondary" type="button" aria-controls="agent-api-key"
                    aria-pressed={showKey} onClick={() => setShowKey((visible) => !visible)}>
                    {t(showKey ? 'agentSettings.hide' : 'agentSettings.show')}
                  </button>
                </div>
                <p className="agent-settings-hint" id="agent-key-hint">{t('agentSettings.keyHint')}</p>
              </div>
              {option?.base_url !== null && (
                <details className="agent-settings-advanced">
                  <summary>{t('agentSettings.advanced')}</summary>
                  <label className="form-label" htmlFor="agent-base-url">Base URL</label>
                  <input id="agent-base-url" className="form-input" type="url" value={baseUrl}
                    onChange={edit(setBaseUrl)} placeholder="https://api.example.com/v1" maxLength={2048}
                    aria-describedby="agent-base-hint" />
                  <p className="agent-settings-hint" id="agent-base-hint">{t('agentSettings.baseHint')}</p>
                </details>
              )}
              <div className="agent-settings-actions"><button className="btn btn-secondary" type="button" onClick={testConnection}>
                {testing ? t('agentSettings.testing') : t('agentSettings.testConnection')}</button>
                <small>{t('agentSettings.testHint')}</small></div>
              {testResult && <p className="agent-settings-success" role="status">{testResult}</p>}
            </>}

            <div className="agent-settings-actions">
              <button className="btn btn-primary home-btn" type="submit" disabled={busy || !provider}>
                {saving ? t('common.saving') : t('agentSettings.save')}
              </button>
              <span className="agent-settings-hint">{t('agentSettings.current')} {[demo ? t('agentSettings.demo') : current?.label || t('agentSettings.unavailable'), current?.model, currentEffort && effortLabel(currentEffort)].filter(Boolean).join(' · ')}</span>
            </div>
          </fieldset>
          {saved && <p className="agent-settings-success" role="status">{t('agentSettings.saved')}</p>}
          <p className="agent-settings-footnote">{t('agentSettings.scope')}</p>
        </form>
      )}
      <ExternalAgentSettings/>
    </section>
  );
  return onDismiss ? <dialog ref={dialog} className="agent-settings-dialog" aria-labelledby="agent-settings-title"
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={onDismiss}>{form}</dialog> : form;
}
