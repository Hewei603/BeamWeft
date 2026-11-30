import React, { useState } from 'react';
import {useErrorText, useUiText} from '../LanguageContext';
import { workbenchApi } from '../api/workbench';

const fmt = n => Number.isFinite(n) ? String(Number(n.toPrecision(6))) : '—';
const useLabels = {fit_input:['原拟合输入','Fit input'], fit_acquisition:['与拟合输入同次采集','Same acquisition as fit input'], unresolved_locator:['原件内位置待核对','Source location needs verification'], repeated_cell:['重复引用','Duplicate reference'], scored:['计入误差','Included in error']};
const widthLabel = {d4sigma_diameter:['D4σ 全直径','D4σ full diameter'], diameter_1e2:['1/e² 全直径','1/e² full diameter'], radius_1e2:['1/e² 半径','1/e² radius']};
const basisLabel = (meta,ui) => ui(...widthLabel[meta.width_basis==='second_moment'?'d4sigma_diameter':'diameter_1e2']);
const translated = (labels,key,ui)=>labels[key] ? ui(...labels[key]) : key;

export function PredictedWidths({result}) {
  const ui=useUiText(), errorText=useErrorText();
  return <div className="fit-data-table">{result.reference_study_id && <p>{ui('预测 #','Prediction #')}{result.id} · {result.recorded_at?.replace('T',' ')} · {ui('采用拟合 #','uses fit #')}{result.reference_study_id}</p>}
    <table><caption>{ui('拟合 #','Fit #')}{result.reference_study_id || result.id} · {ui(`${result.metadata.axis} 向`,`${result.metadata.axis} axis`)} · {basisLabel(result.metadata,ui)}</caption>
    <thead><tr><th>{ui('拟合坐标 / mm','Fit position / mm')}</th><th>{ui('预测直径 / μm','Predicted diameter / μm')}</th><th>{ui('采样范围','Sampling range')}</th></tr></thead>
    <tbody>{result.predictions.map((p,i)=><tr key={i}><td>{fmt(p.z_mm)}</td><td>{fmt(p.diameter_mm*1000)}</td><td>{p.extrapolated?ui('外推','Extrapolated'):ui('区间内','Within range')}</td></tr>)}</tbody>
  </table>{result.fit_warnings?.map(w=><p key={w} className="beam-fit-caution">{errorText(w)}</p>)}</div>;
}

export function PredictAt({caseId, study, onSaved}) {
  const ui=useUiText(), errorText=useErrorText();
  const [input,setInput]=useState(''),[result,setResult]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const submit=async event=>{
    event.preventDefault();
    const positions=input.trim().split(/[\s,，]+/).filter(Boolean).map(Number);
    if(!positions.length || positions.some(v=>!Number.isFinite(v)) || positions.length>300){
      setError('invalid_positions');return;
    }
    setBusy(true);setError('');setResult(null);
    try {
      setResult(await workbenchApi.runBeamStudy(caseId,{kind:'prediction',study_id:study.id,positions_mm:positions}));
      onSaved?.();
    }
    catch(e){setError(e);}finally{setBusy(false);}
  };
  return <details><summary>{ui('查看指定位置的预测','Predict at specified positions')}</summary>
    <form onSubmit={submit}><p>{study.metadata.reference}{ui('。沿同一连续均匀介质取样。',' · Sample within the same continuous, homogeneous medium.')}</p>
      <label>{ui('预测位置 / mm','Prediction position / mm')}<input required disabled={busy} value={input} onChange={e=>{setInput(e.target.value);setResult(null);setError('');}} /></label>
      <button className="btn btn-secondary" disabled={busy}>{busy?ui('正在计算…','Calculating…'):ui('计算并保存预测','Calculate and save prediction')}</button></form>
    {result && <PredictedWidths result={result}/>}
    {error && <p role="alert">{error==='invalid_positions'?ui('请填写 1 至 300 个有限坐标，可用空格或逗号分隔。','Enter 1 to 300 finite coordinates separated by spaces or commas.'):errorText(error)}</p>}
  </details>;
}

function ResidualPlot({points,holdout=false}) {
  const ui=useUiText();
  const rows=holdout ? points : points.filter(p=>p.use==='scored');
  if(rows.length<2)return null;
  const position=p=>holdout?p.z_mm:p.model_z_mm;
  const scale=holdout?1000:2000, quantity=holdout?ui('半径','Radius'):ui('全直径','Full diameter');
  const zs=rows.map(position), lo=Math.min(...zs), hi=Math.max(...zs);
  if(hi===lo)return null;
  const max=Math.max(...rows.map(p=>Math.abs(p.residual_mm)));
  const x=z=>62+(z-lo)/(hi-lo)*530;
  const y=r=>82-(max?r/max:0)*44;
  return <figure className="fit-figure fit-residual"><svg viewBox="0 0 636 164" role="img" aria-label={ui(quantity+'预测偏差随测量位置的变化',quantity+' prediction residual by measurement position')}>
    <text x="62" y="25" >{ui('实测 − 预测','Measured − predicted')} · {quantity} / μm</text>
    {[-1,0,1].filter(sign=>max || sign===0).map(sign=><g key={sign}>
      <line x1="62" x2="592" y1={y(sign*max)} y2={y(sign*max)} stroke={sign?'#354957':'#a6bdc9'} strokeDasharray={sign?'2 4':undefined}/>
      <text x="55" y={y(sign*max)+4} textAnchor="end">{Number((scale*max*sign).toPrecision(3))}</text></g>)}
    {rows.map((p,i)=><circle key={i} cx={x(position(p))} cy={y(p.residual_mm)} r="4" fill={p.extrapolated?'#eeb57c':'#72d7ce'}>
      <title>z = {fmt(position(p))} mm · {fmt(scale*p.residual_mm)} μm</title></circle>)}
    <text x="62" y="149">{fmt(lo)} mm</text><text x="592" y="149" textAnchor="end">{fmt(hi)} mm</text>
  </svg><figcaption>{ui('零线上方表示实测光斑更宽。横轴沿用拟合的坐标基准。','Points above zero have a larger measured beam size. The horizontal axis uses fit coordinates.')}</figcaption></figure>;
}

export function HoldoutResult({item}) {
  const ui=useUiText(), errorText=useErrorText();
  const [all,setAll]=useState(false);
  const h=item.holdout;
  if(!h?.points?.length)return null;
  const requested=h.requested_positions_mm, additional=h.positions_mm.filter(z=>!requested.includes(z));
  const scored=h.status==='scored';
  return <section className="fit-holdout" aria-label={ui('留出位置的预测检验','Prediction check at held-out positions')}>
    <h4>{ui('留出位置的预测检验','Prediction check at held-out positions')}</h4>
    <p>{ui(`拟合选取 ${h.training_positions_mm.length} 个位置，同一组资料的另外 ${h.positions_mm.length} 个位置仅用于检验。`,`The fit uses ${h.training_positions_mm.length} positions. A further ${h.positions_mm.length} positions from the same dataset are held out for validation.`)}
      {scored?<>{ui('各位置等权的半径误差均方根为 ',' Radius RMSE with equal weight by position: ')}<strong>{fmt(h.station_rms_radius_mm*1000)} μm</strong>{ui('，单条读数的最大绝对半径误差为 ','; maximum absolute radius error for any reading: ')}{fmt(h.max_abs_radius_error_mm*1000)} μm{ui('。','.')}</>:ui('训练读数尚不能确定传播参数，留出读数已保留，预测及残差待定。',' The training readings do not determine the propagation parameters. Held-out readings are retained. Predictions and residuals are pending.')}</p>
    {additional.length>0 && <p>{ui('以下位置与所选位置共用采集标识，一并留出：','Additional held-out positions share an acquisition ID with the selected positions: ')}{additional.map(z=>fmt(z)).join(ui('、',', '))} mm{ui('。','.')}</p>}
    <details><summary>{ui('查看留出测点与残差','View held-out points and residuals')}</summary>
      {scored && <ResidualPlot points={h.points} holdout/>}
      <div className="fit-data-table" tabIndex={0} role="region" aria-label={ui('留出测点明细，可滚动','Held-out reading details, scrollable')}><table><caption>{ui('留出读数，残差按实测减预测计算','Held-out readings · measured minus predicted')}</caption>
        <thead><tr><th>z / mm</th><th>{ui('半径残差 / μm','Radius residual / μm')}</th><th>{ui('原始宽度','Original width')}</th><th>{ui('预测宽度','Predicted width')}</th><th>{ui('原件位置','Source location')}</th></tr></thead>
        <tbody>{(all?h.points:h.points.slice(0,25)).map((p,i)=>{
          const unit=(p.width_unit||item.source.width_unit)==='um'?'μm':'mm';
          const definition=translated(widthLabel,p.definition||item.source.width_definition,ui);
          const file=h.files?.find(f=>f.attachment_id===p.attachment_id);
          return <tr key={i}><td data-label="z / mm">{fmt(p.z_mm)}{p.extrapolated?ui(' · 外推',' · Extrapolated'):''}</td>
            <td data-label={ui('半径残差 / μm','Radius residual / μm')}>{scored?fmt(p.residual_mm*1000):ui('待定','Pending')}</td><td data-label={ui('原始宽度','Original width')}>{fmt(p.raw_width)} {unit} · {definition}</td>
            <td data-label={ui('预测宽度','Predicted width')}>{scored?fmt(p.predicted_width)+' '+unit:ui('待定','Pending')}</td>
            <td data-label={ui('原件位置','Source location')}>{file && <>{file.path} · </>}{p.row?ui('第 '+p.row+' 行','Row '+p.row):p.locator||'#'+p.reading_id}
              {p.acquisition_id && !file && <> · {p.acquisition_id}</>}</td></tr>;
        })}</tbody></table></div>
      {h.points.length>25 && <button type="button" onClick={()=>setAll(!all)}>{all?ui('收起其余留出读数','Show fewer held-out readings'):ui('查看全部 '+h.points.length+' 条留出读数','Show all '+h.points.length+' held-out readings')}</button>}
      <details><summary>{ui('核对采样分组与原件','Check acquisition groups and source files')}</summary>
        <p>{ui('参与拟合的位置为 ','Fit positions: ')}{h.training_positions_mm.map(z=>fmt(z)).join(ui('、',', '))} mm{ui(`。留出 ${h.points.length} 条读数，同位置的重复读数全部留出。`,`. ${h.points.length} readings were held out, including every repeat at those positions.`)}</p>
        {h.grouping_note && <p>{errorText(h.grouping_note)}</p>}
        {h.uncertainty_note && <p>{errorText(h.uncertainty_note)}</p>}
        {h.files?.map(f=><p key={f.attachment_id}>{f.path}<br/>SHA-256 · {f.sha256 || ui('未登记','Unrecorded')}</p>)}
      </details>
    </details>
  </section>;
}

export function FitCheckResult({item}) {
  const ui=useUiText(), errorText=useErrorText();
  const [all,setAll]=useState(false);
  const {check,metadata,source,points}=item;
  const used=check.counts.scored || 0;
  const peak=check.largest_error, unit=peak?.unit==='um'?'μm':'mm';
  const zRange=points.filter(p=>p.extrapolated).length;
  return <article className="beam-fit-result" aria-label={ui('已存拟合的测量对照','Compare measurements with saved fit')}>
    <h4>{ui('对照 #','Comparison #')}{item.id} · {ui(`${metadata.axis} 向`,`${metadata.axis} axis`)} · {metadata.conditions}</h4>
    <p>{ui(`预测取自拟合 #${check.reference_study_id}，拟合参数保持固定。${used} / ${points.length} 条读数计入误差。`,`Predictions use fixed parameters from fit #${check.reference_study_id}. ${used} of ${points.length} readings contribute to the error statistics.`)}
      {used>0 && <>{ui('全直径误差均方根为 ',' Full-diameter RMSE: ')}<strong>{fmt(check.diameter_rms_mm*1000)} μm</strong>{ui('，对应半径误差均方根为 ',' · equivalent radius RMSE: ')}{fmt(check.radius_rms_mm*1000)} μm{ui('。','.')}</>}</p>
    {check.forecast_id && <><p>{ui(`对照采用预测 #${check.forecast_id} 中已保存的数值。`,`Comparison uses saved values from prediction #${check.forecast_id}.`)}</p>{check.archive_evidence.map(f=><p key={f.attachment_id}>{f.path} · {translated({
      already_present:['保存预测时，案例已有同内容原件。','An identical source file was already present when the prediction was recorded.'],added_later:['对照原件在预测之后归档。','The source file for this comparison was added after the prediction.'],uncertain:['早期归档缺少校验值，原件先后关系待核对。','Earlier archives lack checksums, so source order needs verification.']},f.state,ui)}</p>)}</>}
    {used<points.length && <p>{ui('表内标出了重复使用的读数及仍需核对的原件位置。','The table identifies reused readings and source locations that need verification.')}</p>}
    {peak && <p>{ui('最大偏差在 ','Largest residual at ')}<strong>z = {fmt(peak.model_z_mm)} mm</strong>{ui('。',' · ')}{translated(widthLabel,peak.definition,ui)}{ui('实测 ',' measured ')}{fmt(peak.raw_width)} {unit}{ui('，预测 ','. Predicted ')}{fmt(peak.predicted_width)} {unit}{ui('，相差 ','. Residual ')}{fmt(peak.width_residual)} {unit}{ui('。','.')}</p>}
    {check.scored_positions<used && <p>{ui(`${check.scored_positions} 个不同位置有 ${used} 条读数。误差均方根按读数等权，重复采样的位置占有较多权重。`,`${used} readings span ${check.scored_positions} positions. RMSE weights each reading equally, so repeated positions carry more weight.`)}</p>}
    {zRange>0 && <p className="beam-fit-caution">{ui(`${zRange} 条读数落在原拟合采样范围外，采用外推值。`,`${zRange} readings lie outside the original fit range and use extrapolated predictions.`)}</p>}
    {check.fit_warnings.map(w=><p className="beam-fit-caution" key={w}>{errorText(w)}</p>)}
    {!!check.unverified_conditions?.length && <p className="beam-fit-caution">{ui('宽度残差按所填实验配准计算。尚未核实的测量条件：','Width residuals use the supplied registration. Unverified measurement conditions: ')}{check.unverified_conditions.map(errorText).join(ui('、',', '))}</p>}
    <ResidualPlot points={points}/>
    <div className="fit-data-table"><table><caption>{ui('按仪器宽度口径比较','Compare using the instrument’s width definition')}</caption><thead><tr>
      <th>{ui('原件位置','Source location')}</th><th>{ui('拟合 z / mm','Fit z / mm')}</th><th>{ui('仪器读数','Instrument reading')}</th><th>{ui('预测','Prediction')}</th><th>{ui('实测 − 预测','Measured − predicted')}</th><th>{ui('用途','Use')}</th></tr></thead><tbody>
      {points.slice(0,all?points.length:25).map((p,i)=>{
        const unit=(p.width_unit||source.width_unit)==='um'?'μm':'mm';
        const definition=p.definition||source.width_definition;
        const instrument=translated(widthLabel,definition,ui);
        return <tr key={i}><td>{p.row?ui('第 '+p.row+' 行','Row '+p.row):p.locator} · {instrument}</td><td>{fmt(p.model_z_mm)}{p.extrapolated?ui(' · 外推',' · Extrapolated'):''}</td>
          <td>{fmt(p.raw_width)} {unit}</td><td>{fmt(p.predicted_width)} {unit}</td><td>{fmt(p.width_residual)} {unit}</td><td>{translated(useLabels,p.use,ui)}</td></tr>;
      })}</tbody></table></div>
    {points.length>25 && <button type="button" onClick={()=>setAll(!all)}>{all?ui('收起其余读数','Show fewer readings'):ui('查看全部 '+points.length+' 条','Show all '+points.length+' readings')}</button>}
    <details><summary>{ui('对齐依据与原件','Registration basis and source files')}</summary>
      <p>{ui('拟合坐标 = 新读数坐标','Fit coordinate = new reading coordinate')} + ({fmt(check.z_offset_mm)} mm){ui('。','. ')}{check.registration_note}</p>
      <p>{ui('拟合基准','Fit reference')} · {check.reference_metadata.reference} · {check.reference_metadata.conditions}</p>
      <p>{ui('新读数基准','New reading reference')} · {metadata.reference} · {metadata.wavelength_nm} nm · n = {metadata.medium_n}</p>
      {[[ui('拟合用原件','Fit source files'),check.reference_metadata],[ui('对照用原件','Comparison source files'),metadata]].map(([label,m])=><div key={label}>
        {m.files.map(f=><p key={f.attachment_id}>{label} · {f.path}<br/>SHA-256 · {f.sha256}</p>)}</div>)}
    </details>
  </article>;
}
