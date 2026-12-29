import {assistantName} from '../brand';
import React from 'react';
import {Link} from 'react-router-dom';
import {useLanguage} from '../LanguageContext';
import {caseWorkspaceUrl} from '../api/cases';

const states={pending:'排队中',running:'正在执行',completed:'已完成',partial:'部分结果',failed:'已中断',cancelled:'已请求停止',needs_input:'待补条件',unsupported:'超出范围'};
export default function CaseActivity({item,compact=false}) {
  const {lang}=useLanguage();
  const task=item.latest_task;
  if(!task){
    const studies=item.study_count||0,files=item.file_count||0;
    const hasWork=studies>0||(item.opening_revision_id??item.revision_id)!=null||files>0;
    const summary=lang==='zh'
      ? (hasWork?['手工工程',studies>0&&`已存计算 ${studies} 项`,files>0&&`实验资料 ${files} 份`].filter(Boolean).join(' · ')
        :`空白工程 · 可直接搭光路，或向 ${assistantName} 提问`)
      : (hasWork?['Manual project',studies>0&&`${studies} saved calculation${studies===1?'':'s'}`,files>0&&`${files} file${files===1?'':'s'}`].filter(Boolean).join(' · ')
        :`Empty project · Start on the optical canvas or ask ${assistantName}`);
    return <p className="case-activity muted-activity">{summary}</p>;
  }
  const url=caseWorkspaceUrl(item);
  return <div className="case-activity"><Link to={url+(url.includes('?')?'&':'?')+'run='+task.id}>
    {lang==='zh'?'最近任务记录':'Latest task record'} #{task.id} · {lang==='zh'?(states[task.status] || task.status):task.status}</Link>
    <p>{task.goal}</p>
    <small>{lang==='zh'?'输入版本':'Input revision'} {task.input_revision_id?'#'+task.input_revision_id:'—'} · {lang==='zh'?'结果版本':'Result revision'} {task.result_revision_id?'#'+task.result_revision_id:'—'}</small>
    {!compact && task.summary && <p>{task.summary}</p>}
    {(task.remaining || task.next_step) && <p><strong>{lang==='zh'?'待办':'Next'}：</strong>{task.remaining || task.next_step}</p>}
  </div>;
}
