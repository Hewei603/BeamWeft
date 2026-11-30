import React,{useEffect,useMemo,useState} from 'react';
import {workbenchApi} from '../api/workbench';
import {useUiText,useErrorText} from '../LanguageContext';
import {savedPreview} from './benchGeometry';
import {createBenchLayoutSelector} from './benchSolverLayout';
import {equalValues} from './projectDraft';
import {useBenchPreview} from './useBenchPreview';
import {chainOpticalGeometry} from './chainOpticalGeometry';
import {chainOpticalWavelengths,chainWavelengthRecordIds} from './chainOpticalWavelengths';
import SystemChainOpticalPlot from './SystemChainOpticalPlot';
import ChainBeamProfile from './ChainBeamProfile.jsx';
import ChainReceiverView from './ChainReceiverView';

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

export default function SystemChainOpticalView({caseId,graph,baseline,revisionId,run,previousRun,selection,onSelect,onDragSelect,onEdit,editingDisabled,onPlace,onCancelPlacement,
    sectionId,onJump,panelOpen,children,draftPending,running,reloadKey=0}){
  const ui=useUiText(),errorText=useErrorText();
  const [sections,setSections]=useState({});
  const [move,setMove]=useState(null);
  const moving=move?.before===graph?move:null;
  const displayGraph=moving?.draft||graph;
  function beginMove(before){
    let draft=before;
    return {
      update(next){draft=next;setMove(next===before?null:{before,draft:next});},
      finish(){setMove(null);if(draft!==before)onEdit(before,draft);},
      cancel(){setMove(null);},
    };
  }
  const layoutNodes=graph.nodes.filter(node=>node.kind==='layout');
  const archivedByUid=new Map((run?.nodes||[]).map(item=>[item.uid,item.revision_id]));
  const baselineByUid=new Map((baseline?.nodes||[]).filter(node=>node.kind==='layout').map(node=>[node.uid,node.project]));
  const requests=layoutNodes.map(node=>{
    const revision=equalValues(node.project,baselineByUid.get(node.uid))?archivedByUid.get(node.uid):null;
    const value=sections[node.uid];
    const active=value?.reloadKey===reloadKey && (revision?value.revision===revision:value.project===node.project)?value:null;
    return {node,revision,active};
  });
  const displayedNodes=new Map(displayGraph.nodes.map(node=>[node.uid,node]));
  const analyses=Object.fromEntries(requests.filter(item=>item.active?.data && displayedNodes.get(item.node.uid)===item.node)
    .map(({node,active})=>[node.uid,active.data]));
  const errors=requests.filter(item=>item.active?.error||item.active?.missing);
  const pending=requests.some(({node,active})=>!active&&(node.project.system.elements.length||node.project.network?.components?.length));
  const unchanged=!draftPending&&(baseline===graph || Boolean(baseline&&equalValues(baseline,graph)));
  const currentRun=unchanged?run:null;
  const channels=useArchivedChannels(caseId,currentRun,currentRun?chainWavelengthRecordIds(graph,currentRun):[],reloadKey);
  const spatial=!moving?currentRun?.spatial:null;
  const scene=chainOpticalGeometry(displayGraph,analyses,spatial);
  const wavelengths=!moving&&channels?chainOpticalWavelengths(graph,currentRun,channels.studies):null;
  const missingField=scene.sections.some(section=>section.deferredFields?.length);
  const receiverRun=run||previousRun;
  const receiverFromCurrentRevision=receiverRun?.chain_id===revisionId;
  const landmarks=[['optical',ui('光路图','Optical layout')],['profile',ui('光束半径','Beam radius')],['receivers',ui('接收面光斑','Receiver spot')]];
  return <>
    <div className="chain-view-bar">
      <nav className="chain-section-jumps" aria-label={ui('定位到工作台区段','Jump to workbench section')}>
        {landmarks.map(([key,label])=><button key={key} type="button" aria-controls={sectionId+'-'+key}
          onClick={()=>onJump(key)}>{label}</button>)}
      </nav>
      {revisionId&&<span className="chain-view-revision">{ui('版本','Revision')} #{revisionId}
        {!unchanged&&' · '+ui('草稿','Draft')}</span>}
    </div>
    {requests.map(({node,revision})=><SectionEvidence key={`${node.uid}:${reloadKey}`} caseId={caseId} node={node} revision={revision}
      publish={value=>setSections(previous=>({...previous,[node.uid]:{...value,reloadKey}}))}/>)}
    <div className={'chain-main-stage'+(panelOpen?' with-panel':'')}>
      <div className="chain-drawing chain-page-section" id={sectionId+'-optical'} tabIndex={-1} aria-label={ui('光路图','Optical layout')}>
        <SystemChainOpticalPlot scene={scene} wavelengths={wavelengths} spatial={spatial} selection={selection} onSelect={onSelect} busy={pending}
          graph={graph} beginMove={beginMove} editingDisabled={editingDisabled} onDragSelect={onDragSelect}
          onPlace={editingDisabled?undefined:onPlace} onCancelPlacement={onCancelPlacement} onShowReceivers={()=>onJump('receivers')}/>
        {errors.map(({node,active})=><p key={node.uid} className="field-note" role="status">
          {ui('此段光束包络暂不可读','Beam envelope unavailable for this section')} · {node.label} · {active.missing
            ? ui('找不到该段的已保存版本。','The saved revision for this section could not be found.') : errorText(active.error)}
        </p>)}
        {!!channels?.errors.length && <p className="field-note" role="status">{ui('部分归档波长数据暂未读回。','Some archived wavelength data could not be read.')}</p>}
      </div>
      {children}
    </div>
    <div className="chain-page-section" id={sectionId+'-profile'} tabIndex={-1} aria-labelledby={sectionId+'-profile-heading'}>
      {!unchanged&&missingField&&<p className="chain-notice" role="status">{ui('光路有未保存的改动。执行全链路后更新下游光束曲线。','This draft has unsaved edits. Run the system to update downstream beam curves.')}</p>}
      {unchanged&&missingField&&<p className="chain-notice" role="status">{ui('没有接收到计算光场的区段会留空。执行结果中可查看原因。','Sections without a computed input field are left blank. See the run results for details.')}</p>}
      <ChainBeamProfile scene={scene} busy={pending} headingId={sectionId+'-profile-heading'}/>
    </div>
    <div className="chain-page-section" id={sectionId+'-receivers'} tabIndex={-1} aria-label={ui('接收面光斑','Receiver spot')}>
      <ChainReceiverView key={`${caseId}:${receiverRun?.id}`} caseId={caseId}
        graph={receiverFromCurrentRevision?(unchanged?graph:baseline):null} run={receiverRun}
        saved={Boolean(moving)||!unchanged||running||Boolean(receiverRun&&!receiverFromCurrentRevision)} selection={selection}/>
    </div>
  </>;
}
