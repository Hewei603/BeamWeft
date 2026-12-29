import React, { useEffect, useState } from 'react';
import {useParams} from 'react-router-dom';
import {useErrorText,useUiText} from '../LanguageContext';
import { workbenchApi } from '../api/workbench';
import { FilePreview } from './CaseFiles';
import { FitCheckResult, HoldoutResult, PredictAt, PredictedWidths } from './BeamFitCheck';
import {studySpecText} from './studyTerms';
import {omittedStationText} from './beamWidths';
import './BeamStudy.css';

const valueText = (v, digits=5) => Number.isFinite(v) ? String(Number(v.toPrecision(digits))) : '—';
const rmsText = (v,ui) => v < 1e-6 ? ui('小于 0.001 μm',' < 0.001 μm') : ui('为 ',' = ')+valueText(v*1000)+' μm';
const units = {mm:'mm', cm:'cm', um:'μm', m:'m'};
const widths = (key,ui)=>({diameter_1e2:ui('1/e² 全直径','1/e² full diameter'), radius_1e2:ui('1/e² 半径','1/e² radius'), d4sigma_diameter:ui('D4σ 二阶矩全直径','D4σ second-moment diameter')})[key] || key;

function FitPlot({points, fit, model, holdout}) {
  const ui=useUiText();
  const training=points.map(p=>p.z_mm), checked=holdout?.points || [];
  const trainLeft=Math.min(...training), trainRight=Math.max(...training);
  const z = [...training,...checked.map(p=>p.z_mm)];
  const left = Math.min(...z), right = Math.max(...z);
  const lowX=62, highX=651, lowY=144, highY=19;
  const maximum=Math.max(...points.map(p=>Math.max(p.radius_mm,p.fit_radius_mm,p.model_radius_mm||0)),
    ...checked.map(p=>Math.max(p.radius_mm,p.predicted_radius_mm))) * 1.06;
  const x = v=>lowX+(v-left)/(right-left)*(highX-lowX);
  const y = v=>lowY-v/maximum*(lowY-highY);
  const curve=(parameters,start=trainLeft,end=trainRight)=>Array.from({length:121}, (_,i)=>{
    const at=start+(end-start)*i/120;
    const radius=Math.hypot(parameters.waist_radius_mm,parameters.divergence_half_angle_rad*(at-parameters.waist_z_mm));
    return [x(at),y(radius)].join(',');
  }).join(' ');
  return <figure className="fit-figure"><svg viewBox="0 0 684 184" role="img" aria-label={ui('选定测点的半径与拟合曲线','Measured radii and fitted curve')}>
    {[0,.5,1].map(f=><g key={f}><line x1={lowX} x2={highX} y1={y(f*maximum)} y2={y(f*maximum)} stroke="#38505b"/>
      <text x={lowX-5} y={y(f*maximum)+4} textAnchor="end">{valueText(f*maximum*1000,3)}</text></g>)}
    {[0,.5,1].map(f=><text key={f} x={x(left+f*(right-left))} y="164" textAnchor="middle">{valueText(left+f*(right-left),4)}</text>)}
    {model && <polyline points={curve(model)} stroke="#c2a8ee" strokeWidth="2" strokeDasharray="6 4" fill="none"/>}
    <polyline points={curve(fit)} stroke="#67cfc2" strokeWidth="2.5" fill="none"/>
    {[[left,trainLeft],[trainRight,right]].filter(([a,b])=>a<b).map(([a,b])=><polyline key={a} points={curve(fit,a,b)}
      stroke="#67cfc2" strokeWidth="2" strokeDasharray="3 4" fill="none"/>)}
    {points.map((p,i)=><circle key={i} cx={x(p.z_mm)} cy={y(p.radius_mm)} r="3.2" fill="#f6b079"><title>z {valueText(p.z_mm)} mm · {valueText(p.radius_mm*1000)} μm</title></circle>)}
    {checked.map((p,i)=><path key={i} transform={`translate(${x(p.z_mm)} ${y(p.radius_mm)})`} d="M0 -4.5L4.5 0 0 4.5 -4.5 0Z"
      fill="#0f1c26" stroke="#c3d6ff" strokeWidth="1.8"><title>{ui('留出','Held out')} · z {valueText(p.z_mm)} mm · {ui('实测','Measured')} {valueText(p.radius_mm*1000)} μm</title></path>)}
    <text x={lowX} y="13">{ui('半径 / μm','Radius / μm')}</text><text x={highX} y="181" textAnchor="end">{ui('位置 / mm','Position / mm')}</text>
  </svg><figcaption>{ui('橙色圆点参与拟合，实线显示拟合曲线。','Orange points are included in the fit. The solid line shows the fitted curve.')}{checked.length>0 && ui('空心菱形是留出读数。',' Hollow diamonds show held-out readings.')}{(left<trainLeft || right>trainRight) && ui('青色点线是采样区间外的外推。',' The dotted cyan line is the extrapolation outside the sampling range.')}{model && ui('紫色虚线是这个版本的工程预测。',' The purple dashed line shows the prediction from this project revision.')}</figcaption></figure>;
}

const kindName = type => ({beam_caustic_check:'对照',beam_caustic_prediction:'预测',beam_width_summary:'重复测量'})[type] || '拟合';

function RepeatReadings({stats}) {
  const ui=useUiText();
  const [expanded,setExpanded]=useState(false);
  if (!stats) return null;
  if (!stats.repeated_positions) return <p>{ui('每个位置只有一次读数，同位置的波动还需重复测量。','Each position has one reading. Repeat measurements at the same position to quantify variation.')}</p>;
  return <section aria-label={ui('同位置重复读数','Repeated readings at the same position')}><p>{ui(`${stats.repeated_positions} 个位置有重复读数。合并的组内标准差为 `,`${stats.repeated_positions} positions have repeated readings. Pooled within-position standard deviation: `)}<strong>{valueText(stats.pooled_within_sd_mm*1000)} μm</strong>{ui('（半径）。',' (radius).')}
    {stats.station_mean_fit_rms_mm!=null && <>{ui('各位置平均半径与拟合曲线的均方根差',' RMS difference between mean radii by position and the fitted curve')}{rmsText(stats.station_mean_fit_rms_mm,ui)}{ui('。','.')}</>}</p>
    <details onToggle={e=>{if(e.target===e.currentTarget)setExpanded(e.currentTarget.open);}}><summary>{ui('查看各位置的重复读数','View repeated readings by position')}</summary>
      {expanded && <div className="fit-data-table"><table><caption>{ui('同一轴向位置所报半径的样本标准差','Sample standard deviation of the reported radius at each axial position')}</caption>
        <thead><tr><th>{ui('位置 / mm','Position / mm')}</th><th>{ui('读数个数','Number of readings')}</th><th>{ui('平均半径 / μm','Mean radius / μm')}</th><th>{ui('标准差 / μm','Standard deviation / μm')}</th></tr></thead>
        <tbody>{stats.stations.map(row=><tr key={row.z_mm}><td>{valueText(row.z_mm)}</td><td>{row.count}</td>
          <td>{valueText(row.mean_radius_mm*1000)}</td><td>{valueText(row.sample_sd_mm*1000)}</td></tr>)}</tbody></table>
        <p>{ui(`合并统计共 ${stats.degrees_of_freedom} 个组内自由度。`,`Pooled within-position degrees of freedom: ${stats.degrees_of_freedom}.`)}{stats.station_mean_fit_rms_mm!=null && <>{ui('各位置等权时，平均半径的 R² 为 ',' With equal weight by position, R² for mean radii is ')}{valueText(stats.r_squared_station_mean_radius)}{ui('，单条半径读数的 R² 为 ',' and R² for individual readings is ')}{valueText(stats.r_squared_individual_radius)}{ui('。','.')}</>}</p>
        {stats.station_mean_fit_rms_mm!=null && <p>{ui('组内离散超过所选测点半径总变差的 2% 时，工作台提示单次读数可能偏离。实验所需的绝对精度还取决于用途和标定。','Within-position variation above 2% of the total radius variation triggers a warning about single readings. Required absolute accuracy depends on the experiment and calibration.')}</p>}</div>}</details>
  </section>;
}

function OriginalWidths({item}) {
  const ui=useUiText();
  const [all,setAll]=useState(false);
  const {metadata,source,points,fit}=item;
  return <>{metadata.files.map(f=><p key={f.attachment_id}>{f.path} · SHA-256 {f.sha256}</p>)}
    {source.kind==='table' && <p>{source.sheet || ui('文本表格','Text table')} · {ui(`位置第 ${source.position_column} 列`,`Position column ${source.position_column}`)} ({units[source.z_unit]}) · {ui(`宽度第 ${source.width_column} 列`,`Width column ${source.width_column}`)} ({units[source.width_unit]}, {widths(source.width_definition,ui)})</p>}
    {item.duplicate_readings?.length>0 && <p>{ui('已合并对同一原读数的重复引用：','Merged duplicate references to the same reading: ')}{item.duplicate_readings.map(row=>'#'+row.reading_id+ui(' 与 #',' and #')+row.counted_reading_id).join(ui('、',', '))}{ui('。','.')}</p>}
    <div className="fit-data-table"><table><caption>{item.holdout?ui('参与拟合的读数及换算结果','Fit readings and converted widths'):ui('各测点的原始宽度与换算结果','Original and converted widths by position')}</caption><thead><tr><th>{ui('来源','Source')}</th><th>{ui('仪器宽度','Instrument width')}</th><th>{ui('位置 / mm','Position / mm')}</th><th>{ui('半径 / μm','Radius / μm')}</th>{fit && <th>{ui('实测减拟合 / μm','Measured minus fitted / μm')}</th>}</tr></thead>
      <tbody>{(all?points:points.slice(0,25)).map((p,i)=><tr key={i}><td>{p.row?ui('第 '+p.row+' 行','Row '+p.row):'#'+p.reading_id+' · '+p.locator}</td>
        <td>{valueText(p.raw_width,8)} {units[p.width_unit||source.width_unit]} · {widths(p.definition||source.width_definition,ui)}</td>
        <td>{valueText(p.z_mm)}</td><td>{valueText(p.radius_mm*1000)}</td>{fit && <td>{valueText(p.residual_mm*1000)}</td>}</tr>)}</tbody></table></div>
    {points.length>25 && <button type="button" onClick={()=>setAll(!all)}>{all?ui('收起其余读数','Show fewer readings'):ui(`查看全部 ${points.length} 条`,`Show all ${points.length} readings`)}</button>}</>;
}

export function FitOriginRecord({origin, prefix}) {
  const ui=useUiText(), errorText=useErrorText();
  const {id:caseId} = useParams();
  const [open,setOpen] = useState(false);
  const [attempt,setAttempt] = useState(0);
  const [result,setResult] = useState(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    workbenchApi.readBeamStudies(caseId, origin.study_id).then(item => {
      if (!item.fit || (origin.study_key && item.study_key !== origin.study_key) ||
          item.metadata.axis !== origin.measured_axis || item.metadata.width_basis !== origin.width_basis ||
          item.metadata.wavelength_nm !== origin.wavelength_nm || (origin.medium_n != null && item.metadata.medium_n !== origin.medium_n)) throw Error('工程中的拟合引用与当前案例记录不符，请核对原件。');
      if (active) setResult({item});
    }).catch(cause => { if (active) setResult({error:cause}); });
    return () => { active=false; };
  }, [caseId, origin, open, attempt]);
  return <details className="fit-source-record" onToggle={event => { if(event.target===event.currentTarget)setOpen(event.currentTarget.open); }}>
    <summary>{prefix}{ui('源自实测拟合 #','From measured fit #')}{origin.study_id}</summary>
    <p>{ui(`原测量 ${origin.measured_axis} 向，源面 z = ${origin.coordinate_mm} mm，波长 ${origin.wavelength_nm} nm。`,`Measured axis: ${origin.measured_axis}. Source plane z = ${origin.coordinate_mm} mm. Wavelength: ${origin.wavelength_nm} nm. `)}{origin.registration}</p>
    {origin.medium_n != null && <p>{ui(`测量介质 n = ${origin.medium_n}。以垂轴平面折射到空气，接入处的束宽连续，空气侧曲率为介质侧曲率除以 n。`,`Measurement medium n = ${origin.medium_n}. At the plane orthogonal to the axis, beam width is continuous across the interface. The radius of curvature in air is the in-medium value divided by n.`)}</p>}
    <p>{ui(`接入时半径 ${valueText(origin.radius_mm,6)} mm，等效 M² = ${valueText(origin.m2,6)}。宽度拟合描述光斑传播，复振幅与指向还需单独测量。`,`Coupling-plane radius: ${valueText(origin.radius_mm,6)} mm. Equivalent M² = ${valueText(origin.m2,6)}. Width fitting gives beam propagation. Complex amplitude and pointing require separate measurements.`)}</p>
    {origin.warnings.map(w=><p key={w}>{errorText(w)}</p>)}
    {open && (result?.item ? <><HoldoutResult item={result.item}/><OriginalWidths item={result.item}/></> : result?.error ?
      <p role="alert">{errorText(result.error)} <button type="button" onClick={()=>{setResult(null);setAttempt(n=>n+1);}}>{ui('重读原始拟合','Reload original fit')}</button></p> :
      <p role="status">{ui('正在读取这份拟合的原始测点…','Loading the original fit readings…')}</p>)}
  </details>;
}

export function StudyResult({item,caseId,onForecast,onUseFit}) {
  const ui=useUiText(), errorText=useErrorText();
  if(item.check) return <FitCheckResult item={item}/>;
  if(item.predictions) return <PredictedWidths result={item}/>;
  if(!item.fit) return <><p role="status">{errorText(item.message)}</p>{item.repeatability && <article aria-label={ui('已保存的光斑重复测量','Saved repeated beam-width measurements')}>
    <h4>{ui('分析 #','Analysis #')}{item.id} · {item.metadata.conditions} · {ui(`${item.metadata.axis} 向`,`${item.metadata.axis} axis`)}</h4><HoldoutResult item={item}/><RepeatReadings stats={item.repeatability}/>
    <details><summary>{ui('核对原始读数','Check original readings')}</summary><OriginalWidths item={item}/></details></article>}</>;
  const {fit,metadata,points}=item;
  const range=fit.leave_one_position_out_z_mm;
  const comparison=item.comparison, next=comparison?.next_plane;
  return <article className="beam-fit-result" aria-label={ui('光斑拟合结果','Beam fit results')}>
    <h4>{ui('分析 #','Analysis #')}{item.id} · {metadata.conditions} · {ui(`${metadata.axis} 向`,`${metadata.axis} axis`)}</h4>
    <p>{metadata.reference} · {metadata.wavelength_nm==null?ui('波长待补','Wavelength missing'):metadata.wavelength_nm+' nm'} · {metadata.medium_n==null?ui('折射率待补','Refractive index missing'):'n = '+metadata.medium_n} · {ui(`${fit.distinct_positions} 个测量位置`,`${fit.distinct_positions} measurement positions`)}</p>
    <p><strong>{fit.bracketed?ui('拟合束腰','Fitted waist'):ui('区间外的束腰估计','Waist estimated outside the sampling range')} z = {valueText(fit.waist_z_mm)} mm</strong>{ui('，半径 ',' · Radius ')}{valueText(fit.waist_radius_mm*1000)} μm{ui('。发散半角 ','. Divergence half-angle ')}{valueText(fit.divergence_half_angle_rad*1000)} mrad{ui('。','.')}{fit.bpp_mm_mrad!=null && <>{ui('束腰半径与发散半角乘积 ',' Beam parameter product ')}{valueText(fit.bpp_mm_mrad)} mm·mrad{ui('。','.')}</>}
      {fit.m2!=null && <>{metadata.width_basis==='second_moment'?ui('二阶矩 M²','Second-moment M²'):ui('按高斯口径估算的等效 M²','Gaussian-width equivalent M²')} = {valueText(fit.m2)}{ui('。','.')}</>}</p>
    {fit.warnings.map(w=><p className="beam-fit-caution" key={w}>{errorText(w)}</p>)}{fit.next_steps.map(v=><p key={v}>{errorText(v)}</p>)}
    <FitPlot points={points} fit={fit} model={comparison?.model} holdout={item.holdout}/>
    <HoldoutResult item={item}/>
    <RepeatReadings stats={fit.repeatability}/>
    {onUseFit && <button type="button" className="btn btn-secondary" onClick={()=>onUseFit(item.id)}>{ui('将这份拟合带入光路','Use this fit in the optical path')}</button>}
    {caseId && <PredictAt caseId={caseId} study={item} onSaved={onForecast}/>}
    <p>{ui('半径残差均方根','Radius RMSE')}{rmsText(fit.radius_rms_mm,ui)}{ui('。','.')}{range && <>{ui(`逐个去掉一个测量位置并重新拟合，${fit.tested_omissions} 次中有 ${fit.valid_omissions} 次得到物理解，束腰范围 `,` Leaving out one position at a time gives ${fit.valid_omissions} physical solutions in ${fit.tested_omissions} refits. Waist position range: `)}{valueText(range[0])===valueText(range[1])?`≈ ${valueText(range[0])}`:`${valueText(range[0])}–${valueText(range[1])}`} mm{ui('。','.')}</>}</p>
    {comparison && <section aria-label={ui('对照版本模型','Compare with the project model')}><h4>{ui('工程模型能解释这组读数吗？','Can the project model explain these readings?')}</h4>
      {comparison.nominal_rms_mm!=null && <><p>{ui('按原坐标和标定比较，半径误差均方根','Using the original coordinates and calibration, radius RMSE')}{rmsText(comparison.nominal_rms_mm,ui)}{ui('。','.')}</p>
        <p>{ui('若只改变横向标定，模型半径乘以 ','With the model radii scaled by ')}{valueText(comparison.width_scale)}{ui('，剩余误差',', remaining RMSE')}{rmsText(comparison.scale_rms_mm,ui)}{ui('。','.')}</p>
        {comparison.shift_rms_mm!=null && <p>{ui('若只改变位置基准，把模型坐标取为读数位置加 ','Offsetting the model coordinates by ')}{valueText(comparison.aligned_waist_shift_mm)} mm{ui('，两处束腰对齐，剩余误差',' aligns the waist positions. Remaining RMSE')}{rmsText(comparison.shift_rms_mm,ui)}{ui('。','.')}</p>}</>}
      {comparison.message && <p>{errorText(comparison.message)}</p>}
      {next && <p>{ui('可复核 z = ','Candidate verification at z = ')}<strong>{valueText(next.z_mm)} mm</strong>{ui(` 附近是未测区间的中点。两种解释分别预测 ${valueText(next.scale_radius_mm*1000)} 和 ${valueText(next.shift_radius_mm*1000)} μm，相差 ${valueText(next.difference_mm*1000)} μm。请对照仪器重复性和该截面的观测条件。`, `, the midpoint of a gap in the measurements. The two explanations predict ${valueText(next.scale_radius_mm*1000)} and ${valueText(next.shift_radius_mm*1000)} μm, a difference of ${valueText(next.difference_mm*1000)} μm. Check instrument repeatability and measurement conditions at this plane.`)}</p>}
    </section>}
    <details><summary>{ui('核对原数与拟合依据','Check source values and fit basis')}</summary>
      {fit.leave_one_position_out && Object.keys(fit.leave_one_position_out).length>0 && <div className="fit-data-table"><table>
        <caption>{ui('每次少用一个测量位置时，拟合结果的变化范围','Fit range when leaving out one measurement position at a time')}</caption>
        <thead><tr><th>{ui('量','Quantity')}</th><th>{ui('最低值','Minimum')}</th><th>{ui('此时略去的位置 / mm','Omitted position / mm')}</th><th>{ui('最高值','Maximum')}</th><th>{ui('此时略去的位置 / mm','Omitted position / mm')}</th></tr></thead>
        <tbody>{[['waist_z_mm','束腰位置 / mm',1],['waist_radius_mm','束腰半径 / μm',1000],
          ['divergence_half_angle_rad','发散半角 / mrad',1000],['bpp_mm_mrad','束腰半径 × 发散半角 / mm·mrad',1]].map(([key,label,scale])=>{
            const r=fit.leave_one_position_out[key];
            return r && <tr key={key}><td>{studySpecText(ui,label)}</td><td>{valueText(r.min*scale)}</td><td>{omittedStationText(r,'min',scale,ui,valueText)}</td>
              <td>{valueText(r.max*scale)}</td><td>{omittedStationText(r,'max',scale,ui,valueText)}</td></tr>;
          })}</tbody></table></div>}
      <p>{ui('计算时各位置等权，最小化实测半径与模型半径的平方差。','The fit minimizes squared radius errors with equal weight at each position.')}{fit.squared_radius_m2!=null && <>{ui(`如果先平方半径再拟合，传播因子为 ${valueText(fit.squared_radius_m2)}。两种结果的差异表明估计对误差口径有多敏感。`,` Fitting the squared radii gives a propagation factor of ${valueText(fit.squared_radius_m2)}. Their difference measures sensitivity to the choice of residual.`)}</>}</p>
      <p>{ui('坐标零点的整体偏移会等量移动所报束腰。仪器的宽度标定比例会同时改变半径和发散角。区分这两项需要独立的位置基准和横向标定。','An offset of the coordinate origin shifts the reported waist by the same amount. The instrument’s width scale changes both radius and divergence. Independent position and transverse calibration are needed to distinguish them.')}</p>
      <OriginalWidths item={item}/>
    </details>
  </article>;
}

function TableMapping({files,form,set}) {
  const q=useUiText();
  const [preview,setPreview]=useState(false);
  const file=files.find(f=>f.id===Number(form.attachment_id));
  const workbook=/\.xls[xm]$/i.test(file?.filename||'');
  const field=(key,label,options)=><label>{label}<select aria-label={label} required value={form[key]} onChange={e=>set(key,e.target.value)}>
    <option value="">{q('请选择','Select')}</option>{Object.entries(options).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>;
  const number=(key,label,props={})=><label>{label}<input type="number" min="1" required value={form[key]} onChange={e=>set(key,e.target.value)} {...props}/></label>;
  return <>
    <div className="beam-fit-fields"><label>{q('仪器原件','Original instrument file')}<select aria-label={q('仪器原件','Original instrument file')} required value={form.attachment_id} onChange={e=>set('attachment_id',e.target.value)}><option value="">{q('选择数据文件','Select a data file')}</option>
      {files.map(f=><option value={f.id} key={f.id}>{f.relative_path||f.filename}</option>)}</select></label>
      {file && (workbook?<label>{q('工作表名','Worksheet name')}<input required value={form.sheet} onChange={e=>set('sheet',e.target.value)}/></label>:field('delimiter',q('分隔符','Delimiter'),{comma:q('逗号','Comma'),tab:q('制表符','Tab'),semicolon:q('分号','Semicolon'),whitespace:q('连续空白','Whitespace'),single:q('单列原值','Single column')}))}</div>
    {!file && <p role="status">{q('先选择已归档的数据文件，再核对位置列、宽度列和单位。接受 CSV、TSV、TXT、XLSX/XLSM 表格；图片和 PDF 中的读数需先记录成表格。','Select an archived data file, then check the position and width columns and units. CSV, TSV, TXT and XLSX/XLSM tables are supported. Transcribe image or PDF readings into a table first.')}</p>}
    {file && <>
    {file && <button type="button" className="btn btn-secondary" onClick={()=>setPreview(!preview)}>{preview?q('收起表格','Hide table'):q('查看原始表格','View original table')}</button>}
    {preview && file && <FilePreview key={file.id} file={file}/>}
    <p className="field-note">{q('预填按“第 1 行为表头、第 1 列为位置、第 2 列为宽度”。请先查看原件并核对；宽度定义、单位、方向与工况须按测量填写。','Defaults assume a header in row 1, position in column 1 and width in column 2. Check the original first, and enter the measured width definition, units, axis and conditions.')}</p>
    <div className="beam-fit-fields">{number('first_row',q('数据起始行','First data row'))}{number('last_row',q('末行（可留空）','Last row (optional)'),{required:false})}
      {number('position_column',q('位置列序号','Position column'))}{field('z_unit',q('位置单位','Position unit'),units)}{number('width_column',q('宽度列序号','Width column'))}
      {field('width_unit',q('宽度单位','Width unit'),{um:'μm',mm:'mm'})}{field('width_definition',q('仪器宽度定义','Instrument width definition'),{diameter_1e2:q('1/e² 全直径','1/e² diameter'),radius_1e2:q('1/e² 半径','1/e² radius'),d4sigma_diameter:q('D4σ 二阶矩全直径','D4σ second-moment diameter')})}
      {field('decimal_mark',q('原表小数符号','Decimal separator'),{'.':q('点（1.25）','Point (1.25)'),',':q('逗号（1,25）','Comma (1,25)')})}
      {number('acquisition_column',q('采集标识列（可留空）','Acquisition ID column (optional)'),{required:false,max:16384,placeholder:q('如逐次取像的文件名列','For example, the image filename column')})}
      {field('axis',q('测量方向','Measured axis'),{X:'X',Y:'Y',T:'T',S:'S'})}{number('wavelength_nm',q('真空波长 / nm','Vacuum wavelength / nm'),{required:false,min:0,step:'any',placeholder:q('求 M² 时填写','Required for M²')})}
      {number('medium_n',q('该波长下的折射率','Refractive index at this wavelength'),{required:false,min:1,max:5,step:'any',placeholder:q('求 M² 时填写','Required for M²')})}
      <label>{q('坐标零点和正方向','Coordinate origin and positive direction')}<input required placeholder={q('如透镜后表面，沿传播方向为正','For example, rear lens surface; positive along propagation')} value={form.reference} onChange={e=>set('reference',e.target.value)}/></label>
      <label>{q('测量批次与工况','Measurement batch and conditions')}<input required value={form.conditions} onChange={e=>set('conditions',e.target.value)}/></label></div>
    <label className="fit-checkbox"><input type="checkbox" checked={form.homogeneous_interval} required onChange={e=>set('homogeneous_interval',e.target.checked)}/>{q('所选行来自同一工况、同一束光和固定测量方向，测点间为连续均匀介质。','Selected rows describe one beam, axis and operating condition, with a continuous homogeneous medium between measurement positions.')}</label>
    <p className="field-note">{q('波长与折射率只在求 M² 时填写；留空仍可拟合几何传播。更多位置和跨束腰采样有助于检验拟合是否可靠。','Wavelength and refractive index are needed for M²; geometric propagation can be fitted without them. More positions, including both sides of the waist, help assess reliability.')}</p>
    </>}
  </>;
}

const initial={attachment_id:'',sheet:'',delimiter:'comma',decimal_mark:'.',acquisition_column:'',first_row:2,last_row:'',position_column:1,width_column:2,z_unit:'mm',
  width_unit:'',width_definition:'',axis:'',wavelength_nm:'',medium_n:'',reference:'',conditions:'',homogeneous_interval:false};

export default function BeamStudy({caseId,files=[],readings,revision,disabled=false,refreshToken,onUseFit,onAddFiles}) {
  const q=useUiText(), errorText=useErrorText();
  const [open,setOpen]=useState(false), [form,setForm]=useState(initial), [axis,setAxis]=useState('tangential');
  const [fitId,setFitId]=useState(''),[registration,setRegistration]=useState(''),[offset,setOffset]=useState('0');
  const [selected,setSelected]=useState([]), [history,setHistory]=useState([]), [item,setItem]=useState(null);
  const [heldPositions,setHeldPositions]=useState('');
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [historyError,setHistoryError]=useState(''), [generation,refresh]=useState(0);
  useEffect(()=>{
    if(!open)return;
    let live=true;
    workbenchApi.readBeamStudies(caseId).then(data=>{if(live){setHistory(data);setHistoryError('');}}).catch(e=>{if(live)setHistoryError(e);});
    return ()=>{live=false;};
  },[caseId,open,generation,refreshToken]);
  const tables=files.filter(f=>/\.(csv|tsv|txt|xlsx|xlsm)$/i.test(f.filename) || f.read_mode==='archive' || (f.read_mode==='text' && !/\.(pdf|md|json)$/i.test(f.filename)));
  const references=history.filter(h=>['beam_caustic_study','beam_caustic_prediction'].includes(h.type));
  const hasSource=Boolean(readings || tables.some(file=>file.id===Number(form.attachment_id)));
  const missing=readings?[]:[!form.attachment_id&&q('仪器原件','original file'),/\.xls[xm]$/i.test(tables.find(file=>file.id===Number(form.attachment_id))?.filename || '')&&!form.sheet.trim()&&q('工作表名','worksheet name'),
    !form.width_unit&&q('宽度单位','width unit'),!form.width_definition&&q('宽度定义','width definition'),!form.axis&&q('测量方向','measured axis'),!form.reference.trim()&&q('坐标基准','coordinate reference'),!form.conditions.trim()&&q('批次与工况','batch and conditions'),!form.homogeneous_interval&&q('均匀传播区间确认','homogeneous interval confirmation')].filter(Boolean);
  function edit(key,value) {
    if(key==='attachment_id')setHeldPositions('');
    setForm(old=>{
      if(key==='attachment_id') {
        const file=tables.find(f=>f.id===Number(value));
        return {...initial,attachment_id:value,delimiter:/\.tsv$/i.test(file?.filename)?'tab':'comma'};
      }
      return {...old,[key]:value};
    });
    setItem(null);setError('');
  }
  async function request(action) {
    setBusy(true);setError('');
    try {const next=await action();setItem(next);if(next.id)refresh(n=>n+1);}
    catch(e){setItem(null);setError(e);} finally{setBusy(false);}
  }
  const analyze=event=>{
    event.preventDefault();
    const source=readings ? {kind:'registered',revision_id:revision,reading_ids:selected,axis} : {...form,kind:'table'};
    if(!readings){
      for(const k of ['attachment_id','first_row','last_row','position_column','width_column','acquisition_column','wavelength_nm','medium_n'])
        source[k]=source[k]===''?null:Number(source[k]);
    }
    let holdout;
    if(!fitId && heldPositions.trim()){
      const values=heldPositions.trim().split(/[\s,，;；]+/).filter(Boolean).map(Number);
      if(!values.length || values.some(v=>!Number.isFinite(v))){
        setError('invalid_holdout_positions');return;
      }
      const toMM=readings?1:({mm:1,cm:10,um:.001,m:1000})[source.z_unit];
      holdout={positions_mm:[...new Set(values.map(v=>v*toMM))]};
    }
    request(()=>workbenchApi.runBeamStudy(caseId,source,fitId?{study_id:Number(fitId),note:registration.trim(),z_offset_mm:Number(offset)}:undefined,holdout));
  };
  return <details className="beam-study" onToggle={event=>{if(event.target===event.currentTarget)setOpen(event.currentTarget.open);}}>
    <summary>{readings?q('比较多个观察面的测量','Compare measurements at observation planes'):q('用原件拟合光斑传播','Fit beam propagation from original data')}</summary>
    {open && <>
    {!readings && !tables.length && <section aria-label={q('拟合前需要的数据','Data required before fitting')}><h3>{q('先归档光斑测量表','Archive a beam measurement table first')}</h3>
      <p>{q('需要同一工况下的位置列与光斑宽度列，支持 CSV、TSV、TXT、XLSX/XLSM。请保留单位、半径或直径定义、测量方向与坐标零点。图片和 PDF 可先归档，再将可核对的读数整理成表格。','Provide position and beam-width columns from one operating condition in CSV, TSV, TXT or XLSX/XLSM. Keep units, radius/diameter definition, measured axis and coordinate origin. Images and PDFs can be archived first, then their verifiable readings transcribed into a table.')}</p>
      {onAddFiles && <button type="button" className="btn btn-primary" onClick={onAddFiles}>{q('去归档测量文件','Archive measurement files')}</button>}</section>}
    {(readings || tables.length>0) && <form onSubmit={analyze}><fieldset disabled={busy || disabled}>
      {references.length>0 && <label>{q('计算依据','Calculation basis')}<select aria-label={q('计算依据','Calculation basis')} value={fitId}
        onChange={e=>{setFitId(e.target.value);setItem(null);setRegistration('');setOffset('0');}}>
        <option value="">{q('从所选读数拟合','Fit selected readings')}</option>{references.map(h=>
          <option value={h.id} key={h.id}>{q('沿用'+kindName(h.type),'Reuse '+({beam_caustic_check:'comparison',beam_caustic_prediction:'prediction',beam_width_summary:'repeat readings'}[h.type] || 'fit'))} #{h.id} · {h.conditions} · {h.axis}</option>)}</select></label>}
      {readings ? <><p>{q('选用本版本中同一光束、同一方向和同一工况的读数。每个位置可以有多次测量。','Use readings from this revision for the same beam, axis and operating condition. Each position may have repeated readings.')}</p>
        <label>{q('拟合方向','Fit axis')}<select aria-label={q('拟合方向','Fit axis')} value={axis} onChange={e=>{setAxis(e.target.value);setSelected([]);setItem(null);}}>
          <option value="tangential">T</option><option value="sagittal">S</option></select></label>
        <div className="fit-checklist">{readings.filter(r=>r.revision_id===revision && r[axis]!=null).map(r=><label key={r.id} className="fit-checkbox">
          <input type="checkbox" checked={selected.includes(r.id)} onChange={e=>{setSelected(old=>e.target.checked?[...old,r.id]:old.filter(id=>id!==r.id));setItem(null);}}/>
          #{r.id} · {r.conditions} · z {valueText(r.z_mm)} mm · {r.source_path} · {r.locator}</label>)}</div>
      </> : <TableMapping files={tables} form={form} set={edit}/>}
      {hasSource && !fitId && <details className="fit-holdout-edit"><summary>{q('保留部分位置检验预测','Hold out positions to check predictions')}{heldPositions.trim()?q(' · 已指定位置',' · positions specified'):''}</summary>
        <p>{q('填写只用于检验的轴向位置。其余位置用于拟合。同一位置的重复测量会一起留出。','Enter axial positions used only for validation. Other positions are fitted; repeated measurements at a held-out position are kept together.')}</p>
        <div className="beam-fit-fields"><label>{q('留出位置','Holdout positions')} / {readings?'mm':units[form.z_unit]}<input value={heldPositions} placeholder={q('用空格或逗号分隔，小数用点','Separate with spaces or commas; use a decimal point')}
          onChange={e=>{setHeldPositions(e.target.value);setItem(null);setError('');}}/></label>
        </div>{!readings && <p>{q('若原表用一列标识每次取像或采集，可填写列序号。相同标识关联的位置会一起留出。','If the table identifies individual images or acquisitions, enter that column number. Positions sharing an identifier are held out together.')}</p>}
      </details>}
      {hasSource && fitId && <div className="beam-fit-fields"><label>{q('坐标与工况的对应依据','Coordinate and condition correspondence')}<input required maxLength={800} value={registration} onChange={e=>{setRegistration(e.target.value);setItem(null);}}/></label>
        <label>{q('新坐标加多少得到拟合坐标 / mm','Offset added to new coordinates to obtain fit coordinates / mm')}<input required type="number" step="any" value={offset} onChange={e=>{setOffset(e.target.value);setItem(null);}}/></label></div>}
      {!readings && hasSource && missing.length>0 && <p role="status">{q('拟合前还需：','Before fitting, complete: ')}{missing.join(q('、',', '))}.</p>}
      {hasSource && <button type="submit" className="btn btn-primary" disabled={readings ? !selected.length : missing.length>0}>{busy?q('计算中…','Calculating…'):fitId?q('与已存拟合对照','Compare with saved fit'):q('拟合这组读数','Fit these readings')}</button>}
    </fieldset></form>}
    {error && <p role="alert">{error==='invalid_holdout_positions'?q('留出位置应填写有限数值，以空格或逗号分隔，小数用点表示。','Enter finite holdout positions separated by spaces or commas, using decimal points.'):errorText(error)}</p>}{historyError && <p role="alert">{errorText(historyError)} <button type="button" onClick={()=>refresh(n=>n+1)}>{q('重新读取分析','Reload analyses')}</button></p>}
    {history.length>0 && <label>{q('已保存的案例分析','Saved project analyses')}<select aria-label={q('已保存的案例分析','Saved project analyses')} disabled={busy} value={item?.id||''}
      onChange={e=>{if(e.target.value)request(()=>workbenchApi.readBeamStudies(caseId,Number(e.target.value)));else setItem(null);}}>
      <option value="">{q('选择历史结果','Select a saved result')}</option>{history.map(h=><option key={h.id} value={h.id}>{q(kindName(h.type),({beam_caustic_check:'Comparison',beam_caustic_prediction:'Prediction',beam_width_summary:'Repeat readings'}[h.type] || 'Fit'))} #{h.id} · {h.conditions} · {h.axis}</option>)}</select></label>}
    {item && <StudyResult key={item.id||'insufficient'} item={item} caseId={caseId} onUseFit={onUseFit} onForecast={()=>refresh(n=>n+1)}/>}</>}
  </details>;
}
