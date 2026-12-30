import {useEffect, useRef, useState} from 'react';
import apiClient, {API_BASE_URL} from '../api/client';
import {useErrorText, useUiText} from '../LanguageContext';
import './ExternalActivity.css';

export default function ExternalActivity({caseId, initial, onChange, onOpen, dirty, onActivity}) {
  const ui=useUiText(), errorText=useErrorText();
  const [rows,setRows]=useState(initial);
  const [offline,setOffline]=useState(false), [error,setError]=useState('');
  const [unread,setUnread]=useState(0);
  const menu=useRef(null), latest=useRef(initial), change=useRef(onChange);
  useEffect(()=>{change.current=onChange;});
  useEffect(()=>{
    if(typeof EventSource==='undefined')return;
    const source=new EventSource(API_BASE_URL+'/api/cases/'+caseId+'/workbench/external/stream');
    source.onmessage=event=>{
      const {operations}=JSON.parse(event.data);
      setOffline(false);
      const previous=latest.current;
      const finished=operations.filter(op=>!op.stopping&&op.status!=='running' &&
        !previous.some(old=>old.operation_id===op.operation_id && old.status===op.status&&!old.stopping));
      latest.current=operations;
      setRows(operations);
      onActivity?.(operations);
      if(finished.length){
        if(!menu.current?.open)setUnread(n=>n+finished.length);
        change.current(finished);
      }
    };
    source.onerror=()=>{setOffline(true);onActivity?.([]);};
    return ()=>source.close();
  },[caseId]);
  const running=rows.some(row=>row.status==='running'||row.stopping);
  const titles={running:ui('进行中','Running'),failed:ui('失败','Failed'),cancelled:ui('已停止','Stopped'),
    partial:ui('部分完成','Partial'),blocked:ui('受阻','Blocked'),completed:ui('完成','Completed'),
    unsupported:ui('不支持','Unsupported'),needs_input:ui('需补充信息','Needs input'),
    stopping:ui('正在停止','Stopping'),ok:ui('完成','Completed')};
  async function stop(operation) {
    setError('');
    try{await apiClient.post('/api/cases/'+caseId+'/workbench/external/'+operation+'/stop');}
    catch(cause){setError(errorText(cause));}
  }
  if(!rows.length&&!offline)return null;
  return <details className="wb-external" ref={menu}
    onToggle={event=>{if(event.currentTarget.open)setUnread(0);}}
    onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;}}
    onKeyDown={event=>{if(event.key==='Escape'){menu.current.open=false;menu.current.querySelector('summary').focus();}}}>
    <summary className="wb-seg" aria-label={ui('MCP 外部操作','MCP activity')}>
      {running&&<i className="wb-live-dot"/>} MCP {offline?ui('重连中','Reconnecting'):running?ui('执行中','Running'):''}
      {unread>0&&<span className="wb-external-badge" aria-label={ui(`${unread} 条新外部更新`,`${unread} new external updates`)}>{unread}</span>}
    </summary>
    <section>
      <strong>{ui('外部 Agent · 最近操作','External agents · Recent activity')}</strong>
      {dirty&&<p>{ui('已保留本地草稿。外部操作以保存的版本为准。','Local draft kept. External operations use saved versions.')}</p>}
      {offline&&<p role="status">{ui('正在重新连接工作台…','Reconnecting to workbench…')}</p>}
      {error&&<p role="alert">{error}</p>}
      {rows.map(row=>{
        const status=row.stopping?'stopping':row.status==='completed'&&row.outcome?row.outcome:row.status;
        const target=row.study_id?'study':row.chain_id?'chain':(row.revision_id||row.project_revision_id)?'model_revision':null;
        const number=row.study_id||row.chain_id||row.revision_id||row.project_revision_id;
        return <article key={row.operation_id}><div><span title={row.name}>
          <small>#{row.operation_id} </small>{ui(row.title||row.name,row.name)}</span>
          <small>{titles[status]||status}</small></div>
          {row.chain_run_id&&<p>{ui('运行记录','Run')} #{row.chain_run_id}</p>}
          {row.artifact_id&&<p>{ui('分析记录','Analysis')} #{row.artifact_id}</p>}
          {row.attachment_id&&<p>{ui('附件','Attachment')} #{row.attachment_id} · {row.path}</p>}
          {row.error&&<p>{row.error}</p>}
          {row.status==='running'&&<button onClick={()=>stop(row.operation_id)}>{ui('停止','Stop')}</button>}
          {target&&<button onClick={()=>{menu.current.open=false;onOpen(target,number);}}>
            {target==='study'?ui('查看计算','Study'):target==='chain'?ui('查看整机','System'):ui('查看光路','Layout')} #{number}
          </button>}
        </article>;
      })}
    </section>
  </details>;
}
