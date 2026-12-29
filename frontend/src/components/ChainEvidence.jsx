import React from 'react';
import {useUiText} from '../LanguageContext';
import {significant,tidyNumbers} from './formatQuantity';

const states={
  bound:['传入','Transferred'],pending:['待执行','Pending'],
  missing:['缺少输出','Missing output'],unconfirmed:['未核实','Unverified'],
};

function SourceRow({entry}) {
  const ui=useUiText();
  const {source,target,output,edge,id,targetId,state,partial}=entry;
  const scalar=Number.isFinite(output?.value)?significant(output.value,8):null;
  const quantity=tidyNumbers(output?.port?.label||edge.to_input,8);
  const origin=entry.archive==='revision_id'?ui('已存光路','Saved layout'):entry.archive?ui('已存计算','Saved study'):source?.label||edge.from_node;
  return <details className="chain-source-row">
    <summary>
      <span className="chain-source-state" data-state={state}>{ui(...states[state])}</span>
      <span>{origin}{id?' #'+id:''} → {target?.label||edge.to_node}{targetId?' #'+targetId:''}
        {partial&&<small> · {ui('含部分完成的阶段','Includes a partial stage')}</small>}</span>
      <strong>{quantity}{scalar!=null&&' · '+scalar+' '+(output.port?.unit||'')}</strong>
    </summary>
    {entry.pump&&<p>{ui('泵浦工况已发布的量','Published pump readings')} · {
      ['pump_power_w','pump_nm','absorption_fraction','pump_radius_mm'].map(key=>entry.pump[key]).filter(port=>Number.isFinite(port?.value))
        .map(port=>[port.port?.label,significant(port.value,8),port.port?.unit==='1'?'':port.port?.unit].join(' ').trim()).join(' / ')}</p>}
    <p>{edge.from_port} → {edge.to_input}</p>
    {edge.registration&&<p>{edge.registration}</p>}
    {state==='unconfirmed'&&<p>{ui('本次回执未确认这条连接。请检查两端的计算记录与端口。','The receipt does not confirm this connection. Check both stage records and ports.')}</p>}
    {state==='missing'&&<p>{ui('先处理上游阶段缺少的输出，再执行整机。','Resolve the missing upstream output before rerunning the system.')}</p>}
  </details>;
}

export default function ChainEvidence({graph,scene,run,sources,running}) {
  const ui=useUiText();
  const label=uid=>graph.nodes.find(node=>node.uid===uid)?.label||uid;
  const {inputs,assumptions}=sources;
  const independent=scene.sections.filter(section=>section.deferredFields.length>0);
  const notes=scene.sections.flatMap(section=>[
    {name:section.label,basis:section.project.system.source_note},
    ...section.routes.map(route=>({name:route.path.name||route.path.uid,basis:route.path.source_note})),
  ]).filter(item=>item.basis);
  return <div className="chain-source-list">
    <p>{run?.preview?ui('实时预演未归档。保存并执行后可核对端口的归档记录。','This preview is not archived. Save and run to inspect the archived port bindings.'):
      run?ui('执行记录','Run')+' #'+run.id+' · '+ui('按接收阶段回执核对输入。传入数据不代表光场连续。','Checked against consumer receipts. A data transfer does not imply field continuity.'):
      running?ui('执行中，等待本次回执。','Waiting for this run’s receipts.'):
        ui('当前设计尚无匹配回执。执行整机后可核对实际传入的量。','No matching receipt. Run the system to verify transfers.')}</p>
    {assumptions.map(({node,basis,radius},index)=><div key={index} className="chain-source-caution">
      <strong>{node.label} · {radius==null?ui('登记假设','Declared assumption'):
        ui('备用泵浦半径','Fallback pump radius')+' '+significant(radius,8)+' mm'}</strong>
      {radius!=null&&<p>{ui('这是单独设定的假设值。请在计算记录中核对实际使用的半径。','Independently specified assumption. Check the calculation record for the radius used.')}</p>}
      {basis&&<p>{basis}</p>}
    </div>)}
    {inputs.map((entry,index)=><SourceRow key={JSON.stringify([entry.edge.to_node,entry.edge.to_input,index])} entry={entry}/>)}
    {!inputs.length&&<p>{ui('没有跨阶段的数据连线。','No inter-stage data links.')}</p>}
    {(notes.length>0||scene.links.length>0||scene.gaps.length>0||independent.length>0)&&<h4>{ui('空间参考与光场','Spatial references and fields')}</h4>}
    {notes.map(({name,basis},index)=><details key={index} className="chain-source-row">
      <summary>{name} · {ui('输入面说明','Input plane notes')}</summary><p>{basis}</p>
    </details>)}
    {scene.links.filter(link=>link.valid).map(link=><details key={link.uid} className="chain-source-row">
      <summary>{label(link.from.node)} → {label(link.to.node)} · {ui('参考面配准','Reference plane registration')}</summary>
      <p>{link.basis}</p>
    </details>)}
    {scene.gaps.map(gap=><p key={gap.uid} className="chain-source-caution">{label(gap.from_node)} → {label(gap.to_node)} · {
      gap.reason==='unregistered_transfer'?ui('区段间距未知','Unknown section spacing'):ui('参考面配准无效','Invalid reference plane registration')}</p>)}
    {independent.map(section=><p key={section.uid} className="chain-source-caution">{section.label} · {
      section.deferredFields.map(field=>field.pathUid==='primary'?ui('主光路','Main path'):
        section.routes.find(route=>route.path.uid===field.pathUid)?.path.name||field.pathUid).join(' / ')} · {
        ui('没有上游横向场，光束留空','Upstream transverse field unavailable. Beam omitted.')}</p>)}
  </div>;
}
