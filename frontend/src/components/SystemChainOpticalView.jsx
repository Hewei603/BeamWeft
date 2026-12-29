import React,{useEffect,useMemo,useState} from 'react';
import {workbenchApi} from '../api/workbench';
import {useUiText,useErrorText} from '../LanguageContext';
import ChainDock from './ChainDock';
import {ChainRunStrip} from './ChainRunSummary.jsx';
import {useAgentSolve} from './CanvasActivity';
import {savedPreview} from './benchGeometry';
import {createBenchLayoutSelector} from './benchSolverLayout';
import {equalValues} from './projectDraft';
import {useBenchPreview} from './useBenchPreview';
import {useLiveChain} from './useLiveChain';
import {affectedNodes} from './liveChain';
import {chainOpticalGeometry,chainOutcouplingStates} from './chainOpticalGeometry';
import {chainOpticalWavelengths,chainWavelengthRecordIds} from './chainOpticalWavelengths';
import SystemChainOpticalPlot from './SystemChainOpticalPlot';
import ChainBeamProfile from './ChainBeamProfile.jsx';
import ChainReceiverView from './ChainReceiverView';
import {LabViewSwitch} from './LabViewport';
import ChainLabSection from './ChainLabSection';
import ChainEvidence from './ChainEvidence';
import {chainSources,labSection,sectionView} from './chainLab';
import './ChainLab.css';

function SectionEvidence({caseId,node,revision,publish}) {
  const project=node.project;
  const selectLayout=useMemo(()=>createBenchLayoutSelector(),[]);
  const layout=selectLayout(project);
  const hasOptics=Boolean(project.system.elements.length || project.network?.components?.length);
  const preview=useBenchPreview(caseId,layout,!revision&&hasOptics,undefined,null,{model:project});
  useEffect(()=>{
    if(!revision)return;
    const controller=new AbortController();
    workbenchApi.getProject(caseId,revision,true,controller.signal).then(response=>{
      if(controller.signal.aborted)return;
      const current=response.current;
      if(current?.revision_id===revision){
        publish({revision,data:savedPreview(current.analysis)});
      }else{
        publish({revision,missing:true});
      }
    }).catch(error=>{if(!controller.signal.aborted)publish({revision,error});});
    return ()=>controller.abort();
  },[caseId,revision]);
  useEffect(()=>{
    if(revision||!hasOptics)return;
    if(preview.data || preview.error)publish({project,data:preview.data,error:preview.error});
  },[hasOptics,revision,project,preview.data,preview.error]);
  return null;
}

function useArchivedChannels(caseId,run,recordIds,reloadKey){
  const [evidence,setEvidence]=useState(null);
  const requestKey=recordIds.join(',');
  useEffect(()=>{
    if(!run?.id||!requestKey)return;
    const controller=new AbortController();
    const ids=requestKey.split(',').map(Number);
    Promise.allSettled(ids.map(id=>workbenchApi.studyRun(caseId,id,controller.signal))).then(results=>{
      if(controller.signal.aborted)return;
      const studies=[], errors=[];
      for(const reply of results){
        if(reply.status==='fulfilled')studies.push(reply.value);
        else errors.push(reply.reason);
      }
      setEvidence({runId:run.id,requestKey,reloadKey,studies,errors});
    });
    return ()=>controller.abort();
  },[caseId,run?.id,requestKey,reloadKey]);
  return evidence && evidence.runId===run?.id && evidence.requestKey===requestKey && evidence.reloadKey===reloadKey?evidence:null;
}

export default function SystemChainOpticalView({caseId,graph,baseline,revisionId,run,previousRun,runGraph,selection,onSelect,onDragSelect,onEdit,editingDisabled,onPlace,onCancelPlacement,
    panelOpen,children,draftPending,running,reloadKey=0,dockTabs=[],resultsTab,dock,nudgeable,focusRange}){
  const ui=useUiText(),errorText=useErrorText();
  const [sections,setSections]=useState({});
  const [move,setMove]=useState(null);
  const [view,setView]=useState('2d');
  const [singleSection,setSingleSection]=useState(false);
  const [showCavityModes,setShowCavityModes]=useState(true);
  const moving=move?.before===graph?move:null;
  const displayGraph=moving?.draft||graph;
  function beginMove(before,{laneOffsets}={}){
    let draft=before;
    return {
      update(next){draft=next;setMove(next===before?null:{before,draft:next,laneOffsets});},
      finish(){setMove(null);if(draft!==before)onEdit(before,draft);},
      cancel(){setMove(null);},
    };
  }
  const {requests,analyses,stale}=useMemo(()=>{
    const layoutNodes=displayGraph.nodes.filter(node=>node.kind==='layout');
    const archivedByUid=new Map((run?.nodes||[]).map(item=>[item.uid,item.revision_id]));
    const baselineByUid=new Map((baseline?.nodes||[]).filter(node=>node.kind==='layout').map(node=>[node.uid,node.project]));
    const requests=layoutNodes.map(node=>{
      const revision=equalValues(node.project,baselineByUid.get(node.uid))?archivedByUid.get(node.uid):null;
      const value=sections[node.uid];
      const active=value?.reloadKey===reloadKey && (revision?value.revision===revision:value.project===node.project)?value:null;
      return {node,revision,active};
    });
    const analyses=Object.create(null);
    let stale=false;
    for(const {node,active} of requests){
      const previous=sections[node.uid];
      if(active?.data)analyses[node.uid]=active.data;
      else if(!active&&previous?.data&&previous.reloadKey===reloadKey){
        // A previous local trace is a visual reference, never a new reading.
        analyses[node.uid]=previous.data;stale=true;
      }
    }
    return {requests,analyses,stale};
  },[baseline,run,sections,reloadKey,displayGraph]);
  const errors=requests.filter(item=>item.active?.error||item.active?.missing);
  const pending=requests.some(({node,active})=>!active&&(node.project.system.elements.length||node.project.network?.components?.length));
  const unchanged=!draftPending&&Boolean(baseline&&equalValues(baseline,displayGraph));
  const agentRunning=useAgentSolve()&&unchanged;
  const archived=unchanged&&!running&&run?.chain_id===revisionId?run:null;
  const origin=run||previousRun;
  const original=run?baseline:runGraph;
  const live=useLiveChain(caseId,origin?.chain_id,origin?.id,original,displayGraph,
    !editingDisabled&&!running&&!agentRunning&&!draftPending&&!archived,Boolean(moving));
  const preview=live.data||((live.pending||live.error)?{preview:true,pending:live.pending,error:live.error}:null);
  const currentRun=archived||live.data;
  const channels=useArchivedChannels(caseId,archived,archived?chainWavelengthRecordIds(graph,archived):[],reloadKey);
  const spatial=currentRun?.spatial;
  const changed=useMemo(()=>live.pending?affectedNodes(live.reference?.graph||original,displayGraph):null,
    [live.pending,live.reference,original,displayGraph]);
  // Spatial samples from the previous solve are *only* used by the drawing.
  // They must never reach numerical readouts, the export or the receiver.
  const reference=live.pending?(live.reference?.data||origin)?.spatial:null;
  const geometry=useMemo(()=>chainOpticalGeometry(displayGraph,analyses,spatial||reference),[displayGraph,analyses,spatial,reference]);
  const scene=useMemo(()=>({...geometry,sections:geometry.sections.map(section=>({
    ...section,traces:[...(showCavityModes?section.cavityModes:[]),...section.traces.filter(trace=>trace.field_basis!=='cavity-mode')]
      .map(trace=>changed?.has(section.uid)&&trace.field_basis==='solved-field'?{...trace,reference:true}:trace),
  }))}),[geometry,showCavityModes,changed]);
  const section=labSection(geometry,displayGraph,selection);
  const multiple=geometry.sections.length>1;
  const overview=multiple&&!singleSection;
  const focusUid=singleSection&&multiple?section.uid:null;
  const drawing=useMemo(()=>sectionView(scene,focusUid),[scene,focusUid]);
  const showLab=view==='3d'&&!!section&&!onPlace;
  const sources=useMemo(()=>chainSources(displayGraph,currentRun),[displayGraph,currentRun]);
  const outputStates=chainOutcouplingStates(scene,displayGraph,currentRun,running||live.pending);
  const wavelengths=channels?chainOpticalWavelengths(graph,currentRun,channels.studies):null;
  const missingField=scene.sections.some(section=>section.deferredFields?.length);
  const receiverRun=preview||origin;
  const receiverFromCurrentRevision=receiverRun?.chain_id===revisionId;
  const readings=useMemo(()=>{
    if(!stale&&!reference)return scene;
    const fresh=Object.fromEntries(requests.filter(r=>r.active?.data).map(r=>[r.node.uid,r.active.data]));
    const fields=spatial||(reference&&{segments:reference.segments?.filter(s=>!changed.has(s.node_uid))});
    return chainOpticalGeometry(displayGraph,fresh,fields);
  },[stale,reference,scene,requests,displayGraph,spatial,changed]);
  const profiles=useMemo(()=>sectionView(readings,focusUid),[readings,focusUid]);
  const wait=live.pending||pending||stale;
  const stripStale=!preview&&(!unchanged||Boolean(receiverRun&&!receiverFromCurrentRevision));
  const tabs=[
    {key:'profile',label:ui('光束半径','Beam radius'),content:<>
      {!unchanged&&!preview&&missingField&&<p className="chain-notice" role="status">{ui('光路有未保存的改动。执行全链路后更新下游光束曲线。','This draft has unsaved edits. Run the system to update downstream beam curves.')}</p>}
      {(unchanged||live.data)&&missingField&&<p className="chain-notice subtle" role="status">{ui('没有接收到计算光场的区段会留空。执行结果中可查看原因。','Sections without a computed input field are left blank. See the run results for details.')}</p>}
      <ChainBeamProfile scene={profiles} busy={wait} outputStates={outputStates} focusRange={focusRange} fill/>
    </>},
    {key:'receivers',label:ui('接收面光斑','Receiver spot'),content:
      <ChainReceiverView key={`${caseId}:${revisionId}`} caseId={caseId}
        graph={preview?displayGraph:runGraph} run={receiverRun} onOpen={dock?.open}
        saved={stripStale||running} selection={selection}/>},
    {key:'sources',label:ui('输入来源','Input sources'),content:
      <ChainEvidence graph={displayGraph} scene={readings} run={currentRun} sources={sources} running={running||live.pending}/>},
    ...dockTabs.map(tab=>preview&&tab.key==='results'&&resultsTab?resultsTab(preview,displayGraph):tab),
  ];
  return <>
    {requests.map(({node,revision})=><SectionEvidence key={`${node.uid}:${reloadKey}`} caseId={caseId} node={node} revision={revision}
      publish={value=>setSections(previous=>({...previous,[node.uid]:{...value,reloadKey}}))}/>)}
    <div className="chain-view-line">
      <ChainRunStrip run={receiverRun} graph={preview?displayGraph:runGraph} onRetry={live.retry}
        outputStates={outputStates} stale={stripStale} running={running||agentRunning} onOpen={dock?.open}/>
      {!!section&&<div className="chain-lab-bar">
        {onPlace?<span>{ui('在二维光路上放置元件 · Esc 取消','Place optics on the 2D path · Esc to cancel')}</span>:
          <LabViewSwitch view={showLab?'3d':'2d'} onChange={setView}/>}
        {multiple&&<label title={ui('切换显示范围，计算仍沿整机连接传递','Change the view while keeping all system dependencies')}>{ui('区段','Section')}
          <select value={overview?'':section.uid} aria-label={showLab?ui('三维光路区段','3D optical section'):ui('二维光路区段','2D optical section')}
            onChange={event=>{
              const node=event.target.value;
              setSingleSection(Boolean(node));
              if(node&&selection?.node!==node)(onDragSelect||onSelect)({node,kind:'stage'});
            }}>
            {multiple&&<option value="">{ui('整机 · '+geometry.sections.length+' 个区段','Full system · '+geometry.sections.length+' sections')}</option>}
            {geometry.sections.map((row,index)=><option key={row.uid} value={row.uid}>{index+1} · {row.label||row.uid}</option>)}
          </select>
        </label>}
        <button type="button" className="chain-source-link" onClick={()=>dock?.open('sources')}>
          {ui('输入来源','Input sources')}{sources.assumptions.length>0&&<span> · {ui(sources.assumptions.length+' 项假设',sources.assumptions.length+' assumed')}</span>}
        </button>
      </div>}
    </div>
    <div className={'chain-main-stage'+(panelOpen?' with-panel':'')+(showLab?' chain-show-lab':'')}>
      <div className="chain-drawing" data-export-pending={wait||Boolean(moving)||undefined} aria-label={ui('光路图','Optical layout')}>
        {showLab&&<ChainLabSection key={overview?'':'section:'+section.uid} graph={graph} scene={geometry} section={overview?null:section}
          analyses={analyses} requests={requests} changed={changed} reference={reference} beginMove={beginMove} laneOffsets={moving?.laneOffsets} currentRun={currentRun}
          selection={selection} onSelect={onSelect} onDragSelect={onDragSelect}
          disabled={editingDisabled} onSources={()=>dock?.open('sources')} onReceivers={()=>dock?.open('receivers')} onReturn={()=>setView('2d')}/>}
        <SystemChainOpticalPlot scene={drawing} wavelengths={wavelengths} spatial={spatial} run={currentRun} selection={selection} onSelect={onSelect} busy={wait}
          onShowSystem={()=>setSingleSection(false)}
          graph={graph} beginMove={beginMove} editingDisabled={editingDisabled} onDragSelect={onDragSelect} nudgeable={nudgeable}
          outputStates={outputStates} showCavityModes={showCavityModes} onShowCavityModes={setShowCavityModes}
          onPlace={editingDisabled?undefined:onPlace} onCancelPlacement={onCancelPlacement} onShowReceivers={()=>dock?.open('receivers')}/>
        {errors.map(({node,active})=><p key={node.uid} className="field-note" role="status">
          {ui('此段光束包络暂不可读','Beam envelope unavailable for this section')} · {node.label} · {active.missing
            ? ui('找不到该段的已保存版本。','The saved revision for this section could not be found.') : errorText(active.error)}
        </p>)}
        {!!channels?.errors.length && <p className="field-note" role="status">{ui('部分归档波长数据暂未读回。','Some archived wavelength data could not be read.')}</p>}
      </div>
      {children}
    </div>
    <ChainDock tabs={tabs} request={dock?.request}/>
  </>;
}
