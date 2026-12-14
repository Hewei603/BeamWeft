import React from 'react';
import {useUiText} from '../LanguageContext';
import {wavelengthColor} from './BeamLight.js';
import {formatQuantity,significant} from './formatQuantity';
import {runHighlights,scalarPorts} from './chainRunSummary';

const stateWord=(state,ui)=>ui(({completed:'已完成',partial:'部分完成',failed:'失败',blocked:'受阻',needs_input:'需补参数',converged:'已收敛',running:'计算中'})[state]||state||'—',
  ({completed:'Completed',partial:'Partial',failed:'Failed',blocked:'Blocked',needs_input:'Needs input',converged:'Converged',running:'Running'})[state]||state||'—');

function Wave({nm}) {
  return Number.isFinite(nm)?<b className="chain-kpi-wave" style={{'--kpi-wave':wavelengthColor(nm)}}><i aria-hidden="true"/>{significant(nm,6)} nm</b>:null;
}

// One-line key results for the current or most recent run, shown above the canvas.
export function ChainRunStrip({run,graph,outputStates=[],stale=false,running=false,onOpen}) {
  const ui=useUiText();
  if(running)return <div className="chain-kpi-strip running" role="status"><span className="chain-kpi-state">{ui('全链路计算中…','Executing system…')}</span>
    {run&&<span className="chain-kpi-muted">{ui('上次结果保留在结果区','Previous results remain in the result dock')}</span>}</div>;
  if(!run)return <div className="chain-kpi-strip empty"><span className="chain-kpi-muted">{ui('尚未执行。点击「保存并执行全链路」获得出耦、接收面能量与光斑。','Not executed yet. Use “Save and execute system” to obtain output coupling, receiver energy and spots.')}</span></div>;
  const {receivers,issues}=runHighlights(run,graph);
  const emitting=outputStates.filter(output=>output.state==='emitting'&&Number.isFinite(output.averagePowerW));
  return <div className={'chain-kpi-strip'+(stale?' stale':'')} role="group" aria-label={ui('关键结果','Key results')}>
    <button type="button" className={'chain-kpi-state '+(run.status||'')} onClick={()=>onOpen?.('results')}
      title={ui('打开仿真结果','Open simulation results')}>
      {stale?ui('上次结果','Previous result'):ui('结果','Result')} · #{run.id} · {stateWord(run.status,ui)}</button>
    {emitting.map(output=><button type="button" key={'out-'+output.key} className="chain-kpi" onClick={()=>onOpen?.('profile')}>
      <Wave nm={output.wavelength_nm}/> {ui('出耦','Output')} <strong>{formatQuantity(output.averagePowerW,'W')}</strong> <small>{ui('平均','avg')}</small></button>)}
    {receivers.map(item=><button type="button" key={item.key} className="chain-kpi" onClick={()=>onOpen?.('receivers')} title={item.label}>
      <Wave nm={item.wavelengthNm}/> {ui('接收','Receiver')} <strong>{formatQuantity(item.energyJ,'J')}</strong>
      {Number.isFinite(item.averagePowerW)&&<small>{formatQuantity(item.averagePowerW,'W')} {ui('平均','avg')}</small>}
      {Number.isFinite(item.pulseWidthS)&&<small>· {formatQuantity(item.pulseWidthS,'s')}</small>}
      {Number.isFinite(item.peakPowerW)&&<small>· {formatQuantity(item.peakPowerW,'W')} {ui('峰值','peak')}</small>}</button>)}
    {issues.map(item=><button type="button" key={'issue-'+item.key} className={'chain-kpi warn '+item.status} onClick={()=>onOpen?.('results')} title={item.label}>
      ⚠ {item.label} · {stateWord(item.status,ui)}</button>)}
    {stale&&<span className="chain-kpi-muted">{ui('当前改动待复算','Current edits await a run')}</span>}
  </div>;
}

// Larger summary cards at the top of the results tab.
export function ChainRunCards({run,graph,onOpenStudy}) {
  const ui=useUiText();
  const {receivers,issues}=runHighlights(run,graph);
  if(!receivers.length&&!issues.length)return null;
  return <div className="chain-kpi-cards">
    {receivers.map(item=><article key={item.key} className="chain-kpi-card" style={{'--kpi-wave':Number.isFinite(item.wavelengthNm)?wavelengthColor(item.wavelengthNm):'#9fb6bc'}}>
      <header><Wave nm={item.wavelengthNm}/><span>{item.label}</span></header>
      <dl>
        <div><dt>{ui('窗口能量','Window energy')}</dt><dd>{formatQuantity(item.energyJ,'J')}</dd></div>
        {Number.isFinite(item.averagePowerW)&&<div><dt>{ui('周期平均功率','Average power')}</dt><dd>{formatQuantity(item.averagePowerW,'W')}</dd></div>}
        {Number.isFinite(item.peakPowerW)&&<div><dt>{ui('峰值功率','Peak power')}</dt><dd>{formatQuantity(item.peakPowerW,'W')}</dd></div>}
        {Number.isFinite(item.pulseWidthS)&&<div><dt>{ui('脉宽','Pulse width')}</dt><dd>{formatQuantity(item.pulseWidthS,'s')}</dd></div>}
      </dl>
      {item.studyRunId&&<button type="button" className="chain-link-button" onClick={()=>onOpenStudy?.(item.studyRunId)}>{ui('计算记录','Calculation record')} #{item.studyRunId} ↗</button>}
    </article>)}
    {issues.map(item=><article key={'issue-'+item.key} className={'chain-kpi-card warn '+item.status}>
      <header><span>⚠ {item.label}</span></header>
      <p>{stateWord(item.status,ui)} · {ui('详见下方该阶段回执；未收敛或缺失的量不会被补报。','See this stage’s receipt below. Unconverged or missing quantities are not filled in.')}</p>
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
