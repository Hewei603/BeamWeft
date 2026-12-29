import React,{useState} from 'react';
import {useErrorText,useUiText} from '../LanguageContext';
import ChainReceiverSpot from './ChainReceiverSpot';
import ReceiverPowerComparison from './ReceiverPowerComparison';
import ChainSpatialIssue from './ChainSpatialIssue';
import {spatialLimitation} from './chainRunSummary';
import {receiverSelection} from './chainReceiverSelection';
import {absolutePowerAvailable} from './beamProbe';

const number=value=>Number.isFinite(value)?Number(value.toPrecision(5)).toString():'—';

export default React.memo(function ChainReceiverView({caseId,graph,run,saved,selection,onOpen}) {
  const ui=useUiText(),errorText=useErrorText();
  const [choice,setChoice]=useState(null);
  const {rows,selected,preview,measurement}=receiverSelection(run,selection,choice);
  const field=saved?null:spatialLimitation(run,graph);
  const firstIssue=field?.issues[0];
  const name=row=>{
    const layout=graph?.nodes.find(node=>node.uid===row.node_uid);
    return layout?.project?.observation_planes?.find(plane=>plane.uid===row.field?.plane?.plane_uid)?.name||
      layout?.label||ui('接收面','Receiver plane');
  };
  const message=preview?run.pending?ui('正在复算接收面光斑…','Updating the receiver spot…'):
    run.error?errorText(run.error):ui('本次预演没有可显示的接收面光斑。','No receiver spot is available for this preview.'):
    saved?ui('当前光路有待复算的改动。这个版本还没有可查看的接收面光斑。','The current layout has edits to recalculate. This revision has no archived receiver spot.'):
    !run?ui('保存并执行全链路后，这里会显示接收面的实算光强。','Save and execute the system to see the computed receiver irradiance.'):
    field?ui('本次横向场复算未发布可查看的接收面光斑。','The transverse-field calculation did not publish a viewable receiver spot.'):
      ui('该归档没有接收面的二维光场。重新执行可生成当前模型支持的接收场。','This archive contains no 2D receiver field. Re-run to generate receiver fields supported by the current model.');
  return <section className="chain-receiver-view" aria-label={ui('接收面光斑','Receiver spot')}>
    <h3>{ui('接收面光斑','Receiver spot')}</h3>
    {preview&&<p className="chain-notice">{ui('实时预演 · 结果未归档','Live preview · Not archived')}</p>}
    {selected&&(preview||run.spatial.field_record_id)?<>
      {saved&&!preview&&<p role="status" className="chain-notice">{ui('正在查看上次计算的光斑。当前光路改动待复算。','Showing the previous spot. Current layout changes are awaiting a run.')}
        {' '}{ui('版本','Revision')} #{run.chain_id} · {ui('运行','Run')} #{run.id}</p>}
      <div className="chain-receiver-readout">
        {rows.length>1?<label>{ui('接收面','Receiver plane')}<select value={selected.uid} onChange={event=>setChoice({uid:event.target.value,selection})}>
          {rows.map(row=><option key={row.uid} value={row.uid}>{name(row)} · {number(row.wavelength_nm)} nm</option>)}
        </select></label>:<strong>{name(selected)} · {number(selected.wavelength_nm)} nm</strong>}
        <span>{ui('半径','Radius')} · T {number(selected.field?.radii_mm?.tangential)} / S {number(selected.field?.radii_mm?.sagittal)} mm · D4σ/2</span>
        <span>t = {number(selected.time_ns)} ns</span>
      </div>
      <ReceiverPowerComparison row={selected}/>
      {preview&&!measurement?<p role="status">{ui('该接收面没有可用的预演光强网格。','No preview irradiance grid is available for this receiver.')}</p>:
        <ChainReceiverSpot key={`${preview?'preview':run.id}:${selected.uid}`} caseId={caseId} chainId={run.chain_id} runId={run.id}
          absolute={absolutePowerAvailable(run.spatial)} measurement={measurement} receiverId={selected.uid} wavelength={number(selected.wavelength_nm)} />}
    </>:<>
      <p role="status">{message}</p>
      {firstIssue&&<ChainSpatialIssue issue={firstIssue}/>}
      {!preview&&field&&onOpen&&<button type="button" className="chain-link-button" onClick={()=>onOpen('results','spatial')}>
        {ui('查看横向场复算回执','View transverse-field receipt')} ↗</button>}
    </>}
  </section>;
});
