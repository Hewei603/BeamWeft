import React, {useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {assistantName, isBuiltInProvider, providerLabel, sameProvider} from '../brand';
import {workbenchApi} from '../api/workbench';
import {API_BASE_URL} from '../api/client';
import {localId} from '../api/localId';
import {authoredInputs, storedStudyForm, StudyDraftShelf, studyDraftOrigin, studyFormSlot} from './studyDrafts';
import ScientificPlot from './ScientificPlot';
import StudyPlots from './StudyPlots';
import StudyReport from './StudyReport';
import {FrozenInputParameters} from './EngineeringParameters';
import {declaredStudyPlots,resultRowSeverity,studyTableCSV} from './studyPresentation';
import {assessedCurveTraces,extractStudyWarnings,hasDistinctAssessmentReason,isTabularAttachment,resultValueAssessment} from './studyResultValidity';
import StudyBindingSummary from './StudyBindingSummary';
import StudyCascadeResults from './StudyCascadeResults';
import StudyScanResults from './StudyScanResults';
import StudyWaveformPlot from './StudyWaveformPlot';
import {powerWaveform} from './studyScientificView';
import {StudyInputContext} from './StudyInputContext';
import StudyFieldGroups from './StudyFieldGroups';
import {useStudyWaveform} from './useStudyWaveform';
import {useErrorText,useUiText} from '../LanguageContext';
import {englishInputTitle,englishStudyTitle} from './studyEnglishLabels';
import {chineseStudyText,studyOutputText,studySpecText,studyStatus} from './studyTerms';
import StudyReplay from './StudyReplay';
import StudyUsage from './StudyUsage';
import StudySearch from './StudySearch';
import StudyStateValue from './StudyStateValue';
import {DeferredDetails, JsonDetails, JsonText} from './DeferredDetails';
import {editValues, InputField, originalField, shape, valueFor} from './ScientificInput';
import {studyDefaultValue, usesMediumPreset} from './studyObjectSchema';
import {choiceValue, studyObjectKind, useLayoutStudyChoices} from './useLayoutStudyChoices';
import {fileRef} from './OriginalFileInput';
import CapabilityBrowser, {useStudyDefinition} from './CapabilityBrowser';
import OpticalFieldView from './OpticalFieldView';
import RegisteredMapView from './RegisteredMapView';
import TransverseCenterResult from './TransverseCenterResult';
import {ModeOverlapResult} from './ModeOverlap';
import { PowerResult } from './PathPower';
import {compatiblePorts, describedStudyOutputs, exclusiveFields, fitsPort, sourceKey} from './studyConnections';
import ExclusiveStudyInput from './ExclusiveStudyInput';
import SourceConditions from './SourceConditions';
import {propertyValue, sourceRowGroups, sourceRowLabel, tableRows} from './studyTable.js';
import {downloadBlob,downloadJSON} from './downloadFile';
import {compareReceipts, SolverReceipt} from './SolverReceipt';
import {studyRecordPath} from './studyLink';
import {useNativeRaster} from './useNativeRaster';
import './ScientificStudies.css';
const display = (value,ui=chineseStudyText) => typeof value==='number' ? String(Number(value.toPrecision(8)))
  : value==null ? '—' : typeof value==='boolean' ? (value?ui('是','Yes'):ui('否','No')) : typeof value==='object' ? JSON.stringify(value) : String(value);
const noInputs={};
const localInputIssues = {
  '完整输入需要一个 JSON 对象。':'Enter the complete input as a JSON object.',
  '此输入含空值或额外字段，请继续在 JSON 中编辑以保留原值。':'This input contains null values or extra fields. Keep editing the JSON to preserve them.',
  '已引用的字段同时包含手填值，请选择一种来源。':'A field has both a linked source and a manual value. Choose one source.',
  '这些输入互为替代，请保留其中一项。':'Keep one of these alternative inputs.',
  '请选择本次使用的输入。':'Select the input to use for this calculation.',
};

function solverSummary(ui,value) {
  if(typeof value!=='string')return value;
  const pulse=/^(.+?)：按关联材料参数逐时刻传播上游波形，输出能量 ([-+\de.]+) J；保留各通道相位、完整能量与本级沉积热。$/u.exec(value);
  if(pulse)return ui(value,pulse[1]+': propagated the upstream waveform through the linked crystal model. Output energy '+pulse[2]+' J. Channel phase, full energy and heat deposited in this stage are available.');
  const cascade=/^(\d+) 级晶体轴向积分通过步长核验。能量取自原网格的 (\d+) 个时间样本、(\d+) 个通道；时间采样精度依赖上游波形。$/u.exec(value);
  return cascade ? ui(value,'Axial integration passed step-size verification for '+cascade[1]+' crystal stages. Energy uses '+cascade[2]+' original time samples across '+cascade[3]+' channels. Time accuracy depends on the upstream waveform.') : value;
}

const quantityText=(value,port,ui=chineseStudyText)=>port?.shape==='state' ? ui('冻结状态','Frozen state') : port?.shape==='interval' && Array.isArray(value)
  ? value[0]===value[1] ? display(value[0],ui) : display(value[0],ui)+ui(' 至 ',' to ')+display(value[1],ui) : display(value,ui);

function fileUses(record,file) {
  const schema=record.definition.inputs;
  const same=ref=>ref?.attachment_id===file.attachment_id && ref.sha256===file.sha256;
  // Earlier receipts stored the frozen inputs and hashes but omitted the paths.
  const paths=file.input_paths ?? Object.entries(schema.properties).flatMap(([key,spec])=>{
    const kind=originalField(schema,spec), value=record.inputs[key];
    if(kind==='single' && same(value))return [[key]];
    return kind==='list' && Array.isArray(value) ? value.flatMap((ref,i)=>same(ref)?[[key,i]]:[]) : [];
  });
  return paths.map(path=>{
    let field=schema;
    return path.map(k=>{
      const resolved=schema.$defs?.[shape(field).$ref?.split('/').at(-1)] || shape(field);
      if(typeof k==='number'){field=resolved.prefixItems?.[k] || resolved.items || {};return '第 '+(k+1)+' 项';}
      field=resolved.properties?.[k] || resolved.additionalProperties || {};
      return field.title || k;
    }).join(' › ');
  }).join('、');
}

function ProjectOutputPicker({items, value, methodChosen, onChange}) {
  const ui=useUiText();
  const [query,setQuery]=useState('');
  const options=useMemo(()=>{
    const counts=new Map();
    const choices=items.map(([key,{port,location,value:reading}])=>{
      const summary=port.shape==='state' ? '' : quantityText(reading,port)+' '+port.unit;
      const label=[studySpecText(ui,location),studySpecText(ui,port.label),summary].filter(Boolean).join(' · ');
      counts.set(label,(counts.get(label) || 0)+1);
      return {key,label};
    });
    return choices.map(({key,label})=>({key,label:counts.get(label)>1 ? label+' · '+key : label}));
  },[items,ui]);
  const words=query.trim().toLocaleLowerCase().split(/\s+/);
  const matches=options.filter(item=>words.every(word=>item.label.toLocaleLowerCase().includes(word)));
  const current=options.find(item=>item.key===value);
  const visible=current && !matches.includes(current) ? [current,...matches] : matches;
  const controls=<div className="study-input">
    <label>{ui('筛选工程数据','Filter project data')}<input type="search" value={query} placeholder={ui('元件、位置、物理量或单位','Component, position, quantity or unit')}
      onChange={e=>setQuery(e.target.value)}/></label>
    <label>{ui('选择工程取值','Select project reading')}<select aria-label={ui('选择工程取值','Select project reading')} value={value} onChange={e=>onChange(e.target.value)}>
      <option value="">{ui('请选择来源','Select a source')}</option>{visible.map(item=><option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
    {query && <small role="status">{ui(`匹配 ${matches.length} 项`,`${matches.length} matches`)}{current && !matches.includes(current) && ui('，保留当前选择',' · current selection retained')}.</small>}
  </div>;
  return methodChosen && current ? <details><summary>{ui('方法按此数据筛选','Methods filtered by this reading')} · {current.label}</summary>{controls}</details> : controls;
}

// The first archived observation schema exposed the entire beam array as a single cell.
// Its rows have stable identities but did not store display names.
const archivedSectionTable=['planes',{'uid':'观察面标识','z_mm':'位置 / mm','beams.*.uid':'光束标识',
  'beams.*.wavelength_nm':'波长 / nm','beams.*.radii_mm.tangential':'T 半径 / mm','beams.*.radii_mm.sagittal':'S 半径 / mm',
  'beams.*.notes.tangential':'T 待补条件','beams.*.notes.sagittal':'S 待补条件','message':'定位说明'}];

function pixelWindow(view, grid) {
  if (!view || !grid) return null;
  function indices(range, axis) {
    const first=axis[0], last=axis.at(-1);
    return [Math.ceil(Math.max(Math.min(...range),Math.min(first,last))),Math.floor(Math.min(Math.max(...range),Math.max(first,last)))];
  }
  const [left,right]=indices(view.x,grid.x),[top,bottom]=indices(view.y,grid.y);
  if (![left,right,top,bottom].every(Number.isFinite) || right<left || bottom<top) return null;
  return [left,top,right-left+1,bottom-top+1];
}

function plotTrace(trace){
  const result={...trace};
  delete result.assessments;
  if(result.mode==='bar'){
    result.type='bar';
    delete result.mode;
    delete result.connectgaps;
  }
  return result;
}

export function ScientificStudyOutput({definition, output, inputs=noInputs, fileEvidence, inputSummary=definition.input_summary, onWindow, pending, compact=false,recordId=definition.id,caseId}) {
  const ui=useUiText();
  const errorText=useErrorText();
  const [point,setPoint]=useState(0),pointHost=useRef(null);
  const [limit,setLimit]=useState(25);
  const [viewport,setViewport]=useState(null);
  const [colorScale,setColorScale]=useState('linear');
  const host=useRef(null), [narrowRaster,setNarrowRaster]=useState(false);
  const plot=useRef(null),[exportError,setExportError]=useState('');
  const [exportingGrid,setExportingGrid]=useState(false);
  const canExportGrid=Boolean(caseId && recordId && definition.native_grid && output.native_grid_sha256);
  const adaptiveGrid=canExportGrid && definition.raster?.native_density;
  const adaptiveViewport=adaptiveGrid?viewport:null;
  const native=useNativeRaster(caseId,recordId,adaptiveGrid?output.native_grid_sha256:null,adaptiveViewport,narrowRaster?300:420);
  const detail=native.data?.density?.length?native.data:null;
  useEffect(()=>{
    if(!definition.raster || !host.current)return;
    const observer=new ResizeObserver(([entry])=>{
      if(entry.contentRect.width>0)setNarrowRaster(entry.contentRect.width<480);
    });
    observer.observe(host.current);
    return ()=>observer.disconnect();
  },[definition.raster]);
  const metrics=Object.entries(definition.metrics || {}).map(([path,label])=>[studySpecText(ui,label),propertyValue(output,path),definition.output_ports?.[path],resultValueAssessment(propertyValue(output,path),path,output,inputs,ui)])
    .filter(([,value,,assessment])=>value!=null || assessment.state!=='missing');
  const table=definition.name==='analyze_observation_planes' && isBuiltInProvider(definition.provider) && definition.version==='1'
    ? archivedSectionTable : definition.table;
  const rows=table && propertyValue(output,table[0]);
  const scan=table?.[0]==='rows' && Array.isArray(rows) && rows.length>0 && rows.every(row=>Number.isFinite(row.pump_w));
  const waveform=resultValueAssessment(0,'power_w',output,inputs).state==='available'?powerWaveform(output):null;
  function selectPoint(index,scroll=false){setPoint(index);if(scroll)pointHost.current?.scrollIntoView({block:'start',behavior:'smooth'});}
  const visible=useMemo(()=>{
    if(!Array.isArray(rows))return null;
    const sources=sourceRowGroups(definition,fileEvidence);
    const columns={...table[1]};
    for(const source of sources) columns[source.indexPath] ??= '';
    const fields=Object.keys(columns);
    const declaredInputs=Object.keys(definition.table_input_rows || {}).length;
    const qualifySources=sources.length>1 || sources.some(source=>source.labels.length<declaredInputs);
    return {...tableRows(rows,columns,limit,true), columnCount:Object.keys(table[1]).length, qualifySources,
      sources:sources.map(source=>({...source,indexColumn:fields.indexOf(source.indexPath)}))};
  },[rows,table,limit,definition,fileEvidence]);
  const densityRange=useMemo(()=>{
    const range=native.data?.density_range;
    if(range?.length===2 && range.every(Number.isFinite))return {min:range[0],max:range[1]};
    const grid=definition.raster && propertyValue(output,definition.raster.z);
    if(!Array.isArray(grid))return null;
    let min=Infinity,max=-Infinity;
    for(const row of grid) {
      if(!Array.isArray(row))continue;
      for(const value of row) {
        if(!Number.isFinite(value))continue;
        min=Math.min(min,value);
        max=Math.max(max,value);
      }
    }
    return min<=max?{min,max}:null;
  },[definition.raster,output,native.data]);
  const canUseDb=definition.raster?.power_db && densityRange?.max>0;
  const chart=useMemo(()=>{
    const raster=definition.raster;
    if (!definition.chart && !raster) return null;
    const [xLabel,yLabel,series]=definition.chart || [raster.x_label,raster.y_label,[]];
    const xTitle=studySpecText(ui,xLabel), yTitle=studySpecText(ui,yLabel);
    const data=assessedCurveTraces(series,output,inputs,ui).map(trace=>plotTrace({...trace,name:studySpecText(ui,trace.name)}));
    if(raster) {
      const x=detail?.x_edges_mm ?? propertyValue(output,raster.x), y=detail?.y_edges_mm ?? propertyValue(output,raster.y),
        z=detail?.density ?? propertyValue(output,raster.z);
      if(Array.isArray(x) && Array.isArray(y) && Array.isArray(z) && z.length && z[0]?.length){
        const declared=raster.value_label_path && propertyValue(output,raster.value_label_path);
        const label=studySpecText(ui,typeof declared==='string' && declared.length?declared:raster.label);
        const coords=xTitle+' · %{x:.5g}<br>'+yTitle+' · %{y:.5g}<br>'+label+' · ';
        const trace={type:'heatmap',x,y,z,name:label,colorscale:'Cividis',zsmooth:false,
          hovertemplate:coords+'%{z:.6g}<extra></extra>',colorbar:{title:{text:label},thickness:12},hoverongaps:false};
        if(detail && densityRange && densityRange.max>densityRange.min)Object.assign(trace,{zmin:densityRange.min,zmax:densityRange.max});
        if(canUseDb && colorScale==='dB'){
          const peak=densityRange.max;
          trace.z=z.map(row=>row.map(v=>v==null || v<0?null:v===0?-50:Math.max(-50,10*Math.log10(v/peak))));
          Object.assign(trace,{zmin:-50,zmax:0,customdata:z,hovertemplate:coords+'%{customdata:.6g}<br>%{z:.3g} dB<extra></extra>',
            colorbar:{title:{text:detail?ui('相对原生整图峰值 / dB','Relative to native full-map peak / dB'):ui('相对本图峰值 / dB','Relative to this map peak / dB')},thickness:12}});
        }
        if(narrowRaster) {
          Object.assign(trace.colorbar,{orientation:'h',x:.5,xanchor:'center',yref:'container',y:.012,yanchor:'bottom',len:.88,
            thickness:9,title:{...trace.colorbar.title,side:'top'}});
          if(densityRange) {
            const low=trace.zmin ?? (raster.power_db && densityRange.min>=0 ? 0 : densityRange.min);
            const high=trace.zmax ?? densityRange.max;
            const ticks=low===high ? [low] : [low,low/2+high/2,high];
            if(low<high)Object.assign(trace,{zmin:low,zmax:high});
            Object.assign(trace.colorbar,{tickvals:ticks,ticktext:ticks.map(v=>Number(v.toPrecision(4)).toString())});
          }
        }
        data.unshift(trace);
      }
    }
    const xFull=detail?.x_range_mm || (raster && propertyValue(output,raster.x));
    const yFull=detail?.y_range_mm || (raster && propertyValue(output,raster.y));
    const xRange=adaptiveGrid && (adaptiveViewport?.x || (xFull?.length && [xFull[0],xFull.at(-1)]));
    const yRange=adaptiveGrid && (adaptiveViewport?.y || (yFull?.length && (raster.y_down?[yFull.at(-1),yFull[0]]:[yFull[0],yFull.at(-1)])));
    return data.length ? {data,layout:{autosize:true,margin:raster && narrowRaster?{l:54,r:14,t:25,b:105,autoexpand:false}:{l:70,r:20,t:25,b:55},xaxis:{title:{text:xTitle},constrain:'domain',...(xRange && {range:xRange,autorange:false})},
      yaxis:{title:{text:yTitle},...(yRange?{range:yRange,autorange:false}:raster?.y_down && {autorange:'reversed'}),...(raster?.equal_scale && {scaleanchor:'x',scaleratio:1,constrain:'domain'})},
      legend:{orientation:'h'},paper_bgcolor:'rgba(0,0,0,0)',plot_bgcolor:'#080e14',font:{color:'#d7e6ec',size:12}}} : null;
  },[definition.chart,definition.raster,output,inputs,colorScale,narrowRaster,densityRange,canUseDb,adaptiveGrid,detail,adaptiveViewport,ui]);
  const canSelect=onWindow && definition.raster?.pixel_window_input && chart?.data[0]?.type==='heatmap';
  const heatmap=chart?.data[0]?.type==='heatmap' ? chart.data[0] : null;
  const plotName=recordId?definition.name+'-'+recordId:definition.name;
  const plots=Object.entries(definition.plots||{});
  const bars=plots.filter(([,spec])=>spec[2]?.some(series=>series[3]==='bar'));
  const barPlots=declaredStudyPlots({plots:Object.fromEntries(bars)},output,inputs,ui);
  const linePlots=bars.length?{...definition,plots:Object.fromEntries(plots.filter(entry=>!bars.includes(entry)))}:definition;
  async function exportGrid() {
    setExportingGrid(true);setExportError('');
    try {downloadBlob(plotName+'.npz',await workbenchApi.nativeStudyGrid(caseId,recordId));}
    catch(cause){setExportError({cause,grid:true});}
    finally{setExportingGrid(false);}
  }
  const window=canSelect ? pixelWindow(viewport,chart.data[0]) : null;
  const warningList=extractStudyWarnings(output);
  const warnings=new Set(warningList);
  const sectionMode=definition.view==='optics.section-mode-comparison.v1' && output.plane && output.beams?.length===2;
  const prominent=[!sectionMode && output.summary,!sectionMode && output.message,output.disclaimer]
    .filter(v=>typeof v==='string' && v && !warnings.has(v));
  const assumptions=(Array.isArray(output.assumptions) && !sectionMode?output.assumptions:[]).filter(v=>typeof v==='string' && v && !prominent.includes(v) && !warnings.has(v));
  const notes=[...prominent,...assumptions];
  const conditions = new Map();
  for (const [path, assessment] of Object.entries(output.output_assessments || {})) {
    if (!definition.output_requirements?.[path] || !assessment.message) continue;
    const labels = conditions.get(assessment.message) || [];
    labels.push(studySpecText(ui,definition.metrics?.[path] || definition.output_ports[path].label));
    conditions.set(assessment.message,labels);
  }
  const centers=definition.view==='measurement.transverse-center-comparison.v1';
  const metricList=!centers && metrics.length>0 && <dl className="study-metrics">{metrics.map(([label,value,port,assessment],index)=>{
    const hasReason=hasDistinctAssessmentReason(assessment);
    return <div key={index}>
      <dt>{label}</dt>
      <dd title={assessment.reason} className={'study-value-'+assessment.state}>
        {assessment.state==='available'?quantityText(value,port,ui):assessment.label}
        {assessment.state!=='available' && (hasReason || value!=null) && <small>
          {hasReason && assessment.reason}
          {value!=null && (hasReason?ui(' · 原始试算值 ',' · Unverified trial value '):ui('原始试算值 ','Unverified trial value '))+display(value,ui)}
        </small>}
      </dd>
    </div>;
  })}</dl>;
  const colorControl=definition.raster?.power_db && chart && <label>{ui('强度色标','Intensity scale')}<select aria-label={ui('强度色标','Intensity scale')} value={canUseDb?colorScale:'linear'} onChange={e=>setColorScale(e.target.value)}>
    <option value="linear">{ui('线性强度','Linear intensity')}</option><option value="dB" disabled={!canUseDb}>{detail?ui('相对原生整图峰值','Relative to native full-map peak'):ui('相对本图峰值','Relative to this map peak')} · {ui('0 至 −50 dB','0 to −50 dB')}</option></select>
    {!canUseDb && <small>{ui('图中没有可用于 dB 归一化的正强度。','No positive intensity is available for dB normalization.')}</small>}</label>;
  const plotFirst=Boolean(compact && definition.raster && chart);
  const maps=definition.view==='measurement.registered-map-comparison.v1' && output.grid;
  const foldAssumptions=compact || maps || Boolean(rows?.length);
  const visibleNotes=[...new Set(foldAssumptions?prominent:notes)].filter(note=>!conditions.has(note));
  const csvLabel=ui('导出 CSV（全部行，含有效性）','Export CSV (all rows, including validity)');
  return <section ref={host} className={'study-output'+(definition.raster?' has-raster':'')+(narrowRaster?' narrow-raster':'')} aria-label={ui('计算结果','Calculation results')}>
    {warningList.length>0 && <div className="study-warnings" role="alert" aria-label={ui('计算与物理参数警告','Calculation and physical parameter warnings')}>
      {warningList.map(warning=><p key={warning}>{errorText(warning)}</p>)}
    </div>}
    {visibleNotes.length>0 && <div className="study-brief">
      {visibleNotes.map(note=><p key={note} className={note===output.summary?'study-conclusion':undefined}>
        {note===output.summary?solverSummary(ui,errorText(note)):errorText(note)}
      </p>)}
    </div>}
    {maps && <RegisteredMapView output={output}/>}
    {centers && <TransverseCenterResult output={output} showWarnings={false}/>}
    {sectionMode && <ModeOverlapResult result={output}/>}
    {!plotFirst && metricList}
    {scan && <div ref={pointHost}><StudyScanResults rows={rows} index={Math.min(point,rows.length-1)} onSelect={selectPoint} inputs={inputs} filename={plotName}/></div>}
    {waveform && <StudyWaveformPlot waveform={waveform} filename={plotName}/>}
    {!sectionMode && conditions.size>0 && <section className="study-conditions" aria-label={ui('结果成立条件','Conditions for valid results')}><h5>{ui('结果成立条件','Conditions for valid results')}</h5>
      {Array.from(conditions,([message,labels])=><p key={message}><strong>{labels.join(ui('、',', '))}</strong> · {errorText(message)}</p>)}</section>}
    {Array.isArray(output.next_steps) && output.next_steps.filter(step=>typeof step==='string' && step && !notes.includes(step))
      .map((step,i)=><p key={i}>{errorText(step)}</p>)}
    {!plotFirst && colorControl}
    {(definition.view==='optics.paraxial-profile.v1' || (!definition.view && isBuiltInProvider(definition.provider)
      && definition.name==='analyze_optical_system')) && output.planes?.tangential && output.planes?.sagittal
      ? <OpticalFieldView analysis={output}/> : chart && !waveform && (!scan || !heatmap) && <ScientificPlot ref={plot} key={narrowRaster?'horizontal':'vertical'} {...chart} onViewport={canSelect || adaptiveGrid?setViewport:undefined}
        wheelZoom={Boolean(adaptiveGrid)} onResetViewport={adaptiveGrid?()=>setViewport(null):undefined}
        ariaLabel={studySpecText(ui,definition.title)+(definition.raster?ui('分布图',' distribution'):ui('曲线',' plot'))} filename={plotName}/>}
    {scan && heatmap && <details className="study-archived-map"><summary>{ui('已归档温度截面','Archived temperature map')} · {output.thermal_map?.pump_w ?? '—'} W</summary>
      <p>{ui('此图仅对应标注的泵浦工况。切换上方工况时，请在“温度”中查看该工况的径向分布。','This map belongs only to the labeled pump point. Use Temperature above for the selected point radial profile.')}</p>
      <ScientificPlot ref={plot} {...chart} ariaLabel={output.thermal_map?.pump_w+' W · '+ui('温度截面','Temperature map')} filename={plotName+'-thermal-'+output.thermal_map?.pump_w+'W'}/></details>}
    {(heatmap || canExportGrid) && <div className="study-raster-footer">{heatmap && <small role="status">{adaptiveGrid && (native.loading?ui('正在读取当前视野的原生网格。','Loading the native grid for this view. '):
      native.data?.status==='outside_grid'?ui('当前视野在计算范围外。','The view is outside the calculated grid.'):detail?
      (detail.native_window[2]===heatmap.z[0].length && detail.native_window[3]===heatmap.z.length?ui('原生采样。','Native sampling. '):ui('每个显示单元为所含网格的面积加权平均密度。','Each display cell contains an area-weighted mean density. ')):ui('已归档概览。','Archived overview. '))}
      {native.data?.status!=='outside_grid' && ui(`图中网格为 ${heatmap.z[0].length} 列 × ${heatmap.z.length} 行。`,`Grid: ${heatmap.z[0].length} columns × ${heatmap.z.length} rows.`)}
      {adaptiveGrid && !viewport && ui(' 框选或滚轮放大可查看细节。',' Draw a box or scroll to zoom in.')}</small>}
      <div className="action-row">{adaptiveGrid && viewport && <button className="btn btn-secondary" type="button" onClick={()=>setViewport(null)}>{ui('返回全图','Reset to full map')}</button>}
      {heatmap && <button className="btn btn-secondary" type="button" disabled={Boolean(native.loading)} onClick={async()=>{
        setExportError('');try{await plot.current?.exportImage('png');}catch(cause){setExportError(cause);}
      }}>{ui('导出分布图 PNG','Export map PNG')}</button>}{canExportGrid && <button className="btn btn-secondary" type="button" disabled={exportingGrid}
        onClick={exportGrid}>{exportingGrid?ui('正在复算并校验网格…','Calculating and verifying the grid…'):ui('导出原始分辨率网格 (.npz)','Export native-resolution grid (.npz)')}</button>}</div></div>}
    {exportError && <p role="alert">{exportError.grid && ui('原始分辨率网格未导出。','The native-resolution grid could not be exported. ')}{errorText(exportError.cause || exportError)}</p>}
    {chart && !heatmap && !waveform && <button type="button" onClick={async()=>{try{await plot.current?.exportImage('png');setExportError('');}catch(e){setExportError(e);}}}>{ui('导出当前曲线 PNG','Export current plot PNG')}</button>}
    {barPlots.map(item=><ScientificPlot key={item.key} data={item.data.map(plotTrace)} filename={plotName+'-'+item.key} ariaLabel={item.title}
      layout={{...chart?.layout,xaxis:{title:{text:item.xTitle}},yaxis:{title:{text:item.yTitle}}}}/>)}
    <StudyPlots definition={linePlots} output={output} inputs={inputs} filename={plotName} onPoint={scan?(x)=>{const index=rows.findIndex(row=>row.pump_w===x);if(index>=0)selectPoint(index,true);}:undefined}/>
    <StudyCascadeResults output={output} inputs={inputs} filename={plotName}/>
    {native.error && <p role="alert">{ui('视野细节未加载。','View details failed to load. ')}{errorText(native.error)} <button type="button" onClick={native.retry}>{ui('重试当前视野','Retry current view')}</button></p>}
    {plotFirst && <>{colorControl}{metricList}</>}
    {canSelect && (window ? <div className="action-row"><span>{ui(`左列 ${window[0]}，上行 ${window[1]} · ${window[2]} × ${window[3]} 像素`,`Left column ${window[0]}, top row ${window[1]} · ${window[2]} × ${window[3]} pixels`)}</span>
      <button type="button" disabled={pending} onClick={()=>onWindow(definition.raster.pixel_window_input,window)}>{ui('用图中选区重算','Recalculate the selected region')}</button></div>
      : <small>{ui('拖动框选图中区域，可以按像素中心取样并从原件重算。','Drag a box to recalculate pixel-center samples from the original file.')}</small>)}
    {Array.isArray(rows) && rows.length>0 && <section className="study-result-table">
      <div className="study-result-heading">
        <h5>{ui('结果明细','Result details')}</h5>
        <button type="button" className="btn btn-secondary" title={csvLabel} aria-label={csvLabel}
          onClick={()=>downloadBlob(plotName+'.csv',new Blob([studyTableCSV(rows,table[1],inputs,ui)],{type:'text/csv;charset=utf-8'}))}>
          {ui('导出 CSV','Export CSV')}
        </button>
      </div>
      <div className="study-scroll" role="region" tabIndex={0} aria-label={ui('结果明细','Result details')}><table><thead><tr>
      {Object.entries(table[1]).map(([field,label])=><th key={field} scope="col">{studySpecText(ui,label)}</th>)}
      {!!visible.sources.length && <th scope="col">{ui('原件行号','Original row')}</th>}</tr></thead><tbody>
      {visible.rows.map((row,i)=>{
        const fields=Object.keys(table[1]);
        const assessed=row.slice(0,visible.columnCount).map((cell,j)=>resultValueAssessment(cell,fields[j],visible.contexts[i],inputs,ui));
        const severity=resultRowSeverity(row,table[1]) || (assessed.some(cell=>['unconverged','unavailable'].includes(cell.state))?'warning':'');
        const rowClass=[severity && 'study-row-'+severity,scan && i===point && 'study-row-selected'].filter(Boolean).join(' ');
        return <tr key={i} className={rowClass || undefined}>{assessed.map((cell,j)=><td key={j} className={'study-value-'+cell.state+(typeof cell.original==='string'?' study-verbatim':'')}>
          {scan && j===0 && <button type="button" className="study-point-link" aria-label={row[0]+' W · '+ui('查看工况','View point')} onClick={()=>selectPoint(i,true)}>{ui('查看','View')}</button>}
          {cell.state==='available'?display(/(^|\.)(status|state|operating_state)$/.test(fields[j])?studyStatus(ui,cell.value):cell.value,ui):<><strong title={cell.reason}>{cell.label}</strong>{hasDistinctAssessmentReason(cell) && <>{' '}<small>{cell.reason}</small></>}{cell.original!=null && <details><summary>{ui('原始试算值','Unverified trial value')}</summary>{display(cell.original,ui)}</details>}</>}</td>)}
        {!!visible.sources.length && <td>{visible.sources.map((source,j)=>
          <div key={j}>{sourceRowLabel(source,row[source.indexColumn],visible.qualifySources,ui)}</div>)}</td>}</tr>;})}
      </tbody></table></div>
      {visible.more && <button type="button" className="btn btn-secondary" onClick={()=>setLimit(n=>n+25)}>{ui('继续查看数据行','Show more rows')}</button>}
    </section>}
    <div className="study-result-details">
      {foldAssumptions && assumptions.length>0 && <DeferredDetails className="study-model-assumptions" title={ui('模型假设与数值设置 · ','Assumptions and numerical settings · ')+assumptions.length}>
        <ul>{assumptions.map((note,i)=><li key={i}>{note}</li>)}</ul></DeferredDetails>}
      <FrozenInputParameters rows={inputSummary}/>
      <JsonDetails title={ui('完整计算输出 · JSON','Full calculation output · JSON')} value={output} defaultOpen={!metrics.length && !chart && !rows?.length && !notes.length}/>
    </div>
  </section>;
}

function rowWindow(ref) {
  const {attachment_id,sheet,delimiter,decimal_mark,first_row,last_row,x_column,x_lower,x_upper}=ref.table;
  return JSON.stringify([ref.sha256,attachment_id,sheet,delimiter,decimal_mark,first_row,last_row,
    x_lower==null && x_upper==null ? null : x_column,x_lower,x_upper]);
}
const tableLabel=item=>`${item.source.path} · ${item.table.sheet ? item.table.sheet+' · ' : ''}第 ${item.table.first_row}–${item.table.last_row ?? '末'} 条`+
  (item.table.x_lower!=null || item.table.x_upper!=null ? ` · x [${item.table.x_lower ?? '−∞'}, ${item.table.x_upper ?? '∞'}]` : '');

function FileColumnFields({title,target,textColumn,reference,source,needsRegistration,update}) {
  const ui=useUiText();
  const listId=useId();
  const calibration=reference.calibration;
  const number=value=>value===''?'':Number(value);
  const units=textColumn?[]:[target.unit,...Object.keys(target.alternate_units || {})];
  const choices=new Map();
  for(const unit of units) {
    const label=unit.normalize('NFKC');
    if(!choices.has(label) || reference.unit===unit) choices.set(label,unit);
  }
  return <div className="study-file-column"><label>{ui(title+'的原件列号','Source column for '+title)}<input required type="number" min="1" max="16384" step="1"
    list={listId} value={reference.column} onChange={e=>update({column:number(e.target.value)})}/></label>
    <datalist id={listId}>{source?.columns?.map(col=><option key={col} value={col}>{source.labels?.[col]}</option>)}</datalist>
    {source?.columns?.length>0 && <small>{source.columns.map(col=>col+' · '+(source.labels?.[col] || ui('未标注','Unlabeled'))).join('　')}</small>}
    {textColumn?<small>{ui('逐行保留原件中的文本。','Preserve the original text row by row.')}</small>:<label>{ui(title+'的原件单位','Source units for '+title)}<select aria-label={ui(title+'的原件单位','Source units for '+title)} required value={reference.unit} onChange={e=>update({unit:e.target.value})}><option value="">{ui('按原件选择','Select from the source')}</option>
      {[...choices].map(([label,u])=><option key={label} value={u}>{label}</option>)}</select></label>}
    <label className="study-check"><input type="checkbox" checked={!!reference.omit_incomplete_rows}
      onChange={e=>update({omit_incomplete_rows:e.target.checked})}/>{ui('整行排除缺失读数，记录行号','Exclude rows with missing readings and record their row numbers')}</label>
    {needsRegistration && <label>{ui('跨来源测点如何配对','How to match readings across sources')}<input value={reference.registration || ''} maxLength={500}
      onChange={e=>update({registration:e.target.value})}/></label>}
    {Object.entries(target.conditions || {}).map(([key,rule])=><label key={key}>{ui(title+'的实测工况','Measured conditions for '+title)} · {studySpecText(ui,rule.label)}
      <input required type={rule.value_type==='text'?'text':'number'} step="any" value={reference.condition_values?.[key] ?? ''}
        onChange={e=>update({condition_values:{...reference.condition_values,[key]:rule.value_type==='text'?e.target.value:number(e.target.value)}})}/></label>)}
    {!!Object.keys(target.conditions || {}).length && <label>{ui('工况的原件位置或依据','Source location or evidence for operating conditions')}<input maxLength={500}
      value={reference.condition_note || ''} onChange={e=>update({condition_note:e.target.value})}/></label>}
    {!textColumn && <details><summary>{ui('校准','Calibration')}{calibration?ui(' · 已启用',' · Enabled'):''}</summary><label className="study-check"><input type="checkbox" checked={!!calibration}
      onChange={e=>update({calibration:e.target.checked?{gain:1,offset:0,note:''}:null})}/>{ui('按 原始读数 × 系数 ＋ 偏移 校准','Calibrate as original reading × factor + offset')}</label>
      {calibration && <><label>{ui('系数','Factor')}<input type="number" step="any" required value={calibration.gain} onChange={e=>update({calibration:{...calibration,gain:number(e.target.value)}})}/></label>
        <label>{ui('偏移（原件单位）','Offset (source units)')}<input type="number" step="any" required value={calibration.offset ?? 0} onChange={e=>update({calibration:{...calibration,offset:number(e.target.value)}})}/></label>
        <label>{ui('校准依据','Calibration evidence')}<input maxLength={500} value={calibration.note} onChange={e=>update({calibration:{...calibration,note:e.target.value}})}/></label></>}</details>}
    </div>;
}

function ProjectOrigin({caseId,revision,item,value,target}) {
  const ui=useUiText(), errorText=useErrorText();
  const [source,setSource]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const budget=item && Object.hasOwn(item,'stage_law') && source?.analysis?.sections?.power_budgets?.find(p=>p.path_uid===item.path_uid);
  const path=item?.path_uid==='primary' ? source?.project.system : source?.project.incident_paths?.find(p=>p.uid===item?.path_uid);
  const element=item?.scope==='network'
    ? source?.project.network?.components.find(c=>c.uid===item.element_uid)
    : path?.elements.find(e=>e.uid===item?.element_uid);
  async function open() {
    setLoading(true);
    try {const data=await workbenchApi.getProject(caseId,revision,true);setSource(data.current);setError('');}
    catch(e){setError(e);}finally{setLoading(false);}
  }
  return <div><strong>{studySpecText(ui,target?.label)}</strong><span>{ui('工程 #','Project #')}{revision} · {studySpecText(ui,item?.location)}
    {target?.shape!=='state' && <> · {quantityText(value,target)} {target?.unit}</>}</span>
    {item?.scope==='layout_prefix' && <p>{ui(`此记录采用工程坐标 ${display(item.source_z_mm)} 至 ${display(item.z_mm)} mm 之间的光路，以光源为局部 z = 0。`,`This record uses the path between project positions ${display(item.source_z_mm)} and ${display(item.z_mm)} mm. Local z = 0 at the source.`)}</p>}
    {target?.shape==='state' && <StudyStateValue title={ui('查看本次采用的状态','View state used in this run')} port={target} value={value}/>}
    {item?.incomplete?.length>0 && <small>{ui('本段及前序段的待补参数：','Parameters needed in this segment and upstream: ')}{item.incomplete.map(value=>errorText(value)).join(ui('、',', '))}</small>}
    <DeferredDetails title={ui('查看工程取值依据','View evidence for the project reading')}><p>{item?.project_title}</p>
      {source ? <><h5>{ui('来源版本 #','Source revision #')}{source.revision_id} · {source.project.title}</h5>
        {budget ? <PowerResult result={budget}/> : <JsonText value={(['layout','layout_prefix'].includes(item?.scope) && source.project) || element || (item?.scope==='network' && source.project.network) || path || source.project.system}/>}</>
        : <button type="button" disabled={loading} onClick={open}>{loading?ui('正在读取…','Loading…'):ui('打开来源版本 #','Open source revision #')+revision}</button>}
      {error && <p role="alert">{errorText(error)}</p>}
      <JsonDetails title={ui('冻结的输入依据','Frozen input evidence')} value={item}/></DeferredDetails></div>;
}

function ModelSources({caseId,revision,setRevision,onOutputs}) {
  const ui=useUiText(), errorText=useErrorText();
  const [versions,setVersions]=useState(null),[error,setError]=useState(''),[attempt,retry]=useState(0),[more,setMore]=useState(false);
  useEffect(()=>{
    let live=true;
    workbenchApi.modelVersions(caseId).then(v=>{if(live)setVersions(v);}).catch(e=>{if(live)setError(e);});
    return ()=>{live=false;};
  },[caseId,attempt]);
  useEffect(()=>{
    let live=true;
    if(revision) workbenchApi.projectOutputs(caseId,revision).then(v=>{if(live){onOutputs(v);setError('');}}).catch(e=>{if(live)setError(e);});
    return ()=>{live=false;};
  },[caseId,revision,onOutputs,attempt]);
  async function older() {
    setMore(true);
    try {const v=await workbenchApi.modelVersions(caseId,versions.next_before_id);
      setVersions(prev=>({...v,items:[...prev.items,...v.items]}));}catch(e){setError(e);}finally{setMore(false);}
  }
  if(!versions?.items.length && !revision && !error)return null;
  return <div className="study-input"><label>{ui('浏览工程参数来源','Browse project parameter sources')}<select aria-label={ui('浏览工程参数来源','Browse project parameter sources')} value={revision || ''}
    onChange={e=>setRevision(Number(e.target.value)||null)}><option value="">{ui('选择已存工程或试算','Select a saved project or trial')}</option>
    {revision && !versions?.items.some(v=>v.id===revision) && <option value={revision}>{ui('版本 #','Revision #')}{revision}</option>}
    {versions?.items.map(v=><option value={v.id} key={v.id}>{v.variant_name || (v.kind==='optical_snapshot'?ui('试算','Trial'):ui('工程','Project'))} #{v.id} · {v.title} · {v.change_note}</option>)}</select></label>
    <small>{ui('这里仅选择候选来源目录；请在各参数的“来源”中完成引用。选择版本不会自动替换表单中的光程、损耗或其他输入。','This only browses candidates. Bind each parameter using its source selector. Choosing a revision does not replace optical length, loss or other inputs.')}</small>
    {versions?.next_before_id && <button type="button" disabled={more} onClick={older}>{ui('更早的工程版本','Earlier project revisions')}</button>}
    {error && <p role="alert">{errorText(error)} <button type="button" onClick={()=>retry(n=>n+1)}>{ui('重新读取来源','Reload sources')}</button></p>}</div>;
}

function StudyForm({shelf,draftSlot,draftSource,caseId,defaultRevision,definition, initial, initialFile, records, initialConnections, offeredState, onSubmit, pending, tableSources, openFiles,files,ready}) {
  const ui=useUiText(), errorText=useErrorText();
  const schema=definition.inputs;
  const fileText=definition.text_column_inputs || {};
  const defaults=editValues(definition,Object.fromEntries(Object.entries(schema.properties).filter(([,f])=>f.default!=null).map(([k,f])=>[k,studyDefaultValue(f)])));
  // Display defaults in the controls while preserving which inputs the experimenter actually supplied.
  const [restored]=useState(()=>storedStudyForm(shelf.read(draftSlot)));
  const [values,setValues]=useState(()=>restored?.values ?? editValues(definition,{...initialFile,...initial}));
  const [raw,setRaw]=useState(()=>restored ? restored.raw : initial && Object.keys(initial).some(key=>!Object.hasOwn(schema.properties,key))
    ? JSON.stringify(initial,null,2) : null);
  const [connections,setConnections]=useState(()=>restored?.connections ?? initialConnections ?? {});
  const [loadingExample,setLoadingExample]=useState(false);
  const alternatives=useMemo(()=>exclusiveFields(schema),[schema]);
  const [choice,setChoice]=useState(()=>restored?.choice ?? (alternatives.find(k=>initialConnections?.[k] || initial?.[k]!=null) || ''));
  const active=key=>!alternatives.includes(key) || key===choice;
  const activeConnections=Object.fromEntries(Object.entries(connections).filter(([key])=>active(key)));
  const [revision,setRevision]=useState(()=>restored ? restored.revision : Object.values(initialConnections || {}).find(r=>r.revision_id)?.revision_id || defaultRevision || null);
  const [model,setModel]=useState(null);
  const [error,setError]=useState('');
  const snapshot=useMemo(()=>({values,raw,connections,choice,revision}),[values,raw,connections,choice,revision]);
  const [openingSnapshot]=useState(snapshot);
  const previous=useRef(snapshot), token=useRef(restored?.token);
  const [saved,setSaved]=useState(restored?null:snapshot);
  useLayoutEffect(()=>{
    if (previous.current===snapshot) return;
    previous.current=snapshot;
    token.current=localId();
    shelf.write(draftSlot,{...snapshot,token:token.current});
    shelf.addEntry(draftSlot,definition.title,draftSource);
  },[shelf,draftSlot,snapshot,definition.title,draftSource]);
  const manualInputs=raw===null?{...defaults,...values}:(()=>{
    try{return JSON.parse(raw) || {};}catch{return {};}
  })();
  const provided=key=>!!connections[key] || (manualInputs[key]!=null && manualInputs[key]!=='' && manualInputs[key]!=='null');
  const layoutObjects=useLayoutStudyChoices(caseId,definition,activeConnections,manualInputs,offeredState,ready && raw===null);
  const channels=useStudyWaveform(caseId,definition,activeConnections,manualInputs,offeredState);
  const parse=(key,value)=>valueFor({...shape(schema.properties[key]),interval:definition.input_ports?.[key]?.shape==='interval'},value);
  function formInputs() {
    const inputs={};
    for(const [key,value] of Object.entries(values)) {
      if (connections[key] || !active(key)) continue;
      const field=schema.properties[key];
      if (value==='') {
        if (field.default!=null && field.anyOf?.some(item=>item.type==='null')) inputs[key]=null;
        continue;
      }
      try {inputs[key]=parse(key,value);}
      catch(cause){throw Object.assign(new Error('invalid_field',{cause}),{field:key});}
    }
    return inputs;
  }
  function readObject() {
    const inputs=JSON.parse(raw);
    if(!inputs || Array.isArray(inputs) || typeof inputs!=='object') throw Error('完整输入需要一个 JSON 对象。');
    return inputs;
  }
  function changeSource(key, reference) {
    try {
      if(raw!==null) {
        const inputs=readObject();
        if(reference && Object.hasOwn(inputs,key)) {
          setValues(prev=>({...prev,...editValues(definition,{[key]:inputs[key]})}));
          delete inputs[key];
        } else if (!reference && values[key]) {
          inputs[key]=parse(key,values[key]);
        }
        setRaw(JSON.stringify(inputs,null,2));
      }
      setConnections(prev=>{
        const next={...prev};
        if(reference) next[key]=reference; else delete next[key];
        return next;
      });
      setError('');
    } catch(cause){setError({checkInput:true,cause});}
  }
  function updateColumn(key,patch) {
    setConnections(old=>{
      const next={...old,[key]:{...old[key],...patch}};
      if(Object.hasOwn(patch,'omit_incomplete_rows')) {
        for(const [field,ref] of Object.entries(old)) {
          if(ref.table && rowWindow(ref)===rowWindow(old[key])) next[field]={...next[field],omit_incomplete_rows:patch.omit_incomplete_rows};
        }
      }
      return next;
    });
  }
  function copyState(key, state) {
    try {
      if(raw!==null) setRaw(JSON.stringify({...readObject(),[key]:state},null,2));
      setValues(prev=>({...prev,[key]:JSON.stringify(state,null,2)}));
      setConnections(prev=>{
        const next={...prev};
        delete next[key];
        return next;
      });
      setError('');
    } catch(cause){setError({checkInput:true,cause});}
  }
  function switchMode() {
    try {
      if(raw===null) setRaw(JSON.stringify(formInputs(),null,2));
      else {
        const inputs=readObject();
        if(Object.entries(inputs).some(([k,v])=>!Object.hasOwn(schema.properties,k) || v==='' ||
            (v===null && !schema.properties[k].anyOf?.some(item=>item.type==='null'))))
          throw Error('此输入含空值或额外字段，请继续在 JSON 中编辑以保留原值。');
        if(Object.keys(activeConnections).some(key=>Object.hasOwn(inputs,key))) throw Error('已引用的字段同时包含手填值，请选择一种来源。');
        const supplied=alternatives.filter(key=>inputs[key]!=null || activeConnections[key]);
        if(supplied.length>1)throw Error('这些输入互为替代，请保留其中一项。');
        if(supplied.length) {
          const key=supplied[0];setChoice(key);
          if(inputs[key]!=null && connections[key])setConnections(prev=>{const next={...prev};delete next[key];return next;});
        }
        setValues(prev=>({...Object.fromEntries(Object.entries(prev).filter(([key])=>connections[key] || !active(key))),...editValues(definition,inputs)}));setRaw(null);
      }
      setError('');
    } catch(cause){setError(cause);}
  }
  async function submit(event) {
    event.preventDefault();
    try {
      const inputs=raw===null ? formInputs() : readObject();
      if(raw===null && alternatives.length && !choice)throw Error('请选择本次使用的输入。');
      if(raw===null)for(const [key,field] of Object.entries(schema.properties)) {
        const kind=studyObjectKind(field,key,definition), control=layoutObjects.choices[kind];
        const value=choiceValue(kind,manualInputs[key]);
        if(control && active(key) && !connections[key] && value && !control.choices.some(item=>item.value===value))
          throw Object.assign(new Error('missing_layout_identifier'),{field:key});
      }
      if(Object.keys(activeConnections).some(key=>Object.hasOwn(inputs,key))) throw Error('已引用的字段同时包含手填值，请选择一种来源。');
      setError('');
      const submitted=token.current;
      const result=await onSubmit(inputs,activeConnections);
      if (result?.study_record?.id && result.status==='completed') {
        shelf.remove(draftSlot,submitted);
        if (token.current===submitted) setSaved(snapshot);
      }
    } catch(cause) {setError(cause);}
  }
  const fieldError=failure=>{
    const field=failure?.field;
    if(field) {
      const caption=schema.properties[field]?.title || field;
      const label=ui(caption,englishInputTitle(field,caption));
      if(failure.message==='missing_layout_identifier')return ui('「'+label+'」的原标识在所选光路中缺失，请重新选择。',label+' has an identifier that is missing from the selected path. Select it again.');
      return label+' · '+errorText(failure.cause);
    }
    return Object.hasOwn(localInputIssues,failure?.message) ? ui(failure.message,localInputIssues[failure.message]) : errorText(failure);
  };
  return <form onSubmit={submit}><p>{studySpecText(ui,definition.scope)}</p>
    <button type="button" className="btn btn-secondary" disabled={pending||loadingExample} onClick={async()=>{
      setLoadingExample(true);setError('');
      try{
        const {inputs}=await workbenchApi.studyExample(caseId,definition.name);
        setConnections({});setChoice(alternatives.find(key=>inputs[key]!=null)||'');
        setRaw(null);setValues(editValues(definition,inputs));
      }catch(cause){setError(cause);}finally{setLoadingExample(false);}
    }}>{ui('填入示例','Load example')}</button>
    {saved!==snapshot && <p role="status">{restored && snapshot===openingSnapshot?ui('已恢复此标签页的计算草稿。','The calculation draft was restored in this tab.'):ui('当前输入已保留在此标签页。','Input is retained in this tab.')}</p>}
    <fieldset disabled={pending}>
    {raw===null && <ExclusiveStudyInput fields={alternatives} schema={schema} choice={choice} onChange={setChoice}/>}
    {!!Object.keys(definition.input_ports || {}).length && <ModelSources caseId={caseId} revision={revision} setRevision={setRevision} onOutputs={setModel}/>}
    {openFiles && (Object.keys(fileText).length>0 || Object.values(definition.input_ports || {}).some(port=>port.shape==='series') ||
      (!files.length && Object.values(schema.properties).some(field=>originalField(schema,field)))) &&
      <button type="button" className="btn btn-secondary" onClick={()=>openFiles()}>{ui('从实验资料选取数据','Select data from experimental files')}</button>}
    {Object.entries({...definition.input_ports,...fileText}).filter(([key])=>active(key)).map(([key,target])=>{
      const textColumn=Object.hasOwn(fileText,key);
      const options=textColumn?[]:compatiblePorts(target,records,ui);
      if(!textColumn && revision && model?.revision_id===revision)for(const [port,item] of Object.entries(model.outputs)) {
        if(fitsPort(target,item.port))options.push({revision_id:revision,port,declaration:item.port,value:item.value,
          label:[ui('工程 #','Project #')+revision,studySpecText(ui,item.location),studySpecText(ui,item.port.label),item.port.shape==='state' ? '' : quantityText(item.value,item.port)+' '+item.port.unit].filter(Boolean).join(' · ')});
      }
      const selected=connections[key];
      if(textColumn || target.shape==='series')for(const item of tableSources) {
        const candidate={table:item.table,sha256:item.source.sha256};
        const other=Object.values(connections).find(ref=>ref.table && rowWindow(ref)===rowWindow(candidate));
        options.push({...candidate,item,label:tableLabel(item),omit_incomplete_rows:!!other?.omit_incomplete_rows});
      }
      if(!options.length && !selected)return null;
      if(selected && !options.some(v=>sourceKey(v)===sourceKey(selected))) {
        options.push({...selected,label:selected.table?ui('原件 #','Source file #')+selected.table.attachment_id:(selected.revision_id?ui('工程 #','Project #')+selected.revision_id:'#'+selected.run_id)+' · '+selected.port});
      }
      const title=ui(schema.properties[key].title || key,englishInputTitle(key,schema.properties[key].title || key));
      const shared=definition.registration_inputs?.[key], sharedLabel=ui(schema.properties[shared]?.title || shared,englishInputTitle(shared,schema.properties[shared]?.title || shared));
      const inherits=shared && (selected?.registration_from || !selected?.registration?.trim());
      const registrationField=selected && target.shape==='state' && <label>{target.registration_label?studySpecText(ui,target.registration_label):ui('参考面与轴向对应关系','Reference-plane and axis registration')}
        <input maxLength={500} value={inherits?'':selected.registration || ''}
          placeholder={shared?ui(`留空沿用「${sharedLabel}」`,`Leave blank to reuse ${sharedLabel}`):undefined} onChange={e=>{
            const next={...selected,registration:e.target.value};
            delete next.registration_from;
            setConnections(prev=>({...prev,[key]:next}));
          }}/></label>;
      const picked=selected && options.find(v=>sourceKey(v)===sourceKey(selected));
      const fromOffer=selected && offeredState?.reference && sourceKey(offeredState.reference)===sourceKey(selected);
      const frozenValue=picked?.value ?? (fromOffer ? offeredState.value : undefined);
      const item=picked?.item;
      return <div key={key} className="study-input"><label>{title} · {ui('来源','Source')}<select aria-label={title+ui('的来源',' source')} value={selected?sourceKey(selected):''}
        onChange={e=>{const option=options.find(v=>sourceKey(v)===e.target.value);
          if(!option){changeSource(key,null);return;}
          changeSource(key,option.table?{table:option.table,sha256:option.sha256,column:'',...(!textColumn && {unit:''}),
            omit_incomplete_rows:!!option.omit_incomplete_rows}:option.revision_id?{revision_id:option.revision_id,port:option.port}:{run_id:option.run_id,port:option.port});}}>
        <option value="">{ui('手动填写','Manual input')}</option>{options.map(v=><option value={sourceKey(v)} key={sourceKey(v)}>{v.label}</option>)}</select></label>
        <SourceConditions source={picked?.declaration} target={target}/>
        {selected?.table && <FileColumnFields title={title} target={target} textColumn={textColumn} reference={selected} source={item}
          needsRegistration={definition.paired_inputs?.some(group=>group.includes(key) && group.every(provided) &&
            group.some(k=>(!Object.hasOwn(fileText,k) || connections[k]) && (!connections[k]?.table || rowWindow(connections[k])!==rowWindow(selected))))}
          update={patch=>updateColumn(key,patch)}/>}
        {selected && target.shape==='state' && <><StudyStateValue key={sourceKey(selected)} title={ui('查看引用状态','View referenced state')} port={target}
          source={selected} caseId={caseId} value={frozenValue} onCopy={state=>copyState(key,state)}/>
          {shared ? <details open={inherits?undefined:true}><summary>{inherits?ui(`沿用「${sharedLabel}」 · 可单独填写`,`Using ${sharedLabel} · can be overridden`):ui('此来源单独登记了配准说明','This source has its own registration note')}</summary>
            {registrationField}</details> : registrationField}</>}
        {selected && target.shape!=='state' && definition.condition_matches?.some(m=>m.other===key) &&
          <details open={selected.registration ? true : undefined}><summary>{ui('跨工况引用','Reference across conditions')}</summary><label>{ui('将此值用于另一工况的依据','Reason to use this reading under different conditions')}<input maxLength={500}
            value={selected.registration || ''} onChange={e=>setConnections(prev=>({...prev,[key]:{...selected,registration:e.target.value}}))}/></label></details>}</div>;
    })}
    <div className="study-fields">
    {layoutObjects.error && <p role="status">{ui('暂时无法读取所选光路的对象目录，可继续填写原标识。 ','The selected path’s objects are unavailable. You can enter the original identifiers. ')}<button type="button" onClick={layoutObjects.retry}>{ui('重新读取对象目录','Reload objects')}</button></p>}
    {channels.error && <p role="status">{ui('波形通道目录暂未载入。','Waveform channels failed to load. ')}{errorText(channels.error)} <button type="button" onClick={channels.retry}>重新读取</button></p>}
    <StudyInputContext.Provider value={{method:definition.name,waveform:channels.waveform}}>
    {raw===null ? <StudyFieldGroups properties={Object.fromEntries(Object.entries(schema.properties).filter(([key])=>active(key) && !connections[key]))} values={manualInputs} method={definition.name} render={([name,field])=>{
      const fallback=field['x-default-from']?.field;
      const inherited=fallback && (connections[fallback] || (values[fallback]?.trim() && values[fallback].trim()!=='null'));
      const inheritedTitle=inherited && (schema.properties[fallback]?.title || fallback);
      const preset=usesMediumPreset(name,values.medium_preset);
      return <InputField key={name} name={name} field={field} preset={preset} value={values[name] ?? (inherited || preset ? '' : defaults[name])} schema={schema} files={files}
        choices={layoutObjects.choices[studyObjectKind(field,name,definition)]?.choices} port={definition.input_ports?.[name]} required={name===choice || (fallback && field.default==null ? !inherited : schema.required?.includes(name))} inheritedTitle={inheritedTitle}
        onChange={value=>setValues(prev=>({...prev,[name]:value}))}/>;
    }}/> :
      <div className="study-input"><label htmlFor="study-json-input">{ui('完整输入 JSON','Complete input JSON')}</label>
        <textarea id="study-json-input" rows={8} spellCheck={false} required value={raw} onChange={e=>setRaw(e.target.value)}/></div>}
    </StudyInputContext.Provider></div><StudyBindingSummary definition={definition} connections={activeConnections} revision={revision}/>
    <div className="action-row"><button className="btn btn-primary" type="submit">{pending?ui('正在计算…','Calculating…'):Object.keys(activeConnections).length?ui('运行已绑定输入并保存','Run bound inputs and save'):ui('运行独立试算并保存','Run independent trial and save')}</button>
      <button type="button" className="btn btn-secondary" onClick={switchMode}>{raw===null?ui('编辑完整 JSON','Edit complete JSON'):ui('逐项编辑','Edit fields')}</button></div></fieldset>
    {error && <p role="alert">{error instanceof SyntaxError && ui('请检查 JSON 格式。','Check the JSON syntax. ')}{error.checkInput && ui('请先核对完整输入。','Check the complete input. ')}{fieldError(error.checkInput?error.cause:error)}</p>}</form>;
}

function ContinueFromResult({record, caseId, onContinue, disabled}) {
  const ui=useUiText(), errorText=useErrorText();
  const offers = describedStudyOutputs(record,ui);
  const [choice, setChoice] = useState('');
  const [compatibility,setCompatibility]=useState(null),[attempt,retry]=useState(0);
  const key = offers.length === 1 ? offers[0].path : choice;
  const port = record.available_outputs[key];
  const requestKey=JSON.stringify([caseId,record.id,key]);
  useEffect(()=>{
    if(!caseId || !key)return;
    const controller=new AbortController();
    workbenchApi.searchCapabilities(caseId,{kind:'study',query:'',source:{run_id:record.id,port:key},limit:1},controller.signal)
      .then(result=>{if(!controller.signal.aborted)setCompatibility({key:requestKey,total:result.total});})
      .catch(error=>{if(!controller.signal.aborted)setCompatibility({key:requestKey,error});});
    return ()=>controller.abort();
  },[caseId,record.id,key,requestKey,attempt]);
  if (!offers.length) return null;
  const current=compatibility?.key===requestKey?compatibility:null;
  const selected=offers.find(offer=>offer.path===key);
  return <div className="study-continuation">
    {offers.length > 1 && <label>{ui('用于后续计算的物理量','Quantity for downstream calculation')}<select aria-label={ui('用于后续计算的物理量','Quantity for downstream calculation')} value={key} onChange={e=>setChoice(e.target.value)}>
      <option value="">{ui('请选择一个结果量','Select an output quantity')}</option>{offers.map(entry=><option key={entry.path} value={entry.path}>{entry.label}</option>)}</select></label>}
    <button type="button" className="btn btn-secondary" disabled={disabled || !port || !current?.total} onClick={()=>onContinue({
      reference:{run_id:record.id,port:key}, declaration:port, title:record.definition.title, label:selected.label,
      ...(port.shape==='state' && {value:propertyValue(record.output,key)})
    })}>{current?.total?ui('查看 '+current.total+' 个可接收方法','View '+current.total+' compatible methods'):ui('继续计算','Continue calculation')}</button>
    {key && <small role="status">{!current?ui('正在检查后续兼容方法…','Checking compatible methods…'):current.error?ui('未能确认兼容方法。','Compatibility check failed. ')+errorText(current.error):current.total===0?ui('当前安装的方法没有接收此物理量的输入端口。该结果仍可查看和导出，暂不能直接接入后续计算。','No installed method accepts this quantity. You can still view and export it.'):ui('将保留此记录的来源与工况；下一步选择接收方法。','Provenance and conditions are retained. Select the receiving method next.')}</small>}
    {current?.error && <button type="button" className="btn btn-secondary" onClick={()=>retry(n=>n+1)}>{ui('重查兼容方法','Check compatible methods again')}</button>}
    {port?.shape==='state' && <StudyStateValue key={key} title={ui('查看所选输出状态','View selected output state')} port={port} value={propertyValue(record.output,key)}/>}
  </div>;
}

function StudyLayoutActions({record, canvas, onOpen, onUseCanvas}) {
  const ui=useUiText(), errorText=useErrorText();
  const [pending, setPending] = useState(''), [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const inputs = record.layout_inputs || [];
  if (!inputs.length) return null;
  const dirty = canvas?.dirty || canvas?.rawPending || canvas?.positionPending;
  async function open(input) {
    setError(''); setPending(input.input_key);
    try { await onOpen(record.id, input.input_key, () => mounted.current); }
    catch (cause) { if (mounted.current) setError(cause); }
    finally { if (mounted.current) setPending(''); }
  }
  return <section className="study-project-basis" aria-label={ui('继续编辑计算使用的光路','Continue editing the optical path used in the calculation')}>
    {inputs.map(input => {
      const source = record.project_basis?.projects.find(project => project.id === input.revision_id);
      const partial = input.scope === 'layout_prefix';
      const text = input.kind === 'project'
        ? (partial ? ui('本次只使用了','This calculation used only ')+studySpecText(ui,input.location || '来源工程的一段光路')+ui('。',' of the source project. ') : '') +
          (source?.model_kind === 'draft' ? ui(`画布将打开完整的试算方案 #${input.revision_id}。`,`The canvas opens the full trial design #${input.revision_id}.`)
            : ui(`从完整来源工程 #${input.revision_id} 建立独立方案。`,`Create an independent design from full source project #${input.revision_id}.`))
        : (input.history_unknown ? ui('历史记录缺少输入绑定。','The archived record has no input binding. ') : input.upstream_run_id ? ui(`光路取自上游计算 #${input.upstream_run_id}。`,`The path comes from upstream calculation #${input.upstream_run_id}. `) : '') +
          ui('独立方案使用计算时保存的光路参数，仅包含输入中记录的元件信息。','The independent design uses the optical path as saved for this run and includes the components recorded in its input.');
      return <div key={input.input_key}>
        {inputs.length > 1 && <strong>{studySpecText(ui,input.label)} · {input.input_key}</strong>}
        <p>{text}</p>
        <button type="button" className="btn btn-secondary" disabled={dirty || Boolean(pending) || !canvas}
          onClick={()=>open(input)}>{pending === input.input_key ? ui('正在打开方案…','Opening design…') : ui('在画布打开独立方案','Open independent design on canvas')}</button>
        {onUseCanvas && input.kind === 'frozen' && canvas?.sourceId && canvas.studyOrigin?.run_id === record.id &&
          canvas.studyOrigin.input_key === input.input_key && <button type="button" className="bench-text-btn"
            disabled={dirty || Boolean(pending)} onClick={()=>onUseCanvas(input.input_key)}>
            {ui(`用画布方案 #${canvas.sourceId} 准备复算`,`Prepare recalculation from canvas design #${canvas.sourceId}`)}</button>}
      </div>;
    })}
    {dirty && <p>{ui('请先在画布保存或放弃当前编辑，再打开方案。','Save or discard the current canvas edits before opening the design.')}</p>}
    {error && <p role="alert">{errorText(error)}</p>}
  </section>;
}

function StudyProjectBasis({record, canvas, onReplay}) {
  const ui=useUiText(), errorText=useErrorText();
  const basis = record.project_basis;
  if (!basis) return null;
  if (!basis.projects.length) return <p className="study-project-basis" aria-label={ui('工程来源','Project provenance')}>
    {basis.complete ? ui('本次计算及其上游没有绑定工程版本。','This calculation and its upstream inputs have no linked project revisions.') : errorText(basis.message)}
  </p>;
  const dirty = canvas?.dirty || canvas?.rawPending || canvas?.positionPending;
  const revision = canvas?.sourceId;
  return <section className="study-project-basis" aria-label={ui('工程来源','Project provenance')}><h5>{ui('工程来源','Project provenance')}</h5>
    <ul>{basis.projects.map(source => {
      const upstream = source.used_by.filter(id => id !== record.id);
      const direct = source.used_by.includes(record.id);
      const here = !dirty && source.id === revision;
      return <li key={source.id}>
        <strong>{source.model_kind === 'draft' ? ui('试算快照','Trial snapshot') : ui('工程','Project')} #{source.id}</strong>
        {direct && ui(' · 本次直接引用',' · used directly')}{upstream.length > 0 && ui(' · 经上游计算 ',' · via calculations ')+upstream.map(id=>'#'+id).join(ui('、',', '))}
        {here && ui(' · 与画布版本一致',' · matches the canvas revision')}
        {basis.complete && revision && !dirty && !here && <button type="button" className="bench-text-btn" aria-label={ui(`预览换用 #${revision} 替换来源 #${source.id}`,`Preview replacing source #${source.id} with #${revision}`)}
          onClick={()=>onReplay(record.id,{sourceId:source.id,replacementId:revision})}>{ui('预览换用 #','Preview using #')}{revision}</button>}
      </li>;
    })}</ul>
    {dirty && <p>{ui('画布有未保存或待应用的修改。这份记录仍使用上列版本。保存要比较的版本后可预览复算。','The canvas contains pending edits. This record still uses the revisions listed above. Save the revision you want to compare to preview recalculation.')}</p>}
    {!dirty && revision && basis.projects.some(source => source.id !== revision) && <p>{ui(`画布显示版本 #${revision}。这份结果保留了计算时的输入。`,`The canvas displays revision #${revision}. This result retains the inputs used at calculation time.`)}</p>}
    {!basis.complete && <p>{errorText(basis.message)}</p>}
  </section>;
}

export default function ScientificStudies(props) {
  return <StudyWorkspace key={JSON.stringify([props.caseId,props.draftScope])} {...props}/>;
}

function StudyWorkspace({entryRef,caseId,draftScope,defaultRevision,canvas,sourceRequest,clearSource,onContinue,onSaved,onAsk,latestRun,latestStatus,latestStudy,tableSources=[],files=[],openFiles,runId,setRunId,hasRunResults,openStudy,focusRequest,openStudyInput}) {
  const ui=useUiText();
  const errorText=useErrorText();
  const [storageWarning,setStorageWarning]=useState(false);
  const shelf=useMemo(()=>new StudyDraftShelf(API_BASE_URL,caseId,draftScope,()=>setStorageWarning(true)),[caseId,draftScope]);
  const [entries,setEntries]=useState(()=>shelf.list());
  useEffect(()=>shelf.subscribe(()=>setEntries(shelf.list())),[shelf]);
  const mounted=useRef(false);
  useLayoutEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const requestOrigin=studyDraftOrigin(sourceRequest);
  const navSlot=['selection',requestOrigin];
  const [start]=useState(()=>{
    const saved=shelf.read(sourceRequest?navSlot:['last-selection']);
    if (!saved || typeof saved.selected!=='string' || (sourceRequest?.method && sourceRequest.method!==saved.selected)) return {};
    return saved;
  });
  useEffect(()=>{
    const flush=()=>shelf.flushAll();
    const hidden=()=>{if(document.hidden)flush();};
    window.addEventListener('pagehide',flush); document.addEventListener('visibilitychange',hidden);
    return ()=>{window.removeEventListener('pagehide',flush); document.removeEventListener('visibilitychange',hidden); flush();};
  },[shelf]);
  const [formOpen,setFormOpen]=useState(false);
  const [history,setHistory]=useState(null), [historyError,setHistoryError]=useState('');
  const [attempt,retry]=useState(0), [refresh,setRefresh]=useState(0);
  const [selected,setSelected]=useState(start.selected || sourceRequest?.method || ''), [active,setActive]=useState(null);
  const [error,setError]=useState(''), [busy,setBusy]=useState(false), [more,setMore]=useState(false);
  const [seed,setSeed]=useState(null), [formKey,setFormKey]=useState(0);
  const [origin,setOrigin]=useState(null),[originError,setOriginError]=useState('');
  const [lastExecution,setLastExecution]=useState(null);
  const [sourceKeyChoice,setSourceKeyChoice]=useState(start.sourceKeyChoice || '');
  const [matchingFields,setMatchingFields]=useState(start.matchingFields || []), [chosenField,setChosenField]=useState(start.chosenField || '');
  const [originalInputs,setOriginalInputs]=useState(start.originalInputs || null);
  const [expectedMethod,setExpectedMethod]=useState(start.expectedMethod || null);
  const [restoredOrigin,setRestoredOrigin]=useState(start.formOrigin || null);
  const [originLabel,setOriginLabel]=useState(start.originLabel || '');
  const form=useRef(null), historyGeneration=useRef(0);
  useLayoutEffect(()=>{if(start.resume && !focusRequest)form.current.open=true;},[]);
  useEffect(()=>{if(tableSources.length && form.current)form.current.open=true;},[tableSources]);
  useEffect(()=>{
    if(!sourceRequest)return;
    form.current.open=true;form.current.scrollIntoView({block:'start'});
    if(sourceRequest.file || sourceRequest.reference || !sourceRequest.revision_id)return;
    let live=true;
    workbenchApi.projectOutputs(caseId,sourceRequest.revision_id).then(model=>{
      if(!live)return;
      const location=Object.entries(sourceRequest.match || {});
      const items=Object.entries(model.outputs).filter(([key,item])=>
        (!sourceRequest.port || key===sourceRequest.port) && (!sourceRequest.quantity || item.port.quantity===sourceRequest.quantity) &&
        location.every(([key,value])=>item[key]===value));
      setOrigin({request:sourceRequest,items});setOriginError('');
    }).catch(e=>{if(live)setOriginError(e);});
    return ()=>{live=false;};
  },[caseId,sourceRequest,attempt]);
  useEffect(()=>{
    const generation=++historyGeneration.current;let live=true;
    workbenchApi.studyRuns(caseId).then(v=>{if(live && historyGeneration.current===generation){setHistory(v);setHistoryError('');}})
      .catch(e=>{if(live)setHistoryError(e);});
    return ()=>{live=false;};
  },[caseId,attempt,refresh,latestRun,latestStatus,latestStudy]);
  useEffect(()=>{
    if(!runId)return;
    let live=true;
    workbenchApi.studyRun(caseId,runId).then(v=>{if(live){setActive(v);setError('');}}).catch(e=>{
      if(live)setError({recordId:runId,cause:e});
    });
    return ()=>{live=false;};
  },[caseId,runId,attempt]);
  const selectedMethod=useStudyDefinition(caseId,selected,attempt);
  const definition=selectedMethod?.data;
  const picked=sourceRequest && origin?.request===sourceRequest ? origin.items : null;
  const projectPort=picked?.length===1 ? picked[0][0] : sourceKeyChoice;
  const reference=sourceRequest?.reference || (projectPort && picked?.some(([key])=>key===projectPort)
    ? {revision_id:sourceRequest.revision_id,port:projectPort} : null);
  const field=matchingFields.length===1 ? matchingFields[0] : chosenField;
  const formOrigin=restoredOrigin || (reference ? ['binding',sourceKey(reference),field] : requestOrigin);
  const draftSlot=definition && studyFormSlot(definition,formOrigin);
  const referenceName=reference?.run_id?ui('计算 #','Calculation #')+reference.run_id:reference?.revision_id?ui('工程 #','Project #')+reference.revision_id:'';
  const draftSource=originLabel || sourceRequest?.file?.filename || (referenceName && referenceName+' · '+(sourceRequest.label || reference.port));
  const compatibleDraft=!expectedMethod || !definition || (sameProvider(expectedMethod.provider, definition.provider) && expectedMethod.version===definition.version);
  const navigation={selected,sourceKeyChoice,matchingFields,chosenField,originalInputs,formOrigin,originLabel:draftSource,expectedMethod};
  const navigationText=JSON.stringify(navigation), navKey=JSON.stringify(navSlot);
  useLayoutEffect(()=>{
    if (!selected) return;
    const data=JSON.parse(navigationText);
    const resume=entries.find(entry=>entry.slot.method.name===selected && JSON.stringify(entry.slot.origin)===JSON.stringify(data.formOrigin));
    const selection={...data,expectedMethod:data.expectedMethod || resume?.slot.method,resume:Boolean(resume)};
    shelf.write(JSON.parse(navKey),selection);
    shelf.write(['last-selection'],selection);
  },[shelf,navKey,navigationText,selected,entries]);
  const chosenFile=sourceRequest?.file;
  const [autoTableSource,setAutoTableSource]=useState(null);
  useEffect(()=>{
    if(!chosenFile?.id || !isTabularAttachment(chosenFile) || tableSources.some(item=>item.table?.attachment_id===chosenFile.id))return;
    const controller=new AbortController();
    workbenchApi.inspectMeasurement(caseId,{attachment_id:chosenFile.id},controller.signal).then(item=>{
      if(controller.signal.aborted)return;
      if(item?.source && item?.selection && item.last_scanned>=item.selection.first_row){
        const cols=Array.from(new Set([...(item.columns || []),...Object.keys(item.labels || {}).map(Number)])).sort((a,b)=>a-b);
        setAutoTableSource({fileId:chosenFile.id,entry:{source:item.source,table:{...item.selection,last_row:item.last_scanned??item.selection.last_row},labels:item.labels,columns:cols}});
      }
    }).catch(()=>{});
    return ()=>controller.abort();
  },[caseId,chosenFile,tableSources]);
  const effectiveTableSources=useMemo(()=>{
    if(autoTableSource && autoTableSource.fileId===chosenFile?.id && !tableSources.some(item=>item.table?.attachment_id===chosenFile.id)){
      return [autoTableSource.entry,...tableSources];
    }
    return tableSources;
  },[autoTableSource,chosenFile?.id,tableSources]);
  const hasSource=chosenFile || sourceRequest?.reference || sourceRequest?.revision_id;
  const roles=chosenFile && definition ? (originalInputs ? Object.keys(originalInputs)
    : Object.keys(definition.inputs.properties).filter(k=>originalField(definition.inputs,definition.inputs.properties[k]))) : [];
  const originalRole=definition && roles.length===1 ? roles[0] : null;
  const originalKind=originalRole && definition.inputs.properties[originalRole] && originalField(definition.inputs,definition.inputs.properties[originalRole]);
  const initialFile=originalKind ? {[originalRole]:originalKind==='list'?[fileRef(chosenFile)]:fileRef(chosenFile)} : null;
  const record=active?.id===runId ? active : null;
  const readableBindings=record && record.project_basis?.invalid_bindings_at!==record.id;
  const historyName=record?.definition.name;
  const archivedMethod=useStudyDefinition(caseId,historyName && historyName!==selected ? historyName : '',attempt);
  const lookup=historyName===selected ? selectedMethod : archivedMethod;
  const installed=record && lookup?.data?.version===record.definition.version &&
    sameProvider(lookup.data.provider, record.definition.provider) ? lookup.data : null;
  const successor=record && !installed && lookup?.data?.accepts_inputs_from?.some(([provider, version]) =>
    sameProvider(provider, record.definition.provider) && version === record.definition.version) ? lookup.data : null;
  const lookupError=selectedMethod?.error || (lookup?.error?.status!==404 ? lookup?.error : null);
  const records=history?.items || [];
  const offeredRecords=sourceRequest?.reference?.run_id && !records.some(s=>s.id===reference.run_id)
    ? [...records,{id:reference.run_id,title:sourceRequest.title,available_outputs:{[reference.port]:sourceRequest.declaration}}] : records;
  function selectMethod(name,fields={},originals=null) {
    if (!name) {
      shelf.write(navSlot,{selected:''});
      shelf.write(['last-selection'],{selected:''});
    }
    setExpectedMethod(null);setRestoredOrigin(null);setOriginLabel('');setSelected(name);setSeed(null);setMatchingFields(Object.keys(fields));setOriginalInputs(originals);setChosenField('');setFormKey(n=>n+1);
  }
  const heading=useRef(null), lastFocus=useRef(null);
  useEffect(()=>{
    if(focusRequest && focusRequest!==lastFocus.current && record?.id===focusRequest.id) {
      lastFocus.current=focusRequest;
      if(!focusRequest.replay && !focusRequest.searchId)heading.current?.focus();
    }
  },[focusRequest,record?.id]);
  async function run(inputs,connections,method=definition,reuseFrom) {
    setBusy(true);
    try {
      const result=await workbenchApi.runStudy(caseId,method,inputs,connections,reuseFrom);
      onSaved?.(result.study_record.id);
      if (mounted.current) {
        setLastExecution({id:result.study_record.id, mode:result.study_record.execution});
        setRunId(result.study_record.id);
        setError('');setRefresh(n=>n+1);
      }
      return result;
    } finally {if(mounted.current)setBusy(false);}
  }
  function editRecordedInputs(layoutField) {
    const inputs=authoredInputs(record), connections={...record.connections};
    if (layoutField) {
      delete inputs[layoutField];
      connections[layoutField]={revision_id:canvas.sourceId,port:'v1/layout'};
    }
    clearSource();setSelected(record.definition.name);setSeed({inputs,connections});
    setExpectedMethod(null);setOriginLabel('计算 #'+record.id+' 的归档输入');setRestoredOrigin(['record',record.id,layoutField || null,localId()]);
    setFormKey(n=>n+1);form.current.open=true;form.current.scrollIntoView({block:'nearest'});
  }
  async function rerunWindow(field,value) {
    const connections={...record.connections};
    delete connections[field];
    try {await run({...authoredInputs(record),[field]:value},connections,installed);}
    catch(cause){setError(cause);}
  }
  async function older() {
    const generation=historyGeneration.current;
    setMore(true);
    try {const next=await workbenchApi.studyRuns(caseId,history.next_before_id);
      if(generation===historyGeneration.current){setHistory(prev=>({...next,items:[...prev.items,...next.items]}));setHistoryError('');}
    } catch(cause){setHistoryError(cause);} finally{setMore(false);}
  }
  return <section className="scientific-studies" aria-label={ui('案例计算','Project calculations')}>
    {storageWarning && <p role="alert">{ui('此标签页无法写入浏览器草稿存储。请在离开前导出待用输入。','This tab cannot save drafts to browser storage. Export inputs before leaving.')}</p>}
    <details ref={form} onToggle={e=>{if(e.target===e.currentTarget)setFormOpen(e.currentTarget.open);}}><summary ref={entryRef} data-study-entry>{ui('运行独立计算','Run a scientific calculation')}</summary>
      {!!tableSources.length && !sourceRequest && <p>已选原件：{tableLabel(tableSources[0])}。可将选区中的列用作计算输入。</p>}
      {Boolean(hasSource) && <div><p>{chosenFile ? ui('案例原件 · ','Case source file · ')+(chosenFile.relative_path || chosenFile.filename)
        : sourceRequest.reference ? <>{ui('计算 #','Calculation #')}{reference.run_id} · {studySpecText(ui,sourceRequest.title)} · {studySpecText(ui,sourceRequest.label)}</>
        : [ui('工程 #','Project #')+sourceRequest.revision_id,studySpecText(ui,sourceRequest.label),studySpecText(ui,sourceRequest.location)].filter(Boolean).join(' · ')}</p>
        {sourceRequest.revision_id && !picked && !originError && <p role="status">{ui('正在读取这个版本的工程数据…','Loading project data for this revision…')}</p>}
        {picked && !picked.length && <p>{ui('当前工程版本没有这个可用取值。','This reading is unavailable in the selected project revision.')}</p>}
        {picked?.length===1 && !sourceRequest.quantity && <p>{picked[0][1].location} · {picked[0][1].port.label}</p>}
        {picked?.length>1 && <ProjectOutputPicker items={picked} value={sourceKeyChoice} methodChosen={!!selected}
          onChange={key=>{setSourceKeyChoice(key);selectMethod('');}}/>}
        {originError && <p role="alert">{errorText(originError)} <button onClick={()=>retry(n=>n+1)}>{ui('重读工程取值','Reload project readings')}</button></p>}
        <button type="button" className="btn btn-secondary" onClick={()=>{selectMethod('');clearSource();}}>{ui('查看全部方法','Show all methods')}</button></div>}
      {(!hasSource || chosenFile || reference) && <CapabilityBrowser key={reference ? sourceKey(reference) : chosenFile?'file-'+chosenFile.id:'all'}
        caseId={caseId} ready={formOpen} originals={Boolean(chosenFile && !chosenFile.id)} attachmentId={chosenFile?.id} source={reference} selected={selected}
        selectedTitle={definition?.title} disabled={busy} onSelect={selectMethod}/>}
      {selected && !selectedMethod && <p role="status">{ui('正在读取计算方法…','Loading calculation method…')}</p>}
      {reference && definition && !chosenField && matchingFields.length>1 && <label>{ui('将所选物理量用于哪个输入','Bind the selected quantity to an input')}<select aria-label={ui('将所选物理量用于哪个输入','Bind the selected quantity to an input')} value={chosenField} onChange={e=>setChosenField(e.target.value)}>
        <option value="">{ui('请选择输入','Choose input')}</option>{matchingFields.map(k=><option key={k} value={k}>{ui(definition.inputs.properties[k]?.title || k,englishInputTitle(k,definition.inputs.properties[k]?.title || k))}</option>)}</select></label>}
      {roles.length>1 && <p>{ui('这个方法可使用多份原件。请按采集时的用途选择相应文件。','This method accepts multiple originals. Select the files by their acquisition purpose.')}</p>}
      {entries.length>0 && <details><summary>{ui('此标签页的计算草稿','Calculation drafts in this tab')} · {entries.length}</summary><ul>{entries.map(entry=>{
        const {method,origin}=entry.slot, {name,version}=method;
        return <li key={JSON.stringify(entry.slot)}>{studySpecText(ui,entry.title)} · v{version}{entry.source && ' · '+entry.source}{' '}
          <button type="button" disabled={busy} onClick={()=>{
            clearSource();selectMethod(name);setRestoredOrigin(origin);setOriginLabel(entry.source);
            setExpectedMethod(method);
          }}>{ui('继续编辑','Continue editing')}</button>{' '}
          <button type="button" onClick={()=>downloadJSON(name+'-draft.json',{method,origin,case_id:caseId,source:entry.source,
            draft:shelf.read(entry.slot)})}>{ui('导出输入','Export input')}</button>{' '}
          <button type="button" disabled={busy} onClick={()=>{
            if (!window.confirm(ui(`放弃「${entry.title}」在此标签页保留的输入草稿？`,`Discard the ${studySpecText(ui,entry.title)} draft stored in this tab?`))) return;
            shelf.remove(entry.slot,shelf.read(entry.slot)?.token);
            if (JSON.stringify(entry.slot)===JSON.stringify(draftSlot)) setFormKey(n=>n+1);
          }}>{ui('放弃草稿','Discard draft')}</button>
        </li>;
      })}</ul></details>}
      {!compatibleDraft && <p role="alert">{ui('当前方法和这份草稿的版本或提供方不同。可导出原输入以供核对。','The installed method and this draft have different versions or providers. Export the original input for comparison.')}{' '}
        <button type="button" onClick={()=>selectMethod(selected,Object.fromEntries(matchingFields.map(name=>[name,true])),originalInputs)}>{ui('按当前方法重新填写','Fill in parameters for the current method')}</button></p>}
      {definition && compatibleDraft && (!reference || field) && <StudyForm key={formKey+':'+JSON.stringify(draftSlot)} shelf={shelf} draftSlot={draftSlot} draftSource={draftSource}
        ready={formOpen} caseId={caseId} defaultRevision={sourceRequest?.revision_id || defaultRevision} definition={definition}
        initialFile={initialFile}
        initial={seed?.inputs} initialConnections={seed?.connections || (reference && field ? {[field]:reference} : {})}
        offeredState={sourceRequest} records={offeredRecords} onSubmit={run} pending={busy} tableSources={effectiveTableSources} openFiles={openFiles} files={files}/>}
    </details>
    {lookupError && <p role="alert">{errorText(lookupError)} <button onClick={()=>retry(n=>n+1)}>{ui('重新读取计算方法','Reload method')}</button></p>}
    {historyError && <p role="alert">{errorText(historyError)} <button onClick={()=>retry(n=>n+1)}>{ui('重新读取计算记录','Reload calculations')}</button></p>}
    {!!history?.items.length && <label>{ui('案例计算记录','Saved calculations')}<select aria-label={ui('案例计算记录','Saved calculations')} value={runId ?? ''} onChange={e=>{setRunId(Number(e.target.value) || null);setError('');}}>
      <option value="">{ui('选择已存结果','Select a saved result')}</option>{record && !history.items.some(s=>s.id===record.id) &&
        <option value={record.id}>{studySpecText(ui,record.definition.title)} · #{record.id} · v{record.definition.version}</option>}
      {history.items.map(s=><option key={s.id} value={s.id}>{studySpecText(ui,s.title)} · #{s.id} · v{s.version}</option>)}</select></label>}
    {runId && hasRunResults && <button type="button" className="bench-text-btn" onClick={()=>{setRunId(null);setError('');}}>
      {ui('返回本轮结果','Back to run results')}
    </button>}
    {history?.next_before_id!=null && <button disabled={more} onClick={older}>{ui('读取更早的计算','Load older calculations')}</button>}
    {error && <p role="alert">{error.recordId ? <>{ui(`无法打开计算记录 #${error.recordId}。`,`Could not open calculation #${error.recordId}. `)}{errorText(error.cause)}{ui(' 请核对工程与记录编号，并确认当前账号具有该工程的访问权限。',' Check the project and calculation numbers and confirm that your account can access the project.')}</> : errorText(error)} <button onClick={()=>retry(n=>n+1)}>{ui('重新读取','Reload')}</button></p>}
    {record && <article><h4 ref={heading} tabIndex={-1}>{ui(record.definition.title,englishStudyTitle(record.definition.title))} · #{record.id}</h4>
      <p><a href={studyRecordPath(caseId,record.id)}>{ui('本次计算固定链接','Permanent link to this result')}</a><small> · {ui('需使用可访问本工程的账号和服务','Requires access to this project and service')}</small></p>
      {focusRequest?.id===record.id && focusRequest.returnTo && <button type="button" className="bench-text-btn"
        onClick={()=>openStudy(focusRequest.returnTo.baselineId,null,focusRequest.returnTo.searchId,null,focusRequest.returnTo.searchView)}>{ui('返回候选比较','Return to candidate comparison')} #{focusRequest.returnTo.searchId}</button>}
      <small>{providerLabel(record.definition.provider)} · v{record.definition.version} · {studyStatus(ui,record.output.status) || ui('已返回结果','Result received')}</small>
      {lastExecution?.id===record.id && lastExecution.mode && <p role="status">{lastExecution.mode==='reused'
        ? ui('本次请求沿用已存计算 #'+record.id+'。','Reused saved calculation #'+record.id+'.') : ui('本次已执行计算并保存为 #'+record.id+'。','Saved completed calculation #'+record.id+'.')}</p>}
      <ScientificStudyOutput key={record.id} caseId={caseId} recordId={record.id} definition={record.definition} output={record.output} inputs={record.inputs} fileEvidence={record.file_evidence} inputSummary={record.input_summary}
        onWindow={installed && readableBindings ? rerunWindow : undefined} pending={busy}/>
      <div className="study-archive-actions"><StudyReport record={record} caseId={caseId}/>
        <button type="button" className="btn btn-secondary" onClick={()=>downloadJSON(record.definition.name+'-'+record.id+'.json',record)}>{ui('下载完整冻结记录 JSON（输入、波形与来源）','Download complete frozen JSON (inputs, waveforms, provenance)')}</button></div>
      <details className="study-provenance"><summary>{ui('来源、求解器与复算依据','Provenance, solver and replay basis')}</summary>
      <SolverReceipt saved={record.solver_receipt} current={record.installed_solver_receipt ?? null}/>
      <StudyProjectBasis record={record} canvas={canvas} onReplay={openStudy}/>
      <StudyLayoutActions key={'layout-inputs-'+record.id} record={record} canvas={canvas} onOpen={openStudyInput}
        onUseCanvas={readableBindings && installed && !busy ? editRecordedInputs : null}/>
      <p>{studySpecText(ui,record.definition.scope)}</p>
      {!!record.originals?.length && <section className="study-origins" aria-label={ui('计算使用的原件','Original files used')}><h5>{ui('计算使用的原件','Original files used')}</h5>
        {record.originals.map(file=><div key={file.attachment_id}><strong>{fileUses(record,file)}</strong><button type="button" onClick={()=>openFiles?.(file.attachment_id)}>
          {file.path} · #{file.attachment_id}</button><small>SHA-256 · {file.sha256}</small></div>)}</section>}
      {readableBindings && !!Object.keys(record.connections || {}).length && <section className="study-origins" aria-label={ui('输入来源','Input sources')}><h5>{ui('输入来源','Input sources')}</h5>
        {Object.entries(record.connections).map(([key,ref])=>{
          const target=record.definition.input_ports?.[key];
          if(ref.revision_id) {
            const item=record.project_evidence?.[key];
            return <ProjectOrigin key={record.id+':'+key} caseId={caseId} revision={ref.revision_id} item={item} target={target} value={record.inputs[key]}/>;
          }
          if(ref.table){
            const ev=record.file_evidence?.find(group=>group.fields.includes(key));
            const title=record.definition.inputs.properties[key]?.title || target?.label || key;
            return <div key={key}><strong>{ui(title,englishInputTitle(key,title))}</strong><button type="button" onClick={()=>openFiles?.(ref.table.attachment_id,ref.table)}>
              {ev?.source.path || (ui('原件 #','Original #')+ref.table.attachment_id)}</button>
              <span>{ui('第 '+ref.column+' 列','Column '+ref.column)} · {record.definition.text_column_inputs?.[key]?ui('原件文本','Original text'):ref.unit===target?.unit?ref.unit:ref.unit+' → '+target?.unit}</span>
              {ref.calibration && <small>{ui('校准：读数','Calibration: reading')} × {ref.calibration.gain} ＋ {ref.calibration.offset ?? 0} · {ref.calibration.note}</small>}
              {Object.entries(ref.condition_values || {}).map(([key,value])=><small key={key}>{target?.conditions?.[key]?.label || key} · {value}</small>)}
              {ref.condition_note && <small>{ref.condition_note}</small>}{ref.registration && <small>{ref.registration}</small>}</div>;
          }
          const parent=history?.items.find(item=>item.id===ref.run_id);
          const source=parent?.available_outputs?.[ref.port];
          return <div key={key}><strong>{studySpecText(ui,target?.label || key)}</strong>
            {target?.shape==='scalar' && <span>{display(record.inputs[key],ui)} {target.unit}</span>}
            <button type="button" title={ref.port} onClick={()=>setRunId(ref.run_id)}>{ui('计算','Calculation')} #{ref.run_id}</button>
            <span>{[parent?.title, source?.label || ref.port].filter(Boolean).map(v=>studyOutputText(ui,v)).join(' · ')}</span>{source && target && source.unit!==target.unit && <span>{source.unit} → {target.unit}</span>}
            {target?.shape==='state' && <StudyStateValue title={ui('查看本次采用的状态','Inspect the state used')} port={target} value={record.inputs[key]}/>}
            {ref.registration && <small>{ref.registration}</small>}</div>;
        })}{record.file_evidence?.map((group,i)=><DeferredDetails key={record.id+':file:'+i}
          title={group.source.path+' · 采用 '+group.row_numbers.length+' 条，排除 '+group.omitted_rows.length+' 条'}>
          {()=> <><small>SHA-256 · {group.source.sha256}</small><pre>采用记录：{group.row_numbers.join(', ')}{'\n'}排除记录：{group.omitted_rows.join(', ') || '无'}{'\n'}横轴范围外：{group.outside} 条</pre></>}
        </DeferredDetails>)}</section>}
      </details>
      {record.input_origin && <p>{ui('本次沿用 ','Reuses ')}<button type="button" className="bench-text-btn"
        onClick={()=>setRunId(record.input_origin.run_id)}>{ui('原记录 #','Original record #')}{record.input_origin.run_id} (v{record.input_origin.version})</button>
        {ui(` 的输入与来源，使用 v${record.definition.version} 计算。`,` inputs and sources. Calculated with v${record.definition.version}.`)}</p>}
      {onContinue && <ContinueFromResult key={'continue-'+record.id} record={record} caseId={caseId} onContinue={onContinue} disabled={busy}/>}
      <JsonDetails key={'inputs-'+record.id} title={ui('本次输入','Inputs used')} value={record.inputs}/>
      <StudyUsage key={'uses-'+record.id} caseId={caseId} recordId={record.id} onOpen={openStudy}/>
      {readableBindings && <StudySearch key={'search-'+record.id} caseId={caseId} record={record} files={files} openFiles={openFiles} onOpen={openStudy} onAsk={onAsk} installed={installed} onSaved={()=>setRefresh(n=>n+1)}
        initialId={focusRequest?.id===record.id ? focusRequest.searchId : null}
        initialView={focusRequest?.id===record.id ? focusRequest.searchView : null}/>}
      {readableBindings && <StudyReplay key={'replay-'+record.id} caseId={caseId} record={record} initial={focusRequest?.id===record.id ? focusRequest.replay : null} onOpen={setRunId} onSaved={()=>setRefresh(n=>n+1)}/>}
      {successor && <p>{ui(`这条记录使用 v${record.definition.version}。当前 v${successor.version} 可以读取它的输入与引用，重算会另存结果。`,`This record used v${record.definition.version}. Version ${successor.version} can read its input and references and saves the recalculation as a new record.`)}</p>}
      {(lookup?.error?.status===404 || (lookup?.data && !installed && !successor)) &&
        <p>{ui(`复算这条记录需要 ${providerLabel(record.definition.provider)} 中的「${record.definition.title}」v${record.definition.version}。当前可查看当时的输入和结果。`,`Recalculation requires ${englishStudyTitle(record.definition.title)} v${record.definition.version} from ${providerLabel(record.definition.provider)}. The original input and results remain available.`)}</p>}
      <div className="action-row">{readableBindings && installed && compareReceipts(record.solver_receipt,record.installed_solver_receipt)!=='same' &&
        <button type="button" disabled={busy} className="btn btn-secondary" onClick={()=>run({}, {}, installed, record.id).catch(cause=>setError(cause))}>{ui('用已存输入在当前环境计算','Recalculate saved inputs in current environment')}</button>}
      {readableBindings && successor && <button type="button" disabled={busy} className="btn btn-secondary"
        onClick={()=>run({}, {}, successor, record.id).catch(cause=>setError(cause))}>
        {ui('用 v'+successor.version+' 重算原输入','Recalculate original inputs with v'+successor.version)}</button>}{readableBindings && installed &&
        <button type="button" disabled={busy} className="btn btn-secondary" onClick={()=>editRecordedInputs()}>{ui('用这些输入再算','Calculate again with these inputs')}</button>}
      <button type="button" className="btn btn-secondary" onClick={()=>onAsk('关于「'+record.definition.title+'」计算记录 #'+record.id+'，',{artifact_ids:[record.id]})}>{ui(`引用这次计算问 ${assistantName}`,`Ask ${assistantName} about this calculation`)}</button></div>
    </article>}
  </section>;
}
