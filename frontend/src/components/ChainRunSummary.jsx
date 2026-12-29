import React from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import {wavelengthColor} from './BeamLight.js';
import {formatQuantity,significant} from './formatQuantity';
import {runHighlights,scalarPorts,sectionReuse,spatialLimitation,waveformSamplingLimits} from './chainRunSummary.js';
import ChainSpatialIssue from './ChainSpatialIssue';

const stateWord=(state,ui)=>ui(({completed:'已完成',partial:'部分完成',failed:'失败',blocked:'受阻',needs_input:'需补参数',converged:'已收敛',running:'计算中'})[state]||state||'—',
  ({completed:'Completed',partial:'Partial',failed:'Failed',blocked:'Blocked',needs_input:'Needs input',converged:'Converged',running:'Running'})[state]||state||'—');

function Wave({nm}) {
  return Number.isFinite(nm)?<b className="chain-kpi-wave" style={{'--kpi-wave':wavelengthColor(nm)}}><i aria-hidden="true"/>{significant(nm,6)} nm</b>:null;
}

// One-line key results for the current or most recent run, shown above the canvas.
export function ChainRunStrip({run,graph,outputStates=[],stale=false,running=false,onOpen,onRetry}) {
  const ui=useUiText(),errorText=useErrorText();
  if(run?.preview&&run.pending)return <div className="chain-kpi-strip running" role="status">
    <span className="chain-kpi-state">{ui('自动复算中…','Updating system…')}</span>
    <span className="chain-kpi-muted">{ui('淡显的光束为上次计算参考','Dimmed beams show the previous calculation')}</span>
  </div>;
  if(run?.preview&&run.error)return <div className="chain-kpi-strip" role="alert">
    <span className="chain-kpi-state failed">{ui('自动复算未完成','Update unavailable')} · {errorText(run.error)}</span>
    <button type="button" onClick={onRetry}>{ui('重试','Retry')}</button>
  </div>;
  if(running)return <div className="chain-kpi-strip running" role="status"><span className="chain-kpi-state">{ui('全链路计算中…','Executing system…')}</span>
    {run&&<span className="chain-kpi-muted">{ui('上次结果保留在结果区','Previous results remain in the result dock')}</span>}</div>;
  if(!run)return <div className="chain-kpi-strip empty"><span className="chain-kpi-muted">{ui('尚未执行。点击「保存并执行全链路」获得出耦、接收面能量与光斑。','Not executed yet. Use “Save and execute system” to obtain output coupling, receiver energy and spots.')}</span></div>;
  const {receivers,issues}=runHighlights(run,graph,ui);
  const field=spatialLimitation(run,graph);
  const reuse=!stale&&sectionReuse(run,ui);
  const outputs=outputStates.filter(output=>['emitting','dark'].includes(output.state)&&Number.isFinite(output.averagePowerW));
  return <div className={'chain-kpi-strip'+(stale?' stale':'')} role="group" aria-label={ui('关键结果','Key results')}>
    <button type="button" className={'chain-kpi-state '+(run.status||'')} onClick={()=>onOpen?.('results')}
      title={ui('打开仿真结果','Open simulation results')}>
      {run.preview?ui('实时预演 · 结果未归档','Live preview · Not archived'):
        (stale?ui('上次结果','Previous result'):ui('结果','Result'))+' · #'+run.id} · {stateWord(run.status,ui)}</button>
    {reuse&&<button type="button" className="chain-kpi" onClick={()=>onOpen?.('results')}
      title={ui('按依赖复算，查看各段计算记录','Dependency-aware solve · View section receipts')}>{reuse}</button>}
    {outputs.map(output=><button type="button" key={'out-'+output.key} className="chain-kpi" onClick={()=>onOpen?.('profile')}>
      <Wave nm={output.wavelength_nm}/> {ui('出耦','Output')} <strong>{formatQuantity(output.averagePowerW,'W')}</strong> <small>{ui('平均','avg')}</small></button>)}
    {receivers.map(item=><button type="button" key={item.key} className="chain-kpi" onClick={()=>onOpen?.(item.warnings.length?'results':'receivers')}
      title={[item.label,...item.warnings].join('\n')}>
      {item.warnings.length>0&&<span>⚠ {ui('有适用限制','Check limits')}</span>}
      <Wave nm={item.wavelengthNm}/> {ui('接收','Receiver')} <strong>{formatQuantity(item.energyJ,'J')}</strong>
      {Number.isFinite(item.averagePowerW)&&<small>{formatQuantity(item.averagePowerW,'W')} {ui('平均','avg')}</small>}
      {Number.isFinite(item.pulseWidthS)&&<small>· {formatQuantity(item.pulseWidthS,'s')}</small>}
      {Number.isFinite(item.peakPowerW)&&<small>· {formatQuantity(item.peakPowerW,'W')} {ui('峰值','peak')}</small>}</button>)}
    {issues.map(item=><button type="button" key={'issue-'+item.key} className={'chain-kpi warn '+item.status}
      onClick={()=>onOpen?.('results','node-'+item.nodeUid)} title={ui('定位阶段回执','Show stage receipt')+' · '+item.label}>
      ⚠ {item.label} · {stateWord(item.status,ui)}</button>)}
    {field&&<button type="button" className="chain-kpi warn" onClick={()=>onOpen?.('results','spatial')}
      title={ui('查看横向场复算回执','Show transverse-field receipt')}>
      ⚠ {ui('横向场复算','Transverse field')} · {stateWord(field.status,ui)}</button>}
    {stale&&<span className="chain-kpi-muted">{ui('当前改动待复算','Current edits await a run')}</span>}
  </div>;
}

export function ChainStageMessage({message,prefix,alert=false}){
  const ui=useUiText(),errorText=useErrorText();
  const limits=waveformSamplingLimits(message);
  return <>
    <p role={alert?'alert':undefined}>{prefix}
      {limits.length?limits.map(({actual,limit})=>ui(
        '输入波形有 '+actual+' 个采样点，本阶段最多接收 '+limit+' 个。请核对上游波形的采样设置。',
        'The input waveform has '+actual+' samples. This stage accepts up to '+limit+'. Check the upstream sampling settings.'
      )).join(' '):errorText(message)}
    </p>
    {limits.length>0&&<details><summary>{ui('原始诊断','Original diagnostic')}</summary>
      <code style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{message}</code>
    </details>}
  </>;
}

// Larger summary cards at the top of the results tab.
export function ChainRunCards({run,graph,onOpenStudy}) {
  const ui=useUiText();
  const {receivers,issues}=runHighlights(run,graph,ui);
  const field=spatialLimitation(run,graph);
  const unspecified=run?.status==='partial'&&!issues.length&&!field;
  if(!receivers.length&&!issues.length&&!field&&!unspecified)return null;
  return <div className="chain-kpi-cards">
    {field&&<article className="chain-kpi-card warn" data-chain-receipt="spatial" tabIndex={-1}>
      <header><strong>⚠ {ui('横向场复算','Transverse-field calculation')} · {stateWord(field.status,ui)}</strong></header>
      {field.issues.map((issue,index)=><ChainSpatialIssue key={issue.uid+'-'+index} issue={issue} onOpenStudy={onOpenStudy}/>)}
      {!field.issues.length&&field.gridFailed&&<p>{ui('横向网格加密核验未通过。','Transverse grid refinement did not pass.')}</p>}
      {!field.issues.length&&!field.gridFailed&&<p>{ui('回执未给出具体原因，请在「输入来源」核对空间参考和上游光场。','No reason was recorded. Check spatial references and upstream fields in Input sources.')}</p>}
      {field.empty&&<p>{ui('本次没有发布接收面光斑。各阶段的端口读数单独列出。','No receiver spot was published. Stage readings are shown separately.')}</p>}
    </article>}
    {unspecified&&<article className="chain-kpi-card warn">
      <header>⚠ {ui('全链路部分完成','System partially completed')}</header>
      <p>{ui('这份回执没有标出受限环节，请逐级核对下方记录。','This receipt does not identify a limiting stage. Check the stage records below.')}</p>
    </article>}
    {receivers.map(item=><article key={item.key} className="chain-kpi-card" style={{'--kpi-wave':Number.isFinite(item.wavelengthNm)?wavelengthColor(item.wavelengthNm):'#9fb6bc'}}>
      <header><Wave nm={item.wavelengthNm}/><span>{item.label}</span></header>
      <dl>
        <div><dt>{ui('窗口能量','Window energy')}</dt><dd>{formatQuantity(item.energyJ,'J')}</dd></div>
        {Number.isFinite(item.averagePowerW)&&<div><dt>{ui('周期平均功率','Average power')}</dt><dd>{formatQuantity(item.averagePowerW,'W')}</dd></div>}
        {Number.isFinite(item.peakPowerW)&&<div><dt>{ui('峰值功率','Peak power')}</dt><dd>{formatQuantity(item.peakPowerW,'W')}</dd></div>}
        {Number.isFinite(item.pulseWidthS)&&<div><dt>{ui('脉宽','Pulse width')}</dt><dd>{formatQuantity(item.pulseWidthS,'s')}</dd></div>}
      </dl>
      {item.warnings.map(warning=><p key={warning}>⚠ {warning}</p>)}
      {item.energyJ===0&&<p>{ui('该通道在接收时间窗内的能量为零，请核对上游波形、通道和时间窗。','Zero energy was reported in this channel’s time window. Check the upstream waveform, channel and window.')}</p>}
      {item.energyJ===0&&item.waveformId&&onOpenStudy&&<button type="button" className="chain-link-button" onClick={()=>onOpenStudy(item.waveformId)}>{ui('上游波形','Upstream waveform')} #{item.waveformId} ↗</button>}
      {item.studyRunId&&<button type="button" className="chain-link-button" onClick={()=>onOpenStudy?.(item.studyRunId)}>{ui('计算记录','Calculation record')} #{item.studyRunId} ↗</button>}
    </article>)}
    {issues.map(item=><article key={'issue-'+item.key} className={'chain-kpi-card warn '+item.status}>
      <header><span>⚠ {item.label}</span></header>
      <ChainStageMessage prefix={stateWord(item.status,ui)+' · '}
        message={item.message||ui('请核对本阶段的计算记录及输出。','Review this stage’s calculation record and outputs.')}/>
      {item.studyRunId&&onOpenStudy&&<button type="button" className="chain-link-button" onClick={()=>onOpenStudy(item.studyRunId)}>{ui('计算记录','Calculation record')} #{item.studyRunId} ↗</button>}
    </article>)}
  </div>;
}

// Scalar outputs as a readable table; structured ports remain available as raw data.
export function PortReadings({ports,rawList}) {
  const ui=useUiText();
  const rows=scalarPorts(ports);
  const total=Object.keys(ports||{}).length;
  if(!total)return null;
  return <div className="chain-port-readings">
    {rows.length>0&&<table><tbody>{rows.slice(0,8).map(row=><tr key={row.key}>
      <th scope="row">{row.quantityLabel&&row.quantityLabel!==row.label?<>{row.quantityLabel}<small> · {row.label}</small></>:row.label}</th>
      <td>{formatQuantity(row.value,row.unit)}{Number.isFinite(row.wavelengthNm)?<small> @ {significant(row.wavelengthNm,6)} nm</small>:null}</td>
    </tr>)}</tbody></table>}
    <details className="chain-port-raw"><summary>{ui('全部输出端口与原始数据','All output ports and raw data')} · {total}</summary>{rawList}</details>
  </div>;
}
