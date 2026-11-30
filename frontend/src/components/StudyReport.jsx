import React, {useState} from 'react';
import {downloadBlob} from './downloadFile';
import {laserSystemReportHTML,supportsLaserSystemReport} from './laserSystemReport';
import {useErrorText,useLanguage,useUiText} from '../LanguageContext';

export default function StudyReport({record,caseId}) {
  const [error,setError]=useState('');
  const lang=useLanguage()?.lang;
  const ui=useUiText(), errorText=useErrorText();
  if(!supportsLaserSystemReport(record))return null;
  function exportReport() {
    try {
      const html=laserSystemReportHTML(record,{caseId,lang});
      downloadBlob('BeamWeft-system-'+record.id+'.html',new Blob([html],{type:'text/html;charset=utf-8'}));
      setError('');
    } catch(cause) {setError(cause);}
  }
  return <div className="study-report-export"><button type="button" className="btn btn-secondary" onClick={exportReport}>{ui('导出整机计算报告','Export laser-system calculation report')}</button>
    <small>{ui('独立 HTML · 含冻结参数、全工况记录和实际图形，可在浏览器打印为 PDF。','Standalone HTML with frozen inputs, every operating point and plots. Print to PDF in your browser.')}</small>
    {error && <p role="alert">{ui('报告导出失败。','The report could not be exported. ')}{errorText(error)}</p>}</div>;
}
