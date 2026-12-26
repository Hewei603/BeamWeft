import React, { useEffect, useState } from 'react';
import {createPortal} from 'react-dom';
import { Link, useLocation,useNavigate } from 'react-router-dom';
import { useErrorText, useLanguage } from '../LanguageContext';
import AgentSettings from '../components/AgentSettings';
import { casesApi, caseWorkspaceUrl } from '../api/cases';
import { OpenProjectFile } from '../components/ProjectFile';
import './Home.css';
import CaseActivity from '../components/CaseActivity';

function Home() {
  const { t, lang } = useLanguage();
  const errorLabel = useErrorText();
  const [recent, setRecent] = useState(null);
  const [recentError, setRecentError] = useState('');
  const [request, setRequest] = useState(0);
  const {hash,pathname,search} = useLocation();
  const navigate=useNavigate();
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [creating,setCreating]=useState(false);
  async function createInstantProject() {
    if (creating) return;
    setCreating(true);
    setRecentError('');
    try {
      const stamp = new Date().toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
      const title = lang === 'zh' ? `光学实验 ${stamp}` : `Optical Bench ${stamp}`;
      const created = await casesApi.create({ title });
      if (!created?.id) throw new Error(lang === 'zh' ? '创建工程未返回有效编号' : 'Project creation did not return a valid ID');
      navigate(`/cases/${created.id}`);
    } catch (err) {
      setRecentError(errorLabel(err) || err?.message || (lang === 'zh' ? '创建失败' : 'Failed to create project'));
    } finally {
      setCreating(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    casesApi.library({limit:4,order:'activity'}, controller.signal).then(data => {
      if (!controller.signal.aborted) setRecent(data.items);
    }).catch(error => { if (!controller.signal.aborted) setRecentError(error.message); });
    return () => controller.abort();
  }, [request]);
  return (
    <div className="home-page">
      <section className="home-cover" aria-labelledby="home-title">
        <div className="home-intro">
          <h1 id="home-title">{t('home.title')}</h1>
          <p>{t('home.casesDesc')}</p>
          <div className="home-actions">
            <button type="button" className="home-create" disabled={creating} onClick={createInstantProject}><span aria-hidden="true">＋</span>{creating ? t('common.loading') : t('home.newCase')}</button>
            <OpenProjectFile/>
          </div>
        </div>
      </section>
      <div className="home-library">
        <section aria-labelledby="home-project-heading">
          <div className="home-section-title"><h2 id="home-project-heading">{t('home.recentProjects')}</h2><Link to="/cases">{t('home.viewCases')} →</Link></div>
          {recentError ? <p role="alert">{recentError} <button type="button" onClick={()=>{
            setRecentError(''); setRequest(n=>n+1);
          }}>{t('library.retry')}</button></p> : recent?.length ? <nav className="home-recent" aria-labelledby="home-project-heading">
            {recent.map(item => {
              const revision = item.opening_revision_id ?? item.revision_id;
              const chainId = item.opening_chain_id ?? item.chain_id;
              const isWholeSystem = Boolean(chainId ?? item.has_system_chain);
              const created = item.created_at && (/[zZ]|[+-]\d\d:\d\d$/.test(item.created_at) ? item.created_at : item.created_at + 'Z');
              const dateText = created ? new Date(created).toLocaleDateString(lang) : '';
              const badgeId = isWholeSystem ? (lang === 'zh' ? '整机 #' : 'System #') + chainId
                : revision ? t('library.model') + ' #' + revision : '#' + item.id;
              return <div key={item.id} className="home-recent-item"><Link to={caseWorkspaceUrl(item)} aria-label={item.title}>
                <i className="home-optic-icon" aria-hidden="true"/>
                <span className="home-recent-title">{item.title}</span>
                <span className={'home-mode-tag' + (isWholeSystem ? ' whole' : '')}>
                  {isWholeSystem ? (lang === 'zh' ? '全链路整机' : 'System Chain') : (lang === 'zh' ? '单段光路' : 'Optical Path')}
                </span>
                <small>{[badgeId, dateText].filter(Boolean).join(' · ')}</small>
                <b aria-hidden="true">→</b></Link><CaseActivity item={item} compact/></div>;
            })}
          </nav> : <p className="home-empty" role="status">{recent ? t('home.empty') : t('common.loading')}</p>}
        </section>
        <aside><section aria-labelledby="home-lab-heading">
          <h2 id="home-lab-heading">{t('home.lab')}</h2>
          <nav className="home-lab-links" aria-labelledby="home-lab-heading">
            {[
              ['/inventory','home.inventoryTitle','home.inventoryDesc'],
              ['/lab-documents','home.labDocsTitle','home.labDocsDesc'],
              ['/literature','home.literatureTitle','home.literatureDesc'],
            ].map(([url,key,desc])=>
              <Link key={url} to={url}><div><strong>{t(key)}</strong><small>{t(desc)}</small></div><span aria-hidden="true">→</span></Link>)}
          </nav>
        </section><section className="home-model-settings"><h2>{t('agentSettings.title')}</h2>
          <p>{t('agentSettings.newTaskScope')}</p><button type="button" className="btn btn-secondary" aria-haspopup="dialog" onClick={()=>setSettingsOpen(true)}>{t('agentSettings.open')}</button>
        </section></aside>
      </div>
      {(settingsOpen || hash==='#agent-settings') && createPortal(<AgentSettings onDismiss={()=>{setSettingsOpen(false);if(hash==='#agent-settings')navigate({pathname,search,hash:''},{replace:true,preventScrollReset:true});}}/>,document.body)}
    </div>
  );
}

export default Home;
