import React from 'react';
import { Link } from 'react-router-dom';
import { caseWorkspaceUrl } from '../api/cases';
import { CaseBrowser, CaseCard } from '../components/CaseBrowser';
import { useLanguage } from '../LanguageContext';

// Keep existing /agent bookmarks. Conversations always open on the project.
export default function AgentWorkspace() {
  const { t } = useLanguage();
  return <div>
    <div className="detail-header">
      <div><h1>{t('library.agentTitle')}</h1><p>{t('library.agentPrompt')}</p></div>
      <Link className="btn btn-primary" to="/cases/new#agent">{t('casesList.newCase')}</Link>
    </div>
    <CaseBrowser keepSearch activityOrder renderItem={item =>
      <CaseCard item={item} destination={caseWorkspaceUrl(item)+'#agent'}/>}/>
  </div>;
}
