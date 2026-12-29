import React,{useEffect,useImperativeHandle,useMemo,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {ActivityRail,CanvasScope} from './CanvasActivity';
import {chainsApi} from '../api/chains';
import {workbenchApi} from '../api/workbench';
import {API_BASE_URL} from '../api/client';
import {localId} from '../api/localId';
import {useUiText,useErrorText} from '../LanguageContext';
import {emptyProject} from './benchGeometry';
import {palettePrescription} from './benchPresets';
import {bufferDraft,flushDraft,readDraft,draftStorageKey,equalValues} from './projectDraft';
import CapabilityBrowser from './CapabilityBrowser';
import {englishStudyTitle} from './studyEnglishLabels';
import {downloadJSON} from './downloadFile';
import {chainIssues,chooseChainOpening,graphRecord,replaceChainEdge,withoutChainNode} from './systemChainModel';
import {placeChainOptic} from './chainOpticalPlacement';
import {chainAnchorPosition,chainOpticalGeometry,chainReferencePlane} from './chainOpticalGeometry';
import {chainOpticalDragControl,moveChainOptic} from './chainOpticalDrag';
import {chainOpticalInputRoles} from './chainOpticalInputs';
import ModeOverlap from './ModeOverlap';
import {useMenuAction} from './menuCommands';
import ChainDock from './ChainDock';
import {ChainRunCards,ChainStageMessage,PortReadings} from './ChainRunSummary.jsx';
import {chainRunNotice,executionView,missingWaveform,nodeExecution} from './chainRunSummary.js';
import {formatQuantity,tidyNumbers} from './formatQuantity';
import ExportHub from './ExportHub';
import {formatStageMetrics} from './exportEngine';
import {chainExportSnapshot, exportableDiagram} from './exportSnapshot';
import {elementRemoval,removeOptic} from './elementRemovalPlan.js';
import SystemChainCanvas from './SystemChainCanvas';
import SystemChainOpticalView from './SystemChainOpticalView';
import ChainOscillator from './ChainOscillator.jsx';
import ChainConversion from './ChainConversion.jsx';
import {conversionType} from './chainConversion.js';
import CustomSourceForm from './CustomSourceForm';
import {injectedSourceSpec, injectedSourceStudy} from './sourcePlacement';
import {editOscillator,mergeOscillator,oscillatorSpec,oscillatorType} from './chainOscillator.js';
import {ChainJsonEditor,ChainLayoutEditor,ChainMetadata,ChainPhysicalLinks,ChainPlacementEditor,ChainPortReadback,ChainStudyEditor} from './SystemChainEditors';
import './SystemChainWorkbench.css';

const emptyGraph=()=>({title:'',nodes:[],edges:[],metadata:{evidence:'',assumptions:''}});
const stages=[
  ['cw_or_q_oscillator','振荡源','Oscillator'],['mopa_amplifier_stage','MOPA 放大级','MOPA amplifier'],
  ['frequency_conversion_stage','频率转换级','Frequency converter'],['ultrafast_dispersion_stage','色散压缩级','Pulse compressor'],
  ['delivery_and_receiver_stage','准直探测级','Delivery and receiver'],
];
const issueText={invalid_graph:['系统模型需要节点与连接数组。','The graph needs node and edge arrays.'],duplicate_node:['阶段标识重复或缺失。','Stage identifiers are missing or duplicated.'],
  invalid_edge:['连接端点或端口缺失。','An edge endpoint or port is missing.'],duplicate_input:['同一输入有多个连接来源。','An input has multiple upstream connections.'],cycle:['存在计算循环；请用已安装的闭环方法表达该阶段。','A calculation cycle exists. Use an installed closed-loop method for that stage.']};
const stateText=(state,ui)=>ui(({completed:'已完成',partial:'部分完成',failed:'失败',blocked:'受阻',needs_input:'需补参数',converged:'已收敛'})[state]||state,
  ({completed:'Completed',partial:'Partial',failed:'Failed',blocked:'Blocked',needs_input:'Needs input',converged:'Converged'})[state]||state);

export function SystemVersionPicker({items,head,dirty,busy,onSelect}) {
  const ui=useUiText();
  return <div className="chain-toolbar-group chain-version-group">
    <label className="chain-version-picker" title={ui('切换已保存的系统版本','Switch saved system revision')}>
      <span className="chain-version-tag">{head?ui('版本','Rev')+' #'+head:ui('草稿','Draft')}</span>
      <select aria-label={ui('已保存系统版本','Saved system revision')} value={head||''} disabled={Boolean(busy)}
        onChange={event=>{if(event.target.value)onSelect(Number(event.target.value));}}>
        <option value="">{ui('未保存草稿','Unsaved draft')}</option>
        {head&&!items.some(row=>row.id===head)&&<option value={head}>#{head}</option>}
        {items.map(row=><option key={row.id} value={row.id}>#{row.id} · {tidyNumbers(row.title)}{row.last_run?' · '+stateText(row.last_run.status,ui):''}{row.superseded?ui(' · 历史版本',' · historical'):''}</option>)}
      </select>
    </label>
    {dirty&&<span className="chain-draft-status">{ui('未保存','Unsaved')}</span>}
  </div>;
}

export default function SystemChainWorkbench({caseId,draftScope,active,requestedId,requestKey,externalRun,history,refreshList,canvas,files=[],onOpenStudy,onSaved,documentActions,onSystemView,onKeepDraft}) {
  const ui=useUiText(),errorText=useErrorText();
  const [dockReq,setDockReq]=useState(null);
  const openDock=(key,receipt)=>setDockReq(previous=>({key,receipt,seq:(previous?.seq||0)+1}));
  const dock={request:dockReq,open:openDock};
  const [graph,setGraph]=useState(emptyGraph),[baseline,setBaseline]=useState(null),[head,setHead]=useState(null);
  const list=history?.items??[],historyReady=history!=null;
  const requestedToken=requestKey?requestKey+':'+requestedId:requestedId;
  const [catalog,setCatalog]=useState(null),[definitions,setDefinitions]=useState({}),[definitionErrors,setDefinitionErrors]=useState({});
  const [ports,setPorts]=useState({}),[portErrors,setPortErrors]=useState({}),[portBusy,setPortBusy]=useState('');
  const [declarations,setDeclarations]=useState({});
  const [selection,setSelection]=useState(null),[visited,setVisited]=useState([]),[method,setMethod]=useState('');
  const [drawing,setDrawing]=useState('optical');
  const [panel,setPanel]=useState(null);
  const [oscillator,setOscillator]=useState(null);
  const [conversion,setConversion]=useState(null);
  const [placingSource,setPlacingSource]=useState(false);
  const [preset,setPreset]=useState(null),[placementFailure,setPlacementFailure]=useState(null);
  const [busy,setBusy]=useState('read'),[error,setError]=useState(null),[notice,setNotice]=useState(null),[noticeTone,setNoticeTone]=useState(null);
  const [execution,setExecution]=useState(null);
  const run=execution?.receipt, runGraph=execution?.graph;
  const [loaded,setLoaded]=useState(false),[pendingOpen,setPendingOpen]=useState(null),[attempt,retry]=useState(0);
  const [rawFields,setRawFields]=useState({}),[pendingFields,setPendingFields]=useState({}),[storageError,setStorageError]=useState(false);
  const [undo,setUndo]=useState([]),[redo,setRedo]=useState([]);
  const requestedRef=useRef(null),graphRef=useRef(graph),timer=useRef(null),loadSequence=useRef(0),stageRef=useRef(null),nudgeRef=useRef(null);
  const openingRecord=useRef(false);
  const cacheKey=draftStorageKey(API_BASE_URL,caseId,draftScope,'system-chain');
  const positionEdit=pendingFields['optic-position'];
  const otherPending=Object.entries(pendingFields).some(([key,value])=>key!=='optic-position'&&value);
  const hasPending=Boolean(positionEdit)||otherPending,dirty=baseline?!equalValues(graph,baseline):graph.nodes.length>0||Boolean(graph.title);
  const editingPosition=positionEdit && selection?.kind==='element' && positionEdit.node===selection.node &&
    positionEdit.uid===selection.uid && positionEdit.path===selection.path;
  const issues=chainIssues(graph),selected=graph.nodes.find(node=>node.uid===selection?.node);
  const geometryPreview=useMemo(()=>chainOpticalGeometry(graph),[graph]);
  const selectedPosition=useMemo(()=>{
    if(selection?.kind!=='element')return null;
    const anchor=chainAnchorPosition(geometryPreview,{nodeUid:selection.node,pathUid:selection.path,elementUid:selection.uid});
    return {anchor,control:chainOpticalDragControl(geometryPreview,selection),registered:geometryPreview.sections.find(item=>item.uid===selection.node)?.registered};
  },[geometryPreview,selection]);
  const focusRange=useMemo(()=>{
    if(!selection?.node)return null;
    const section=geometryPreview.sections.find(item=>item.uid===selection.node);
    if(!section)return null;
    if(selection.kind==='element'){
      const rows=(selection.path&&selection.path!=='primary'?section.routes.find(r=>r.path.uid===selection.path)?.rows:section.positions)||[];
      const row=rows.find(item=>item.element?.uid===selection.uid);
      if(row&&Number.isFinite(row.start))return {sectionUid:section.uid,start:row.start,end:row.end};
    }
    if(selection.kind==='plane'){
      const plane=section.planes?.find(item=>item.uid===selection.uid);
      if(plane&&Number.isFinite(plane.z_mm))return {sectionUid:section.uid,start:plane.z_mm,end:plane.z_mm};
    }
    return Number.isFinite(section.x0_mm)?{sectionUid:section.uid,start:section.x0_mm,end:section.x1_mm}:null;
  },[geometryPreview,selection]);
  const inputRoles=useMemo(()=>chainOpticalInputRoles(graph),[graph]);
  const comparisonPlaces=useMemo(()=>graph.nodes.filter(node=>node.kind==='layout'&&node.project.incident_paths?.length)
    .flatMap(node=>{
      const conditionalPaths=inputRoles.get(node.uid);
      if(node.project.system.mode==='single_pass'&&conditionalPaths?.has('primary'))return [];
      const physicalSpaces=new Set(node.project.system.elements.filter(element=>element.kind==='space').map(element=>element.uid));
      return (node.project.observation_planes||[]).flatMap(plane=>{
        if(plane.position_reference!=='fixed_z'&&!physicalSpaces.has(plane.target_uid))return [];
        const paths=node.project.incident_paths.filter(path=>!conditionalPaths?.has(path.uid)&&chainReferencePlane(node.project,{plane_uid:plane.uid,path_uid:path.uid}).valid);
        return paths.length?[{node,plane,paths}]:[];
      });
    }),[graph,inputRoles]);
  const selectedComparison=comparisonPlaces.find(place=>place.node.uid===selection?.node&&selection.kind==='plane'&&place.plane.uid===selection.uid);
  const selectedReceiver=!dirty&&!hasPending&&selection?.kind==='plane'&&run?.chain_id===head&&
    run?.spatial?.receivers?.some(row=>row.node_uid===selection.node&&row.field?.plane?.plane_uid===selection.uid);
  const nextComparison=selectedComparison||comparisonPlaces.find(place=>place.node.uid===selected?.uid)||comparisonPlaces[0];
  const comparisonRevision=selectedComparison&&run?.chain_id===head&&
    equalValues(selected.project,baseline?.nodes.find(node=>node.uid===selected.uid)?.project)
    ?run.nodes.find(node=>node.uid===selected.uid)?.revision_id:null;
  const sectionRevisions=new Map((run?.chain_id===head?run?.nodes||[]:[]).map(item=>[item.uid,item.revision_id]));
  graphRef.current=graph;
  const currentPorts=useMemo(()=>Object.fromEntries(Object.entries(ports).filter(([uid,record])=>
    (record.project!=null && record.project===graph.nodes.find(node=>node.uid===uid)?.project) || record.chainId===head&&!dirty)),[ports,graph,head,dirty]);
  const portRequest=JSON.stringify(graph.nodes.map(node=>({...node,position:undefined})));
  useEffect(()=>{
    const controller=new AbortController();
    const nodes=JSON.parse(portRequest);
    const timer=setTimeout(async()=>{
      const results=await Promise.allSettled(nodes.map(node=>chainsApi.staticPorts(caseId,node,controller.signal)));
      if(!controller.signal.aborted)setDeclarations({key:portRequest,outputs:Object.fromEntries(results.flatMap((result,i)=>
        result.status==='fulfilled'?[[nodes[i].uid,result.value.outputs]]:[]))});
    },60);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[portRequest,caseId]);
  function select(value){setSelection(value);if(value?.node)setVisited(previous=>previous.includes(value.node)?previous:[...previous,value.node]);}
  function inspect(value){select(value);setPanel(previous=>previous==='placement'?'placement':'properties');}
  function change(next,coalesceKey=null){
    const before=graphRef.current;
    if(equalValues(before,next))return;
    graphRef.current=next;
    const now=Date.now();
    const merge=coalesceKey&&nudgeRef.current?.key===coalesceKey&&now-nudgeRef.current.at<800;
    nudgeRef.current=coalesceKey?{key:coalesceKey,at:now}:null;
    if(!merge)setUndo(previous=>[...previous.slice(-19),before]);
    setRedo([]);setGraph(next);setError(null);setNotice(null);setNoticeTone(null);
  }
  function updateNode(node){change(editOscillator(graphRef.current,node,ui));}
  function applyPosition(control,target,coalesce=false){
    if(busy||otherPending||(positionEdit&&!editingPosition))return false;
    if(target===control.value)return true;
    const before=graphRef.current,next=moveChainOptic(before,control,target);
    if(equalValues(before,next))return false;
    change(next,coalesce?control.node+':'+control.path+':'+control.uid:null);
    return true;
  }
  function pending(key,value){setPendingFields(previous=>({...previous,[key]:value}));}
  function install(record,preserve=false){
    nudgeRef.current=null;
    if(preserve)change(record.graph);else{setGraph(record.graph);setUndo([]);setRedo([]);}
    setBaseline(record.graph);setHead(record.id);setRawFields({});setPendingFields({});setExecution(null);setPorts({});setNotice(null);setNoticeTone(null);
    select(record.graph.nodes[0]?{node:record.graph.nodes[0].uid,kind:'stage'}:null);setVisited(record.graph.nodes[0]?[record.graph.nodes[0].uid]:[]);
  }
  async function getRun(record,sequence){
    if(!record.last_run?.id)return;
    try{const receipt=await chainsApi.readRun(caseId,record.id,record.last_run.id);if(sequence!==loadSequence.current)return;
      setExecution({receipt,graph:record.graph});setPorts(previous=>({...previous,...Object.fromEntries(receipt.nodes.map(node=>[node.uid,{outputs:node.outputs||{},chainId:record.id}]))}));}
    catch(cause){if(sequence===loadSequence.current)setError(cause);}
  }
  async function openRecord(id){
    openingRecord.current=true;
    const sequence=++loadSequence.current;setBusy('read');setError(null);setNotice(null);setNoticeTone(null);setPendingOpen(null);
    try{const record=await chainsApi.read(caseId,id);if(sequence!==loadSequence.current)return;install(record,true);await getRun(record,sequence);}
    catch(cause){if(sequence===loadSequence.current)setError(cause);}
    finally{if(sequence===loadSequence.current){openingRecord.current=false;setBusy('');}}
  }
  async function reloadResult(){
    // The requested revision can change while this read is in flight.
    const sequence=++loadSequence.current;
    try{
      const record=await chainsApi.read(caseId,head);
      if(sequence!==loadSequence.current)return;
      setError(null);setNotice(null);setNoticeTone(null);
      await getRun(record,sequence);
    }catch(cause){if(sequence===loadSequence.current)setError(cause);}
  }
  useEffect(()=>{
    // Only the first history snapshot chooses an opening. Later snapshots
    // update the picker directly, without restoring or installing a graph.
    if(!historyReady)return;
    let live=true;
    async function initialize(){
      setBusy('read');let recovered;
      try{recovered=cacheKey?readDraft(cacheKey):null;}catch{setStorageError(true);}
      function restore() {
        setGraph(recovered.graph);setBaseline(recovered.baseline||null);setHead(recovered.head||null);setRawFields(recovered.rawFields||{});setPendingFields(recovered.pendingFields||{});
        select(recovered.graph.nodes[0]?{node:recovered.graph.nodes[0].uid,kind:'stage'}:null);
      }
      try{
        const optics=await workbenchApi.getProject(caseId,null,true).catch(cause=>{if(live)setError(cause);});
        if(!live)return;
        if(optics)setCatalog(optics.element_catalog);
        const opening=chooseChainOpening(recovered,requestedId,list);
        if(opening.restore) restore();
        if(opening.dirty){setNotice(['已恢复此标签页的系统草稿。','Restored this tab’s system draft.']);setNoticeTone(null);}
        if(opening.pendingId!=null)setPendingOpen(opening.pendingId);
        if(opening.readId!=null){
          const record=await chainsApi.read(caseId,opening.readId);
          if(!live)return;
          if(!opening.restore)install(record);
          await getRun(record,loadSequence.current);
        }
      }catch(cause){
        if(live){
          if(graphRecord(recovered?.graph))restore();
          setError(cause);
        }
      }finally{if(live){requestedRef.current=requestedToken;setLoaded(true);setBusy('');}}
    }
    initialize();return ()=>{live=false;};
  },[caseId,cacheKey,historyReady]);
  useEffect(()=>{
    if(!loaded||busy||!active||!requestedId||requestedRef.current===requestedToken)return;
    requestedRef.current=requestedToken;
    if(requestedId===head)return;
    if(dirty||hasPending)setPendingOpen(requestedId);else openRecord(requestedId);
  },[requestedId,requestedToken,active,loaded,busy]);
  const seenRun=useRef(null);
  const latestRun=Math.max(list.find(item=>item.id===head)?.last_run?.id??0,
    externalRun?.chain_id===head ? externalRun.chain_run_id : 0);
  useEffect(()=>{
    // Opening a successor in the preceding effect sets busy only on the next
    // render. A rerun from this same batch must not cancel that graph read.
    if(!latestRun||!loaded||busy||openingRecord.current||!active||dirty||hasPending||
       seenRun.current===latestRun||(run?.chain_id===head&&run?.id>=latestRun))return;
    seenRun.current=latestRun;
    reloadResult();
  },[latestRun,loaded,busy,active,dirty,hasPending,head,run?.chain_id,run?.id]);
  useEffect(()=>{
    if(!loaded||!cacheKey)return;
    bufferDraft(cacheKey,{graph,baseline,head,rawFields,pendingFields});clearTimeout(timer.current);
    timer.current=setTimeout(()=>{try{flushDraft(cacheKey);}catch{setStorageError(true);}},200);
  },[graph,baseline,head,rawFields,pendingFields,loaded,cacheKey]);
  useEffect(()=>{
    onSystemView?.({chainId:head,title:graph.title,dirty:dirty||hasPending,ready:loaded,hasSystem:graph.nodes.length>0});
  },[onSystemView,head,graph.title,graph.nodes.length,dirty,hasPending,loaded]);
  useEffect(()=>{
    const flush=()=>{clearTimeout(timer.current);if(cacheKey)try{flushDraft(cacheKey);}catch{setStorageError(true);}};
    window.addEventListener('pagehide',flush);return ()=>{flush();window.removeEventListener('pagehide',flush);loadSequence.current++;};
  },[cacheKey]);
  const methodKey=JSON.stringify(graph.nodes.filter(node=>node.kind==='study').map(node=>[node.uid,node.method]));
  useEffect(()=>{
    const controller=new AbortController();
    const nodes=JSON.parse(methodKey);
    Promise.allSettled(nodes.map(async ([uid,name])=>({uid,definition:await workbenchApi.studyDefinition(caseId,name,controller.signal)})))
      .then(results=>{if(controller.signal.aborted)return;const next={},failures={};results.forEach((result,index)=>{
        if(result.status==='fulfilled')next[result.value.uid]=result.value.definition;else failures[nodes[index][0]]=result.reason;
      });setDefinitions(next);setDefinitionErrors(failures);});
    return ()=>controller.abort();
  },[methodKey,caseId,attempt]);
  async function addStudy(){
    if(!method)return;setBusy('method');setError(null);
    try{const definition=await workbenchApi.studyDefinition(caseId,method),uid='stage_'+localId().replace(/[^a-zA-Z0-9_-]/g,'').slice(0,48);
      const node={uid,label:ui(definition.title,englishStudyTitle(definition.title)),kind:'study',method,provider:definition.provider,version:definition.version,inputs:{},connections:{},metadata:{}};
      change({...graphRef.current,nodes:[...graphRef.current.nodes,node]});setDefinitions(previous=>({...previous,[uid]:definition}));select({node:uid,kind:'stage'});setMethod('');
    }catch(cause){setError(cause);}finally{setBusy('');}
  }
  async function appendStage(type,options){
    if(!type||busy)return;
    if(type===conversionType&&!options){
      setConversion(graphRef.current);
      return;
    }
    if(type===conversionType&&(conversion!==graphRef.current||hasPending))
      throw Error(ui('链路已变化，请关闭并重新选择转换级。','The chain changed. Close and select the converter again.'));
    if(type===oscillatorType&&!options){
      setOscillator(graphRef.current);
      return;
    }
    setBusy('append');setError(null);
    try{
      const before=graphRef.current;
      const {chain}=await chainsApi.appendStage(caseId,before.nodes.length?before:null,type,options);
      if(type===conversionType&&graphRef.current!==before)
        throw Error(ui('链路已变化，请关闭并重新选择转换级。','The chain changed. Close and select the converter again.'));
      if(graphRef.current!==before)return;
      if(type===conversionType)setConversion(null);
      const next=chain.nodes.find(n=>n.kind==='layout' && !before.nodes.some(old=>old.uid===n.uid));
      if(options?.operation==='injected')setPlacingSource(false);
      change(chain);if(next)inspect({node:next.uid,kind:'stage'});
    }catch(cause){
      if(type===conversionType)throw cause;
      setError(cause);
    }finally{setBusy('');}
  }
  async function applyOscillator(options){
    const changed=()=>graphRef.current!==oscillator || hasPending;
    const stale=ui('链路已变化，请关闭并重新选择振荡源。','The chain changed. Close and select the oscillator again.');
    if(changed())throw Error(stale);
    setBusy('append');setError(null);
    try{
      const spec=oscillatorSpec('osc_'+localId(),options);
      const {chain}=await chainsApi.appendStage(caseId,null,oscillatorType,spec);
      if(changed())throw Error(stale);
      const result=mergeOscillator(oscillator,chain,options.target,ui,spec);
      change(result.graph);
      setOscillator(null);
      inspect({node:result.thermal,kind:'stage'});
      setPanel('properties');
      setNotice(options.target?['振荡源已连接到原腔「'+options.target.label+'」。','Oscillator bound to '+options.target.label+'.']:
        ['已添加独立振荡源。','Added an independent oscillator.']);
    }finally{setBusy('');}
  }
  function addLayout(fromCanvas){
    const project=fromCanvas?structuredClone(canvas.project):emptyProject(),uid='layout_'+localId().replace(/[^a-zA-Z0-9_-]/g,'').slice(0,48);
    const label=fromCanvas?project.title:ui('新光路区段','New optical section');
    const node={uid,label,kind:'layout',project,metadata:{evidence:fromCanvas?ui(`复制当前光路${canvas.sourceId?' #'+canvas.sourceId:''}${canvas.dirty?' 的未保存草稿':''}；之后独立编辑。`,`Copied current layout${canvas.sourceId?' #'+canvas.sourceId:''}${canvas.dirty?' including its unsaved draft':''}; edited independently afterward.`):'',assumptions:''}};
    const before=graphRef.current;
    const importedTitle=fromCanvas?project.title?.trim().slice(0,200):'';
    change({...before,title:before.title||importedTitle||ui('未命名光路','Untitled optical layout'),nodes:[...before.nodes,node]});
    select({node:uid,kind:'source',path:'primary',uid:'primary'});
    if(fromCanvas)setNotice(['已复制独立光路布局及参数。下游需要功率波形时，请在「阶段与接线」中添加并连接波形源。',
      'Copied the layout and its parameters. If downstream stages need a power waveform, add and connect a waveform source in Stages & wiring.']);
  }
  function startPlacement(){
    if(panel==='placement'){setPanel(null);return;}
    const layout=selected?.kind==='layout'?selected:graph.nodes.find(node=>node.kind==='layout');
    if(!layout)addLayout(false);
    else if(layout!==selected)select({node:layout.uid,kind:'source',path:'primary',uid:'primary'});
    setPreset(null);setPlacementFailure(null);setDrawing('optical');setPanel('placement');
  }
  function placeOptic(target,positionMm){
    if(busy||hasPending||panel!=='placement'||!preset)return;
    const before=graphRef.current,node=before.nodes.find(item=>item.uid===target?.node);
    const placed=placeChainOptic(before,node,target,preset.model,{positionMm});
    if(placed.reason){setPlacementFailure(placed.reason);return;}
    setPlacementFailure(null);updateNode({...node,project:placed.project});
    select(placed.selection);setPanel('properties');
  }
  async function previewPorts(node){
    setPortBusy(node.uid);setPortErrors(previous=>({...previous,[node.uid]:null}));
    try{const response=await chainsApi.layoutPorts(caseId,node.project);setPorts(previous=>({...previous,[node.uid]:{...response,project:node.project}}));}
    catch(cause){setPortErrors(previous=>({...previous,[node.uid]:cause}));}finally{setPortBusy('');}
  }
  function checkFileInputs(){
    if(!loaded||busy)throw Error(ui('整机工程正在处理，请稍后保存。','The system is busy. Save once it finishes.'));
    if(hasPending){
      const cause=Error(ui('整机工程有未应用的输入。请先在对应工具中应用或撤回。','Apply or discard pending system inputs before saving.'));
      cause.code='unapplied_input';throw cause;
    }
    if(issues.length||dirty&&(!graph.nodes.length||!graph.title.trim()))
      throw Error(ui('请先修正整机光路中的问题并填写工程名称。','Resolve the system layout issues and enter a project name first.'));
  }
  async function save(execute=false,requireSuccess=false,recompute=false){
    if(requireSuccess)checkFileInputs();
    if(busy||hasPending||issues.length)return;setBusy(execute?'run':'save');setError(null);setNotice(null);setNoticeTone(null);
    loadSequence.current++;
    let savedId=head,savedGraph=baseline;
    try{
      if(dirty||!head){
        const saved=await chainsApi.save(caseId,graph,head);savedId=saved.id;
        const confirmed=await chainsApi.read(caseId,saved.id);
        savedGraph=confirmed.graph;
        setGraph(confirmed.graph);setBaseline(confirmed.graph);setHead(confirmed.id);
        setNotice(['已保存系统 #' + confirmed.id,'Saved system #' + confirmed.id]);setNoticeTone(null);onSaved?.();
      }
      if(execute){
        const receipt=await chainsApi.run(caseId,savedId,recompute);
        const confirmed=executionView(await chainsApi.readRun(caseId,savedId,receipt.id),receipt);
        setExecution({receipt:confirmed,graph:savedGraph});setPorts(Object.fromEntries(confirmed.nodes.map(node=>[node.uid,{outputs:node.outputs||{},chainId:savedId}])));
        const outcome=chainRunNotice(confirmed,receipt);
        setNotice(outcome.notice);setNoticeTone(outcome.tone);
        if(outcome.tone!=='completed')openDock('results');
        onSaved?.();
      }
      return savedId;
    }catch(cause){setError(cause);if(execute){setNotice(['同步结果中断，请点击重新读取。','Result sync interrupted; click Reload.']);setNoticeTone('failed');}if(requireSuccess)throw cause;}
    finally{setBusy('');}
  }
  useImperativeHandle(documentActions,()=>({
    checkFileInputs,
    async agentBasis(confirmSave){
      checkFileInputs();
      if(!graph.nodes.length)return null;
      if(!dirty && head)return head;
      if(!confirmSave())return false;
      return await save(false,true);
    },
    async prepare(){
      checkFileInputs();
      if(dirty)await save(false,true);
      // The case package includes its saved system graphs. An optical revision
      // ID would select the separate single-layout document as the file basis.
      return null;
    },
  }));
  const removeNode=()=>{
    change(withoutChainNode(graph,selected.uid));setPendingFields(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>!key.startsWith(selected.uid+':'))));select(null);
  };
  const connect=edge=>{
    const node=graphRef.current.nodes.find(node=>node.uid===edge.to_node),inputs={...node.inputs},connections={...node.connections};delete inputs[edge.to_input];delete connections[edge.to_input];
    const next=replaceChainEdge({...graphRef.current,nodes:graphRef.current.nodes.map(old=>old===node?{...node,inputs,connections}:old)},edge);change(next);
    setRawFields(previous=>{const copy={...previous};delete copy[node.uid+':'+edge.to_input];return copy;});
  };
  const disconnect=(uid,key)=>{
    const node=graphRef.current.nodes.find(node=>node.uid===uid),connections={...node.connections};delete connections[key];
    change({...graphRef.current,nodes:graphRef.current.nodes.map(old=>old===node?{...node,connections}:old),edges:graphRef.current.edges.filter(edge=>edge.to_node!==uid||edge.to_input!==key)});
  };
  const undoGraph=()=>{nudgeRef.current=null;if(undo.length){setRedo(previous=>[...previous,graph]);setGraph(undo.at(-1));setUndo(previous=>previous.slice(0,-1));setRawFields({});}};
  const redoGraph=()=>{nudgeRef.current=null;if(redo.length){setUndo(previous=>[...previous,graph]);setGraph(redo.at(-1));setRedo(previous=>previous.slice(0,-1));setRawFields({});}};
  useMenuAction('undo',Boolean(active&&!busy&&!hasPending&&undo.length),undoGraph);
  useMenuAction('redo',Boolean(active&&!busy&&!hasPending&&redo.length),redoGraph);
  const nudgeable=Boolean(!busy&&!hasPending&&selectedPosition?.control);
  const onWorkbenchKey=event=>{
    if(event.defaultPrevented||event.nativeEvent?.isComposing||event.altKey)return;
    const inField=Boolean(event.target?.closest?.('input,textarea,select,[contenteditable="true"]'));
    const mod=event.ctrlKey||event.metaKey,key=event.key.toLowerCase();
    if(mod&&key==='s'){
      if(!busy&&!hasPending&&!issues.length&&dirty&&graph.title.trim()&&graph.nodes.length){event.preventDefault();save(false);}
      return;
    }
    if(inField)return;
    if(mod&&key==='z'&&!event.shiftKey){if(!busy&&!hasPending&&undo.length){event.preventDefault();undoGraph();}return;}
    if(mod&&((key==='z'&&event.shiftKey)||(key==='y'&&!event.shiftKey))){if(!busy&&!hasPending&&redo.length){event.preventDefault();redoGraph();}return;}
    if(mod)return;
    if(event.key==='Escape'){
      if(panel){event.preventDefault();setPanel(null);}
      else if(selection){event.preventDefault();select(null);}
      return;
    }
    if((event.key==='ArrowLeft'||event.key==='ArrowRight')&&nudgeable){
      const control=selectedPosition.control,delta=(event.key==='ArrowRight'?1:-1)*(event.shiftKey?1:.1);
      const target=Math.max(control.min,Math.min(control.max,Number((control.value+delta).toFixed(6))));
      event.preventDefault();applyPosition(control,target,true);return;
    }
    if((event.key==='Delete'||event.key==='Backspace')&&!busy&&!hasPending&&selection?.kind==='element'&&selected?.kind==='layout'){
      const pathUid=selection.path||'primary';
      const path=pathUid==='primary'?selected.project.system:selected.project.incident_paths?.find(item=>item.uid===pathUid);
      const index=path?.elements?.findIndex(element=>element.uid===selection.uid)??-1;
      if(index<0)return;
      const plan=elementRemoval(selected.project,index,pathUid);
      if(!plan)return;
      event.preventDefault();
      if(plan.blockers.length){setPanel('properties');return;}
      if(plan.canKeep||plan.canClose){
        updateNode({...selected,project:removeOptic(selected.project,index,{pathUid,geometry:plan.canKeep?'keep':'close',assemblyUid:plan.group?.uid})});
        select({node:selected.uid,kind:'stage'});
      }
    }
  };
  const inspector=
      <aside className="chain-side-panel" hidden={!panel}>
        <header><h3>{panel==='placement'?ui('添加元件','Add optic'):ui('属性','Properties')}</h3>
          <button type="button" aria-label={ui('关闭面板','Close panel')} title="Esc" onClick={()=>setPanel(null)}>×</button></header>
        {panel==='placement'&&selected?.kind==='layout'&&<ChainPlacementEditor node={selected} selection={selection}
          catalog={catalog} disabled={Boolean(busy)||hasPending} preset={preset} onPreset={item=>{
            setPreset(item?{id:item.id,model:palettePrescription(item,catalog.presets)}:null);setPlacementFailure(null);
          }}
          onPlace={placeOptic} failure={placementFailure}/>}
        <div className="chain-inspector" hidden={panel!=='properties'} aria-label={ui('所选阶段参数','Selected stage parameters')}>
      {!selected&&<p>{ui('从画布选择一个光学元件。','Select an optic on the canvas.')}</p>}
      {graph.nodes.filter(node=>visited.includes(node.uid)).map(node=><section hidden={selected?.uid!==node.uid} key={node.uid}>
        <p className="chain-selection-label">{node.label}</p>
        {definitionErrors[node.uid]&&<p role="alert">{errorText(definitionErrors[node.uid])}<button type="button" onClick={()=>retry(n=>n+1)}>{ui('重读方法定义','Reload method definition')}</button></p>}
        {node.kind==='layout'?<>
          {drawing==='optical'&&panel==='properties'&&selected?.uid===node.uid&&run?.spatial?.field_record_id&&selectedReceiver&&
            <button type="button" className="chain-return" onClick={()=>openDock('receivers')}>{ui('查看接收面光斑','Go to receiver spot')}</button>}
          {selectedComparison?.node.uid===node.uid&&panel==='properties'&&<ModeOverlap key={node.uid+'/'+selectedComparison.plane.uid}
            caseId={caseId} draft={node.project} revision={comparisonRevision} dirty={!comparisonRevision} plane={selectedComparison.plane}
            paths={selectedComparison.paths} disabled={Boolean(busy)} onOpenStudy={onOpenStudy} canvasReadout/>}
          <ChainLayoutEditor node={node} selection={selection?.node===node.uid?selection:{kind:'stage'}} onSelect={select} catalog={catalog} disabled={Boolean(busy)}
            sourceStudy={injectedSourceStudy(graph,node)} onSourceEdit={updateNode} branchDisabled={hasPending}
            position={node.uid===selected?.uid&&selectedPosition?{
              ...selectedPosition,disabled:otherPending||Boolean(positionEdit&&!editingPosition),
              draft:editingPosition?positionEdit.text:null,
              setDraft:text=>pending('optic-position',text===null?null:{...selection,text}),
            }:null} onMove={applyPosition}
            conditionalPaths={inputRoles.get(node.uid)} rawFields={rawFields} setRawFields={setRawFields} onChange={project=>updateNode({...node,project})} onPending={value=>pending(node.uid+':layout-json',value)}/>
          {sectionRevisions.get(node.uid)&&
            <Link className="chain-section-analysis" to={`/cases/${caseId}?model_revision=${sectionRevisions.get(node.uid)}`}>
              {ui('查看此段保存版的光场与分析','Open optical field and analysis for this saved section')} ↗</Link>}
          <details className="inspector-advanced"><summary>{ui('端口接口预览','Stage ports')}</summary>
            <div className="inspector-advanced-body">
              {inputRoles.has(node.uid)&&<p className="field-note">{ui('等待上游光场传入。','Waiting for upstream optical field.')}</p>}
              <button type="button" className="btn btn-secondary btn-compact" disabled={Boolean(busy)||Boolean(portBusy)||hasPending} onClick={()=>previewPorts(node)}>{portBusy===node.uid?ui('计算中…','Evaluating…'):ui('预览本段输出','Preview stage outputs')}</button>
              {portErrors[node.uid]&&<p role="alert">{errorText(portErrors[node.uid])}</p>}
              {currentPorts[node.uid]&&<><p>{ui('本段输出','Stage outputs')} · {stateText(currentPorts[node.uid].status,ui)||''}</p>
                {currentPorts[node.uid].input_issues?.map((issue,i)=><p key={i} role="alert">{typeof issue==='string'?issue:JSON.stringify(issue)}</p>)}
                <PortReadings ports={currentPorts[node.uid].outputs} rawList={<ChainPortReadback ports={currentPorts[node.uid].outputs}/>}/></>}
            </div>
          </details>
        </>:<ChainStudyEditor node={node} graph={graph} definition={definitions[node.uid]} definitions={definitions} ports={currentPorts}
              declaredPorts={declarations.key===portRequest?declarations.outputs:{}} files={files} disabled={Boolean(busy)}
          onChange={updateNode} onEdge={connect} onRemoveEdge={key=>disconnect(node.uid,key)} onPending={pending} rawFields={rawFields} setRawFields={setRawFields}/>}
        <ChainMetadata metadata={node.metadata} onChange={metadata=>updateNode({...node,metadata})} disabled={Boolean(busy)}/>
        <details><summary>{ui('阶段设置','Stage settings')}</summary>
          <label>{ui('阶段名称','Stage name')}<input value={node.label} maxLength={160} disabled={Boolean(busy)} onChange={event=>updateNode({...node,label:event.target.value})}/></label>
          <p>{ui('接线图坐标用于安排计算阶段的显示位置。','Connection diagram coordinates arrange the calculation stages.')}</p>
          {['x','y'].map(axis=><label key={axis}>{ui('图面坐标 ','Diagram coordinate ')+axis}<input type="number" step="any" value={node.position?.[axis]??''} disabled={Boolean(busy)} onChange={event=>{
            if(event.target.value===''){const copy={...node};delete copy.position;updateNode(copy);}else updateNode({...node,position:{x:node.position?.x??30,y:node.position?.y??30,[axis]:Number(event.target.value)}});
          }}/></label>)}
          <p>{ui('移除阶段会同时移除连接到它的系统连线，可撤销。','Removing a stage also removes its system edges. Undo is available.')}</p><button type="button" disabled={Boolean(busy)} onClick={removeNode}>{ui('移除此阶段及相关连线','Remove this stage and its edges')}</button></details>
      </section>)}
        </div>
      </aside>;
  const snapshot=chainExportSnapshot({graph,head,dirty,pending:hasPending,run},ui);
  const runStale=Boolean(run&&!snapshot.run);
  const resultsTab=(run,runGraph)=>({
      key:'results',
      label:run?.preview?ui('实时预演','Live preview'):runStale?ui('上次仿真结果','Previous simulation results'):ui('仿真结果','Simulation results'),
      badge:busy==='run'||run?.pending?ui('计算中','Running'):run?.error?ui('未完成','Unavailable'):run?stateText(run.status,ui):null,
      tone:busy==='run'||run?.pending?'running':run?.status,
      content:<div className="chain-execution" aria-label={ui('全链路执行回执','System execution receipt')}>
        {run?.pending?<p role="status">{ui('正在自动复算当前光路…','Updating the current optical layout…')}</p>:
        run?.error?<p role="alert">{errorText(run.error)}</p>:
        run?<>
          <div className="chain-execution-meta">
            {run.preview?<span>{ui('当前光路 · 临时计算，未写入历史版本','Current layout · Preview only, not added to history')} · <strong>{stateText(run.status,ui)}</strong></span>:<>
            <span>{ui('系统版本','System revision')} #{run.chain_id} · {ui('执行记录','Execution record')} #{run.id} · <strong>{stateText(run.status,ui)}</strong></span>
            {busy==='run'?<span className="chain-notice inline">{ui('当前显示上一次完成的结果。','Showing the previous completed result.')}</span>:
              runStale&&<span className="chain-notice inline">{ui('这些结果对应已保存版本。当前改动待复算。','These results belong to the saved revision. Current edits are awaiting a run.')}</span>}
            </>}
          </div>
          <div className="chain-solve-controls">
            <span>{run.solve_mode==='full'?ui('全量复算 · 已跳过区段复用','Full solve · Section reuse bypassed'):
              ui('默认按依赖复算，保留上游有效结果。','Only affected stages are recalculated by default.')}</span>
            <button type="button" className="chain-link-button" disabled={Boolean(busy)||!loaded||hasPending||!!issues.length||!graph.title.trim()||!graph.nodes.length}
              title={ui('按当前参数重新执行全部光路、计算和空间光场，保留历史记录','Recalculate all layouts, studies and fields with current inputs. History is retained.')}
              onClick={()=>save(true,false,true)}>{dirty?ui('保存并全量复算','Save and recompute all'):ui('全量复算','Recompute all')}</button>
          </div>
          <ChainRunCards run={run} graph={runGraph} onOpenStudy={onOpenStudy}/>
          <div className="chain-run-nodes">
            {run.nodes.map(receipt=><article key={receipt.uid} className={'chain-run-node '+receipt.status} data-chain-receipt={'node-'+receipt.uid} tabIndex={-1}>
              <header className="chain-run-node-head">
                <h4>{tidyNumbers(runGraph?.nodes.find(node=>node.uid===receipt.uid)?.label||receipt.uid)} · <span>{stateText(receipt.status,ui)}</span></h4>
                <span className="chain-solve-record">{nodeExecution(run,receipt,ui)}</span>
                <div className="chain-run-node-links">
                  {receipt.study_run_id&&<button type="button" className="chain-link-button" onClick={()=>onOpenStudy(receipt.study_run_id)}>{ui('打开完整计算记录','Open full calculation record')} #{receipt.study_run_id} ↗</button>}
                  {receipt.revision_id&&<Link className="chain-link-button" to={`/cases/${caseId}?model_revision=${receipt.revision_id}`}>{ui('打开该光路保存版本','Open saved optical section')} #{receipt.revision_id} ↗</Link>}
                </div>
              </header>
              {receipt.message&&<ChainStageMessage message={receipt.message} alert={receipt.status==='failed'}/>}
              {missingWaveform(receipt.message) && (
                <p className="chain-notice subtle">{ui('提示：纯近轴 ABCD 自由光路段不产生时域脉冲/功率波形。若需驱动 MOPA 放大或非线性频率转换级，请先通过「＋ 添加功能级 → 振荡源」建立光源功率/脉冲输出，或在本级输入中手动填写脉冲波形参数。','Tip: Passive ABCD optical sections do not emit a temporal/power waveform. Add an Oscillator stage (CW/Q-switched) upstream or specify input pulse waveform parameters to drive MOPA or nonlinear stages.')}</p>
              )}
              {receipt.summary&&<p className="chain-run-summary">{tidyNumbers(receipt.summary)}</p>}
              {receipt.model_status&&receipt.model_status!=='completed'&&<p className="field-note">{ui('光路模型状态','Optical model status')}: {stateText(receipt.model_status,ui)}</p>}
              {receipt.blocked_by&&<p>{ui('缺少上游输出','Missing upstream outputs')}: {receipt.blocked_by.map(item=>item.node+' / '+item.port+' → '+item.input).join('; ')}</p>}
              {(receipt.warnings||[]).map((warning,i)=><p className="chain-notice subtle" key={i}>{tidyNumbers(warning)}</p>)}
              <PortReadings ports={receipt.outputs} rawList={<ChainPortReadback ports={receipt.outputs}/>}/>
            </article>)}
          </div>
        </>:<p className="field-note">{ui('尚未读取执行回执。保存并执行后，每个阶段会显示真实求解记录、可用输出和阻断原因。','No execution receipt loaded. After saving and executing, each stage shows its solver record, available outputs and any blocking issue.')}</p>}
      </div>});
  const dockTabs=[
    resultsTab(run,runGraph),
    {key:'settings',
      label:ui('阶段与接线','Stages & wiring'),
      badge:graph.nodes.length||null,
      content:<div className="chain-settings-pane">
        <div className="chain-stage-actions">
          <button type="button" className="chain-return" onClick={()=>{setDrawing(d=>d==='calculation'?'optical':'calculation');setPanel(null);stageRef.current?.scrollIntoView({block:'start'});}}>
            {drawing==='calculation'?ui('返回光路图','Return to optical path'):ui('计算接线图','Calculation wiring diagram')}</button>
          <button type="button" disabled={Boolean(busy)||graph.nodes.length>=36} onClick={()=>{addLayout(false);setPanel('properties');}}>{ui('添加空白光路','Add blank layout')}</button>
          <button type="button" disabled={Boolean(busy)||!canvas?.project||canvas.rawPending||canvas.positionPending||graph.nodes.length>=36} onClick={()=>{addLayout(true);setPanel('properties');}}>{ui('复制独立光路布局','Copy standalone layout')}</button>
        </div>
        <ChainPhysicalLinks graph={graph} onChange={change} disabled={Boolean(busy)}/>
        <aside className="chain-stage-list"><h3>{ui('系统中的阶段','System stages')}</h3>
          <nav aria-label={ui('选择系统阶段','Select system stage')}>{graph.nodes.map(node=><button type="button" key={node.uid} aria-pressed={selection?.node===node.uid} onClick={()=>inspect({node:node.uid,kind:'stage'})}>
            <strong>{tidyNumbers(node.label)}</strong></button>)}</nav>
          <details className="chain-add-study"><summary>{ui('添加计算阶段','Add calculation stage')}</summary><CapabilityBrowser caseId={caseId} onSelect={setMethod} selected={method} disabled={Boolean(busy)||graph.nodes.length>=36}/>
            <button type="button" disabled={!method||Boolean(busy)||graph.nodes.length>=36} onClick={()=>{addStudy();setPanel('properties');}}>{ui('加入系统','Add to system')}</button></details>
          <ChainMetadata metadata={graph.metadata} onChange={metadata=>change({...graph,metadata})} disabled={Boolean(busy)}/>
        </aside>
      </div>},
    {key:'versions',
      label:ui('保存、版本与导入导出','Save, revisions & JSON'),
      content:<div className="chain-versions-pane">
        <div className="chain-document-bar secondary">
          <label>{ui('系统名称','System title')}<input maxLength={200} value={graph.title} disabled={Boolean(busy)} onChange={event=>change({...graph,title:event.target.value})}/></label>
          <button type="button" disabled={Boolean(busy)} onClick={refreshList}>{ui('刷新版本','Refresh versions')}</button>
          <button type="button" disabled={Boolean(busy)||!loaded||hasPending||!!issues.length||!graph.title.trim()||!graph.nodes.length||!dirty&&!!head} onClick={()=>save()}>{ui('保存系统版本','Save system revision')}</button>
          <button type="button" onClick={()=>downloadJSON('system-chain.json',{graph,rawFields,pendingFields})}>{ui('导出系统','Export system')}</button>
        </div>
        <ChainJsonEditor label={ui('粘贴或编辑完整系统图 JSON','Paste or edit complete system graph JSON')} value={graph} disabled={Boolean(busy)} fileInput
          draft={rawFields['graph-json']} onDraft={value=>setRawFields(previous=>({...previous,'graph-json':value}))}
          onPending={value=>pending('graph-json',value)} onApply={value=>{
            const next=graphRecord(value)?value:graphRecord(value.graph)?value.graph:null;
            if(!next)throw Error(ui('系统图需要有效的 title、nodes、edges 及光路/计算节点。','The graph requires valid title, nodes, edges and layout/study nodes.'));
            change(next);setRawFields(value.graph?value.rawFields||{}:{});setPendingFields(value.graph?value.pendingFields||{}:{});select(next.nodes[0]?{node:next.nodes[0].uid,kind:'stage'}:null);
          }}/>
      </div>},
  ];
  return <CanvasScope kind="chain" version={head} snapshot={baseline} dirty={dirty||hasPending} run={run}>
  <section className="system-chain-workbench" aria-label={ui('全链路系统工作台','System chain workbench')} onKeyDown={onWorkbenchKey}>
    {active&&conversion&&<ChainConversion graph={conversion} busy={Boolean(busy)}
      onCancel={()=>setConversion(null)} onApply={options=>appendStage(conversionType,options)}/>}
    {active&&oscillator&&<ChainOscillator caseId={caseId} graph={oscillator} selected={selected} busy={Boolean(busy)}
      onCancel={()=>setOscillator(null)} onApply={applyOscillator}
      onInspect={node=>{setOscillator(null);inspect({node:node.uid,kind:'stage'});setPanel('properties');}}/>}
    {pendingOpen && <div className="chain-notice" role="alert"><p>{ui(`当前有未保存输入。打开系统 #${pendingOpen} 会替换当前草稿；可先导出副本。`,`There are unsaved inputs. Opening system #${pendingOpen} will replace this draft; export a copy first if needed.`)}</p>
      <div className="chain-notice-actions">
        <button type="button" onClick={()=>downloadJSON('system-chain-draft.json',{graph,rawFields,pendingFields})}>{ui('导出当前草稿','Export current draft')}</button>
        <button type="button" disabled={hasPending} onClick={()=>openRecord(pendingOpen)}>{ui('应用到画布','Apply to canvas')}</button>
        <button type="button" onClick={()=>{
          setPendingOpen(null);
          if(pendingOpen===requestedId){
            requestedRef.current=head;
            onKeepDraft?.(head);
          }
        }}>{ui('继续编辑当前草稿','Keep editing current draft')}</button>
      </div></div>}
    <div className="chain-document-bar" role="toolbar" aria-label={ui('光路操作','Optical layout actions')}>
      <SystemVersionPicker items={list} head={head} dirty={dirty} busy={busy}
        onSelect={id=>{if(dirty||hasPending)setPendingOpen(id);else openRecord(id);}}/>
      <div className="chain-toolbar-group">
        <select className="chain-stage-select" aria-label={ui('添加功能级','Add stage')} disabled={Boolean(busy)||!loaded||hasPending} value="" onChange={e=>appendStage(e.target.value)}>
          <option value="">{ui('＋ 添加功能级','＋ Add stage')}</option>{stages.map(([key,zh,en])=><option key={key} value={key}>{ui(zh,en)}</option>)}</select>
        <button type="button" aria-pressed={panel==='placement'} className="chain-place" disabled={Boolean(busy)||!loaded||!catalog||hasPending||(!graph.nodes.some(node=>node.kind==='layout')&&graph.nodes.length>=36)} onClick={startPlacement}>{ui('＋ 添加元件','＋ Add optic')}</button>
        <button type="button" title={ui('撤销 (Ctrl+Z)','Undo (Ctrl+Z)')} disabled={Boolean(busy)||!undo.length||hasPending} onClick={undoGraph}>{ui('撤销','Undo')}</button>
        <button type="button" title={ui('重做 (Ctrl+Shift+Z)','Redo (Ctrl+Shift+Z)')} disabled={Boolean(busy)||!redo.length||hasPending} onClick={redoGraph}>{ui('重做','Redo')}</button>
        <button type="button" aria-expanded={panel==='properties'} disabled={!selected} onClick={()=>setPanel(previous=>previous==='properties'?null:'properties')}>{ui('属性','Properties')}</button>
        {nextComparison&&<button type="button" onClick={()=>{setDrawing('optical');select({node:nextComparison.node.uid,kind:'plane',path:'primary',uid:nextComparison.plane.uid});setPanel('properties');}}>{ui('模式匹配','Mode matching')}</button>}
        <button type="button" onClick={()=>setDrawing(d=>d==='calculation'?'optical':'calculation')}>{drawing==='calculation'?ui('返回光路图','Return to optical path'):ui('计算接线','Calculation connections')}</button>
      </div>
      <div className="chain-toolbar-group chain-toolbar-end">
        <ExportHub
          disabled={!graph.nodes.length || Boolean(busy)}
          filenameBase={`beamweft-chain-case${caseId}-${snapshot.tag}${drawing === 'calculation' ? '-wiring' : '-optics'}`}
          getSvg={() => !hasPending && exportableDiagram(stageRef.current?.querySelector('.chain-optical-frame > svg, .system-chain-canvas > svg'))}
          source={snapshot.source}
          bomRows={snapshot.bomRows}
          jsonPayload={() => ({ graph, rawFields, pendingFields })}
          jsonFilename={`beamweft-chain-${dirty || hasPending ? 'draft' : head || 'draft'}.json`}
          reportBuilder={(svgEl) => {
            const kpis = [
              { label: ui('阶段总数', 'Stages'), value: String(graph.nodes.length) },
              { label: ui('执行状态', 'Run status'), value: snapshot.run ? stateText(snapshot.run.status, ui) : ui('无匹配结果', 'No matching run') },
              ...snapshot.receivers.map(r => ({
                label: `${r.wavelengthNm ? Number(r.wavelengthNm.toPrecision(6)) + ' nm ' : ''}${ui('接收输出', 'Receiver')} · ${r.label}${r.warnings.length ? ui(' ⚠ 见阶段限制', ' ⚠ See stage limits') : ''}`,
                value: [formatQuantity(r.energyJ, 'J'), Number.isFinite(r.averagePowerW) ? formatQuantity(r.averagePowerW, 'W') : null, Number.isFinite(r.pulseWidthS) ? formatQuantity(r.pulseWidthS, 's') : null].filter(Boolean).join(' · '),
              })),
            ];
            const stageReceipts = (snapshot.run?.nodes || []).map(rn => ({
              label: graph.nodes.find(n => n.uid === rn.uid)?.label || rn.uid,
              status: stateText(rn.status, ui),
              summary: tidyNumbers(rn.summary || ''),
              warnings: snapshot.warnings.get(rn.uid),
              message: rn.message,
              metrics: formatStageMetrics(rn.outputs),
            }));
            return {
              title: graph.title || ui('全链路激光系统设计', 'Full-Chain Laser System'),
              subtitle: snapshot.source,
              svgElement: svgEl,
              kpis,
              bomRows: snapshot.bomRows,
              stageReceipts,
            };
          }}
        />
        {dirty&&<button type="button" title="Ctrl+S" disabled={Boolean(busy)||!loaded||hasPending||!!issues.length||!graph.title.trim()||!graph.nodes.length} onClick={()=>save()}>{ui('仅保存','Save only')}</button>}
        <button type="button" className="btn btn-primary chain-run-button" disabled={Boolean(busy)||!loaded||hasPending||!!issues.length||!graph.title.trim()||!graph.nodes.length} onClick={()=>save(true)}>{busy==='run'?ui('全链路执行中…','Executing system…'):ui('保存并执行全链路','Save and execute system')}</button>
      </div>
    </div>
    {(busy||notice||storageError||hasPending) && <div className="chain-feedback" data-tone={!busy ? noticeTone || undefined : undefined} role={!busy && noticeTone === 'failed' ? 'alert' : 'status'}>
      {busy&&<p>{busy==='run'?ui('正在逐段求解全链路物理引擎…','Running full-chain physics solvers…'):ui('正在读取或保存…','Loading or saving…')}</p>}
      {notice&&!busy&&!hasPending&&<p>{ui(...notice)}</p>}{otherPending&&<p>{ui('有未应用或无效的文本输入；请在对应阶段修正、应用或撤回后保存。','Some text edits are invalid or unapplied. Correct, apply or discard them in their stage before saving.')}</p>}
      {positionEdit&&<p>{ui('元件位置尚未应用，计算仍对应原位置。','Position edit pending. The calculation still uses the previous position.')}
        <button type="button" onClick={()=>inspect({kind:'element',node:positionEdit.node,path:positionEdit.path,uid:positionEdit.uid})}>{ui('返回位置输入','Review position')}</button>
        <button type="button" onClick={()=>pending('optic-position',null)}>{ui('撤回位置修改','Discard position edit')}</button></p>}
      {storageError&&<p>{ui('浏览器草稿未能持久保存，请保留导出副本。','Browser draft persistence failed. Keep an exported copy.')}</p>}
    </div>}
    {history?.error && <p className="error" role="alert">{errorText(history.error)} <button type="button" onClick={refreshList}>{ui('刷新版本','Refresh versions')}</button></p>}
    {error && <p className="error" role="alert">{errorText(error)} <button type="button" disabled={Boolean(busy)} onClick={()=>{
      if(head){reloadResult();}else{
        setError(null);refreshList();workbenchApi.getProject(caseId,null,true).then(record=>setCatalog(record.element_catalog)).catch(setError);retry(n=>n+1);
      }
    }}>{ui('重新读取','Reload')}</button></p>}
    {issues.map(issue=><p role="alert" className="error" key={issue}>{ui(...issueText[issue])}</p>)}
    <div ref={stageRef} className="chain-stage-root">
      <ActivityRail/>
      {!graph.nodes.length && loaded ? (
        <section className="chain-empty-launchpad" aria-label={ui('多级整机链路快速开始','Multi-stage system quick start')}>
          <div className="chain-empty-hero">
            <h3>{ui('多级激光系统链路 — 无缝衔接振荡源、放大、非线性转换与远场探测','Multi-Stage Laser Chain — Connect Oscillator, Amplifier, Nonlinear & Receiver Stages')}</h3>
            <p>{ui('可从自定义光源或下方功能级开始。复制自由实验台会保留光路布局及参数，不会自动生成输出功率波形。','Start with a custom source or a stage below. Copying a Free Bench layout preserves its parameters without generating an output power waveform.')}</p>
            <div className="chain-empty-primary-actions">
              <button type="button" className="btn btn-secondary" disabled={Boolean(busy)} aria-expanded={placingSource}
                onClick={()=>setPlacingSource(!placingSource)}>{ui('＋ 自定义泵浦 / 光源','＋ Custom pump / source')}</button>
              {canvas?.project?.system?.elements?.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(busy) || canvas.rawPending || canvas.positionPending}
                  onClick={() => { addLayout(true); setPanel('properties'); }}
                >
                  {ui('复制自由实验台光路布局','Copy Free Bench layout')}
                </button>
              )}
              <button type="button" className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => { addLayout(false); setPanel('placement'); }}>
                {ui('＋ 新建空白光路段','＋ New Blank Optical Section')}
              </button>
            </div>
          </div>
          {placingSource ? <CustomSourceForm disabled={Boolean(busy)} onCancel={()=>setPlacingSource(false)}
            onAdd={settings=>appendStage(oscillatorType,injectedSourceSpec(settings,ui('连续光源','CW source')))}/> :
          <div className="chain-stage-starter-grid">
            {[
              ['cw_or_q_oscillator', 'STAGE 01', ui('振荡源 (CW / 调 Q)', 'Oscillator (CW / Q-Sw)'), ui('热腔本征模 + 速率方程脉冲输出', 'Thermal cavity + rate-equation pulse')],
              ['mopa_amplifier_stage', 'STAGE 02', ui('MOPA 放大级', 'MOPA Amplifier'), ui('Frantz–Nodvik 能量放大与脉冲整形', 'Frantz–Nodvik amplification & shaping')],
              ['frequency_conversion_stage', 'STAGE 03', ui('倍频 / 三倍频 / 拉曼转换', 'SHG / THG / Raman'), ui('二阶/三阶非线性耦合波频率转换', 'Coupled-wave nonlinear conversion')],
              ['ultrafast_dispersion_stage', 'STAGE 04', ui('超快展宽 / 色散压缩', 'Ultrafast Compressor'), ui('光栅对 GDD/TOD 脉宽与啁啾管理', 'Grating pair GDD/TOD compression')],
            ].map(([key, badge, title, desc]) => (
              <button key={key} type="button" className="chain-starter-card" disabled={Boolean(busy)} onClick={() => appendStage(key)}>
                <span className="chain-starter-badge">{badge}</span>
                <strong>{title}</strong>
                <small>{desc}</small>
              </button>
            ))}
          </div>}
        </section>
      ) : drawing==='calculation'?<>
        <div className={'chain-main-stage'+(panel?' with-panel':'')}>
          <div className="chain-drawing">
            <SystemChainCanvas graph={graph} selection={selection} onSelect={inspect} run={snapshot.run} calculationOnly
              onMoveNode={busy||hasPending?null:(uid,position)=>{
                const node=graphRef.current.nodes.find(item=>item.uid===uid);if(node)updateNode({...node,position});
              }}/>
          </div>
          {inspector}
        </div>
        <ChainDock tabs={dockTabs} request={dock.request}/>
      </>:<SystemChainOpticalView caseId={caseId} graph={graph} baseline={baseline} revisionId={head}
        run={run?.chain_id===head?run:null} previousRun={run?.chain_id!==head?run:null} runGraph={runGraph}
        selection={selection} onSelect={inspect} onDragSelect={select} reloadKey={attempt} editingDisabled={!loaded||Boolean(busy)||hasPending}
        panelOpen={Boolean(panel)} draftPending={hasPending} running={busy==='run'}
        dockTabs={dockTabs} resultsTab={resultsTab} dock={dock} nudgeable={nudgeable} focusRange={focusRange}
        onPlace={panel==='placement'&&preset?placeOptic:undefined} onCancelPlacement={()=>setPanel(null)}
        onEdit={(before,next)=>{if(graphRef.current===before)change(next);}}>
        {inspector}
      </SystemChainOpticalView>}
    </div>
  </section></CanvasScope>;
}
