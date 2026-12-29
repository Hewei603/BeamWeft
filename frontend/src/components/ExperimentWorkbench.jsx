import {assistantName, productName} from '../brand';
import { PredictionResult } from './PredictionComparison';
import {PredictionCheckResult} from './PredictionReadingCheck';
import {InputDifferences} from './ModelInputComparison';
import {RecheckResult, SolverReceipt} from './SolverReceipt';
import {JsonDetails} from './DeferredDetails';
import CapabilityBrowser from './CapabilityBrowser';
import ScientificStudies, { ScientificStudyOutput } from './StudyPanels';
import { MeasurementResult } from './MeasurementView';
import { ModeOverlapResult } from './ModeOverlap';
import {BeamComparisonResult} from './BeamComparison';
import { useTabDraftCache } from './useTabDraftCache';
import { MeterResult } from './PowerMeasurements';
import {ArchiveList} from './CaseFiles';
import ComposerTools, {SendIcon} from './ComposerTools';
import {canvasHandoffTarget, canvasModels, editableModels, singleCanvasCandidate} from './agentCanvasModels';
import StudyModelReceipt from './StudyModelReceipt';
import {StudyUsageResults} from './StudyUsage';
import {RefinementExecution} from './StudyTolerance';
import {adjustmentRoles} from './studyAdjustmentRoles';
import {candidateComparison, studyViewForCall} from './workbenchStudyView';
import StudyRecordLink from './StudyRecordLink';
import {englishStudyTitle} from './studyEnglishLabels';
import {readStudyLink} from './studyLink';
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { workbenchApi } from '../api/workbench';
import {localId} from '../api/localId';
import {API_BASE_URL} from '../api/client';
import ExternalActivity from './ExternalActivity';
import {AgentFeed} from './CanvasActivity';
import { chainsApi } from '../api/chains';
import {useErrorText,useUiText} from '../LanguageContext';
import {deferredPanel} from './deferredPanel';
import DesignBasis from './DesignBasis';
import OpticalProject from './OpticalProject';
import SystemChainWorkbench from './SystemChainWorkbench';
import ScientificPlot from './ScientificPlot';
import { PredictedWidths } from './BeamFitCheck';
import OpticalFieldView from './OpticalFieldView';
import OpticalScanView, { opticalParameterLabels } from './OpticalScanView';
import AgentText from './AgentText';
import EngineeringParameters from './EngineeringParameters';
import {AgentRunProfile, AgentSettingsLauncher} from './AgentSettings';
import TaskHandoff, {HandoffMessage, ResumeTask} from './TaskHandoff';
import { appendDraft, distinctObjects, objectKey, objectLabel } from './draftComposer';
import AgentActivity from './AgentActivity.jsx';
import AgentAvatar from './AgentAvatar';
import {acceptActivity,activityLabel,lastChainChange,milestoneChainId,resultChainId,steerState} from './agentRunActivity.js';
import TaskProgress from './TaskProgress';
import DesignHistory, {DesignReceipt} from './DesignReceipt';
import {correctionDraft,taskState,linkedTaskId} from './taskControl';
import {mergeLatestMessages, prependMessages} from './conversationHistory';
import { StudyResult } from './BeamStudy';
import {downloadJSON as saveJSON} from './downloadFile';
import {tidyNumbers} from './formatQuantity';
import { PowerResult } from './PathPower';
import './OpticalAnalysis.css';
import './ExperimentWorkbench.css';
import './BenchConversation.css';

const DesignWorkspace = deferredPanel(() => import('./DesignWorkspace'), ['历史专用设计','historical dedicated design']);

const states = { pending: '排队中', running: '正在工作', stopping:'停止请求已接收 · 当前调用仍在收尾', completed: '本轮已完成', partial: '已有部分结果', needs_input: '需要你补充', unsupported: '当前工具有边界', failed: '运行中断', cancelled: '已停止', unverified: '运行归属待确认' };
const receiptStates = {completed:'已执行', partial:'部分结果', failed:'失败', needs_input:'需补输入', cancelled:'已停止'};
const englishStates={pending:'Queued',running:'Working',stopping:'Stop requested · current call is finishing',completed:'Run complete',partial:'Partial results',needs_input:'Your input is needed',unsupported:'Outside current tool scope',failed:'Interrupted',cancelled:'Stopped',unverified:'Execution owner unverified'};
const stateText=(value,ui)=>ui(states[value] || value,englishStates[value] || value);

function positionLatestReply(box, tailId) {
  const reply=box.lastElementChild;
  // A large table can be taller than the chat. Keep the author and first
  // paragraph visible rather than starting mid-table after Markdown loads.
  if (reply?.matches('article.assistant') && reply.dataset.messageId!==tailId && reply.offsetHeight>box.clientHeight-20) {
    box.scrollTop+=reply.getBoundingClientRect().top-box.getBoundingClientRect().top-10;
  } else box.scrollTop=box.scrollHeight;
}

function CopyReply({text}) {
  const ui=useUiText();
  const [status,setStatus]=useState(null);
  useEffect(()=>{
    if(!status)return;
    const timer=setTimeout(()=>setStatus(null),1800);
    return ()=>clearTimeout(timer);
  },[status]);
  return <button type="button" className="agent-copy" onClick={async()=>{
    try { await navigator.clipboard.writeText(text); setStatus('copied'); }
    catch { setStatus('failed'); }
  }}>{status==='copied' ? ui('已复制','Copied') : status==='failed' ? ui('请手动复制','Select to copy') : ui('复制','Copy')}</button>;
}

const ConversationText = React.memo(function ConversationText({content, canExpand}) {
  const ui=useUiText();
  const [expanded,setExpanded]=useState(false);
  const long=canExpand && content.length>500;
  return <><AgentText>{long && !expanded ? content.slice(0,500)+'…' : content}</AgentText>
    {long && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded ? ui('收起全文','Collapse') : ui('展开全文','Read more')}</button>}</>;
});

function messageAuthor(message, current,ui) {
  if (message.role === 'user') return ui('你','You');
  const metadata = message.metadata || {};
  let origin = metadata.result_origin;
  if (!origin && current?.id === metadata.workbench_run_id && current?.final_content_id &&
      current.final_content_id === metadata.generated_content_id && current.result?.summary === message.content) {
    origin = current.result_origin;
  }
  if (origin === 'system_receipt') return ui('系统回执','System receipt');
  if (origin === 'model' || origin === 'recorded_model_finish') return assistantName;
  if (metadata.workbench_run_id) return ui('历史任务记录','Archived task');
  return metadata.design_run_id ? ui('设计任务记录','Design task record') : assistantName;
}

const bullets = (items, className) => !!items?.length && <ul className={className}>{items.map((text, i) => <li key={i}>{text}</li>)}</ul>;

const projectCallNames = new Set(['read_optical_project', 'save_optical_project', 'import_design_project',
  'replace_component', 'replace_crystal', 'place_component_model', 'adopt_optical_snapshot','bind_measured_launch']);
function projectResult(call) {
  if (!projectCallNames.has(call.name)) return null;
  return call.name === 'read_optical_project' ? call.output?.project_revision : call.output;
}

function resultReferences(call) {
  const output=call.output || {};
  const revision=projectResult(call)?.revision_id ?? output.project_revision_id ?? output.revision_id ?? output.target?.revision_id;
  const reference=output.reference_revision_id ?? output.reference?.revision_id;
  const comparison = candidateComparison(output) ? output.id : ['inspect_study_tolerance','inspect_adjustment_policy'].includes(call.name) && output.search_id;
  const artifactIds = output.id && output.reading_id ? [output.id,output.prediction_id,output.reading_id].filter(Boolean)
    : comparison ? [comparison] : reference ? [reference] : [];
  return {project_revision_id:revision ?? null, artifact_ids:artifactIds, tool_call_ids:[call.id]};
}

function numericalView(call,caseId,onUseFit,onAsk) {
  if(call.name==='inspect_adjustment_policy' && Array.isArray(call.output?.designs)) {
    const {search_id,designs,roles,axes,distribution}=call.output;
    const passed=key=>designs.filter(d=>d[key].state==='pass').length;
    return <><p>比较 #{search_id} 的 {designs.length} 个方案中，采用固定设定时有 {passed('fixed')} 个方案在所有采样工况都达标。
      {roles.includes('observed') && roles.includes('control') && <>若能在调节前辨别所选工况，按工况调节时有 {passed('adaptive')} 个方案达标。</>}</p>
      {distribution && <p>另按{distribution.basis==='observed'?'观测频次':'假设权重'}评价 {distribution.scenarios.length} 个联合工况。依据为{distribution.source}。打开此比较可逐方案核对达标权重与缺失读数。</p>}
      {axes?.length>0 && <p>本次装调假设 · {axes.map((axis,i)=>adjustmentRoles[roles[i]]+'：'+axis.paths.map(p=>p.join(' › ')).join(' ＋ ')).join('，')}</p>}</>;
  }
  if(call.name==='inspect_study_tolerance' && call.output?.nominal) {
    const {search_id,nominal,scope}=call.output;
    const state={pass:'达标',outside:'超限',unknown:'依据不足'}[nominal.state];
    return <p>比较 #{search_id} · 名义取值 {nominal.position}。{scope==='all'?'核对所有已采样工况':'固定其他参数组'}时，名义点{state}。</p>;
  }
  if(call.name==='recheck_optical_project' && call.output?.difference_counts) return <RecheckResult result={call.output}/>;
  if(call.name==='design_linear_laser' && call.output?.engineering_design) {
    const design = call.output.engineering_design;
    return <>{!design.evidence_assessment && <p>{design.summary}</p>}
      <DesignBasis key={call.id} design={design} caseId={caseId} contentId={call.output.content_id}/></>;
  }
  if(call.name==='compare_project_inputs' && Array.isArray(call.output?.items)) return <InputDifferences result={call.output}/>;
  if(candidateComparison(call.output)){
    const report=call.output;
    const incomplete=report.incomplete ?? report.unavailable;
    return <p>{report.source_search_id ? '沿用比较 #'+report.source_search_id+' 的 '+report.rows.length+' 个候选' : '已比较 '+report.rows.length+' 个组合'}，
      {report.feasible} 个符合约束{report.recipe.measures.some(m=>m.direction) && <>，其中 {report.preferred} 个位于本次取值的前沿</>}。
      {incomplete>0 && <>有 {incomplete} 个候选缺少部分评价依据。</>}
      {report.refinement && <><br/><RefinementExecution report={report}/></>}</p>;
  }
  if (call.output?.study_record) {
    const {study_record, ...output} = call.output;
    return <><ScientificStudyOutput caseId={caseId} definition={study_record} output={output}/>
      {study_record.execution==='reused' && <p>此次调用沿用了已存计算 #{study_record.id}。</p>}
      <SolverReceipt saved={study_record.solver_receipt}/></>;
  }
  if(call.name==='inspect_measurement_table' && call.output?.selection) return <MeasurementResult item={call.output}/>;
  if(call.name==='compare_beam_predictions' && call.output?.points)return <PredictionResult item={call.output} caseId={caseId} onAsk={onAsk}/>;
  if(call.name==='check_prediction_reading' && Array.isArray(call.output?.outcomes))return <PredictionCheckResult item={call.output} caseId={caseId}/>;
  if(call.name==='analyze_mode_overlap' && call.output?.intensity && call.output.coherent)return <ModeOverlapResult result={call.output}/>;
  if(call.name==='compare_beam_reading' && call.output?.target_prediction)return <BeamComparisonResult item={call.output} caseId={caseId}/>;
  if(call.name==='compare_measured_power' && call.output?.points)return <MeterResult record={call.output}/>;
  if(call.name==='read_power_measurements' && call.output?.result?.points)return <MeterResult record={call.output.result}/>;
  if(call.name==='analyze_path_power' && call.output?.power_budgets) return <div>
    {call.output.unresolved_planes?.map(p=><p key={p.uid}>{p.name} · {p.message}</p>)}
    {call.output.power_budgets.map(b=><PowerResult key={b.path_uid} result={b}/>)}</div>;
  if (call.name === 'study_measured_beam' && call.output) return <StudyResult item={call.output} caseId={caseId} onUseFit={onUseFit}/>;
  if (call.name === 'read_beam_studies' && call.output?.result?.predictions) return <PredictedWidths result={call.output.result}/>;
  if (call.name === 'read_beam_studies' && (call.output?.result?.fit || call.output?.result?.check || call.output?.result?.repeatability)) return <StudyResult item={call.output.result} caseId={caseId} onUseFit={onUseFit}/>;
  if (call.name === 'analyze_observation_planes' && Array.isArray(call.output?.planes))
    return <ScientificStudyOutput definition={{name:call.name,provider:productName,version:'1'}} output={call.output}/>;
  const project = projectResult(call);
  const output=project || call.output;
  if (output?.analysis?.planes || output?.analysis?.trace || output?.maps || output?.planes ||
      (call.name==='scan_optical_system' && output?.points) ||
      (['fit_beam_caustic','fit_power_curve'].includes(call.name) && output?.data))
    return <OpticalResult call={project ? {...call, output:project} : call}/>;
  return null;
}

function OpticalResult({ call }) {
  const plot = useRef(null);
  const [plotError, setPlotError] = useState('');
  const output = call.output?.analysis?.planes ? call.output.analysis : call.output || {};
  const chart = useMemo(() => {
    if (call.name === 'fit_beam_caustic' && output.data) {
      const points=output.data;
      const traces=[{type:'scatter',mode:'markers',x:points.z_mm,y:points.radius_mm,name:'测量数据'}];
      if (points.curve_z_mm && points.curve_radius_mm) traces.push({type:'scatter',mode:'lines',x:points.curve_z_mm,y:points.curve_radius_mm,name:'焦散拟合'});
      else if (points.fit_radius_mm) {
        const fitted=points.z_mm.map((z,i)=>[z,points.fit_radius_mm[i]]).sort((a,b)=>a[0]-b[0]);
        traces.push({type:'scatter',mode:'lines',x:fitted.map(p=>p[0]),y:fitted.map(p=>p[1]),name:'焦散拟合'});
      }
      return {x:'测量位置 / mm',y:'光束半径 / mm',data:traces};
    }
    if (output.analysis?.trace) return { x: '沿光路物理位置 / mm', y: '1/e² 光束半径 / mm', data: [
      { x: output.analysis.trace.points.map(p => p.z_mm), y: output.analysis.trace.points.map(p => p.w_mm), type: 'scatter', mode: 'lines', name: output.analysis.mode === 'pump' ? '泵浦等效场景' : '腔模 T=S', line: { color: '#80d6c5', width: 2 } },
      { x: output.analysis.trace.waists.map(p => p.z_mm), y: output.analysis.trace.waists.map(p => p.w_mm), type: 'scatter', mode: 'markers', name: '解析束腰', marker: { color: '#d5aa73', size: 8 } },
    ] };
    if (call.name === 'fit_power_curve' && output.data) return { x: '泵浦功率 / W', y: '输出功率 / W', data: [{ x: output.data.pump_w, y: output.data.output_w, type: 'scatter', mode: 'markers', name: '输入测量', marker: { color: '#80d6c5', size: 8 } }, ...(output.fit_line ? [{ x: output.data.pump_w, y: output.data.pump_w.map(p => Math.max(0, output.fit_line.a * p + output.fit_line.b)), type: 'scatter', mode: 'lines', name: '分段拟合', line: { color: '#d5aa73' } }] : [])] };
    return null;
  }, [output, call.name]);
  const layout = useMemo(() => ({ autosize: true, height: 370, margin: { l: 75, r: 25, t: 25, b: 85 }, paper_bgcolor: '#131d2a', plot_bgcolor: '#131d2a', font: { color: '#d0deeb', size: 12 }, xaxis: { title: { text: chart?.x.length > 52 ? chart.x.slice(0, 42) + '… · ' + (opticalParameterLabels[output.parameter] || output.parameter) : chart?.x }, gridcolor: '#ffffff0d', zerolinecolor: '#ffffff20' }, yaxis: { title: { text: chart?.y }, gridcolor: '#ffffff0d', zerolinecolor: '#ffffff20' }, legend: { orientation: 'h', x: 0, y: 1.14 }, hovermode: 'x unified',
    shapes: chart?.y.startsWith('往返矩阵') ? [-1, 1].map(value => ({ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: value, y1: value, line: { color: '#d1ad75', width: 1, dash: 'dot' } })) : [],
  }), [chart, output.parameter]);
  if (output.planes) return <>
    {output.network && <ScientificStudyOutput definition={{table:['ports',{name:'元件',port:'端口',incoming_w:'入射 / W',outgoing_w:'出射 / W'}]}} output={output.network}/>}
    {output.planes.tangential && <OpticalFieldView analysis={output} system={call.output?.project?.system ?? output.system ?? call.input?.layout?.system ?? call.input?.system} parts={call.output?.project?.parts} componentContext={call.output?.project?.component_context} scopeWarnings={call.output?.project?.component_context?.scope_warnings} revisionLabel={'工具 #' + call.id} />}</>;
  if (output.maps || (call.name==='scan_optical_system' && output.points)) return <OpticalScanView scan={output} system={call.input?.system} recordLabel={'工具 #' + call.id} />;
  if (!chart || !chart.data.some(d => d.y?.some(v => v != null))) return null;
  return <section className="wb-numerical"><div className="wb-row"><h3>{call.label || call.name} <small>工具 #{call.id}</small></h3><button className="btn btn-secondary" onClick={() => plot.current?.exportImage('svg').catch(e => setPlotError(e.message))}>导出 SVG</button></div>
    {plotError && <p role="alert" className="wb-error">{plotError}</p>}
    {output.stable_both_planes !== undefined && <p className="wb-engine">{output.stable_both_planes ? 'T / S 双平面稳定' : '存在失稳或临界平面，无受限基模'}</p>}
    <ScientificPlot ref={plot} data={chart.data} layout={layout} filename={`task-tool-${call.id}`} />
    {chart.y.startsWith('往返矩阵') && <p className="field-caption">虚线为m=±1稳定边界；|m|&lt;1为几何稳定。扫描曲线不代表输出功率或效率。</p>}
    {output.analysis?.trace?.waists?.map((p, i) => <p className="wb-engine" key={i}>解析束腰 z={p.z_mm.toFixed(5)} mm · w={(p.w_mm * 1000).toFixed(3)} μm · 瑞利长度 {p.z_R_mm.toFixed(5)} mm</p>)}
    {call.name === 'fit_power_curve' && <div className="wb-metrics"><span>阈值 <b>{output.threshold_pump} W</b></span><span>斜率效率 <b>{output.slope_efficiency_pct}%</b></span><span>拟合 R² <b>{output.r_squared}</b></span></div>}
    {bullets(output.warnings)}<small className="wb-engine">{output.engine || (typeof output.scope === 'string' ? output.scope : '图表直接读取工具输出')}{output.engine && ' · 近轴模型，元件坐标按传播方向展开'}</small>
    {output.solver_receipt && <SolverReceipt saved={output.solver_receipt} left="执行时"/>}
  </section>;
}

function StudyLink({call,onOpenStudy}) {
  if(call.name==='find_study_usage' && Array.isArray(call.output?.items) && onOpenStudy) {
    const page=call.output, first=(call.input?.offset || 0)+1;
    return <><StudyUsageResults data={page} onOpen={onOpenStudy}/>
      {(first>1 || page.next_offset!=null) && <small>{page.items.length
        ? '本次查询返回第 '+first+' 至 '+(first+page.items.length-1)+' 条。' : '本次查询的这一页没有记录。'}</small>}</>;
  }
  return <StudyRecordLink view={studyViewForCall(call)} onOpenStudy={onOpenStudy} className="btn btn-secondary"/>;
}

function ToolTrace({ caseId, call, onAsk, highlighted, onOpenStudy, onUseFit }) {
  const ui=useUiText();
  const [open, setOpen] = useState(false);
  const node = useRef(null);
  const problem = call.error || (['failed','needs_input'].includes(call.status) && call.output?.message);
  useEffect(() => { if (highlighted) { node.current.open = true; node.current.scrollIntoView({ block: 'center' }); node.current.querySelector('summary')?.focus(); } }, [highlighted]);
  return <details ref={node} onToggle={event => { if (event.currentTarget === event.target) setOpen(event.currentTarget.open); }} className={`wb-tool ${call.status}`}><summary><span>{call.status === 'running' ? '◌' : call.status === 'failed' ? '!' : call.status === 'partial' || call.status === 'needs_input' ? '◐' : '✓'}</span><strong>{call.output?.study_record?.title || call.label || call.name}</strong><small>#{call.id} · {stateText(call.status,ui)}{call.latency_ms != null ? ` · ${(call.latency_ms / 1000).toFixed(1)} s` : ''}</small></summary>
    {open && <><p>{call.input?.purpose}</p>{typeof problem === 'string' && problem && <p className="wb-error">{problem}</p>}<StudyLink call={call} onOpenStudy={onOpenStudy}/>{numericalView(call,caseId,onUseFit,onAsk)}
    <div className="wb-row"><small>{ui('输入、输出及来源均保留，可复核','Inputs, outputs and sources are retained for review')}</small>{onAsk && <button className="btn btn-secondary" onClick={() => onAsk('关于这条执行记录：\n', resultReferences(call))}>{ui('引用并提问','Reference and ask')}</button>}<button className="btn btn-secondary" onClick={() => saveJSON(`tool-${call.id}.json`, call)}>{ui('下载计算记录','Download calculation record')}</button></div>
    <DesignReceipt call={call} caseId={caseId}/>
    <JsonDetails title={ui("输入参数","Input parameters")} value={call.input}/><JsonDetails title={ui("完整工具输出","Complete tool output")} value={call.output}/>
  </>}</details>;
}

function NumericalResults({ caseId, calls, onAsk, onOpenStudy, onUseFit, viewingRecord }) {
  const ui=useUiText();
  const [selected, setSelected] = useState(null);
  if (viewingRecord) return null;
  const ready = calls.map(call => ({call, view:numericalView(call,caseId,onUseFit,onAsk)})).filter(item => item.view);
  const item = ready.find(item => item.call.id === selected) || ready.at(-1);
  if (!item) return <p className="wb-muted">{ui('本轮尚无可展示的计算结果。','No calculation results available for this run.')}</p>;
  const current = item.call;
  const record = projectResult(current);
  const study = current.output?.study_record;
  const description = current.input?.purpose || current.output?.change_note;
  const source = record
    ? (record.model_kind === 'draft' ? ui('试算快照','Trial snapshot') : ui('已保存工程','Saved model')) + ' #' + record.revision_id
    : study ? ui('计算记录','Calculation') + ' #' + study.id
    : current.name === 'inspect_measurement_table' ? ui('实验原件中的读数','Readings from the original file') : null;
  return <section className="wb-plots">
    <div className="wb-plot-header">
      <label>{ui('本轮计算结果','Run results')}
        <select aria-label={ui('本轮计算曲线','Run calculation')} value={current.id} onChange={event => setSelected(Number(event.target.value))}>
          {ready.map(({call}) => {
            const title = call.output?.study_record?.title || call.label || call.name;
            return <option key={call.id} value={call.id} title={call.input?.purpose}>
              {ui(title,englishStudyTitle(title))} · {ui('调用','Call')} #{call.id}
            </option>;
          })}
        </select>
      </label>
      <div className="wb-plot-actions">
        {onAsk && <button className="btn btn-secondary" onClick={() => onAsk('关于这条计算结果：\n', resultReferences(current))}>{ui('引用这条结果提问','Ask about this result')}</button>}
        {current.name !== 'find_study_usage' && <StudyLink call={current} onOpenStudy={onOpenStudy}/>}
      </div>
    </div>
    {(source || description) && <p className="wb-plot-context">
      {source && <strong>{source}</strong>}{description && <span>{description}</span>}
    </p>}
    {current.name === 'find_study_usage' && <StudyLink call={current} onOpenStudy={onOpenStudy}/>}
    <React.Fragment key={current.id}>{item.view}</React.Fragment>
  </section>;
}

const emptyReferences = () => ({ project_revision_id: null, system_chain_id: null, element_uids: [], project_objects: [], inventory_ids: [], attachment_ids: [], tool_call_ids: [], artifact_ids: [] });
const uniqueReferences = values => [...new Set(values || [])];
const referencesFor = (refs = {}) => ({ ...emptyReferences(), ...refs,
  project_objects: distinctObjects(refs.project_objects),
  element_uids: uniqueReferences(refs.element_uids), inventory_ids: uniqueReferences(refs.inventory_ids),
  attachment_ids: uniqueReferences(refs.attachment_ids), tool_call_ids: uniqueReferences(refs.tool_call_ids), artifact_ids: uniqueReferences(refs.artifact_ids) });
const systemModes = { single_pass: '单程传播', standing_wave: '驻波腔', ring: '环形腔', port_network:'端口光路' };
const factKinds = { user_stated: '用户提供', document: '资料读取', calculated: '工具计算', hypothesis: '待验证假设' };

function EvidenceView({ caseData, workspace, attachments, filesKnown, factsRun, latestRun, onAsk, selected, setSelected, disabled }) {
  const ui=useUiText();
  const revision = workspace.project_revision_id;
  const facts = workspace.facts?.length ? workspace.facts : factsRun?.result?.facts || [];
  const questions = workspace.open_questions?.length ? workspace.open_questions : factsRun?.result?.questions || [];
  const parts = workspace.parts || [];
  const unknowns = [...new Set(parts.flatMap(part => part.unknowns || []))];
  const factsModel = factsRun?.result_model ?? factsRun?.model_basis;
  const askRefs = { project_revision_id: factsModel?.revision_id ?? null, system_chain_id: factsModel?.chain_id ?? null,
    artifact_ids: factsRun?.final_content_id ? [factsRun.final_content_id] : [] };
  return <section className="wb-evidence-view" aria-label="实验依据与约束">
    <div className="wb-evidence-intro"><h3>任务依据与当前约束</h3><p>资料、用户确认、计算值和假设分别保留。引用资料或选择库存，不代表已经测量确认或安装到光路。</p></div>
    <section className="wb-evidence-card"><h4>任务目标</h4><strong>{caseData.title}</strong><p>{workspace.latest_goal || caseData.description || '直接在对话中说明希望解决的问题。'}</p>{workspace.latest_goal && caseData.description && <details><summary>查看案例原始描述</summary><p>{caseData.description}</p></details>}<button className="btn btn-secondary" onClick={() => onAsk('关于当前任务的目标与约束，我补充：\n', {project_revision_id:latestRun?.model_basis?.revision_id,system_chain_id:latestRun?.model_basis?.chain_id})}>补充目标或约束</button></section>
    <section className="wb-evidence-card"><h4>主工程与实物依据</h4>{revision ? <><p><strong>主工程 #{revision} · {workspace.project_title}</strong><br />{systemModes[workspace.mode] || workspace.mode} · {workspace.wavelength_nm == null ? '波长待定' : workspace.wavelength_nm+' nm'} · {(workspace.elements || []).length + (workspace.network_component_count || 0)} 个模型元素</p>
      <div className="wb-evidence-parts">{parts.map(part => { const element = workspace.elements?.[part.element_index]; return <details key={element?.uid || part.element_index}><summary>{element?.name || `元素 ${part.element_index + 1}`} · {part.inventory_id ? `库存 #${part.inventory_id}` : '未绑定库存'}{part.unknowns?.length ? ` · ${part.unknowns.length} 项待核实` : ''}</summary><p>{part.source}</p>{bullets(part.unknowns)}<button className="btn btn-secondary" onClick={() => onAsk(`关于「${element?.name || '这个工程对象'}」的资料与约束：\n`, { project_revision_id: revision, element_uids: element?.uid ? [element.uid] : [], inventory_ids: part.inventory_id ? [part.inventory_id] : [] })}>引用这个对象</button></details>; })}</div>
      {!!workspace.assumptions?.length && <details><summary>模型假设 · {workspace.assumptions.length} 项</summary>{bullets(workspace.assumptions)}</details>}{!!unknowns.length && <details><summary>待核实条件 · {unknowns.length} 项</summary>{bullets(unknowns)}</details>}{!!workspace.scope_warnings?.length && <details><summary>计算范围与边界</summary>{bullets(workspace.scope_warnings)}</details>}
      <button className="btn btn-secondary" onClick={() => onAsk('关于当前工程的已知条件与待核实项：\n', { project_revision_id: revision })}>引用当前工程</button></> : <p>尚未保存工程。已有的图片、测量数据和元件信息都可先交给 {assistantName}，再决定如何建模。</p>}</section>
    <section className="wb-evidence-card"><h4>资料与测量文件{filesKnown && ' · ' + attachments.length}</h4><p>勾选后随下一条消息引用；也可从对话区继续上传图片或数据。</p>{attachments.length ? <ArchiveList files={attachments} label="选择工程原件">{attachment => <div className="wb-evidence-file" key={attachment.id}><label><input type="checkbox" checked={selected.includes(attachment.id)} disabled={disabled || (!selected.includes(attachment.id) && selected.length >= 8)} onChange={() => setSelected(previous => previous.includes(attachment.id) ? previous.filter(id => id !== attachment.id) : [...previous, attachment.id])} />{attachment.relative_path || attachment.filename}<small>附件 #{attachment.id}</small></label><button className="btn btn-secondary" disabled={disabled || (!selected.includes(attachment.id) && selected.length >= 8)} onClick={() => onAsk('关于这份资料：\n', { attachment_ids: [attachment.id] })}>{ui('引用并提问','Reference and ask')}</button></div>}</ArchiveList> : <p>{filesKnown ? '还没有附件。' : '资料清单尚未读入。'}</p>}</section>
    <section className="wb-evidence-card"><h4>最近一轮整理的事实与来源{factsRun && ` · 任务 #${factsRun.id}`}</h4>{facts.length ? facts.map((fact, index) => <article className="wb-fact" key={index}><small>{factKinds[fact.kind] || fact.kind} · {fact.source}</small><p>{fact.statement}</p></article>) : <p>{assistantName} 完成分析后，将在这里保留事实、来源和明确采用的假设。</p>}{facts.length > 0 && <button className="btn btn-secondary" onClick={() => onAsk('关于这些事实和来源，我需要核实或更正：\n', askRefs)}>引用并核实这些依据</button>}</section>
    {!!questions.length && <section className="wb-evidence-card"><h4>最近报告中的待补信息</h4>{questions.map((question, index) => <article className="wb-fact" key={index}><strong>{question.question}</strong><p>{question.why}</p><p>获取方式：{question.how_to_obtain}</p><small>{question.expected_format}</small><button className="btn btn-secondary" onClick={() => onAsk(`关于「${question.question}」：\n`, askRefs)}>补充这项信息</button></article>)}</section>}
  </section>;
}

// Both the navigation and the version picker use this snapshot. A superseded
// request must never replace a newer run status, even if it ignores abort.
export function requestChainHistory(caseId, setHistory) {
  const controller=new AbortController();
  chainsApi.list(caseId,controller.signal).then(({items})=>{
    if(!controller.signal.aborted)setHistory({items});
  }).catch(error=>{
    if(!controller.signal.aborted)setHistory(previous=>({items:previous?.items??[],error}));
  });
  return ()=>controller.abort();
}

// A batch can contain several branches. Only a direct successor of a clean
// canvas may change the selection. History refreshes independently.
export function externalSuccessor(rows, view, {pinned, editing, viewRevision}) {
  if(pinned || editing || view?.dirty || view?.ready===false)return null;
  return rows.find(row=>row.chain_id && row.status==='completed' && !row.chain_run_id &&
    (view?.chainId!=null ? row.parent_id===view.chainId : !view?.hasSystem && !viewRevision && !row.parent_id))?.chain_id??null;
}

// An MCP successor is a one-shot request from a particular parent. Retaining
// its ID after opening that revision can undo the *next* Agent save every
// time liveSystemTarget correctly drops its now-satisfied target.
export function pendingExternal(request,view){
  if(!request||view?.dirty||view?.ready===false)return null;
  return request.from===(view?.chainId??null)&&request.id!==view?.chainId?request:null;
}

export function liveSystemTarget(task,activity,items,view,submitted,editing) {
  if(!task || !view?.ready || view.dirty || editing || !items?.length)return null;
  const saved=activity?.runId===task.id ? activity.entries?.findLast(row=>row.kind==='chain')?.chain : null;
  const revision=items.find(item=>item.id===saved);
  // A canvas opened while the first revision was still saving has no head.
  // Apply the normal opening choice when polling catches up without an SSE ID.
  if(!view.chainId&&!view.hasSystem&&task.model_basis?.kind==='empty'&&lastChainChange(task)){
    return revision?.id??items.find(item=>!item.superseded)?.id??null;
  }
  return submitted===task.id && view.chainId && revision?.parent_id===view.chainId ? revision.id : null;
}

export default function ExperimentWorkbench({ caseData, caseFiles = [], fileListReady, selected, setSelected, refreshFiles, transfers, onArtifactsChanged, openFiles, composerActions, onDocumentState, navSlot = null }) {
  const ui=useUiText();
  const errorLabel=useErrorText();
  const id = caseData.id;
  const [search,setSearch] = useSearchParams();
  const linkedRunId=linkedTaskId(search.get('run'));
  const linkedChainId=linkedTaskId(search.get('chain'));
  const linkedStudy=readStudyLink(search);
  const openingModel = search.get('model_revision');
  const composerCache = useTabDraftCache(id, 'message');
  const [composerLoaded, setComposerLoaded] = useState(false);
  const [restoredMessage, setRestoredMessage] = useState('');
  const [state, setState] = useState(null);
  const [activity,setActivity]=useState(null);
  const [message, setMessage] = useState('');
  const [taskAccess, setTaskAccess] = useState('auto');
  const [tokenBudget, setTokenBudget] = useState(null);
  const [contextRefs, setContextRefs] = useState(emptyReferences);
  const [sending, setSending] = useState(false);
  const [steering, setSteering] = useState(false);
  const steerRequest = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [composerError, setComposerError] = useState('');
  const [editorError, setEditorError] = useState('');
  const [localTab,setLocalTab] = useState(null);
  const [chainHistory,setChainHistory]=useState(null);
  const [historyRequest,setHistoryRequest]=useState(0);
  const latestChainId=chainHistory?.items.find(item=>!item.superseded)?.id??null;
  const hasSavedSystem=chainHistory===null?null:latestChainId!==null;
  const hasWholeSystem=Boolean(linkedChainId || hasSavedSystem);
  const defaultTab=hasSavedSystem===null ? null : hasSavedSystem ? 'chain' : 'project';
  const tab=linkedChainId?'chain':linkedStudy.requested?'analysis':linkedRunId?'result':openingModel!==null?'project':localTab ?? defaultTab;
  const [chainVisited,setChainVisited]=useState(Boolean(linkedChainId));
  const workbenchMenu = useRef(null);
  const clearStudyLink=useCallback(()=>{
    if(linkedStudy.requested || linkedRunId || linkedChainId){const next=new URLSearchParams(search);next.delete('study');next.delete('run');next.delete('chain');setSearch(next,{replace:true});}
  },[linkedStudy.requested,linkedRunId,linkedChainId,search,setSearch]);
  const setTab=useCallback(next=>{
    if(workbenchMenu.current)workbenchMenu.current.open=false;
    if(next==='chain'||tab==='chain')setChainVisited(true);
    clearStudyLink();setLocalTab(next);
  },[clearStudyLink,tab]);
  const [navigation, setNavigation] = useState(()=>linkedRunId?{destination:'result'}:null);
  const deliveredInputFocus = useRef(null), resultBody = useRef(null);
  const openInputs = () => { setTab('analysis'); setNavigation({destination:'inputs'}); };
  const focusStudyEntry = useCallback(node => {
    if (!node || navigation?.destination !== 'inputs' || deliveredInputFocus.current === navigation) return;
    deliveredInputFocus.current = navigation;
    if(node.parentElement?.tagName==='DETAILS')node.parentElement.open=true;
    node.focus({preventScroll:true});
    node.scrollIntoView({block:'start'});
  }, [navigation]);
  const [localStudyRunId,setLocalStudyRunId] = useState(linkedStudy.id);
  const studyRunId=linkedStudy.requested ? linkedStudy.id : localStudyRunId;
  const setStudyRunId=useCallback(next=>{
    if (linkedStudy.requested) setLocalTab('analysis');
    clearStudyLink();setLocalStudyRunId(next);
  },[clearStudyLink,linkedStudy.requested]);
  const [savedStudyId,setSavedStudyId] = useState(null);
  const [localStudyFocus,setStudyFocus] = useState(()=>linkedStudy.id?{id:linkedStudy.id}:null);
  const studyFocus=useMemo(()=>linkedStudy.requested ? (linkedStudy.id?{id:linkedStudy.id}:null) : localStudyFocus,[linkedStudy.requested,linkedStudy.id,localStudyFocus]);
  const [studyEntry,setStudyEntry]=useState({source:null,sequence:0});
  const clearStudySource=()=>setStudyEntry(previous=>({...previous,source:null}));
  const useStudySource=source=>{
    setStudyEntry(previous=>({source,sequence:previous.sequence+1}));
    setStudyRunId(null);setStudyFocus(null);openInputs();
  };
  const openStudy=(recordId,replay,searchId,returnTo,searchView)=>{clearStudySource();setStudyRunId(recordId);setStudyFocus({id:recordId,replay,searchId,returnTo,searchView});setTab('analysis');};
  const [tableSources,setTableSources] = useState([]);
  const [benchHost, setBenchHost] = useState(null);
  const chainHost = useRef(null);
  const [conversationHost,setConversationHost] = useState(null);
  const [systemView,setSystemView] = useState(null);
  const [sentSystemRun,setSentSystemRun] = useState(null);
  const [conversationOpen,setConversationOpen] = useState(false);
  const showBench = tab!==null && tab!=='chain' && (!hasWholeSystem || tab==='project');
  const useSystemCanvas = tab==='chain'||(!showBench&&hasWholeSystem);
  const docked = showBench && conversationOpen && conversationHost != null;
  const conversationTrigger = useRef(null);
  const {hash,key:locationKey} = useLocation();
  const archiveRevision = search.get('design_revision');
  const archiveRow = search.get('design_row');
  const archiveTarget = search.get('design_target');
  useEffect(() => {
    if (openingModel == null) return;
    const bench=benchHost?.querySelector('.optical-bench');
    bench?.scrollIntoView({block:'start'});
    bench?.focus({preventScroll:true});
  }, [openingModel, benchHost]);
  const [advancedOpen, setAdvancedOpen] = useState(archiveRevision != null);
  const [visitedDesign, setVisitedDesign] = useState(false);
  const [directoryOpen,setDirectoryOpen]=useState(false);
  const [evidenceTarget, setEvidenceTarget] = useState(null);
  const [localRunId,setLocalRunId] = useState(linkedRunId);
  const runId=linkedRunId ?? localRunId;
  const setRunId=next=>{
    if(linkedRunId)setLocalTab('result');
    clearStudyLink();setLocalRunId(next);
  };
  const [runDetail, setRunDetail] = useState(null);
  const [detailFailure, setDetailFailure] = useState(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const input = useRef(null), scroll = useRef(null), alive = useRef(true), chat = useRef(null);
  const followMessages = useRef(true), readingAnchor = useRef(null);
  const readingPosition = useRef(0), tailId = useRef(null);
  const [showJump,setShowJump] = useState(false);
  const [historyPending,setHistoryPending] = useState(false), [historyError,setHistoryError] = useState('');
  const readSequence = useRef(0);
  const [modelView, setModelView] = useState(null);
  const fileActions = useRef(null);
  const useFit = fitId => fileActions.current?.useFit(fitId);
  const viewRevision = modelView?.sourceId;
  const lastSnapshot = useRef(null);
  const [workbenchChanges, setWorkbenchChanges] = useState(0);
  const [externalChain,setExternalChain]=useState(null);
  const receiveSystemView=useCallback(view=>{
    setSystemView(view);
    setExternalChain(request=>pendingExternal(request,view));
  },[]);
  const [externalFeed,setExternalFeed]=useState([]);
  const [externalRun,setExternalRun]=useState(null);
  const latest = state?.runs?.[0];
  const chainChange=lastChainChange(latest);
  useEffect(()=>requestChainHistory(id,setChainHistory),[id,workbenchChanges,historyRequest,chainChange]);
  const receiveModel = useCallback(view => {
    if(!hasSavedSystem && (view?.dirty||view?.positionPending||view?.rawPending||view?.trial))
      setLocalTab(previous=>previous??'project');
    setModelView(view);
    setEditorError('');
  }, [hasSavedSystem]);
  const sourceLabel = (modelView?.trial ? modelView.variantName || '试算方案' : '工程') + ' #' + viewRevision;
  const {trial=false, variantName=null, dirty=false, positionPending=false, rawPending=false}=modelView || {};
  const modelReady=Boolean(modelView);
  const fileAwaitingTask=Boolean(sending || state?.runs?.[0]?.active || ['pending','running'].includes(state?.runs?.[0]?.status));
  useEffect(()=>{
    const wholeSystem=tab==='chain' || (hasWholeSystem && tab!=='project');
    onDocumentState?.(modelReady || wholeSystem ? {sourceId:viewRevision,trial,variantName,dirty,positionPending,rawPending,agentActive:fileAwaitingTask,
      wholeSystem,systemChainId:systemView?.chainId??null,systemDirty:Boolean(systemView?.dirty),hasVisibleCanvas:tab==='chain'||showBench} : null);
  },[onDocumentState,modelReady,tab,hasWholeSystem,showBench,viewRevision,trial,variantName,dirty,positionPending,rawPending,fileAwaitingTask,systemView?.chainId,systemView?.dirty]);
  const viewedProject = modelView?.project;
  const networkOnly = !viewedProject?.system?.elements?.length && viewedProject?.network?.components?.length > 0;
  const viewedMode = networkOnly ? 'port_network' : viewedProject?.system.mode;
  const viewedWavelength = networkOnly ? viewedProject.network.wavelength_nm ?? viewedProject.system.wavelength_nm : viewedProject?.system.wavelength_nm;
  const canvasLabel = [viewRevision && sourceLabel, modelView?.dirty && ui('有未保存修改','Unsaved changes')].filter(Boolean).join(' · ') ||
    (modelView ? ui('空白光路','Empty optical path') : ui('读取光路…','Loading optical path…'));
  const latestSystem = latest?.result_model;
  const matchesAttachedSystem = latest?.model_basis?.chain_id && latest.model_basis.chain_id===systemView?.chainId;
  const builtFromCurrentBlankSystem = sentSystemRun===latest?.id && latest?.model_basis?.kind==='empty' && systemView?.hasSystem===false;
  const followingSystemId = latestSystem?.chain_run_id && latestSystem.chain_id!==systemView?.chainId &&
    (matchesAttachedSystem||builtFromCurrentBlankSystem) ? latestSystem.chain_id : null;
  useEffect(()=>{
    // A historical deep link is pinned. Follow a new executed revision only
    // when this tab submitted the original system and still has it selected.
    if (!linkedChainId || linkedChainId!==systemView?.chainId || systemView?.dirty ||
        latest?.id!==sentSystemRun || !followingSystemId || !matchesAttachedSystem) return;
    const next=new URLSearchParams(search);
    next.set('chain',String(followingSystemId));
    setSearch(next,{replace:true});
  },[linkedChainId,systemView?.chainId,systemView?.dirty,latest?.id,sentSystemRun,followingSystemId,matchesAttachedSystem,search,setSearch]);
  const availableModels = canvasModels(state);
  const otherModels = availableModels.filter(model=>model.revision_id!==viewRevision);
  const agentActive = latest?.active || ['pending', 'running'].includes(latest?.status);
  const liveTarget=agentActive ? liveSystemTarget(latest,activity,chainHistory?.items,systemView,sentSystemRun,
    dirty||positionPending||rawPending||trial) : null;
  const messageBasis = ui('使用','Using ');
  const viewLabel = modelView?.rawPending ? ui('完整模型中的文本待应用','Model text edits have not been applied') :
    modelView?.positionPending ? ui('发送时将核对输入的位置，并随问题附上画布草稿','Positions will be validated and the canvas draft attached when sending') :
    modelView?.dirty ? ui('随问题附上画布草稿','Attach canvas draft to this message') + (viewRevision ? ui(' · 源自',' · based on ') + sourceLabel : '') :
    viewRevision ? messageBasis + sourceLabel : modelView ? ui('空白光路','Empty layout') : ui('正在读取光路','Loading optical path');
  const needsLatestTools = ['analysis','result','tools'].includes(tab) && (!runId || runId===latest?.id);
  const fetchLatestTools = useRef(false);
  useLayoutEffect(()=>{ fetchLatestTools.current=needsLatestTools; },[needsLatestTools]);
  const workspace = state?.workspace || {};
  const busy = sending || steering || agentActive;
  const unknownOwner = latest?.execution_owner_state === 'unverified';
  const current = runId == null || runId === latest?.id ? latest :
    runDetail?.id === runId ? runDetail : state?.runs?.find(run => run.id === runId);
  const historicalError = detailFailure?.id === runId ? detailFailure.message : null;
  const detailError = runId != null && runId !== latest?.id ? historicalError : error;
  const showRun = async (selectedId, section='result', recordId=null) => {
    if (docked && document.fullscreenElement?.contains(conversationHost)) await document.exitFullscreen();
    setConversationOpen(false);
    setRunId(selectedId); setTab(section); setEvidenceTarget(recordId);
    setNavigation({destination:section});
  };
  const milestoneRequest=useRef(0);
  useEffect(()=>()=>{milestoneRequest.current++;},[id,conversationOpen,locationKey,tab]);
  async function openMilestone(task,step) {
    const ticket=++milestoneRequest.current;
    let chain;
    try {
      chain=await milestoneChainId(task,step,taskId=>workbenchApi.getRun(id,taskId));
    } catch {
      // The log has the normal detail error and retry controls.
    }
    if(!alive.current||ticket!==milestoneRequest.current)return;
    if(!chain)return showRun(task.id,'tools',step.tool_call_id??null);
    if(docked && document.fullscreenElement?.contains(conversationHost))await document.exitFullscreen();
    if(!alive.current||ticket!==milestoneRequest.current)return;
    setConversationOpen(false);
    openExternal('chain',chain);
  }
  const retryDetails = () => {
    setDetailFailure(null); setError(''); setDetailAttempt(n=>n+1);
    if (tab === 'result') setNavigation({destination:'result'});
  };
  const openMessageStudy = async (taskId,...args) => {
    if (docked && document.fullscreenElement?.contains(conversationHost)) await document.exitFullscreen();
    setConversationOpen(false);
    setRunId(taskId);
    openStudy(...args);
  };
  useLayoutEffect(() => {
    const target = navigation?.destination === 'result' || linkedRunId ? resultBody.current
      : navigation?.destination === 'tools' && !evidenceTarget ? benchHost?.parentElement?.querySelector('.wb-trace') : null;
    if (target) {
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'start'});
    }
  }, [navigation,linkedRunId]);
  const result = current?.stop_pending ? null : current?.result;
  function canvasLinks(models) {
    return models.map(model => {
      const rid = model.revision_id;
      const target=canvasHandoffTarget(rid,modelView);
      const separate=target==='separate';
      const label = model.variant_name || (model.kind === 'draft' ? ui('方案','Variant') : ui('光路','Layout'));
      const comparison=model.comparison;
      return <div key={rid} className="wb-model-choice">{target==='current'
        ? <button type="button" onClick={() => returnToBench('canvas')}>{ui('查看单段画布','View standalone canvas')} · {label} #{rid}</button>
        : <Link to={`/cases/${id}?model_revision=${rid}`}
        target={separate ? '_blank' : undefined} rel={separate ? 'noopener' : undefined}
        onClick={()=>{if (!separate) { setConversationOpen(false); setTab('project'); }}}>
        {separate ? ui('在新标签页打开','Open in new tab') : ui('打开单段光路','Open standalone layout')} · {label} #{rid}
      </Link>}
        {target!=='current' && <button type="button" onClick={()=>fileActions.current?.applyRevision(rid).catch(setEditorError)}>
          {ui('应用到画布','Apply to canvas')}</button>}
        {comparison?.structure && <small>{tidyNumbers(comparison.structure)}</small>}
        {!!comparison?.changes?.length && <small>{comparison.reference_revision_id && <>相对 #{comparison.reference_revision_id} · </>}
          {tidyNumbers(comparison.changes.join('，'))}{comparison.more_changes && '，另有改动'}</small>}
      </div>;
    });
  }
  const systemReceipt = current?.result_origin === 'system_receipt';
  const handoff = result?.failure_handoff;
  const interrupted = !current?.stop_pending && (systemReceipt || ['failed','cancelled'].includes(current?.status));
  const shownStatus = current?.execution_owner_state === 'unverified' ? 'unverified' : interrupted ? current.status : result?.status;
  const tools = current?.tools?.filter(call => call.name !== 'finish') || [];
  const resultChain = resultChainId(tools,current?.result_model);
  const factsRun = state?.runs?.find(run => run.result);
  const workbenchFiles = state?.attachments ?? workspace.attachments;
  const filesKnown = fileListReady || workbenchFiles != null;
  const attachments = useMemo(() => {
    if (fileListReady) return caseFiles;
    const merged = new Map((workbenchFiles || []).map(file => [file.id, file]));
    for (const file of caseFiles) merged.set(file.id, file);
    return [...merged.values()];
  }, [caseFiles, fileListReady, workbenchFiles]);
  const initializedComposer = useRef(false);
  const readWorkbench = data => {
    const headId=data.workspace.project_revision_id, resultId=data.runs[0]?.final_content_id;
    const previous=lastSnapshot.current;
    // The first load already fetches the optical record in parallel. A later
    // completed study can add scans and variants without replacing that head.
    if (previous?.caseId===id && previous.headId===headId && previous.resultId!==resultId) setWorkbenchChanges(n=>n+1);
    if (previous?.caseId===id && resultId && previous.resultId!==resultId) {
      onArtifactsChanged?.().catch(cause=>setError(cause));
    }
    const archiveIndex=data.archive_index;
    if (previous?.archiveIndex && archiveIndex && (previous.archiveIndex.count!==archiveIndex.count ||
        previous.archiveIndex.newest_id!==archiveIndex.newest_id)) refreshFiles?.();
    lastSnapshot.current={caseId:id,headId,resultId,archiveIndex};
    if (!initializedComposer.current) {
      const record = composerCache.read(data.draft_scope);
      if (record) {
        const accessible = new Set(data.attachments.map(a => a.id));
        const selectedIds = record.selected.filter(i => accessible.has(i));
        setMessage(text => text && text !== record.message ? [record.message, text].filter(Boolean).join('\n\n') : record.message);
        setContextRefs(referencesFor(record.refs));
        setTaskAccess(['inspect', 'run_only', 'save_only'].includes(record.taskAccess) ? record.taskAccess : 'auto');
        if (Number.isSafeInteger(record.tokenBudget) && record.tokenBudget>=10000 && record.tokenBudget<=1000000)
          setTokenBudget(record.tokenBudget);
        setSelected(previous => uniqueReferences([...previous, ...selectedIds]).slice(0, 8));
        setRestoredMessage(selectedIds.length === record.selected.length ? ui('已恢复本标签页的待发问题及引用。','Restored this tab’s message draft and references.') :
          ui('已恢复待发问题。原先引用的部分附件已移除，请在发送前核对。','Restored the message draft. Some referenced files were removed; review before sending.'));
      }
      initializedComposer.current = true; setComposerLoaded(true);
    }
    setState(previous=>mergeLatestMessages(previous,
      data.attachments || !previous?.attachments ? data : {...data,attachments:previous.attachments}));
  };
  const loadEarlier = async () => {
    const cursor = state?.message_page?.next_before_id;
    if (!cursor || historyPending) return;
    setHistoryPending(true);setHistoryError('');
    try {
      const page = await workbenchApi.earlierMessages(id,cursor);
      if (!alive.current) return;
      const first = scroll.current?.querySelector('[data-message-id]');
      if (first) readingAnchor.current = {node:first, top:first.getBoundingClientRect().top};
      followMessages.current = false;
      setState(previous=>prependMessages(previous,cursor,page));
    } catch (cause) {
      if (alive.current) setHistoryError(cause);
    } finally {
      if (alive.current) setHistoryPending(false);
    }
  };
  const refresh = async () => {
    const sequence = ++readSequence.current;
    try {
      const data = await workbenchApi.get(id,fetchLatestTools.current,!initializedComposer.current,20);
      if (alive.current && sequence === readSequence.current) readWorkbench(data);
    } catch (cause) {
      if (alive.current && sequence === readSequence.current) throw cause;
    }
  };
  const projectChanged = () => {
    refresh().catch(cause => setError({context:'after-save',cause}));
    return onArtifactsChanged?.();
  };
  useEffect(() => {
    alive.current = true;
    let active = true;
    Promise.resolve().then(() => active && refresh()).catch(cause => {
      if (alive.current) { setError(cause); setComposerLoaded(true); }
    });
    return () => { active = false; alive.current = false; readSequence.current++; };
  }, [id]);
  useEffect(() => {
    if (needsLatestTools && latest && !latest.tools_loaded) refresh().catch(cause => setError(cause));
  }, [id, needsLatestTools, latest?.id, latest?.tools_loaded, detailAttempt]);
  useEffect(() => {
    if (!runId || runId === latest?.id) return;
    let active = true;
    workbenchApi.getRun(id, runId).then(data => {
      if (active) { setRunDetail(data); setDetailFailure(null); }
    }).catch(cause => { if (active) setDetailFailure({id:runId,message:cause}); });
    return () => { active = false; };
  }, [id, runId, latest?.id, detailAttempt]);
  useEffect(() => {
    if (!agentActive || unknownOwner) return;
    let active = true;
    let timer,stream,inflight=false,queued=false;
    const poll = async () => {
      if(!active)return;
      if(inflight){queued=true;return;}
      inflight=true;clearTimeout(timer);
      try { await refresh(); }
      catch (cause) { if (active) setError(cause); }
      inflight=false;
      if (active) timer=setTimeout(poll,queued ? 0 : stream?.readyState===1 ? 15000 : 2000);
      queued=false;
    };
    if(latest?.id && typeof EventSource!=='undefined'){
      stream=new EventSource(API_BASE_URL+'/api/cases/'+id+'/workbench/runs/'+latest.id+'/stream');
      stream.onmessage=message=>{
        if(!active)return;
        try{
          const event=JSON.parse(message.data);
          setActivity(previous=>acceptActivity(previous,latest.id,event,message.lastEventId));
          if(event.type==='done'||event.type==='poll')stream.close();
          clearTimeout(timer);timer=setTimeout(poll,30);
        }catch{/* The next state read also covers incomplete transport events. */}
      };
      stream.onerror=()=>{clearTimeout(timer);timer=setTimeout(poll,100);};
    }
    timer = setTimeout(poll, 2000);
    return () => { active = false; stream?.close();clearTimeout(timer); };
  }, [id, agentActive, unknownOwner,latest?.id]);
  useLayoutEffect(() => {
    const box = scroll.current, anchor = readingAnchor.current;
    readingAnchor.current = null;
    if (!box || !conversationOpen) return;
    if (anchor && box.contains(anchor.node)) box.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
    else if (followMessages.current) positionLatestReply(box,tailId.current);
    else box.scrollTop = readingPosition.current;
  }, [state?.messages?.[0]?.id,state?.messages?.at(-1)?.id,docked,conversationOpen,historyPending]);
  useLayoutEffect(()=>{
    if(!conversationOpen || !scroll.current || typeof ResizeObserver==='undefined')return;
    const box=scroll.current;
    const observer=new ResizeObserver(()=>{
      if(followMessages.current && box.clientHeight && !box.querySelector('.agent-activity:last-child details[open]'))
        positionLatestReply(box,tailId.current);
    });
    observer.observe(box);
    if(box.lastElementChild)observer.observe(box.lastElementChild);
    return ()=>observer.disconnect();
  },[conversationOpen,docked,state?.messages?.at(-1)?.id]);
  useEffect(() => {
    if (!message.trim()) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [message]);
  useEffect(() => {
    if (!composerLoaded) return;
    if (message || selected.length || contextRefs.project_revision_id || contextRefs.system_chain_id || contextRefs.followCanvas || contextRefs.startEmpty || ['element_uids','project_objects','inventory_ids','tool_call_ids','artifact_ids'].some(k => contextRefs[k]?.length)) {
      composerCache.store({message, selected, refs:contextRefs, taskAccess, tokenBudget});
    } else composerCache.clear();
  }, [composerLoaded, message, selected, contextRefs, taskAccess, tokenBudget]);
  const seed = (text, refs = {}) => {
    openComposer();
    const normalized = referencesFor(refs);
    try {
      if(uniqueReferences([...selected,...normalized.attachment_ids]).length>8) throw new Error('本条消息最多引用 8 份文件。请先移除一份引用，再添加这段读数。');
      const prepared = appendDraft(message, text, contextRefs, normalized);
      setMessage(prepared.message); setContextRefs(prepared.refs); setComposerError('');
    } catch (cause) { setComposerError(cause); return; }
    if (normalized.attachment_ids.length) setSelected(previous => uniqueReferences([...previous, ...normalized.attachment_ids]).slice(0, 8));
  };
  const systemFileActions=useRef(null);
  useImperativeHandle(composerActions,()=>({quote:seed,openStudy,useFit,focusEditor:()=>tab==='chain'?chainHost.current?.focus({preventScroll:true}):fileActions.current?.focusEditor(),
    checkFileInputs:()=>{
      const editor=tab==='chain'?systemFileActions.current:fileActions.current;
      if (!editor) throw Error(ui('工程正在读取，请稍后保存。','The project is loading. Save once it finishes.'));
      editor.checkFileInputs();
    },prepareFileSave:async()=>{
      const editor=tab==='chain'?systemFileActions.current:fileActions.current;
      if (!editor) throw Error(ui('工程正在读取，请稍后保存。','The project is loading. Save once it finishes.'));
      return editor.prepare();
  },useOriginal:file=>useStudySource({file}),useMeasurement(source){
    clearStudySource();
    setTableSources(old=>[source,...old.filter(item=>item.source.sha256!==source.source.sha256 ||
      JSON.stringify(item.table)!==JSON.stringify(source.table))]);
    openInputs();
  }}));
  const send = async event => {
    event.preventDefault(); if (busy || uploading || !message.trim()) return;
    const token = composerCache.token.current;
    const refs = referencesFor({ ...contextRefs, attachment_ids: selected });
    const startEmpty = refs.startEmpty;
    delete refs.startEmpty;
    delete refs.followCanvas; // A composer binding. The request carries the model actually visible at submission.
    let model = {};
    setError(''); setEditorError(''); setComposerError('');
    setSending(true);
    let preparing = true;
    try {
      if (startEmpty) model = {viewed_empty_project:true};
      else if (!refs.project_revision_id && !refs.system_chain_id) {
        if (useSystemCanvas && !refs.element_uids.length && !refs.project_objects.length) {
          if (!systemFileActions.current) throw Error(ui('工作台正在读取整机，请稍后发送。','The workbench is loading the system. Send once it finishes.'));
          if (taskAccess !== 'auto' && (!systemView?.ready || (systemView.hasSystem && (systemView.dirty || !systemView.chainId)))) {
            throw Error(ui('本轮限制写入，无法自动保存当前整机草稿。请引用已有版本或从空工程开始。',
              'This task cannot auto-save a system draft. Select a saved revision or start empty.'));
          }
          const chainId = await systemFileActions.current.agentBasis(() => taskAccess === 'auto' && window.confirm(ui(
            '要引用当前整机，需要先保存一个新版本。保存后发送本轮消息？取消会保留草稿。',
            'Using this system requires a new saved revision. Save and send this message? Cancel to keep the draft.')));
          if (chainId === false) return;
          if (chainId) refs.system_chain_id = chainId;
          else model = {viewed_empty_project:true};
        } else {
          if (!fileActions.current) throw Error(ui('工作台正在读取工程，请稍后发送。','The workbench is loading the project. Send once it finishes.'));
          const {revision, ...input} = fileActions.current.agentModel();
          if (revision) refs.project_revision_id = revision;
          model = input;
          const chainId=systemView?.chainId??latestChainId;
          if(chainId && !model.viewed_empty_project)model.context_chain_id=chainId;
        }
      }
      preparing = false;
      // Preserve the current canvas and its linked chain while tools operate.
      if (tab==='project' || tab==='chain') setLocalRunId(null);
      else { setRunId(null); setTab('result'); }
      if (taskAccess !== 'auto') {
        const access = taskAccess === 'save_only'
          ? {mode:taskAccess, save_limit:1, write_tools:['save_optical_project', 'save_system_chain', 'update_system_chain_layout']}
          : {mode:taskAccess};
        model = {...model, tool_access:access};
      }
      if (tokenBudget) model = {...model, token_budget:tokenBudget};
      const submitted = await workbenchApi.run(id, message.trim(), selected, refs, model);
      if (!alive.current) { composerCache.clear(token); return; }
      if (useSystemCanvas || model.viewed_empty_project) setSentSystemRun(submitted.task_id);
      followMessages.current = true;
      if (token===composerCache.token.current) {
        composerCache.clear(token);
        setTaskAccess('auto'); setTokenBudget(null);
        setRestoredMessage(''); setMessage(''); setSelected([]); setContextRefs(emptyReferences());
      } else {
        setRestoredMessage(ui('已发送原问题。提交期间变更的草稿已保留，请核对再发送。','Original request sent. Your changed draft was retained. Review before sending again.'));
      }
      try { await refresh(); } catch (cause) { setError({context:'after-submit',cause}); }
    } catch (cause) {
      if (preparing) setEditorError(cause);
      else if ([400, 404, 422].includes(cause.status)) setComposerError(cause);
      else setError(cause);
    } finally { setSending(false); }
  };
  const [stopSending,setStopSending]=useState(false);
  const stopLatest=async(withCorrection=false)=>{
    if(!latest || stopSending || latest.stop_pending)return;
    const token=composerCache.token.current;
    setStopSending(true);setError('');
    try {
      let draft;
      if(withCorrection){
        const full=await workbenchApi.getRun(id,latest.id);
        draft=correctionDraft(full,message,contextRefs,selected);
        if(token!==composerCache.token.current)throw Error('准备期间待发内容或引用已改变，已保留最新草稿，尚未停止任务。请核对后重试。');
      }
      await workbenchApi.stop(id,latest.id);
      if(draft && token!==composerCache.token.current){setRestoredMessage(ui('停止请求已接收。你刚修改的草稿已保留，未被更正摘要覆盖；当前调用结束后可从原任务记录继续。','Stop requested. Your latest draft was retained without replacing it with the correction summary. Continue from the original task record once the call finishes.'));}
      else if(draft){setMessage(draft.text);setContextRefs(referencesFor(draft.refs));setSelected(draft.refs.attachment_ids);
        setRestoredMessage(ui('更正与原目标已保留为待发草稿。当前调用结束后，核对输入光路和引用，再点击发送开始新一轮。','The correction and original goal are retained as a message draft. Once the call finishes, review the input path and references, then send a new run.'));}
      await refresh();
    }catch(cause){setError(cause);}finally{setStopSending(false);}
  };
  const basisTokens = [
    ...(contextRefs.followCanvas ? [{key:'followCanvas', value:true, label:ui('当前画布','Current canvas')}] : []),
    ...(contextRefs.startEmpty ? [{key:'startEmpty', value:true, label:ui('空工程起点','Empty project')}] : []),
    ...(contextRefs.project_revision_id ? [{ key: 'project_revision_id', value: contextRefs.project_revision_id, label: `光路 #${contextRefs.project_revision_id}` }] : []),
    ...(contextRefs.system_chain_id ? [{ key: 'system_chain_id', value: contextRefs.system_chain_id, label: ui('整机 #','System #')+contextRefs.system_chain_id }] : []),
  ];
  const referenceTokens = [
    ...contextRefs.element_uids.map((uid, index) => {
      const elements = !contextRefs.project_revision_id || (contextRefs.project_revision_id === viewRevision && !modelView?.dirty)
        ? modelView?.project.system.elements : contextRefs.project_revision_id === workspace.project_revision_id ? workspace.elements : [];
      return {key:'element_uids', value:uid, label:elements?.find(element => element.uid === uid)?.name || `工程对象 ${index + 1}`};
    }),
    ...contextRefs.project_objects.map(object => ({
      key: 'project_objects', value: objectKey(object),
      label: objectLabel(!contextRefs.project_revision_id || (contextRefs.project_revision_id === viewRevision && !modelView?.dirty) ? viewedProject : null, object),
    })),
    ...contextRefs.inventory_ids.map(value => ({ key: 'inventory_ids', value, label: `库存 #${value}` })),
    ...contextRefs.tool_call_ids.map(value => ({ key: 'tool_call_ids', value, label: `工具调用 #${value}` })),
    ...contextRefs.artifact_ids.map(value => ({ key: 'artifact_ids', value, label: `已存结果 #${value}` })),
    ...selected.map(value => {
      const file = attachments.find(item => item.id === value);
      return {key:'attachment_ids', value, label:file ? (file.relative_path || file.filename)+' · #'+value : '附件 #'+value};
    }),
  ];
  const removeReference = token => {
    setComposerError('');
    if (token.key === 'attachment_ids') setSelected(previous => previous.filter(value => value !== token.value));
    else if (token.key === 'followCanvas' || token.key === 'startEmpty') setContextRefs(previous => ({...previous, [token.key]:false}));
    else if (token.key === 'project_revision_id') setContextRefs(previous => ({ ...previous, project_revision_id: null, element_uids: [], project_objects: [] }));
    else if (token.key === 'system_chain_id') setContextRefs(previous => ({ ...previous, system_chain_id: null }));
    else if (token.key === 'project_objects') setContextRefs(previous => ({ ...previous, project_objects: previous.project_objects.filter(object => objectKey(object) !== token.value) }));
    else setContextRefs(previous => ({ ...previous, [token.key]: previous[token.key].filter(value => value !== token.value) }));
  };
  const referenceChip=token=><button type="button" key={token.key+token.value} title={token.label} aria-label={ui('移除引用 ','Remove reference ')+token.label}
    onClick={()=>removeReference(token)}><bdi>{token.label}</bdi><span aria-hidden="true"> ×</span></button>;
  const systemInputLabel = !systemView?.ready ? ui('正在读取整机…','Loading the system…') :
    !systemView.hasSystem ? ui('整机画布为空','The system canvas is empty') :
    systemView.dirty ? ui('发送时保存当前整机草稿','Save the current system draft on send') :
    messageBasis+ui('整机 #','system #')+systemView.chainId+' · '+systemView.title;
  const inputBasis=contextRefs.startEmpty ? ui('下一条消息从空工程开始','Next message starts from an empty project') : contextRefs.project_revision_id
    ? messageBasis+ui('明确引用的版本 #','the selected revision #')+contextRefs.project_revision_id :
    contextRefs.system_chain_id ? messageBasis+ui('整机 #','system #')+contextRefs.system_chain_id :
    useSystemCanvas&&!contextRefs.element_uids.length&&!contextRefs.project_objects.length ? systemInputLabel : viewLabel;
  const resultBasis = current?.result_model || current?.model_basis;
  const resultRefs = { artifact_ids: current?.final_content_id ? [current.final_content_id] : [],
    tool_call_ids: current?.final_content_id ? [] : result?.evidence_tool_call_ids || [],
    project_revision_id: resultBasis?.revision_id ?? null, system_chain_id: resultBasis?.chain_id ?? null };
  const originalRequest = current?.request_references || state?.messages?.find(item => item.role === 'user' && item.metadata?.workbench_run_id === current?.id)?.metadata;
  const originalRefs = referencesFor(originalRequest?.context_refs);
  const requestedFiles = uniqueReferences([...originalRefs.attachment_ids, ...(originalRequest?.attachment_ids || [])]);
  const inputRevision = originalRefs.project_revision_id ?? current?.model_basis?.revision_id;
  const outputRevision = current?.result_model?.revision_id;
  const inputSystem = originalRefs.system_chain_id ?? current?.model_basis?.chain_id;
  const outputSystem = current?.result_model?.chain_id;
  const resumeBases = [];
  if (outputSystem && outputSystem!==inputSystem) resumeBases.push({key:'system-'+outputSystem,chain:outputSystem,label:ui('本轮保存的整机 #','System saved in this run #')+outputSystem});
  if (outputRevision && outputRevision !== inputRevision) {
    resumeBases.push({key:String(outputRevision), revision:outputRevision, label:ui('本轮保存的工程 #','Project saved in this run #')+outputRevision});
  }
  if (inputSystem) resumeBases.push({key:'system-'+inputSystem,chain:inputSystem,label:ui('原任务输入的整机 #','Original system input #')+inputSystem});
  else if (inputRevision) resumeBases.push({key:String(inputRevision), revision:inputRevision, label:ui('原任务输入的工程 #','Original task input #')+inputRevision});
  else if (current?.model_basis?.kind === 'empty') resumeBases.push({key:'empty', label:ui('原任务从空工程开始','Original task started empty')});
  else if (current && !resumeBases.length) {
    resumeBases.push({key:'empty', label:ui('起点未记录，使用空工程','No recorded input; start empty')}, {key:'canvas', label:ui('使用发送时查看的工程','Use the project viewed when sending')});
  }
  const resumeBlocked = busy || current?.tools_loaded === false || current?.execution_owner_state === 'unverified';
  const resumeRun = (chosen = resumeBases[0]) => {
    if (!current || resumeBlocked) return;
    // A custom API budget cannot be expressed by these four choices. Resume
    // it in inspection mode until the user chooses a scope for the new run.
    const access = originalRequest?.tool_access;
    if (access != null && taskAccess === 'auto') {
      const mode = typeof access === 'string' ? access : access.mode;
      setTaskAccess(mode === 'run_only' && !access.chain_ids ? 'run_only' : 'inspect');
    }
    if (!tokenBudget && current.token_budget?.limit) setTokenBudget(current.token_budget.limit);
    const continuing=chosen && (chosen.chain && chosen.chain===outputSystem && outputSystem!==inputSystem ||
      chosen.revision && chosen.revision===outputRevision && outputRevision!==inputRevision);
    const request=continuing ? ui(
      '接着上次已保存的版本做，先核对已有结果，只完成剩下的部分。原来的要求是',
      'Continue from the saved revision. Check prior results and complete only the remaining work. Original request'
    )+'\n'+current.goal : current.goal;
    seed(request, {
      ...originalRefs, attachment_ids:requestedFiles,
      tool_call_ids: uniqueReferences([...originalRefs.tool_call_ids, ...(result?.evidence_tool_call_ids || []), ...(result?.diagnostic_tool_call_ids || [])]),
      project_revision_id: chosen?.revision ?? null, startEmpty:chosen?.key === 'empty', followCanvas:chosen?.key === 'canvas',
      system_chain_id:chosen?.chain ?? null,
    });
  };
  const openComposer = () => {
    if(workbenchMenu.current)workbenchMenu.current.open=false;
    if(!conversationOpen)conversationTrigger.current=document.activeElement;
    setConversationOpen(true);
    if (conversationOpen) input.current?.focus({preventScroll:true});
  };
  const closeComposer = () => {
    setConversationOpen(false);
    const trigger=conversationTrigger.current;
    if(trigger?.isConnected)trigger.focus({preventScroll:true});
  };
  useLayoutEffect(() => {
    const host=chat.current;
    if (!conversationOpen || !host) return;
    const narrow=window.matchMedia('(max-width: 760px)');
    // Keep the optical canvas in view. Only move the document if the entire
    // dock is offscreen, e.g. when quoting evidence below a long layout.
    const bounds=host.getBoundingClientRect();
    if(!narrow.matches && (bounds.top>window.innerHeight-90 || bounds.bottom<90))
      host.scrollIntoView({block:'nearest'});
    input.current?.focus({preventScroll:true});
    // Some mobile keyboards resize only the visual viewport. Keep the composer inside its visible bottom.
    const viewport=window.visualViewport;
    const fitKeyboard=()=>{
      if (!narrow.matches) {
        const top=Math.max(0,Math.round(host.getBoundingClientRect().top));
        if (host.style.getPropertyValue('--bench-chat-top')!==top+'px')
          host.style.setProperty('--bench-chat-top',top+'px');
      }
      if (narrow.matches && viewport?.scale===1) {
        const covered=Math.max(0,window.innerHeight-viewport.offsetTop-viewport.height);
        host.style.setProperty('--bench-keyboard-inset',covered+'px');
        host.style.setProperty('--bench-chat-height',Math.round(viewport.height)+'px');
      } else {
        host.style.removeProperty('--bench-keyboard-inset');
        host.style.removeProperty('--bench-chat-height');
      }
    };
    fitKeyboard();
    // The sticky dock moves on desktop document scroll, including when a
    // toolbar takes focus. That scroll need not move the visual viewport.
    let frame;
    const refit=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=null;fitKeyboard();});};
    window.addEventListener('scroll',refit,{passive:true});
    window.addEventListener('resize',refit);
    viewport?.addEventListener('resize',refit);
    viewport?.addEventListener('scroll',refit);
    const observer=typeof ResizeObserver==='undefined' ? null : new ResizeObserver(refit);
    if(host.parentElement)observer?.observe(host.parentElement);
    return ()=>{
      observer?.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll',refit);
      window.removeEventListener('resize',refit);
      viewport?.removeEventListener('resize',refit);
      viewport?.removeEventListener('scroll',refit);
      host.style.removeProperty('--bench-chat-top');
      host.style.removeProperty('--bench-keyboard-inset');
      host.style.removeProperty('--bench-chat-height');
    };
  },[docked,conversationHost,conversationOpen]);
  useEffect(() => {
    if (composerLoaded && hash === '#agent') openComposer();
  }, [id, composerLoaded,hash]);
  const returnToBench = destination => {
    if(destination==='canvas')setTab('project');
    const useWholeSystem=destination!=='canvas' && (tab==='chain' || hasWholeSystem && !showBench);
    if(useWholeSystem && tab!=='chain')setTab('chain');
    setConversationOpen(false);
    requestAnimationFrame(()=>{
      const bench=useWholeSystem ? chainHost.current : benchHost?.querySelector('.optical-bench');
      bench?.scrollIntoView({block:'start'});
      if (destination === 'canvas' || useWholeSystem) { bench?.focus({preventScroll:true}); return; }
      const trigger=conversationTrigger.current;
      (docked && trigger?.isConnected && bench?.contains(trigger) && trigger.getBoundingClientRect().top<window.innerHeight
        ? trigger : bench?.querySelector('.bench-agent') || bench)?.focus({preventScroll:true});
    });
  };
  const steerBlocked = basisTokens.length || referenceTokens.length || taskAccess !== 'auto'
    ? ui('新引用和权限需另开一轮。','New references or permissions require a new run.')
    : message.trim().length > 2000 ? ui('本轮补充限 2000 字。','Keep updates within 2,000 characters.') : '';
  const steer = async () => {
    const text=message.trim();
    if(!text || steerBlocked || !agentActive || unknownOwner || stopSending || latest.stop_pending ||
        steering || sending || uploading || !composerLoaded || steerRequest.current?.busy)return;
    const token=composerCache.token.current;
    const last=steerRequest.current;
    const clientId=last?.taskId===latest.id && last.text===text ? last.clientId : localId();
    steerRequest.current={taskId:latest.id,text,clientId,busy:true};
    setSteering(true); setComposerError('');
    try {
      await workbenchApi.steer(id,latest.id,text,clientId);
      steerRequest.current=null;
      if (!alive.current) { composerCache.clear(token); return; }
      if(token===composerCache.token.current) {
        composerCache.clear(token);
        setMessage(''); setRestoredMessage('');
      }
      followMessages.current=true;
      await refresh().catch(setError);
    } catch (cause) {
      if (steerRequest.current) steerRequest.current.busy=false;
      setComposerError(cause);
      await refresh().catch(setError);
    } finally { setSteering(false); }
  };
  const chatRuns=new Map((state?.runs || []).map(task=>[task.id,task]));
  const noFinalReply=latest && !state?.messages?.some(item=>item.role==='assistant' && item.metadata?.workbench_run_id===latest.id);
  const processFor=(task,live=false)=><AgentActivity key={task.id} task={task} active={live} activity={activity}
    onMilestone={openMilestone}
    stateText={stateText} onResult={live || !noFinalReply || task!==latest ? null : ()=>showRun(task.id)}
    onRecord={record=>showRun(task.id,'tools',record)}/>;
  const conversationLabel = ui(`${assistantName} 工程对话`,`Project chat with ${assistantName}`);
  const conversation = <aside ref={chat} className="wb-conversation agent-dock" hidden={!conversationOpen} aria-label={conversationLabel} onKeyDown={event=>{
    if (conversationOpen && event.key==='Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing &&
       !event.target.closest('dialog')) {
      event.preventDefault(); closeComposer();
    }
  }}><div className="wb-heading"><h2>
    <AgentSettingsLauncher className="agent-profile-link" label={ui(`${assistantName} 资料与模型设置`,`${assistantName} profile and model settings`)}>
      <AgentAvatar size={30}/><span>{assistantName}</span>
    </AgentSettingsLauncher>
  </h2><div className="wb-chat-actions">
    <AgentSettingsLauncher className="bench-text-btn"/>
    <button type="button" className="bench-text-btn" title={ui('收起工程对话','Close conversation')} onClick={closeComposer}>{ui('收起 ×','Close ×')}</button></div></div>
      <div className="wb-messages" ref={scroll} aria-live="polite"
        onScroll={e=>{
          const box=e.currentTarget;
          if (!box.clientHeight) return;
          readingPosition.current=box.scrollTop;
          followMessages.current=box.scrollHeight-box.scrollTop-box.clientHeight<24;
          if(followMessages.current && box.lastElementChild?.offsetHeight>box.clientHeight)tailId.current=box.lastElementChild.dataset.messageId;
          setShowJump(!followMessages.current);
        }}>
        {state?.message_page?.next_before_id && <button type="button" className="btn btn-secondary" disabled={historyPending}
          onClick={loadEarlier}>{historyPending?ui('正在读取…','Loading…'):ui('查看更早的对话','Load earlier messages')}</button>}
        {historyError && <p role="alert">{ui('较早对话读取失败。','Earlier messages could not be loaded. ')}{errorLabel(historyError)}</p>}
        {!state?.messages?.length && <div className="wb-welcome">
          <strong>{ui('想验证什么？','What would you like to test?')}</strong>
          <p>{ui('告诉我实验目标，或在光路上选中元件来提问。','Describe your goal or select a component on the bench to ask about it.')}</p>
          {(caseData.goal?.trim() || caseData.description?.trim()) && <button className="btn btn-secondary" onClick={() => seed([caseData.goal, caseData.description].filter(Boolean).join('\n'),{},docked)}>{ui('引用工程资料 →','Use project context →')}</button>}
        </div>}
        {state?.messages?.map(item => {
          const task=chatRuns.get(item.metadata?.workbench_run_id);
          const delivery=steerState(item,task,ui);
          const author=messageAuthor(item,task || current,ui);
          return <React.Fragment key={item.id}>
          {item.role==='assistant' && task && conversationOpen && processFor(task)}
          <article className={`wb-message ${item.role}`} data-message-id={item.id}><small className="agent-author">
            {author===assistantName && <AgentAvatar size={22}/>}{author}
          </small>
          {item.role === 'assistant' && item.metadata?.workbench_run_id === current?.id && systemReceipt && handoff
            ? <HandoffMessage handoff={handoff}/>
            : <ConversationText content={item.content} canExpand={item.role==='assistant' && Boolean(item.metadata?.workbench_run_id)}/>}
          {!!item.metadata?.attachment_ids?.length && <small>{ui('引用附件','Referenced files')} · {item.metadata.attachment_ids.length}</small>}
          {delivery && <small className="agent-delivery">{ui('补充','Update')} · {delivery}</small>}
          {item.role === 'assistant' && editableModels(item.metadata).length > 0 && (hasWholeSystem
            ? <details className="wb-standalone-archive"><summary>{ui('本轮单段光路存档','Standalone layouts archived in this run')}</summary>
              <div className="wb-model-choices">{canvasLinks(editableModels(item.metadata))}</div></details>
            : <div className="wb-model-choices">{canvasLinks(editableModels(item.metadata))}</div>)}
          {item.role==='assistant' && !!item.metadata?.study_views?.length &&
            <div className="wb-message-studies" aria-label={ui('这条答复引用的计算','Calculations referenced by this reply')}>{item.metadata.study_views.map(view=>
              <StudyRecordLink key={view.tool_call_id} view={view} title={view.title} onOpenStudy={(...args)=>openMessageStudy(item.metadata.workbench_run_id,...args)}/>)}</div>}
          {item.role==='assistant' && item.metadata?.workspace_files?.map(file=>
            <button type="button" className="agent-file" key={file.attachment_id}
              onClick={()=>openFiles(file.attachment_id)}>{file.path} ↗</button>)}
          {item.metadata?.workbench_run_id && item.role === 'assistant' && <div className="agent-reply-actions">
            <button type="button" onClick={() => showRun(item.metadata.workbench_run_id)}>
              {item.metadata?.result_origin === 'system_receipt' ? ui('查看任务回执','View task receipt') : ui('查看结果 ↗','View result ↗')}</button>
            {item.metadata.result_origin!=='system_receipt' && <CopyReply text={item.content}/>}
          </div>}</article></React.Fragment>;
        })}
        {conversationOpen && noFinalReply && processFor(latest,agentActive)}
      </div>
      {showJump && <button type="button" className="agent-jump" onClick={()=>{
        followMessages.current=true;
        tailId.current=scroll.current.lastElementChild?.dataset.messageId;
        scroll.current.scrollTop=scroll.current.scrollHeight;
        setShowJump(false);
      }}>↓ {ui('回到最新消息', 'Latest message')}</button>}
      {sending && <p className="wb-progress" role="status">{ui('正在提交…','Sending…')}</p>}
      {conversationOpen && agentActive && <div className="wb-progress agent-controls">
        {unknownOwner ? <button type="button" onClick={()=>refresh().catch(setError)}>{ui('重新检查状态','Check status again')}</button>
          : <TaskProgress task={latest}/>}
        <button type="button" disabled={stopSending || latest.stop_pending || steering} onClick={()=>stopLatest()}>
          {stopSending || latest.stop_pending ? ui('停止中…','Stopping…') : unknownOwner ? ui('结束任务 #','End task #')+latest.id : ui('停止','Stop')}
        </button>
      </div>}
      {restoredMessage && <p className="wb-engine" role="status">{restoredMessage}</p>}
      {composerCache.warning && <p className="wb-error" role="alert">{composerCache.warning}</p>}
      <form onSubmit={send} className="wb-composer" data-active={!!agentActive}>
        <div className="agent-draft">
        {(basisTokens.length>0 || referenceTokens.length>0) &&
          <section className="wb-message-context" aria-label={ui('下一条消息引用','References for next message')}>
            {basisTokens.map(referenceChip)}{referenceTokens.map(referenceChip)}
          </section>}
        <textarea id={`wb-message-${id}`} ref={input} disabled={sending || steering || !composerLoaded} rows={2} value={message} maxLength={24000}
          aria-label={ui('需求、补充信息或追问','Requirements, context or follow-up')} aria-keyshortcuts="Control+Enter Meta+Enter"
          onKeyDown={event=>{
            if (event.key==='Enter' && (event.ctrlKey||event.metaKey) && !event.repeat && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if(!busy && !uploading && message.trim())event.currentTarget.form.requestSubmit();
            }
          }}
          onChange={event=>{setComposerError('');setMessage(event.target.value);}}
          placeholder={agentActive ? ui('补充本轮要求，或写下次要问的内容…','Add instructions or draft your next question…')
            : ui('给 Weft Agent 发消息…','Message Weft Agent…')}/>
        {agentActive && message.trim() && <div className="wb-pending-draft">
          {steerBlocked && <p>{steerBlocked}</p>}
          <button type="button" disabled={steering || stopSending || latest.stop_pending || unknownOwner} onClick={()=>stopLatest(true)}>{ui('停止并转为新一轮草稿','Stop and prepare a new run')}</button>
        </div>}
        {composerError && <p className="wb-error" role="alert">{errorLabel(composerError)}</p>}
        </div>
        <ComposerTools caseId={id} transfers={transfers} uploading={uploading} setUploading={setUploading}
          disabled={busy || !composerLoaded} files={attachments} selected={selected} setSelected={setSelected}
          openWorkspace={()=>openFiles(null,null,'workspace')} basis={agentActive||basisTokens.length?'':inputBasis}
          access={taskAccess} setAccess={setTaskAccess} budget={tokenBudget} setBudget={setTokenBudget}>
          {agentActive ? <button type="button" key="steer" className="agent-send" onClick={steer}
            disabled={!!steerBlocked || stopSending || steering || latest.stop_pending || unknownOwner || !composerLoaded || uploading || !message.trim()}>
            {steering ? ui('发送中…','Sending…') : ui('补充本轮','Steer')}<SendIcon/></button>
          : <button type="submit" key="send" aria-label={sending ? ui('发送中…','Sending…') : ui('发送','Send')}
            title={ui('发送 · Ctrl + Enter','Send · Ctrl + Enter')} className="agent-send"
            onMouseDown={event=>{if(event.button===0){event.preventDefault();event.currentTarget.focus({preventScroll:true});}}}
            disabled={busy || !composerLoaded || uploading || !message.trim()}><SendIcon/></button>}
        </ComposerTools>
      </form>{editorError && <div className="wb-error" role="alert">{errorLabel(editorError)} <button onClick={()=>{
        if(useSystemCanvas)returnToBench();
        else {setConversationOpen(false); fileActions.current?.focusEditor();}
      }}>{ui('回到工程编辑','Return to project editor')}</button></div>}
      {error && <div className="wb-error" role="alert">
        {error.context==='after-save' && ui('工程已保存，但未能刷新对话与任务记录。','The project was saved, but its conversation and task history could not be refreshed. ')}
        {error.context==='after-submit' && ui('任务已提交。重新连接即可查看进度。','The task was submitted. Reconnect to see its progress. ')}
        {errorLabel(error.context ? error.cause : error)}
        <button onClick={() => refresh().then(() => setError('')).catch(setError)}>{ui('重新连接','Reconnect')}</button>
      </div>}
    </aside>;
  const liveAction=agentActive ? activityLabel(latest,activity,ui) : '';
  function externalChanged(rows) {
    refresh().catch(setError);
    setWorkbenchChanges(n=>n+1);
    onArtifactsChanged?.()?.catch(setError);
    const run=rows.find(r=>r.chain_run_id&&r.chain_id===systemView?.chainId)??rows.find(r=>r.chain_run_id);
    if(run)setExternalRun(run);
    const successor=externalSuccessor(rows,systemView,{pinned:linkedChainId,
      editing:dirty||positionPending||rawPending||trial,viewRevision});
    if(successor)setExternalChain({id:successor,from:systemView?.chainId??null});
    if(tab==='project'&&(dirty||positionPending||rawPending||trial||viewRevision))setLocalTab('project');
  }
  function openExternal(target,number) {
    const next=new URLSearchParams(search);
    for(const key of ['study','run','model_revision','chain'])next.delete(key);
    next.set(target,String(number));
    if(target==='chain'){setChainVisited(true);setHistoryRequest(n=>n+1);}
    if(target==='model_revision')setLocalTab('project');
    setSearch(next);
  }
  function keepSystemDraft(currentId) {
    setExternalChain(null);
    if(!linkedChainId)return;
    const next=new URLSearchParams(search);
    if(currentId)next.set('chain',String(currentId));
    else next.delete('chain');
    setLocalTab('chain');
    setSearch(next,{replace:true});
  }
  const primaryNav = <nav className="wb-primary-actions" aria-label={ui('当前工程操作','Project actions')}>
      {hasWholeSystem?<button type="button" className={'wb-seg'+(tab==='chain'?' active':'')} aria-pressed={tab==='chain'}
        onClick={()=>{if(tab!=='chain')setTab('chain');else if(workbenchMenu.current)workbenchMenu.current.open=false;}}>{ui('整机多级链路','Multi-stage chain')}</button>:
        <><button type="button" className={'wb-seg'+(tab==='project'?' active':'')} aria-pressed={tab==='project'} onClick={()=>setTab('project')}>{ui('自由实验台','Free bench')}</button>
          <button type="button" className={'wb-seg'+(tab==='chain'?' active':'')} aria-pressed={tab==='chain'} onClick={()=>setTab('chain')}>{ui('多级整机','Multi-stage')}</button>
          <button type="button" className="wb-seg" onClick={openInputs}>{ui('物理计算','Solvers')}</button></>}
      <button type="button" className={'wb-seg'+(tab==='analysis'?' active':'')} aria-pressed={tab==='analysis'} onClick={()=>setTab('analysis')}>{ui('分析记录','Analysis history')}</button>
      <button type="button" className={'wb-seg'+(['result','evidence','tools'].includes(tab)?' active':'')} aria-pressed={['result','evidence','tools'].includes(tab)} onClick={()=>setTab('result')}>{ui('任务与证据','Tasks & evidence')}</button>
      <button type="button" className={'wb-seg wb-seg-agent'+(conversationOpen?' active':'')} aria-pressed={conversationOpen}
        title={liveAction || conversationLabel} onClick={()=>conversationOpen?closeComposer():openComposer()}>
        <AgentAvatar size={19}/> {assistantName}{agentActive&&<i className="wb-live-dot" aria-label={ui('任务进行中','Task running')}/>}
        {!conversationOpen && liveAction && <small aria-hidden="true" className="agent-nav-action">{liveAction}</small>}
      </button>
      {state?.external_operations&&<ExternalActivity key={id} caseId={id} initial={state.external_operations}
        onActivity={setExternalFeed} onChange={externalChanged} onOpen={openExternal} dirty={dirty||positionPending||rawPending||systemView?.dirty}/>}
      {hasWholeSystem&&<details className="wb-workbench-menu" ref={workbenchMenu}
        onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;}}
        onKeyDown={event=>{
        if(event.key==='Escape'&&event.currentTarget.open){
          event.currentTarget.open=false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}>
        <summary className="wb-seg">{ui('更多','More')}</summary>
        <div className="wb-workbench-menu-panel">
          <button type="button" onClick={openInputs}>{ui('手工计算','Manual calculation')}</button>
          <button type="button" onClick={()=>setTab('evidence')}>{ui('证据与约束','Evidence and constraints')}</button>
          <button type="button" onClick={()=>setTab('tools')}>{ui('执行记录','Execution log')}</button>
          <details className="wb-standalone-archive"><summary>{ui('单段光路与存档','Standalone layouts and archives')}{modelView?.dirty?' · '+ui('有草稿','Has draft'):''}</summary>
            <div className="wb-model-choices"><button type="button" onClick={()=>setTab('project')}>{ui('当前单段光路','Current standalone layout')} · {tidyNumbers(canvasLabel)}</button>
              {canvasLinks(otherModels)}</div>
          </details>
        </div>
      </details>}
    </nav>;
  return <AgentFeed key={id} task={latest} stream={activity} external={externalFeed} label={liveAction}>
  <div className={'wb-workspace'+(docked?' wb-canvas-conversation':'')+(tab==='chain'?' wb-system-workspace':'')+(!docked&&conversationOpen?' wb-chain-conversation':'')}>
    {navSlot ? createPortal(primaryNav,navSlot) : primaryNav}
    {tab===null&&<p className="wb-stage field-note" role="status">{ui('正在读取工程画布…','Loading project canvas…')}</p>}
    <div className="wb-stage" ref={setBenchHost} tabIndex={-1} hidden={!showBench} />
    {(chainVisited||useSystemCanvas)&&<div className="wb-chain-stage" id="current-system-canvas" ref={chainHost} tabIndex={-1} hidden={tab!=='chain'}><SystemChainWorkbench key={id} caseId={id} draftScope={caseData.draft_scope}
      active={useSystemCanvas} requestedId={linkedChainId??followingSystemId??liveTarget??pendingExternal(externalChain,systemView)?.id}
      requestKey={linkedChainId?locationKey:null} externalRun={externalRun}
      history={chainHistory} refreshList={()=>setHistoryRequest(n=>n+1)}
      canvas={modelView} files={attachments} onOpenStudy={openStudy} documentActions={systemFileActions}
      onSystemView={receiveSystemView} onKeepDraft={keepSystemDraft}
      onSaved={()=>{setWorkbenchChanges(n=>n+1);onArtifactsChanged?.();}}/></div>}
    {showBench && conversationHost ? createPortal(conversation,conversationHost) : conversation}
    <div className={'wb-results'+(tab==='project'&&showBench?' wb-results-bench-folded':'')} role="region" aria-label={ui('工作台记录与计算','Workbench records and calculations')} hidden={tab===null||tab==='chain'}>
      {!(tab==='project'&&showBench) && <>
        <div className="wb-result-header">{!!state?.runs?.length && <label className="wb-run-selector">{ui('查看任务','View run')}<select aria-label={ui('任务轮次','Task run')} value={runId ?? current?.id ?? ''} onChange={event => { setRunId(Number(event.target.value)); if(tab==='analysis')setStudyRunId(null); if (['project', 'evidence'].includes(tab)) setTab('result'); }}>{runId != null && !state.runs.some(run=>run.id===runId) && <option value={runId}>{ui('历史任务','Archived run')} #{runId}</option>}{state.runs.map(run => <option key={run.id} value={run.id}>{ui('任务','Run')} #{run.id} · {stateText(taskState(run),ui)}</option>)}</select></label>}
          <div className="wb-workspace-context">{showBench&&<button onClick={() => setTab('project')}>{canvasLabel}{viewedMode && (viewRevision || modelView?.dirty) ? ' · ' + (systemModes[viewedMode] || viewedMode) : ''}</button>}
          <span>{showBench && viewedWavelength != null && viewedWavelength+' nm · '}{filesKnown ? ui(`${attachments.length} 份资料`,`${attachments.length} files`) : ui('资料清单尚未读入','File list has not loaded')}</span><button onClick={() => setTab('evidence')}>{ui('核对依据与约束 →','Review evidence and constraints →')}</button></div>
        </div>
        <nav className="wb-tabs" aria-label={ui('实验工作台视图','Workbench views')}>{[['project', '当前工程','Current project'], ['result', '任务结果','Task results'], ['analysis', '分析记录','Analysis history'], ['evidence', '证据与约束','Evidence and constraints'], ['tools', '执行记录','Execution log']].filter(([key])=>key!=='project'||!hasWholeSystem).map(([key, zh, en]) => <button key={key} className={tab === key ? 'active' : ''} aria-pressed={tab === key} onClick={() => {
          if(linkedStudy.id){setLocalStudyRunId(linkedStudy.id);setStudyFocus({id:linkedStudy.id});}setTab(key);
        }}>{ui(zh,en)}</button>)}</nav>
      </>}
      {linkedStudy.error && <p className="wb-error" role="alert">{errorLabel(linkedStudy.error)} <button type="button" onClick={()=>setTab('analysis')}>{ui('关闭链接提示','Dismiss link notice')}</button></p>}
      {['analysis','tools','result'].includes(tab) && current?.tools_loaded===false && <p role="status" className="field-note">
        {detailError ? <>{ui(`任务 #${current.id} 的执行明细尚未载入。`,`Execution details for run #${current.id} could not be loaded. `)}{errorLabel(detailError)} <button onClick={retryDetails}>{ui('重新读取','Reload')}</button></>
          : '正在读取任务 #'+current.id+' 的执行明细…'}</p>}
      <div hidden={tab !== 'project'}>
        {showBench ? <details className="wb-legacy-details"><summary>{ui('高级工程明细 · 实物对象、波前曲率表与原始模型 JSON','Advanced project details · objects, wavefront table & raw model JSON')}</summary><OpticalProject caseId={id} fileActions={fileActions} savedStudyId={savedStudyId} onOpenStudy={openStudy} onUseQuantity={useStudySource} files={attachments} benchHost={benchHost} openFiles={openFiles}
          benchChat={{host:setConversationHost,open:openComposer,close:closeComposer,docked,ask:seed}}
          showProject={() => setTab('project')} onAsk={seed} onProjectChanged={projectChanged} onModelView={receiveModel} pending={busy}
          activeTask={agentActive ? latest : null} reportedHead={workspace.project_revision_id} refreshToken={workbenchChanges}
          defaultRevision={singleCanvasCandidate(availableModels,busy)}
          availableAlternatives={!hasWholeSystem&&otherModels.length>0&&
            <details className="wb-standalone-archive"><summary>{ui('其他光路方案','Other optical layouts')}</summary>
              <div className="wb-model-choices">{canvasLinks(otherModels)}</div></details>}/></details>
        : <OpticalProject caseId={id} fileActions={fileActions} savedStudyId={savedStudyId} onOpenStudy={openStudy} onUseQuantity={useStudySource} files={attachments} benchHost={benchHost} openFiles={openFiles}
          benchChat={{host:setConversationHost,open:openComposer,close:closeComposer,docked,ask:seed}}
          showProject={() => setTab('project')} onAsk={seed} onProjectChanged={projectChanged} onModelView={receiveModel} pending={busy}
          activeTask={agentActive ? latest : null} reportedHead={workspace.project_revision_id} refreshToken={workbenchChanges}
          defaultRevision={singleCanvasCandidate(availableModels,busy)}
          availableAlternatives={!hasWholeSystem&&otherModels.length>0&&
            <details className="wb-standalone-archive"><summary>{ui('其他光路方案','Other optical layouts')}</summary>
              <div className="wb-model-choices">{canvasLinks(otherModels)}</div></details>}/>}
      </div>
      {tab === 'analysis' && <><ScientificStudies entryRef={focusStudyEntry} key={studyEntry.sequence} caseId={id} draftScope={caseData.draft_scope} latestStudy={savedStudyId} canvas={modelView} defaultRevision={viewRevision || workspace.project_revision_id} sourceRequest={studyEntry.source} clearSource={clearStudySource} onContinue={useStudySource} onSaved={setSavedStudyId} onAsk={seed} latestRun={latest?.id} latestStatus={latest?.status} files={attachments} tableSources={tableSources} openFiles={openFiles} runId={studyRunId} setRunId={setStudyRunId} hasRunResults={!!current?.tools_loaded} openStudy={openStudy} focusRequest={studyFocus} openStudyInput={(...args)=>fileActions.current.openStudyInput(...args)}/>
        {current?.tools_loaded && <>
          {!studyRunId && <h3 className="wb-analysis-title">{ui(`任务 #${current.id} 的计算与方案`,`Calculations and designs for run #${current.id}`)}</h3>}
          <NumericalResults viewingRecord={Boolean(studyRunId)} onUseFit={useFit} caseId={id} key={current.id} calls={tools} onAsk={seed} onOpenStudy={openStudy}/>
        </>}</>}
      {tab === 'evidence' && <EvidenceView caseData={caseData} workspace={workspace} attachments={attachments} filesKnown={filesKnown} factsRun={factsRun} latestRun={latest} onAsk={seed} selected={selected} setSelected={setSelected} disabled={busy || uploading} />}
      {tab === 'tools' && <div className="wb-trace"><h3 className="wb-analysis-title">{ui(`任务 #${current?.id || '—'} 的执行记录`,`Execution log for run #${current?.id || '—'}`)}</h3>{!tools.length && current?.tools_loaded!==false && <p className="wb-muted">{assistantName} 调用工具后，执行目的与结果会显示在这里。</p>}{tools.map(call => <ToolTrace onUseFit={useFit} caseId={id} key={call.id} call={call} onAsk={seed} onOpenStudy={openStudy} highlighted={tab === 'tools' && evidenceTarget === call.id} />)}</div>}
      {tab === 'result' && <>
        {current?.model_basis && <StudyModelReceipt key={current.id} caseId={id} input={current.model_basis} result={current.result_model}
          disabled={sending} onAsk={seed} onAdopting={() => fileActions.current?.startHeadUpdate(false) || projectChanged} />}
        {!current && !runId && <section className="wb-empty"><div className="wb-orbit">λ</div><h3>从实验目标开始。</h3><p>向 {assistantName} 描述目标，或上传实物标签、测量数据和资料。它可以建立模型、比较方案，并说明还需要哪些信息。</p><div className="wb-capability-grid">{[['设计与建模', '单程光路、谐振腔、参数扫描'], ['元件与方案', '查库存、核规格、保留实物约束'], ['实验与数据', '拟合数据、诊断问题、指导补测'], ['证据与研究', '读取附件、查阅依据、识别缺口']].map(([title, description]) => <div key={title}><strong>{title}</strong><small>{description}</small></div>)}</div><Link to="/inventory">查阅元件库 →</Link></section>}
        <div ref={resultBody} tabIndex={-1} role="region" aria-label={current || runId ? ui(`任务 #${runId ?? current.id} 的结果`,`Result for run #${runId ?? current.id}`) : ui('任务结果','Task result')}>
        {current?.agent_profile && <AgentRunProfile profile={current.agent_profile}/>}
        {resultChain && <Link className="btn btn-secondary" to={`/cases/${id}?chain=${resultChain}`}>
          {ui('打开本轮全链路系统','Open the system from this run')} #{resultChain}
        </Link>}
        {!current && runId && <p role={historicalError ? 'alert' : 'status'}>{historicalError ? <>{ui(`读取任务 #${runId} 失败。`,`Could not load run #${runId}. `)}{errorLabel(historicalError)} <button type="button" onClick={retryDetails}>{ui('重新读取','Reload')}</button></> : ui(`正在读取任务 #${runId}…`,`Loading run #${runId}…`)}</p>}
        {current && !result && <section className="wb-pending"><span className="wb-eyebrow">{stateText(taskState(current),ui)}</span><h3>{current.goal.split('\n')[0].slice(0, 140)}</h3><details className="wb-goal"><summary>{ui('展开完整任务与约束','Expand full task and constraints')}</summary><p>{current.goal}</p></details><p>{interrupted ? (current.steps?.at(-1)?.summary || stateText(taskState(current),ui)) : (current.steps?.at(-1)?.purpose || ui(`${assistantName} 正在读取工程资料。`,`${assistantName} is reading the project and available context.`))}</p>{tools.map(call => <ToolTrace onUseFit={useFit} caseId={id} key={call.id} call={call} onAsk={seed} onOpenStudy={openStudy} highlighted={tab === 'tools' && evidenceTarget === call.id} />)}{interrupted && <ResumeTask key={current.id} bases={resumeBases} onResume={resumeRun} disabled={resumeBlocked}/>}</section>}
        {result && <><section className="wb-answer"><div className="wb-row"><span className={`wb-status ${shownStatus}`}>{stateText(shownStatus,ui)} · {ui('任务','Run')} #{current.id}</span><button className="btn btn-secondary" onClick={() => saveJSON(`case-${id}-run-${current.id}.json`, current)}>{ui('导出本轮记录','Export this run')}</button></div>
          {systemReceipt && <h3>{ui('系统执行回执','System execution receipt')}</h3>}
          {current.execution_owner_state === 'unverified' && current.id !== latest?.id && <div className="wb-row">
            <button className="btn btn-secondary" onClick={() => setDetailAttempt(n => n + 1)}>{ui('重新检查状态','Check status again')}</button>
            <button className="btn btn-secondary" onClick={() => workbenchApi.stop(id, current.id).then(() => {
              setDetailAttempt(n => n + 1); return refresh();
            }).catch(cause => setError(cause))}>{ui('结束任务 #','End task #')}{current.id}</button></div>}
          {current.result_origin === 'recorded_model_finish' && <h3>{ui('从执行记录恢复的模型答复','Model reply restored from execution records')}</h3>}
          {current.result_origin === 'archived' && <div><h3>{ui('历史任务记录','Archived task record')}</h3><p>这份归档未标注答复来源。可在执行记录中查看当时保存的工具输入和结果。</p></div>}
          <details className="wb-goal"><summary>{ui('本轮目标','Run goal')}</summary><p>{current.goal}</p></details>
          {handoff && systemReceipt ? <details className="wb-goal"><summary>{ui('完整回执原文','Complete original receipt')}</summary><AgentText>{result.summary}</AgentText></details>
            : <AgentText>{result.summary}</AgentText>}
          <DesignHistory calls={tools} caseId={id} afterUpdate={current?.latest_steering_step} onRecord={value=>{setEvidenceTarget(value);setTab('tools');}}/>
          <EngineeringParameters calls={tools} onRecord={value=>{setEvidenceTarget(value);setTab('tools');}}/>
          {bullets(result.findings, 'wb-findings')}
          {handoff && <>{!systemReceipt && <h3>{ui('系统整理的任务交接','System task handoff')}</h3>}<TaskHandoff handoff={handoff}
            calls={tools} onOpenStudy={openStudy} onRecord={id => {setEvidenceTarget(id);setTab('tools');}}
            onFile={openFiles} key={current.id} requestedFiles={requestedFiles} bases={resumeBases} onResume={resumeRun} busy={resumeBlocked}/></>}
          {!!result.assumptions?.length && <details><summary>采用的假设 · {result.assumptions.length}</summary>{bullets(result.assumptions)}</details>}{!!result.facts?.length && <details><summary>事实与来源 · {result.facts.length}</summary>{result.facts.map((fact, index) => <p key={index}><small>{factKinds[fact.kind]} · {fact.source}</small><br />{fact.statement}</p>)}</details>}
          {!handoff && (systemReceipt ? <div className="wb-receipt-calls" aria-label="本轮已保存的工具调用">{tools.map(call =>
            <button key={call.id} className={call.status} onClick={() => { setEvidenceTarget(call.id); setTab('tools'); }}>
              <span>#{call.id} {call.label}</span><small>{ui(receiptStates[call.status] || states[call.status],englishStates[call.status] || call.status)}</small>
            </button>)}</div> : !!result.evidence_tool_call_ids?.length && <section className="wb-evidence" aria-label="计算与检索依据">
              <strong>{interrupted ? '已保留的工具记录' : '计算与检索依据'}</strong>
              <ul className="wb-source-list">{result.evidence_tool_call_ids.map(value=>{
                const call=tools.find(c=>c.id===value);
                return <li key={value}><StudyRecordLink view={studyViewForCall(call)} title={call?.output?.study_record?.title} onOpenStudy={openStudy}/>
                  <button type="button" onClick={()=>{setEvidenceTarget(value);setTab('tools');}}>记录 #{value}</button>
                </li>;
              })}</ul></section>)}
          {!handoff && !!result.diagnostic_tool_call_ids?.length && <p className="wb-evidence">查看异常原因 {result.diagnostic_tool_call_ids.map(value =>
            <button key={value} onClick={() => { setEvidenceTarget(value); setTab('tools'); }}>记录 #{value}</button>)}</p>}
          {(current.final_content_id || result.evidence_tool_call_ids?.length > 0) && <button className="btn btn-secondary" onClick={() => seed('关于这份任务结果：\n', resultRefs)}>引用这份结果提问</button>}
        </section>{!!result.questions?.length && <section className="wb-questions"><span className="wb-eyebrow">补充后继续</span><h3>下一步需要的信息</h3>{result.questions.map((question, index) => <article key={index}><h4>{question.question}</h4><p>{question.why}</p><div><strong>怎么获得</strong><p>{question.how_to_obtain}</p></div><small>回复格式：{question.expected_format}</small><button className="btn btn-secondary" onClick={() => seed(`关于「${question.question}」：\n`, resultRefs)}>补充这项信息 →</button></article>)}</section>}
          {current.tools_loaded && <NumericalResults onUseFit={useFit} caseId={id} key={current.id} calls={tools} onAsk={seed} onOpenStudy={openStudy} />}{!handoff && !!result.next_steps?.length && <section className="wb-next"><h3>建议接下来做</h3>{bullets(result.next_steps)}{interrupted ? <ResumeTask key={current.id} bases={resumeBases} onResume={resumeRun} disabled={resumeBlocked}/> : <button className="btn btn-secondary" onClick={() => seed('请围绕当前目标继续推进，复用已有结果，并说明需要我补充的信息。', resultRefs)}>继续推进 →</button>}</section>}
        </>}
        </div>
      </>}
      <details className="wb-advanced" open={archiveRevision != null || undefined} onToggle={event => { if (event.currentTarget === event.target) setAdvancedOpen(event.currentTarget.open); }}>
        <summary>{ui('高级工具与历史记录','Advanced tools and history')}</summary>
        {advancedOpen && <>
          <details className="wb-capabilities" onToggle={e=>{if(e.target===e.currentTarget)setDirectoryOpen(e.currentTarget.open);}}>
            <summary>可调用工具与计算范围</summary>{directoryOpen && <CapabilityBrowser caseId={id}/>}
          </details>
          <details open={archiveRevision != null || undefined} onToggle={event => {
            if (event.target === event.currentTarget && event.currentTarget.open) setVisitedDesign(true);
          }}><summary>历史专用设计</summary>
            <p className="field-note">保留当时的元件、尺寸和假设。打开某份记录可继续试算或建立独立工程。</p>
            {(visitedDesign || archiveRevision != null) && <DesignWorkspace key={`${archiveRevision}-${archiveRow}-${archiveTarget}`} caseData={caseData} savedOnly onAsk={seed}
              openingRevision={archiveRevision} openingRow={archiveRow} openingTarget={archiveTarget} />}
          </details>
        </>}
      </details>
    </div>
  </div></AgentFeed>;
}
