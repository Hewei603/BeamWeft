import React,{useState} from 'react';
import {useUiText} from '../LanguageContext';
import ChainReceiverSpot from './ChainReceiverSpot';

const number=value=>Number.isFinite(value)?Number(value.toPrecision(5)).toString():'—';

export default React.memo(function ChainReceiverView({caseId,graph,run,saved,selection}) {
  const ui=useUiText();
  const [choice,setChoice]=useState(null);
  const rows=run?.spatial?.receivers||[];
  const atPlane=rows.find(row=>selection?.kind==='plane'&&row.node_uid===selection.node&&row.field?.plane?.plane_uid===selection.uid);
  const chosen=rows.find(row=>row.uid===choice?.uid);
  const selected=(choice?.selection===selection?chosen:null)||atPlane||chosen||rows[0];
  const name=row=>{
    const layout=graph?.nodes.find(node=>node.uid===row.node_uid);
    return layout?.project?.observation_planes?.find(plane=>plane.uid===row.field?.plane?.plane_uid)?.name||
      layout?.label||ui('接收面','Receiver plane');
  };
  const message=saved?ui('当前光路有待复算的改动。这个版本还没有可查看的接收面光斑。','The current layout has edits to recalculate. This revision has no archived receiver spot.'):
    !run?ui('保存并执行全链路后，这里会显示接收面的实算光强。','Save and execute the system to see the computed receiver irradiance.'):
    run.spatial?.status==='blocked'||run.spatial?.status==='partial'?
      ui('这次运行没有获得可用的接收光场。请在仿真结果里查看受阻的阶段。','This run produced no available receiver field. Check Simulation results for the blocked stage.'):
      ui('该归档没有接收面的二维光场。重新执行可生成当前模型支持的接收场。','This archive contains no 2D receiver field. Re-run to generate receiver fields supported by the current model.');
  return <section className="chain-receiver-view" aria-label={ui('接收面光斑','Receiver spot')}>
    <h3>{ui('接收面光斑','Receiver spot')}</h3>
    {selected&&run.spatial.field_record_id?<>
      {saved&&<p role="status" className="chain-notice">{ui('正在查看上次计算的光斑。当前光路改动待复算。','Showing the previous spot. Current layout changes are awaiting a run.')}
        {' '}{ui('版本','Revision')} #{run.chain_id} · {ui('运行','Run')} #{run.id}</p>}
      <div className="chain-receiver-readout">
        {rows.length>1?<label>{ui('接收面','Receiver plane')}<select value={selected.uid} onChange={event=>setChoice({uid:event.target.value,selection})}>
          {rows.map(row=><option key={row.uid} value={row.uid}>{name(row)} · {number(row.wavelength_nm)} nm</option>)}
        </select></label>:<strong>{name(selected)}</strong>}
        <span>{ui('半径','Radius')} · T {number(selected.field?.radii_mm?.tangential)} / S {number(selected.field?.radii_mm?.sagittal)} mm · D4σ/2</span>
        <span>t = {number(selected.time_ns)} ns</span>
      </div>
      <ChainReceiverSpot key={`${run.id}:${selected.uid}`} caseId={caseId} chainId={run.chain_id} runId={run.id}
        receiverId={selected.uid} wavelength={number(selected.wavelength_nm)} />
    </>:<p role="status">{message}</p>}
  </section>;
});
