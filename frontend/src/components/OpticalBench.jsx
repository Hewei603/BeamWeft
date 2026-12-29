import {assistantName} from '../brand';
import {ActivityRail,CanvasScope} from './CanvasActivity';
import {useMenuAction} from './menuCommands';
import React, { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ComponentLibrary from './ComponentLibrary';
import ElementRemoval from './ElementRemoval';
import {elementRemoval,removeOptic} from './elementRemovalPlan';
import DraftScan from './DraftScan';
import ExportHub from './ExportHub';
import {benchExportSnapshot} from './exportSnapshot';
import ElementOrder from './ElementOrder';
import ProjectVariants from './ProjectVariants';
import MeasuredLaunch from './MeasuredLaunch';
import AssemblyEditor from './AssemblyEditor';
import BeamBenchPlot from './BeamBenchPlot';
import LabViewport, {LabViewSwitch, PathOrigin} from './LabViewport';
import {BenchIcon,BenchTools} from './BenchActions';
import BenchRevisionDelta from './BenchRevisionDelta';
import {labControls,moveOnTable} from './labScene';
import {tableSlide} from './lab3d/tableSlide';
import ProbeReadings from './ProbeReadings';
import StationCenterComparison from './StationCenterComparison';
import {findStockObject,frozenIndexModel} from './inventoryTargets';
import {radiusBasisLabels} from './beamWidths';
import NetworkBench from './NetworkBench';
import {InspectorHeading,InspectorToggle,useBenchInspector} from './BenchInspector';
import LiveLayoutStudy from './LiveLayoutStudy';
import StudyUsage from './StudyUsage';
import {componentLabels,orderedSelections} from './layoutSelections';
import OpticalElementFields from './OpticalElementFields';
import SystemBeamFields from './SystemBeamFields';
import {emittingSource, isSourceActive, mainBeamStatus, setMainSource, unspecifiedSource} from './mainBeamSource';
import ScrubNumber from './ScrubNumber';
import {isAirGap} from './opticPrescription.js';
import OpticCatalogPalette from './OpticCatalogPalette';
import CustomSourceForm from './CustomSourceForm';
import {placeSource, changeMainBeam} from './sourcePlacement';
import {
  appendElementGroup,
  attachFrontPumpArm,
  benchSourceOptions,
  canBypassElement,
  duplicateOptic,
  firstElementShiftControl,
  isElementBypassed,
  palettePrescription,
  shiftFirstElementGap,
  toggleElementBypass,
} from './benchPresets';
import { useBeamReadings } from './useBeamReadings';
import { ElementPowerReading, Quantity } from './PathPower';
import RegisteredSections from './RegisteredSections';
import {SharedMediumReadings} from './SharedMediumIndices';
import {actionLabel,mirrorAction} from './sharedInteractions.js';
import { adjustableGap, placeOnBench, benchLayout, freeSpace, incidentControl, insertOptic, moveAlongAxis, moveIncidentElement, observationControl, positionControl, savedPreview, starterProject, withElementParameter } from './benchGeometry';
import { useBenchPreview } from './useBenchPreview';
import { createBenchLayoutSelector } from './benchSolverLayout';
import { equalValues } from './projectDraft';
import {positionText} from './plotViewport';
import {applyPositionEntry, enteredPosition, resolvePositionEntry} from './positionIntent';
import {localId} from '../api/localId';
import {initialEngineeringView,offAxisDirection} from './beamProjection';
import {cavityStatus, halfTraceReading} from './cavityStability';
import {useUiText} from '../LanguageContext';
import {axialLabel} from './axialLabels';
import './OpticalBench.css';
import './BenchAppearance.css';

const labels = { single_pass: ['单程传播','Single pass'], standing_wave: ['驻波腔','Standing-wave cavity'], ring: ['环形腔 · 展开一周','Ring cavity · one round trip'] };
const statusEnglish = {
  '尚无顺序元件':'No sequential elements', '预览未完成':'Preview unavailable', '正在计算':'Calculating',
  '存在失稳平面':'Unstable in at least one plane', '临界附近':'Near stability limit', '双平面稳定':'Stable in both planes',
  '主光路待补全':'Main path incomplete', '几何传输 · 光斑待补波长':'Geometric propagation · beam size needs wavelength',
  '光斑待补入射半径':'Beam size needs an input radius', '单程近轴传播':'Single-pass paraxial propagation',
  '已计算 T · S 待补入射参数':'T calculated · S needs input parameters', '已计算 S · T 待补入射参数':'S calculated · T needs input parameters',
  '光斑待补入射参数':'Beam size needs input parameters',
};
const fmt = n => Number.isFinite(n) ? Number(n.toPrecision(5)).toString() : '—';
const fmtZ = n => Number.isFinite(n) ? Number(n.toFixed(4)).toString() : '—';
const rowKey = row => row.element.uid || row.index;
const sameTrain = (a, b) => a.length === b.length && a.every((e,i)=>e.uid===b[i].uid && e.kind===b[i].kind);
// Sliding a lens off a neighbouring optic can create a gap on the first
// frame. Keep the dim reference in that case, never across a change of optic.
const sameTableTrain = (a,b) => {
  if(a.length===b.length)return sameTrain(a,b);
  const keep=e=>!(e.kind==='space'&&e.n===1&&e.index_reference?.model==='air'&&!e.medium_role&&!e.clear_aperture);
  return Math.abs(a.length-b.length)===1&&sameTrain(a.filter(keep),b.filter(keep));
};

function ProfileLimits({planes, arm, beamName, branchName}) {
  const rows = [[beamName,planes],[branchName,arm]].flatMap(([beam,axes])=>{
    const entries = new Map();
    for (const [axis,plane] of Object.entries(axes || {})) {
      for (const item of plane.profile_omissions || []) {
        const id=JSON.stringify(item);
        if (!entries.has(id)) entries.set(id,{...item,beam,directions:[]});
        entries.get(id).directions.push(axis==='tangential'?'T':'S');
      }
    }
    return [...entries.values()];
  });
  if (!rows.length) return null;
  return <details className="bench-input-issues"><summary>部分介质内的束宽振荡过密 · 图中仅绘两端，查看半径范围</summary>
    {rows.map((row,i)=><p key={i}>{row.beam} {row.directions.join('/')} · {row.name} · z = {fmt(row.start_mm)} 至 {fmt(row.end_mm)} mm
      · 段内半径 {fmt(row.radius_min_mm*1000)} 至 {fmt(row.radius_max_mm*1000)} μm。
      首个最小值在 z = {fmt(row.first_min_z_mm)} mm，其后每隔 {fmt(row.period_mm)} mm 重复。</p>)}</details>;
}

function CenterReadout({name,plane}) {
  const points=plane?.center_profile;
  if (!Array.isArray(points)) return <span>{name} · 本次结果没有记录束心轨迹</span>;
  if (!points.length) return <span>{name} · 此方向没有可定位的束心</span>;
  const [startZ,startY]=points[0], [endZ,endY]=points.at(-1);
  return <span>{name} · {plane.center_basis==='reference_axis' && '按理想轴上模型 · '}
    在 z = {fmt(startZ)} mm 处为 {fmt(startY*1000)} μm{points.length>1 && <>，在 z = {fmt(endZ)} mm 处为 {fmt(endY*1000)} μm</>}</span>;
}

function PositionEntry({ control, disabled, entry, pending, inputRef, onEntry, onApply }) {
  const ui=useUiText();
  const hintId = useId();
  const [showProblem, setShowProblem] = useState(pending);
  let value, problem;
  if (pending) {
    try { value = enteredPosition(entry, control); }
    catch (cause) { problem = cause.message; }
  }
  const error = showProblem && problem;
  const commit = () => {
    if (!pending || disabled) return;
    if (problem) { setShowProblem(true); return; }
    onApply(value);
    setShowProblem(false);
  };
  const label=ui(control.label,control.label.startsWith('段')?'Segment end':'Position z') + ' / mm';
  return <form className="bench-position-form" onSubmit={e => { e.preventDefault(); commit(); }} noValidate>
    <div className="bench-position-compact" ref={inputRef}>
      <ScrubNumber
        label={label}
        accessibleName={ui('元件轴向位置 / mm','Element axial position / mm')}
        value={pending ? (Number.isFinite(value) ? value : null) : Number(control.value.toFixed(4))}
        min={control.min}
        max={control.max}
        step={0.5}
        disabled={disabled}
        onChange={next => {
          setShowProblem(false);
          if (Number.isFinite(next)) { onEntry(null); onApply(next); }
          else onEntry('');
        }}
      />
    </div>
    {error && <p id={hintId} className="bench-hint bench-edit-instruction" role="alert">{error}</p>}
  </form>;
}

export default function OpticalBench({ fileActions, catalog, liveStudies, caseId, versions, onOpenStudy, savedStudyId, studyOrigin, onUseQuantity, draft, current, readWorkingDraft, files, refreshToken, dirty, disabled, error, onEdit, beginGesture, onUndo, canUndo, undoLabel, onRedo, canRedo, redoLabel, onSave, onPromote, onParameters, benchChat: {host: setConversationHost, docked: conversationOpen, open: openConversation, close: closeConversation, ask: askFromCanvas}, openFiles, isLatest, onPlace, draftFeedback, saveBlocked, forkBlocked, unlock, onFork, onOpenVersion, onAdopting, onMeasuredLaunch, inventoryObjects, inventoryBlock, onPickStock, stockPicker, onModeChange, positionEntries, onPositionEntry, onMaterialReadings }) {
  const ui=useUiText();
  useMenuAction('undo', !disabled && canUndo, onUndo);
  useMenuAction('redo', !disabled && canRedo, onRedo);
  const benchCatalog = catalog.presets;
  const panel = useRef(null), positionInput = useRef(null);
  const [selection, select] = useState(null), [overlayChoice, setCompare] = useState(null);
  const [openingView]=useState(()=>initialEngineeringView(current));
  const [projection,setProjection]=useState(openingView.projection);
  const engineering=projection!=='width';
  const [planeUid, setPlaneUid] = useState(null);
  const [plotTarget,setPlotTarget] = useState(null);
  const [pathUid,setPathUid]=useState(openingView.pathUid), [inspectArm,setInspectArm]=useState(false);
  const [armKey,setArmKey]=useState(null), [openRequest,setOpenRequest]=useState(null);
  const [full, setFull] = useState(false), [screenError, setScreenError] = useState('');
  const [representation,setRepresentation] = useState(null);
  const [view,setView]=useState('2d');
  const spatial=view==='3d';
  const inspector=useBenchInspector(conversationOpen);
  const [positionFocus, setPositionFocus] = useState(null);
  const focusedRequest = useRef(null);
  const [networkSelection, setNetworkSelection] = useState(null);
  const [networkInputStatus, setNetworkInputStatus] = useState('');
  const networkView = (representation ?? (draft.network ? 'network' : 'path')) === 'network';
  const [insertKind, setInsertKind] = useState('lens');
  const [scanOpen,setScanOpen]=useState(false);
  const [paletteOpen,setPaletteOpen]=useState(false);
  const [sourceJoin,setSourceJoin]=useState(null);
  const paletteDrawerRef = useRef(null);
  const closeBenchTools = () => {
    for (const tool of panel.current?.querySelectorAll('details.bench-tool[open]') || []) {
      tool.open = false;
    }
  };
  const togglePalette = (nextOpen,sourceOnly=false,join=null) => {
    const target = typeof nextOpen === 'boolean' ? nextOpen : !paletteOpen;
    if (target) {
      if (networkView) setRepresentation('path');
      setScanOpen(false);
      inspector.dismiss();
      closeBenchTools();
      requestAnimationFrame(() => paletteDrawerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
    setSourceJoin(join);
    setPaletteOpen(target && sourceOnly ? 'source' : target);
  };
  const toggleScan = nextOpen => {
    if (!draft.system.elements.length) {
      setScanOpen(false);
      return;
    }
    const currentlyOpen = scanOpen && draft.system.elements.length > 0;
    const target = typeof nextOpen === 'boolean' ? nextOpen : !currentlyOpen;
    if (target) {
      setPaletteOpen(false);
      inspector.dismiss();
      closeBenchTools();
    }
    setScanOpen(target);
  };
  const [launchFit,setLaunchFit] = useState(null);
  const savedSourceRef = useRef(null);
  const sourceOn = isSourceActive(draft.system);
  const sourceOptions = benchSourceOptions(draft);
  const toggleSourcePower = event => {
    if (cavity) return;
    if (sourceOn) {
      if (draft.system.source) savedSourceRef.current = draft.system.source;
      else if (Number.isFinite(draft.system.input_radius_mm)) {
        savedSourceRef.current = emittingSource({
          radius_mm: draft.system.input_radius_mm,
          curvature_mm: draft.system.input_curvature_mm ?? null,
          wavefront: draft.system.input_curvature_mm == null ? 'waist' : 'curved',
          m2: draft.system.beam_quality_m2 ?? 1,
        });
      }
      onEdit({ ...draft, system: setMainSource(draft.system, unspecifiedSource()) });
    } else if (savedSourceRef.current) {
      onEdit({ ...draft, system: setMainSource(draft.system, savedSourceRef.current) });
    } else if (sourceOptions.allowPrimary) {
      togglePalette(true,true);
    } else {
      // An existing power budget may hold measured data. Complete this source
      // in place instead of replacing its power or inferring its wavelength.
      setInspectArm(false);
      setPlotTarget({kind:'source',reveal:true});
      inspector.open(event.currentTarget);
      requestAnimationFrame(()=>{
        const fields=panel.current?.querySelector('.bench-source');
        if (fields) { fields.open=true; fields.querySelector('input')?.focus(); }
      });
    }
  };
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  const geometry = useMemo(() => benchLayout(draft), [draft]);
  const {positions, routes} = geometry;
  const activeRoute = routes.find(r=>r.path.uid===pathUid) || routes.find(r=>r.entrance) || routes[0];
  const offsetInView=[draft.system.source?.launch_ray,activeRoute?.path.launch_ray].some(ray=>
    offAxisDirection(ray,'tangential') || offAxisDirection(ray,'sagittal'));
  const beamReadings = useBeamReadings(caseId, current?.project?.observation_planes?.length ? current.revision_id : null, refreshToken);
  const routeReadings = beamReadings.items.filter(r => r.beam_uid === 'primary' || r.beam_uid === activeRoute?.path.uid);
  const observed = routeReadings.filter(r => Object.keys(r.measured_minus_model_mm || {}).length);
  const compare = overlayChoice ?? routeReadings.length > 0;
  const viewingArm = inspectArm && activeRoute?.path.uid === pathUid;
  const armRow = viewingArm ? activeRoute.rows.find(r => rowKey(r) === armKey) : null;
  const selectArm=(uid,index,reveal=false)=>{
    const row=routes.find(r=>r.path.uid===uid)?.rows[index];
    setPathUid(uid); setInspectArm(true); setArmKey(row?rowKey(row):null); setOpenRequest(null);
    setPlotTarget({kind:'optic',reveal});
  };
  const selectMain=(i,reveal=false)=>{
    select(rowKey(positions[i]));setInspectArm(false);setOpenRequest(null);
    setPlotTarget({kind:'optic',reveal});
  };
  const selectProbe=uid=>{setPlaneUid(uid);setPlotTarget({kind:'probe',reveal:true});};
  const addPath=targetUid=>togglePalette(true,true,targetUid);
  const selected = positions.find(p => rowKey(p) === selection) || positions[0];
  const control = viewingArm ? (armRow && incidentControl(activeRoute,armRow.index)) : (selected && positionControl(draft, selected.index, positions));
  const selectedKey=viewingArm ? armKey : selected && rowKey(selected);
  const ownerUid=viewingArm ? pathUid : 'primary';
  const activeEntry = !networkView && control && positionEntries.find(e=>e.pathUid===ownerUid && e.elementUid===selectedKey);
  const entry = activeEntry ? activeEntry.text : control ? String(control.value) : '';
  const unapplied = positionEntries.length > 0;
  const edited = dirty || unapplied;
  const bindings=useMemo(()=>spatial && !disabled && !unapplied ? labControls(draft,geometry) : null,
    [spatial,disabled,unapplied,draft,geometry]);
  const labActions=useMemo(()=>bindings && ({
    getBounds:key=>bindings.get(key)?.control,
    beginSlide:(key,z,item)=>{
      const binding=bindings.get(key);
      pickTableItem(key,item);
      const transaction=beginGesture(draft,binding.control.label||'移动元件');
      return tableSlide(draft,z,transaction,(value,gapUid)=>moveOnTable(draft,binding,value,gapUid));
    },
  }),[bindings,draft,beginGesture,geometry]);
  const heldPositions = positionEntries.filter(item=>item!==activeEntry).map(item=>{
    try { return {item, ...resolvePositionEntry(draft,item,geometry)}; }
    catch (cause) { return {item, issue:cause.message}; }
  });
  useLayoutEffect(()=>{
    const input = positionInput.current;
    if (!positionFocus || focusedRequest.current===positionFocus || networkView || !input ||
      positionFocus.pathUid!==ownerUid || positionFocus.elementUid!==selectedKey) return;
    // The narrow inspector focuses its container when it opens. Give a requested
    // recovery target focus after that layout effect and after the selection renders.
    focusedRequest.current=positionFocus;
    input.focus({preventScroll:true});
    input.scrollIntoView({block:'nearest'});
  },[positionFocus, networkView, inspector.opened, ownerUid, selectedKey]);
  function revealPosition(item) {
    if (!item) return;
    let row;
    try { ({row} = resolvePositionEntry(draft,item,geometry)); }
    catch {
      requestAnimationFrame(()=>panel.current?.querySelector('.bench-held-positions button')?.focus());
      return;
    }
    setRepresentation('path');
    if (item.pathUid==='primary') selectMain(row.index,true);
    else selectArm(item.pathUid,row.index,true);
    inspector.open(document.activeElement);
    setPositionFocus({pathUid:item.pathUid,elementUid:item.elementUid});
  }
  const linkedRevision = edited || saveBlocked ? null : current?.revision_id;
  const selectLayout = useMemo(() => createBenchLayoutSelector(), []);
  const storedLayout = useMemo(() => selectLayout(current?.project), [selectLayout, current?.project]);
  const layout = useMemo(() => selectLayout(draft), [selectLayout, draft]);
  const fullLayout = useMemo(() => ({...layout, network:draft.network ?? null}), [layout, draft.network]);
  const modelChanged = useMemo(() => dirty && !equalValues(layout, storedLayout), [dirty, layout, storedLayout]);
  const baseline = useMemo(() => savedPreview(current?.analysis), [current?.analysis]);
  const previousGrid = Boolean(baseline && !(current.analysis.profile_sampling_version>=2) &&
    [current.project.system, ...(current.project.incident_paths || [])].some(path=>
      path.elements?.some(el=>el.kind==='grin' || el.kind==='thick_lens')));
  const trustedBaseline = previousGrid ? null : baseline;
  const legacyAxes=baseline?.sections?.paths?.find(p=>p.uid===activeRoute?.path.uid)?.axes;
  const missingTraces = routes.some(r=>!baseline?.sections?.paths?.some(trace=>trace.uid===r.path.uid));
  const missingExits = viewingArm && !!armRow && Object.values(legacyAxes || {}).some(axis => !Object.hasOwn(axis, 'exit_radii_mm'));
  const missingSections = draft.observation_planes?.length > 0 && !baseline?.sections?.planes;
  const legacyNetwork = baseline && draft.network?.components?.length > 0 && !baseline.network &&
    !baseline.input_issues?.some(issue=>issue.path?.[0]==='network');
  const replay = missingTraces || missingExits || missingSections || legacyNetwork || previousGrid;
  const needsPreview = modelChanged || !baseline || replay;
  useImperativeHandle(fileActions, () => ({
    inspectNetworkComponent(uid,port) {
      if (!draft.network?.components.some(component => component.uid === uid)) return;
      setRepresentation('network');
      setNetworkSelection({component:uid,port});
      inspector.open(document.activeElement);
      requestAnimationFrame(() => {
        const properties = panel.current?.querySelector('.network-inspector-pane');
        properties?.scrollIntoView({block:'nearest'});
        properties?.focus({preventScroll:true});
      });
    },
    inspectElement(uid,index,focus='inspector',project=draft) {
      const path=uid==='primary' ? project.system : project.incident_paths?.find(p=>p.uid===uid);
      const key=path?.elements[index]?.uid;
      if(!key)return;
      setPathUid(uid);setRepresentation('path');setInspectArm(uid!=='primary');
      if(uid==='primary')select(key);
      else setArmKey(key);
      setPlotTarget({kind:'optic',reveal:true});
      if(focus==='plot'){
        inspector.dismiss();
        requestAnimationFrame(()=>{
          const chart=panel.current?.querySelector('.bench-svg');
          chart?.scrollIntoView({block:'center'});chart?.focus({preventScroll:true});
        });
      } else if(focus){inspector.open(document.activeElement);panel.current?.scrollIntoView({block:'start'});}
    },
    useFit(id) { setLaunchFit({id}); },
    positionDraft(entries,project) {
      const [item] = entries;
      if (entries.length!==1 || networkView || !control || item.pathUid!==ownerUid || item.elementUid!==selectedKey)
        throw Error('还有未应用的元件位置。请回到光路核对输入，或舍弃该项后继续。');
      return applyPositionEntry(project,item,project===draft ? geometry : undefined);
    },
    focusPosition() {
      revealPosition(heldPositions[0]?.item || activeEntry);
    },
  }));
  const showModel = Boolean(current || dirty);
  const selections = useMemo(()=>orderedSelections(layout, ownerUid), [layout, ownerUid]);
  const live = useBenchPreview(caseId, layout, needsPreview && showModel, undefined, current?.revision_id ?? null,
    {model:layout, contextVersion:refreshToken});
  const result = needsPreview ? live.data : baseline;
  const snapshot = benchExportSnapshot({
    draft, revision:current?.revision_id, dirty, pending:unapplied || saveBlocked, result, needsPreview, networkView,
  }, ui);
  const materialReadings=result?.material_indices;
  useEffect(()=>{onMaterialReadings?.(materialReadings);},[materialReadings,onMaterialReadings]);
  const priorInput = live.previous?.system ?? current?.project;
  const priorSystem = priorInput?.system ?? priorInput;
  const priorPath = priorInput?.incident_paths?.find(p=>p.uid===activeRoute?.path.uid);
  const comparableTrain=spatial?sameTableTrain:sameTrain;
  const sameRoute = !activeRoute || (priorPath?.target_uid===activeRoute.path.target_uid && priorPath &&
    priorPath.through_uid===activeRoute.path.through_uid &&
    equalValues(priorPath.shared_interactions,activeRoute.path.shared_interactions) &&
    comparableTrain(priorPath.elements || [], activeRoute.path.elements || []));
  const pendingProfile = !result && !live.error && priorSystem?.mode === draft.system.mode && sameRoute &&
    (!spatial||(isSourceActive(priorSystem)===sourceOn&&priorSystem.wavelength_nm===draft.system.wavelength_nm)) &&
    comparableTrain(priorSystem.elements, draft.system.elements) ? live.previous?.data ?? trustedBaseline : null;
  const armTrace=result?.sections?.paths?.find(p=>p.uid===activeRoute?.path.uid);
  const pathNotes=[...new Set([armTrace?.message,...Object.values(armTrace?.axes || {}).map(a=>a.message)].filter(Boolean))];
  const unconfirmedMirror=activeRoute?.shared.find(({element})=>element.kind==='mirror' &&
    ['', 'legacy_reflect'].includes(mirrorAction(activeRoute.path,element.uid)))?.element;
  function openShared(uid,sharedUid) {
    inspector.dismiss();setPathUid(uid);setOpenRequest({uid,sharedUid});
  }
  const planes = draft.observation_planes || [];
  const planeNames=useMemo(()=>componentLabels(draft.observation_planes || []),[draft.observation_planes]);
  const probe = planes.find(plane => plane.uid === planeUid) || planes[0];
  const tableKey=plotTarget?.kind==='probe' && probe ? 'probe:'+probe.uid :
    plotTarget?.kind==='source' && draft.system.mode==='single_pass' ? 'source' :
    viewingArm ? 'arm:'+ownerUid+':'+(armRow?rowKey(armRow):'source') : 'main:'+selectedKey;
  function pickTableItem(key,item){
    if(item.kind==='probe'&&item.uid)selectProbe(item.uid);
    else if(key==='source'){
      setInspectArm(false);
      setPlotTarget({kind:'source',reveal:true});
    }else if(item.pathUid==='primary')selectMain(item.index,true);
    else selectArm(item.pathUid,item.index??null,true);
  }
  const probeControl = observationControl(probe, positions);
  const sample = result?.sections?.planes?.find(plane => plane.uid === probe?.uid);
  const sampleHost = sample && positions.find(row=>row.element.uid===sample.target_uid);
  const fullLayoutIncomplete=Boolean((result || live.previous?.data || baseline)?.input_issues?.length);
  const t = result?.planes.tangential, s = result?.planes.sagittal;
  const cavity = draft.system.mode !== 'single_pass';
  const status = !positions.length ? '尚无顺序元件' : !result ? live.error ? '预览未完成' : '正在计算' :
    cavity ? cavityStatus(result.planes) : t && s ? mainBeamStatus(draft.system,t,s) : '主光路待补全';
  const radii = viewingArm ? ['tangential','sagittal'].map(axis=>armRow ? armTrace?.axes?.[axis]?.exit_radii_mm?.[armRow.index]
    : (axis==='sagittal' && activeRoute.path.sagittal || activeRoute.path.tangential)?.radius_mm)
    : [t, s].map(p => selected ? p?.radii_mm[selected.index] : null);
  const radiusText = radii.map((radius, index) => {
    if (Number.isFinite(radius)) return fmt(radius * 1000);
    const plane = index === 0 ? t : s;
    if (cavity && !viewingArm && Number.isFinite(plane?.m)) {
      if (plane.marginal) return '临界附近，半径未定';
      if (plane.stable === false) return '无稳定近轴腔模';
      if (draft.system.wavelength_nm == null) return '待补波长';
    }
    return '—';
  });
  const spotMax = Math.max(...radii.map(r => r || 0));
  const focusElement = viewingArm ? armRow?.element : selected?.element;
  const stockObject=findStockObject(inventoryObjects,ownerUid,focusElement?.uid);
  const focusParts = viewingArm ? activeRoute.arm.parts : draft.parts;
  const focusPart = focusParts.find(p=>p.element_index===(viewingArm ? armRow?.index : selected?.index));
  const lockedFields = unlock ? [] : focusPart?.locked_parameters || [];
  function updateSelected(key, value) {
    if (!focusElement || lockedFields.includes(key)) return;
    const path = viewingArm ? activeRoute.path : draft.system;
    const element=withElementParameter(focusElement,key,value,path.wavelength_nm);
    if (element===focusElement) return;
    const index = viewingArm ? armRow.index : selected.index;
    const updated = {...path, elements: path.elements.map((e, i) => i === index ? element : e)};
    onEdit(viewingArm ? {...draft, incident_paths: draft.incident_paths.map(p => p.uid === path.uid ? updated : p)}
      : {...draft, system: updated});
  }
  function writePosition(text) {
    const raw = text === String(control.value) ? null : text;
    let uid = focusElement.uid;
    if (!uid) {
      if (raw == null) return;
      // Pre-ID files gain an identity only in the edited copy. Subsequent
      // reorders and reloads must never bind typed text to a different optic.
      uid = localId();
      updateSelected('uid',uid);
      if (viewingArm) setArmKey(uid); else select(uid);
      requestAnimationFrame(()=>positionInput.current?.focus({preventScroll:true}));
    }
    const row = viewingArm ? armRow : selected;
    onPositionEntry(ownerUid,uid,raw,{
      pathName:viewingArm ? activeRoute.path.name : '主光路', elementName:row.element.name,
      ordinal:row.index + 1, positionMm:control.value,
    });
  }
  const isSource = viewingArm && !armRow;
  const focusZ = viewingArm ? (activeRoute.sourceZ == null ? null : activeRoute.sourceZ + (armRow?.end ?? 0)) : selected?.end;
  const beamName = viewingArm ? activeRoute.path.name : (cavity ? ui('腔模','Cavity mode') : ui('主光束','Main beam'));
  const wavelength = viewingArm ? activeRoute.path.wavelength_nm : draft.system.wavelength_nm;
  const hasPupil=draft.system.elements.some(el=>el.clear_aperture) || activeRoute?.path.elements?.some(el=>el.clear_aperture);
  const insert = (gap=selected,kind=insertKind,depth,incidence,custom) => {
    const optic=custom??benchCatalog[kind];
    const model=optic?.kind==='mirror'&&Number.isFinite(incidence)?{...optic,aoi_deg:incidence}:optic;
    const next = insertOptic(draft, gap.index,model,depth);
    if (next !== draft) {
      onEdit(next);
      setInspectArm(false);
      select(next.system.elements[gap.index + 1].uid);
      setPlotTarget({kind:'optic',reveal:true});
    }
  };
  const fullscreen = async () => {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await panel.current.requestFullscreen(); }
    catch { setScreenError('当前浏览器未进入全屏。可使用浏览器的全屏命令。'); }
  };
  const onAsk = (text,refs) => { inspector.dismiss(); askFromCanvas(text,refs); };
  const leaveCanvas = async action => {
    closeConversation();
    inspector.dismiss();
    if (document.fullscreenElement === panel.current) await document.exitFullscreen();
    action();
  };
  const modeControl = <select aria-label={ui('顺序光路类型','Sequential path type')} disabled={disabled} value={draft.system.mode}
    onChange={event => onModeChange(event.target.value)}>
    {Object.entries(labels).map(([mode,label]) => <option key={mode} value={mode}>{ui(...label)}</option>)}</select>;
  const issues = result?.input_issues || [];
  const visibleIssues = new Set(issues.map(issue => issue.summary));
  const repair = (issue, trigger) => {
    if (issue.path[0] === 'network') {
      setRepresentation('network');
      inspector.open(trigger);
      requestAnimationFrame(() => panel.current?.querySelector('.network-inspector input[aria-label="网络波长 / nm"]')?.focus());
      return;
    }
    if (issue.owner === 'primary' && issue.path[0] === 'wavelength_nm') {
      const field = panel.current?.querySelector('.bench-source');
      if (field) { field.open = true; field.querySelector('input')?.focus(); }
      return;
    }
    if (issue.element_uid) {
      if (issue.owner === 'primary') {
        const row = positions.find(p => p.element.uid === issue.element_uid);
        if (row) selectMain(row.index,true);
      } else selectArm(issue.owner, issue.path[1],true);
    } else setInspectArm(false);
    inspector.open(trigger);
    requestAnimationFrame(() => {
      const fields = panel.current?.querySelector('.bench-inspector');
      const input = issue.element_uid && Array.from(fields?.querySelectorAll('[data-element-field]') || [])
        .find(node => node.dataset.elementField === issue.path.at(-1));
      (input || fields?.querySelector(issue.element_uid ? '.bench-element-fields input' : '.bench-insert select'))?.focus();
    });
  };
  const addPaletteItem = item => {
    if (!item || disabled) return;
    if (item.action === 'custom_source') {
      if (!item.settings || (item.settings.main && !sourceOptions.allowPrimary)) return;
      const result = placeSource(draft,item.settings);
      if (!result) return;
      onEdit(result.project);
      if (result.pathUid) {
        selectArm(result.pathUid,null,true);
      } else {
        savedSourceRef.current = null;
        setInspectArm(false);
        setOpenRequest(null);
        setPlotTarget({kind:'source',reveal:true});
      }
      setPaletteOpen(false);
      return;
    }
    if (item.action === 'attach_pump') {
      if (!item.settings?.target_uid) return;
      const attached = attachFrontPumpArm(draft, item.settings.target_uid, item.settings);
      if (!attached.pathUid) return;
      onEdit(attached.project);
      selectArm(attached.pathUid, null, true);
      setPaletteOpen(false);
      return;
    }
    if (item.action === 'add_probe') {
      const uid = localId();
      const selEl = selected?.element;
      const isSpace = selEl?.kind === 'space' && selEl?.uid;
      const fallbackZ = Number((selected?.start ?? ((positions.at(-1)?.end || 50) / 2)).toFixed(4));
      const nextPlanes = [...(draft.observation_planes || []), {
        uid,
        name: `探测面 ${(draft.observation_planes?.length || 0) + 1}`,
        ...(isSpace
          ? { position_reference: 'element_depth', target_uid: selEl.uid, depth_mm: Number(((selEl.length_mm || 0) / 2).toFixed(4)) }
          : { position_reference: 'fixed_z', z_mm: Math.max(0, fallbackZ) }),
      }];
      onEdit({ ...draft, observation_planes: nextPlanes });
      selectProbe(uid);
      setPaletteOpen(false);
      return;
    }
    if (item.action === 'insert_combo' && item.buildElements) {
      setPlotTarget({kind:'optic',reveal:true});
      let next = appendElementGroup(draft, item.buildElements());
      if (draft.system.elements.length === 0 && draft.system.mode === 'single_pass') {
        next = { ...next, system: { ...next.system, elements: [freeSpace('入射自由空间', 40), ...next.system.elements, freeSpace('出射自由空间', 80)] } };
      }
      setInspectArm(false);
      setOpenRequest(null);
      onEdit(next);
      setPaletteOpen(false);
      return;
    }
    const spec = palettePrescription(item, benchCatalog);
    if (!spec) return;
    const {project:next,uid:addedUid}=placeOnBench(draft,spec,{gap:isAirGap(spec)});
    if(!addedUid)return;
    setInspectArm(false);
    setOpenRequest(null);
    select(addedUid);
    setPlotTarget({ kind: 'optic', reveal: true });
    onEdit(next);
    setPaletteOpen(false);
  };

  const applyTemplate = tpl => {
    if (!tpl || disabled) return;
    const built = tpl.build();
    savedSourceRef.current = null;
    setPlotTarget({kind:'optic',reveal:true});
    setInspectArm(false);
    setOpenRequest(null);
    select(built.system.elements[0]?.uid || null);
    setPaletteOpen(false);
    onEdit(built);
  };

  const insertSavedGroup = group => {
    if (!group?.elements?.length || disabled) return;
    setPlotTarget({kind:'optic',reveal:true});
    const next = appendElementGroup(draft, group.elements);
    setInspectArm(false);
    setOpenRequest(null);
    onEdit(next);
    setPaletteOpen(false);
  };

  const applyScanPoint = updates => {
    if (!Array.isArray(updates) || !updates.length || disabled) return false;
    let elements = [...draft.system.elements];
    let changed = false;
    let firstUpdatedUid = null;
    for (const u of updates) {
      const idx = u.element_index;
      if (idx == null || !elements[idx] || !Number.isFinite(u.value)) continue;
      const val = Number(u.value.toPrecision(6));
      const before = elements[idx];
      if (String(u.parameter || '').startsWith('parameters.') && elements[idx].prescription) {
        const subKey = u.parameter.slice('parameters.'.length);
        elements[idx] = {
          ...elements[idx],
          prescription: {
            ...elements[idx].prescription,
            parameters: { ...(elements[idx].prescription.parameters || {}), [subKey]: val },
          },
        };
      } else {
        elements[idx] = withElementParameter(elements[idx], u.parameter, val, draft.system.wavelength_nm);
      }
      if (elements[idx] !== before) {
        changed = true;
        if (!firstUpdatedUid && elements[idx].uid) firstUpdatedUid = elements[idx].uid;
      }
    }
    if (!changed) return false;
    if (firstUpdatedUid && !viewingArm) select(firstUpdatedUid);
    onEdit({ ...draft, system: { ...draft.system, elements } });
    return true;
  };

  const firstShift = !viewingArm && selected?.index === 0 && !control ? firstElementShiftControl(draft, positions) : null;

  const recentFile = !showModel && files?.reduce((recent,file)=>!recent || file.id>recent.id ? file : recent,null);
  const source = draft.system.source;
  const sourceRadius = source ? source.tangential.radius_mm : draft.system.input_radius_mm;
  const focusMissingSource = () => {
    const fields = panel.current?.querySelector('.bench-source');
    if (!fields || !source) return;
    fields.open = true;
    const independentS = !t?.message && s?.message && source.sagittal;
    const axis = independentS || source.tangential, name = independentS ? 'S' : 'T';
    const quantity = axis.radius_mm == null ? ui('输入半径 / mm','Input radius / mm') : axis.m2 == null ? 'M²'
      : axis.wavefront==='curved' ? ui('波前 R / mm','Wavefront R / mm') : ui('波前','Wavefront');
    fields.querySelector(`[aria-label="${ui('画布主光路 ','Main path ')}${name} ${quantity}"]`)?.focus();
  };
  const showInput=spatial && tableKey==='source';
  const showProbe=spatial && probe && plotTarget?.kind==='probe';
  const sourceControls = <details className="bench-source" open={showInput || undefined}><summary>{cavity ? ui('腔模波长','Cavity mode wavelength') : ui('主光束参数','Main beam settings')} · {fmt(draft.system.wavelength_nm)} nm
    {!cavity && (source?.sagittal ? ` · T ${fmt(sourceRadius)} / S ${fmt(source.sagittal.radius_mm)} mm`
      : sourceRadius == null ? ui(' · 待补入射半径',' · Input radius missing') : ui(' · 入射半径 ',' · Input radius ')+fmt(sourceRadius)+' mm')}</summary>
    <fieldset className="bench-parameter-grid" disabled={disabled}>
      <SystemBeamFields system={draft.system} prefix={ui('画布主光路 ','Main path ')} change={system=>onEdit(changeMainBeam(draft,system))}/>
      {!cavity && <Quantity label={ui('主光源功率 / W','Main source power / W')} value={draft.single_pass_power?.input_w}
        change={input_w=>onEdit({...draft,single_pass_power:{wavelength_nm:draft.system.wavelength_nm,stages:[],...draft.single_pass_power,input_w}})}/>}
    </fieldset>
    {!cavity && !source && draft.system.input_curvature_mm == null && <p className="bench-hint">{ui('入射面按束腰计算。','The entrance plane is treated as a waist.')}</p>}
    {!cavity && source && [[t,'T'],[s,'S']].map(([axis,label])=>axis?.message &&
      <p key={label} className="bench-hint">{label} · {axis.message}</p>)}
    {positions.length>0 && <button type="button" className="btn btn-secondary" onClick={()=>setLaunchFit(prev=>({id:null, seq:(prev?.seq||0)+1}))}>{ui('从实测拟合接入光束','Launch beam from measurements')}</button>}
  </details>;
  return <CanvasScope kind="project" version={current?.revision_id} snapshot={current?.project} dirty={edited||saveBlocked}>
  <section ref={panel} tabIndex={-1} className="optical-bench" aria-label={ui('交互光路工作台','Interactive optical bench')}
    onKeyDown={event=>{
      if(disabled || networkView || event.defaultPrevented || event.altKey ||
        event.target.closest('input,textarea,select,[contenteditable="true"],.wb-conversation,.lab-viewport')||
        (spatial && (tableKey==='source'||plotTarget?.kind==='probe')))return;
      const index=viewingArm?armRow?.index:selected?.index;
      if((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='d' && !viewingArm && index!=null){
        event.preventDefault();
        const next=duplicateOptic(draft, index);
        if(next!==draft){
          const added=next.system.elements[index+1];
          if(added)select(added.uid);
          onEdit(next);
        }
        return;
      }
      if(event.ctrlKey || event.metaKey || index==null)return;
      if(['Delete','Backspace'].includes(event.key)){
        event.preventDefault();
        const plan=elementRemoval(draft,index,ownerUid,unlock);
        if(plan && !plan.blockers.length && !plan.group){
          const next=removeOptic(draft,index,{pathUid:ownerUid,unlocked:unlock,geometry:plan.canKeep?'keep':'close'});
          if(next!==draft)onEdit(next);
        }
      }else if(control && ['ArrowLeft','ArrowRight'].includes(event.key)){
        event.preventDefault();
        const delta=(event.key==='ArrowRight'?1:-1)*(event.shiftKey?10:1);
        const z=Math.min(control.max,Math.max(control.min,control.value+delta));
        onEdit((viewingArm?moveIncidentElement:moveAlongAxis)(draft,control,z));
      }
    }}
    onFocusCapture={event=>{
      if (conversationOpen && (event.target.closest('.bench-tool-body') ||
          (window.matchMedia('(max-width: 760px)').matches && event.target.closest('[data-docked]')))) closeConversation();
    }}>
    <div className="bench-toolbar"><header className="bench-head"><div className="bench-heading">
      {!networkView ? <LabViewSwitch view={view} onChange={setView}/> : <h2>{ui('端口网络','Port network')}</h2>}
      <span className="bench-version">{current
      ? <button type="button" className="bench-quantity" title={'查看并引用已存版本 #' + current.revision_id + ' 的数据'} onClick={()=>leaveCanvas(()=>onUseQuantity({
          revision_id:current.revision_id, label:current.project.title
        }))}>{ui('引用数据','Revision data')} #{current.revision_id}</button>
      : full && (dirty ? ui('光路草稿','Path draft') : ui('空白光路','Empty path'))}{full && dirty && ui(' · 有未保存修改',' · Unsaved changes')}{unapplied && ui(' · 输入的位置待应用',' · Position edit pending')}</span>
      {studyOrigin?.run_id && <span className="bench-version">画布显示工程基础分析 · <button type="button" className="bench-quantity"
        title={studyOrigin.method_title || '查看原方法、输入和计算结果'} onClick={()=>leaveCanvas(()=>onOpenStudy(studyOrigin.run_id))}>原计算 #{studyOrigin.run_id}</button></span>}
      {full && <button type="button" className="btn btn-secondary bench-agent" onClick={()=>{
        inspector.dismiss();
        if (conversationOpen) closeConversation(); else openConversation();
      }} aria-expanded={conversationOpen} aria-controls="bench-conversation"
        aria-label={conversationOpen?ui(`收起 ${assistantName} 对话`,`Close ${assistantName} chat`):ui(`打开 ${assistantName} 对话`,`Open ${assistantName} chat`)}>{assistantName}</button>}
      </div><div className="bench-actions">
      {networkView && <button type="button" className="btn btn-secondary" onClick={()=>{inspector.dismiss();setRepresentation('path');}}>{ui('← 返回顺序光路','← Back to path')}</button>}
      {!networkView && positions.length>0 && <button type="button" className="btn btn-secondary bench-palette-toggle" aria-expanded={Boolean(paletteOpen)} disabled={disabled} onClick={()=>togglePalette()}>{ui('＋ 器件与模板','＋ Optics & Templates')}</button>}
      <BenchIcon icon="undo" label={ui('撤销','Undo')} onClick={onUndo} disabled={disabled || !canUndo}
        aria-keyshortcuts="Control+Z Meta+Z" title={[ui('撤销','Undo'),undoLabel,'(Ctrl / ⌘ Z)'].filter(Boolean).join(' ')}/>
      <BenchIcon icon="redo" label={ui('重做','Redo')} onClick={onRedo} disabled={disabled || !canRedo}
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" title={[ui('重做','Redo'),redoLabel,'(Ctrl / ⌘ Shift Z)'].filter(Boolean).join(' ')}/>
      {document.fullscreenEnabled && <BenchIcon icon={full?'restore':'expand'} onClick={fullscreen} label={full?ui('退出全屏','Exit full screen'):ui('全屏','Full screen')}/>}
      {positions.length>0 && <BenchTools>
      {!networkView && <button type="button" className="btn btn-secondary"
        disabled={disabled || (sourceOptions.pathLimit && !sourceOptions.allowPrimary)}
        onClick={()=>togglePalette(true,true)}>{ui('＋ 添加光源','＋ Add light source')}</button>}
      <button type="button" className="btn btn-secondary" disabled={disabled||!positions.length} aria-expanded={scanOpen && positions.length > 0} onClick={()=>toggleScan()}>{ui('参数扫描','Scan')}</button>
        <button type="button" className="btn btn-secondary" disabled={disabled||!positions.length} title={ui('将当前实验台作为第 1 级，核对后创建并保存独立链路','Review this bench as Stage 1 before saving a new chain')} onClick={onPromote}>{ui('▶ 多级链路','▶ Multi-Stage')}</button>
      </BenchTools>}
      <ExportHub
        disabled={!snapshot.hasContent}
        filenameBase={`beamweft-bench-case${caseId}-${snapshot.tag}`}
        getSvg={() => snapshot.getDiagram(panel.current)}
        source={snapshot.source}
        bomRows={snapshot.bomRows}
        jsonPayload={() => draft}
        reportBuilder={(svgEl) => {
          const totalLen = positions.at(-1)?.end;
          return {
            title: draft.title || ui('单段光学工程', 'Optical Path Design'),
            subtitle: snapshot.source + ' · ' + (snapshot.networkReport?.subtitle ?? `${draft.system.mode} · λ = ${draft.system.wavelength_nm ?? '—'} nm`),
            svgElement: svgEl,
            kpis: snapshot.networkReport?.kpis ?? [
              { label: ui('波长', 'Wavelength'), value: draft.system.wavelength_nm != null ? `${draft.system.wavelength_nm} nm` : '—' },
              { label: ui('总光路长度', 'Total axial length'), value: Number.isFinite(totalLen) ? `${totalLen.toFixed(2)} mm` : '—' },
              { label: ui('元件数', 'Elements'), value: String(positions.length) },
              { label: ui('当前状态', 'Status'), value: snapshot.analysis ? ui(status, statusEnglish[status]) : ui('无当前读数', 'No current readings') },
            ],
            bomRows: snapshot.bomRows,
          };
        }}
      />
      <button className="btn btn-primary" disabled={disabled || saveBlocked || !edited} onClick={onSave}>{current?.model_kind === 'draft' ? ui('保存方案版本','Save variant revision') : current ? ui('保存工程版本','Save project revision') : ui('保存首个版本','Save first revision')}</button>
    </div></header>
    <ProjectVariants caseId={caseId} current={current} headId={versions[0]?.id} dirty={edited} disabled={disabled || saveBlocked} forkDisabled={disabled || forkBlocked}
      draft={draft} readWorkingDraft={readWorkingDraft} pending={unapplied || saveBlocked}
      refreshToken={refreshToken} onFork={onFork} onOpen={onOpenVersion} onAsk={onAsk} onAdopting={onAdopting}/>
    <ComponentLibrary key={caseId} caseId={caseId} current={current} draft={draft} selectedUid={focusElement?.uid} selectedPathUid={ownerUid}
      networkView={networkView} networkSelection={networkSelection} dirty={edited} disabled={disabled || saveBlocked || unapplied} isLatest={isLatest}
      onPlace={async (args,network)=>{
        const result=await onPlace(args);
        const instance=result.instance_uid;
        setRepresentation(network?'network':'path');
        if(network)setNetworkSelection({instance});
        else {
          const pathUid=args.path_uid || 'primary';
          const path=pathUid==='primary' ? result.project.system : result.project.incident_paths.find(p=>p.uid===pathUid);
          const optic=path?.elements.find(el=>el.component_origin?.instance_uid===instance);
          setPathUid(pathUid);setInspectArm(pathUid!=='primary');setOpenRequest(null);
          if(pathUid==='primary')select(optic?.uid);else setArmKey(optic?.uid);
          setPlotTarget({kind:'optic',reveal:true});
        }
        return instance;
      }}/></div>
    {paletteOpen && !networkView && positions.length>0 && (
      <section ref={paletteDrawerRef} className="draft-scan-drawer bench-palette-drawer" aria-label={ui('光学器件与模板库','Optics and template catalog')}>
        <header className="draft-scan-header">
          <div className="draft-scan-title"><strong>{ui('光学器件库、整机模板与常用组合','Optical Devices, System Templates & Reusable Modules')}</strong></div>
          <button type="button" className="draft-scan-close" aria-label={ui('关闭器件库','Close catalog')} onClick={()=>setPaletteOpen(false)}>×</button>
        </header>
        {paletteOpen==='source' ? <CustomSourceForm key={sourceJoin || 'main'} selected={sourceJoin || selected?.element.uid}
          elements={draft.system.elements} preferBranch={Boolean(sourceJoin)} defaultWave={draft.system.wavelength_nm}
          {...sourceOptions} disabled={disabled} onCancel={()=>setPaletteOpen(false)}
          onAdd={settings=>addPaletteItem({action:'custom_source',settings})}/> : <OpticCatalogPalette
          mode="bench"
          disabled={disabled}
          currentElements={draft.system.elements}
          wavelengthNm={draft.system.wavelength_nm}
          presets={benchCatalog} models={catalog.models}
          sourceTarget={selected?.element.uid}
          {...sourceOptions}
          onSelectItem={addPaletteItem}
          onApplyTemplate={applyTemplate}
          onInsertCustomGroup={insertSavedGroup}
        />}
      </section>
    )}
    {scanOpen && positions.length > 0 && <DraftScan key={JSON.stringify(draft.system.elements.map(e=>[e.uid,e.kind]))} caseId={caseId} catalog={catalog}
      project={draft} readProject={()=>readWorkingDraft?.().project??draft} onApplyPoint={applyScanPoint} onClose={()=>setScanOpen(false)}/>}
    <div className="bench-workarea" data-conversation={conversationOpen || undefined}><div className="bench-optics">
    <ActivityRail/>
    {draftFeedback}
    {!networkView && <BenchRevisionDelta current={current} dirty={edited} onSelect={pickTableItem}/>}
    {networkInputStatus && <p role="status" className="bench-hint" data-network-input-status>{networkInputStatus}
      {' '}<button type="button" className="bench-text-btn" onClick={()=>setNetworkInputStatus('')}>{ui('关闭提示','Dismiss')}</button></p>}
    {heldPositions.length>0 && <section className="bench-held-positions" aria-label="待核对的位置输入">
      <strong>待应用的位置</strong>
      <ul>{heldPositions.map(({item,name,control:heldControl,issue})=><li key={JSON.stringify([item.pathUid,item.elementUid])}>
        <span>{issue || name} · {item.text.trim() ? <>输入「<bdi>{item.text}</bdi>」</> : '输入为空'}
          {heldControl && ' · 已应用 '+positionText(heldControl.value)+' mm'}</span>
        {!issue && <button type="button" className="bench-text-btn" onClick={()=>revealPosition(item)}>回到此位置</button>}
        <button type="button" className="bench-text-btn" disabled={disabled} onClick={()=>onPositionEntry(item.pathUid,item.elementUid,null)}>舍弃此输入</button>
      </li>)}</ul>
    </section>}
    {launchFit && <MeasuredLaunch key={String(launchFit.id)+'/'+current?.revision_id} caseId={caseId} fitId={launchFit.id} focusSeq={launchFit.seq || 0}
      current={current} dirty={dirty || saveBlocked || unapplied} disabled={disabled} onClose={()=>setLaunchFit(null)}
      onOpenFiles={openFiles ? ()=>leaveCanvas(()=>openFiles()) : undefined}
      onBind={async request=>{
        const saved=await onMeasuredLaunch(request);
        setPathUid(saved.launch_path_uid);setInspectArm(saved.launch_path_uid !== 'primary');setArmKey(null);
        setRepresentation('path');setLaunchFit(null);
      }}/>}
    {networkView ? <NetworkBench inspector={inspector} devices={catalog.devices} caseId={caseId} liveStudies={liveStudies} layout={fullLayout} opticalLayout={layout} project={draft} result={result} disabled={disabled} onEdit={onEdit} beginGesture={beginGesture} notifyInput={setNetworkInputStatus}
      selection={networkSelection} setSelection={setNetworkSelection}
      openReference={({pathUid,scope,elementUid,planeUid:sourcePlane})=>{
        inspector.dismiss();
        if(pathUid!=='primary')setPathUid(pathUid);
        if(scope==='arm'){
          const arm=routes.find(r=>r.path.uid===pathUid);
          if(arm)selectArm(pathUid,arm.rows.findIndex(r=>r.element.uid===elementUid),true);
        } else {
          const row=positions.find(r=>r.element.uid===elementUid);
          if(row)selectMain(row.index,true);
        }
        if(sourcePlane)selectProbe(sourcePlane);
        setRepresentation('path');
      }}
      revision={linkedRevision} previewRevision={current?.revision_id ?? null} onUseQuantity={item=>leaveCanvas(()=>onUseQuantity(item))}
      error={live.error} onRetry={live.retry} onAsk={(focus,port)=>onAsk('关于当前端口光路'+focus+'，',
        {project_revision_id:linkedRevision, project_objects:port ? [port] : [], followCanvas:!port && !linkedRevision})}/> : !positions.length ? <div className="bench-empty-path" id="current-optical-canvas" tabIndex={-1} role="group" aria-label="空白光路">
      {spatial?<LabViewport project={draft} blank={!sourceOn || cavity} onReturn={()=>setView('2d')}/>:
        <div className="bench-empty-axis" role="img" aria-label="空白光路的轴向坐标，起点为零，向右为正">
          <span>z = 0</span><i aria-hidden="true"/><span>+z</span></div>}
      <div className="bench-first-optic bench-launchpad">
        <div className="bench-launchpad-head">
          <h3>{ui('从器件或模板开始','Start with an optic or a template')}</h3>
          <div className="bench-launchpad-meta">{modeControl}</div>
        </div>
        <OpticCatalogPalette
          mode="bench"
          disabled={disabled}
          currentElements={draft.system.elements}
          wavelengthNm={draft.system.wavelength_nm}
          presets={benchCatalog} models={catalog.models}
          {...sourceOptions}
          onSelectItem={addPaletteItem}
          onApplyTemplate={applyTemplate}
          onInsertCustomGroup={insertSavedGroup}
        />
        {!showModel && recentFile && <button type="button" className="bench-text-btn" onClick={() => openFiles(recentFile?.id)}>{ui('查看最近实验原件 · ','View latest original · ')}{recentFile.relative_path || recentFile.filename}</button>}
      </div></div> : <><div className="bench-content"><div className="bench-diagram">
      <div className="bench-caption">
        <strong>{modeControl} · {draft.system.wavelength_nm == null ? ui('波长待补','Need λ') : fmt(draft.system.wavelength_nm)+' nm'}</strong>
        {!cavity && <button type="button" className={'source-power-toggle' + (sourceOn ? ' is-on' : '')} disabled={disabled} aria-pressed={sourceOn}
          title={sourceOn ? ui('点击关闭主光源','Turn main laser source off') : ui('点击开启主光源发光','Turn main laser source on')}
          onClick={toggleSourcePower}>
          <i className="source-power-dot" aria-hidden="true"/>{sourceOn ? ui('光源 ON','Source ON') : ui('光源 OFF','Source OFF')}
        </button>}
        {!spatial && <label className="bench-projection">{ui('视图','View')} <select aria-label={ui('光路图纵轴','Optical plot Y axis')} value={projection} onChange={e=>setProjection(e.target.value)}>
          <option value="width">{ui('束宽包络','Beam envelope')}</option>
          <option value="tangential">{ui('光轴 · T','Axis · T')}</option>
          <option value="sagittal">{ui('光轴 · S','Axis · S')}</option>
        </select></label>}
        <span className="bench-state" role="status" data-calculation={live.error?'error':!result?'waiting':'ready'} data-state={activeEntry?'位置待应用':status}>
          {result && <span className="bench-state-source">{needsPreview ? modelChanged || !current ? ui('草稿复算','Draft calculation') : ui('按已存参数复算','Recomputed from saved settings') : ui('已存计算','Saved calculation')}</span>}
          {activeEntry && (ui('已应用位置 ','Applied position ')+positionText(control.value)+' mm · ')}{pendingProfile ? ui('正在复算 · 淡线为上一次计算','Recalculating · faded lines are previous results') :
          !cavity && source && (t?.message || s?.message) ? <button type="button" className="bench-quantity"
            onClick={focusMissingSource}>{ui(status,statusEnglish[status])} ↗</button> : ui(status,statusEnglish[status])}{hasPupil && ui(' · 无限孔径参考曲线',' · Infinite-aperture reference')}{activeEntry && ui(' · 新位置待应用',' · Position edit pending')}</span>
        <InspectorToggle inspector={inspector} label={ui('所选元件属性','Element properties')}/></div>
      {needsPreview && live.error && <div role="alert" className="wb-error">{ui('无法计算当前参数。','Could not calculate with the current settings. ')}{live.error} <button className="btn btn-secondary" onClick={live.retry}>{ui('重算预览','Recalculate preview')}</button></div>}
      {!!issues.length && <details className="bench-input-issues" open={issues.length <= 3}>
        <summary>{ui('待补的模型信息','Missing model inputs')} · {issues.length}</summary>
        {issues.map((issue,i)=><button type="button" key={issue.owner+':'+i} onClick={e=>repair(issue,e.currentTarget)}>{issue.summary || issue.message} ↗</button>)}
      </details>}
      {previousGrid && <small className="bench-hint">当前画布重新计算介质内部的束宽。版本 #{current.revision_id} 的原始采样保存在分析记录中。</small>}
      <ProfileLimits planes={result?.planes} arm={armTrace?.axes} beamName={cavity?'腔模':'主光束'} branchName={activeRoute?.path.name}/>
      <PathOrigin system={draft.system} route={activeRoute}/>
      <div id="current-optical-canvas" tabIndex={-1} role="group" aria-label={ui('光路图','Optical path plot')}>
      {spatial && <LabViewport project={draft} analysis={result||pendingProfile} stale={!!pendingProfile} selectedKey={tableKey}
        pathUid={activeRoute?.path.uid} onSelect={pickTableItem} {...labActions} onReturn={()=>setView('2d')}
        placement={!disabled && !unapplied && positions.length<=78 ? {catalog:benchCatalog,models:catalog.models,positions,insert}:null}/>}
      <div className="lab-plot-plane" hidden={spatial}>
      <div className="bench-plot-scroll"><BeamBenchPlot key={caseId} project={draft} positions={positions} activeIndex={viewingArm?null:selected?.index} onSelect={selectMain}
        onInspect={inspector.open} plotTarget={plotTarget} onSelectProbe={()=>setPlotTarget({kind:'probe',reveal:false})}
        readoutZ={focusZ} awaiting={!result && (live.error?ui('当前参数未算出读数','No reading for the current settings'):ui('等待当前参数的计算结果','Waiting for calculation'))}
        result={result} previous={pendingProfile} projection={projection} saved={compare && modelChanged && trustedBaseline?.mode === draft.system.mode ? trustedBaseline : null} disabled={disabled} beginGesture={beginGesture}
        probe={probe} probeControl={probeControl} probeSample={sample} onEdit={onEdit} routes={routes} activeRoute={activeRoute}
        readings={compare && baseline?.mode === draft.system.mode ? routeReadings : []}
        onOpenReading={r=>leaveCanvas(()=>openFiles(r.attachment_id))}
        armSelection={viewingArm?{uid:ownerUid,index:armRow?.index}:null} onSelectArm={selectArm} /></div>
      <div className="bench-legend"><span>{engineering?ui('粗线为束心，细线为束心两侧各一个半径','Thick line: beam center. Thin lines: one radius on either side.'):ui('T 切向 · S 弧矢 · ± 光束半径','T tangential · S sagittal · ± beam radius')}</span>
        {compare && modelChanged && trustedBaseline?.mode===draft.system.mode && <span>{ui('灰色点线为已存版本','Gray dotted lines: saved revision')} #{current.revision_id}</span>}
        {!engineering && (t?.profile?.length>1 || armTrace?.axes?.tangential?.profile?.length>1) && <span>{ui('浅色填充 · T 向包络','Light fill · T envelope')}</span>}
        {!cavity && [t,s].some(axis=>axis?.width_basis && axis.width_basis!=='gaussian') &&
          <span>主光束宽度 · T {radiusBasisLabels[t?.width_basis] || '待定'} / S {radiusBasisLabels[s?.width_basis] || '待定'}</span>}
        {baseline?.mode === draft.system.mode && (routeReadings.length > 0 || trustedBaseline?.planes.tangential?.profile?.length > 0) && <label><input type="checkbox" checked={compare} onChange={e => setCompare(e.target.checked)} />
          {routeReadings.length ? `${previousGrid?ui('实测','Measured'):ui('基线与实测','Baseline & measured')} · ${ui('工程','Rev')} #${current.revision_id} (${routeReadings.length})` : ui('叠加已存基线','Overlay saved baseline')}</label>}</div>
      {!engineering && offsetInView && <p className="bench-hint">当前束宽按各自束心对齐。选择工程光轴可查看已登记的偏移与指向。</p>}
      {engineering && result && <div className="bench-center-readout" aria-label="工程光轴束心读数">
        <CenterReadout name={cavity?'腔模':'主光束'} plane={result.planes?.[projection] ?? result.primary_center_axes?.[projection]}/>
        {activeRoute && <CenterReadout name={activeRoute.path.name} plane={armTrace?.axes?.[projection]}/>}
      </div>}
      {!engineering && observed.length > 0 && compare && baseline?.mode === draft.system.mode && <p className="bench-hint">○ 实测 T 半径 / □ 实测 S 半径。点选读数可打开原件。
        {dirty && ' 点位保留采集版本的坐标，虚线基线对应当时的光路。'}</p>}
      {engineering && compare && routeReadings.length>0 && <p className="bench-hint">实测宽度保留在图下的轴向位置。切换到束宽可比较已登记的半径。</p>}
      {!engineering && compare && routeReadings.length>observed.length && <p className="bench-hint">{routeReadings.length-observed.length} 条原始读数无法直接叠加为半径。展开观察面下的「实验读数」可核对波长、宽度约定与登记条件。</p>}
      </div></div>
      {beamReadings.error && <p role="alert" className="wb-error">实测读数读取失败。{beamReadings.error} <button type="button" onClick={beamReadings.refresh}>重读实测</button></p>}
      {activeRoute && <p className="bench-hint">{!spatial && ui('支路按展开距离对齐，菱形标出接入位置。','Incident path in unfolded coordinates. A diamond marks the join.')}
        {unconfirmedMirror && <button type="button" className="bench-text-btn" onClick={()=>openShared(activeRoute.path.uid,unconfirmedMirror.uid)}>
          {unconfirmedMirror.name} · {actionLabel(activeRoute.path,unconfirmedMirror)} ↘</button>}
        {pathNotes.map(n=><span key={n}> {activeRoute.path.name} · {n}</span>)}</p>}
      {cavity && (Number.isFinite(t?.m) || Number.isFinite(s?.m)) && <p className="bench-hint">{ui('稳区指标 (A+D)/2 · ','Stability (A+D)/2 · ')}T {halfTraceReading(t,ui)} · S {halfTraceReading(s,ui)}{status==='存在失稳平面' ? ui(' · 存在失稳平面',' · Unstable plane') : ''}</p>}
      {!cavity && [t,s].some(axis=>Number.isFinite(axis?.collimated_focus_from_exit_mm)) &&
        <p className="bench-hint">平行入射的几何焦点，距末端面 · T {fmt(t?.collimated_focus_from_exit_mm)} mm · S {fmt(s?.collimated_focus_from_exit_mm)} mm。正值向下游。</p>}
      {probe && <div className="bench-probe" aria-label={ui('光路图观察面','Optical observation plane')}>
        <label>{ui('观察面','Observation plane')} <select aria-label={ui('图中观察面','Plot observation plane')} title={planeNames.get(probe.uid)} value={probe.uid} onChange={e=>selectProbe(e.target.value)}>
          {planes.map(p=><option value={p.uid} key={p.uid}>{planeNames.get(p.uid)}</option>)}</select></label>
        <button type="button" className="bench-text-btn" title={ui('在光路图中定位观察面 ','Locate observation plane ')+probe.name} onClick={()=>selectProbe(probe.uid)}>
          {probe.position_reference==='fixed_z'?ui('固定','Fixed'):ui('随元件','Relative')} · {Number.isFinite(sample?.z_mm)
          ? ui('取样位置 z = ','Sample z = ')+positionText(sample.z_mm)+' mm'
          : Number.isFinite(probeControl?.value) ? ui('登记位置 z = ','Registered z = ')+positionText(probeControl.value)+' mm' : ui('待定位','Unplaced')}
          {activeRoute && sampleHost && Number.isFinite(sample.depth_mm) && <small className="probe-depth">
            {ui('距','From ')}{sampleHost.element.name}{ui('入口 ',' entrance ')}{fmt(sample.depth_mm)} mm</small>}</button>
        <button type="button" className="bench-text-btn" onClick={()=>onAsk('关于观察面「'+planeNames.get(probe.uid)+'」：\n',
          {project_revision_id:linkedRevision,project_objects:[{plane_uid:probe.uid,
            ...(sample?.beams?.some(b=>b.uid===activeRoute?.path.uid) && {beam_uid:activeRoute.path.uid})}]})}>
          {ui(`引用观察面问 ${assistantName} →`,`Ask ${assistantName} about plane →`)}</button>
        <ProbeReadings beams={sample?.beams} paths={draft.incident_paths || []} branchUid={activeRoute?.path.uid} cavity={cavity}/>
        <StationCenterComparison key={[caseId,linkedRevision,probe.uid].join('/')} caseId={caseId} revision={linkedRevision}
          plane={probe} initialBeam={ownerUid} refreshToken={[refreshToken,savedStudyId].join('/')}
          files={files} onOpenFile={id=>leaveCanvas(()=>openFiles(id))}
          onOpenStudy={id=>leaveCanvas(()=>onOpenStudy(id))} onMethod={method=>leaveCanvas(()=>onUseQuantity({method}))}/>
        {!result && needsPreview && !live.error && <span>正在计算此面的光束半径…</span>}
        {sample?.message && <span role="status">{sample.message}</span>}
      </div>}
      <LiveLayoutStudy caseId={caseId} methods={liveStudies} layout={fullLayout} opticalLayout={layout} selections={selections}
        revision={linkedRevision} previewRevision={current?.revision_id ?? null} disabled={disabled} onOpenStudy={onOpenStudy && (id=>leaveCanvas(()=>onOpenStudy(id)))}
        selectedPlane={fullLayoutIncomplete ? probe?.uid : null} sections={result?.sections}/>
      {!(spatial && tableKey==='source') && sourceControls}
    </div><aside className="bench-inspector" aria-label={ui('光学元件属性','Optical element properties')} {...inspector.props}>
      <InspectorHeading inspector={inspector} title={showInput?ui('输入面','Input plane'):showProbe?probe.name:focusElement?.name || ui('光源','Source')}/>
      {showInput?sourceControls:showProbe?<><h3>{probe.name}</h3>
        <p>{ui('观察面','Observation plane')} · z {fmtZ(probeControl?.value)} mm</p>
        <ProbeReadings beams={sample?.beams} paths={draft.incident_paths || []} branchUid={activeRoute?.path.uid} cavity={cavity}/></>:<>
      {routes.length>0 && <label>{ui('查看光路','Active path')}<select aria-label={ui('查看光路','Active path')} value={ownerUid} onChange={e=>e.target.value==='primary'?selectMain(selected.index,true):selectArm(e.target.value,null,true)}>
        <option value="primary">{cavity?ui('主光路 · 谐振腔','Main path · Resonator'):ui('主光路','Main path')}</option>{routes.map(r=><option key={r.path.uid} value={r.path.uid}>{r.path.name}</option>)}</select></label>}
      {viewingArm ? <label>{ui('观察元件','Inspect component')}<select aria-label={ui('入射支路上的元件','Incident path element')} value={armRow?.index??'source'} onChange={e=>selectArm(ownerUid,e.target.value==='source'?null:Number(e.target.value),true)}>
        <option value="source">{ui('光源','Source')}</option>{activeRoute.rows.map(r=><option key={rowKey(r)} value={r.index}>{r.index+1} · {r.element.name}</option>)}</select></label> :
      <label>{ui('观察元件','Inspect component')}<select aria-label={ui('光路上的元件','Optical path element')} value={selected?.index ?? ''} onChange={e => selectMain(Number(e.target.value),true)}>
        {positions.map(p => <option key={p.element.uid || p.index} value={p.index}>{p.index + 1} · {p.element.name}</option>)}</select></label>}
      {viewingArm && !armRow && ['tangential','sagittal'].map(axis=>{
        const origin=activeRoute.path[axis]?.fit_origin;
        return origin && <p className="bench-hint" key={axis}>{axis==='tangential'?'T':'S'} 向源自拟合 #{origin.study_id}
          （原 {origin.measured_axis} 向，z = {origin.coordinate_mm} mm）。{origin.warnings.join(' ')}</p>;
      })}
      {selected && <>
        {control ? <PositionEntry key={'position:'+ownerUid+':'+selectedKey} control={control} entry={entry} pending={Boolean(activeEntry)} inputRef={positionInput} disabled={disabled}
          onEntry={writePosition}
          onApply={z => { writePosition(null); onEdit((viewingArm?moveIncidentElement:moveAlongAxis)(draft, control, z)); }} /> :
          firstShift ? (
            <div className="bench-position-compact">
              <ScrubNumber
                label={ui('首镜距下个元件 / mm','Distance to next optic / mm')}
                accessibleName={ui('首镜距下个元件 / mm','Distance from first element / mm')}
                value={Number(firstShift.value.toFixed(4))}
                min={0}
                max={firstShift.max}
                step={0.5}
                disabled={disabled}
                onChange={next => { if (Number.isFinite(next)) onEdit(shiftFirstElementGap(draft, firstShift, next)); }}
              />
            </div>
          ) :
          viewingArm ? <p className="bench-hint">{activeRoute.entrance?'接入 '+activeRoute.entrance.element.name+' · z = '+fmtZ(activeRoute.entrance.start)+' mm':'入口待绑定'}</p>
          : <p className="bench-hint">{ui('当前位置 z = ','Position z = ')}{fmtZ(selected.start)} mm</p>}
        {!viewingArm && selected.end > selected.start && <p className="bench-segment-position">{axialLabel(selected,ui)}</p>}
        <div className="bench-measure"><div><small>{isSource?ui('源面','Source plane'):ui('出射面','Exit plane')} z = {fmtZ(focusZ)} mm<br />
        {beamName} · {fmt(wavelength)} nm · {isSource?ui('输入半径','Input radius'):hasPupil?ui('无限孔径参考半径','Infinite-aperture radius'):ui('半径','Radius')} / μm</small><strong>T {radiusText[0]}</strong>
        <strong>S {radiusText[1]}</strong></div>
        <svg viewBox="-34 -34 68 68" width="62" height="62" aria-label="T 与 S 计算半径的相对比例"><path d="M-32 0H32 M0 -32V32" stroke="#53646e" fill="none" />
          {radii.every(r => r > 0) && <ellipse rx={27 * radii[0] / spotMax} ry={27 * radii[1] / spotMax} fill="#5eb7c738" stroke="#78d8d5" />}</svg></div>
        {!viewingArm && focusElement && (
          <div className="inspector-quick-bar" role="group" aria-label={ui('元件快捷操作','Quick optic actions')}>
            {canBypassElement(draft, selected.index, unlock) && (
              <button
                type="button"
                className={isElementBypassed(focusElement, draft) ? 'is-bypassed' : ''}
                disabled={disabled}
                title={ui('临时移出/恢复该元件，快速对比光束变化','Temporarily bypass/restore this optic')}
                onClick={() => onEdit(toggleElementBypass(draft, selected.index, unlock))}
              >
                {isElementBypassed(focusElement, draft) ? ui('↺ 恢复生效','↺ Restore') : ui('⊘ 旁路移出','⊘ Bypass')}
              </button>
            )}
            <button
              type="button"
              disabled={disabled || positions.length >= 78}
              title={ui('复制元件 (Ctrl+D)','Duplicate optic (Ctrl+D)')}
              onClick={() => {
                const next = duplicateOptic(draft, selected.index);
                if (next !== draft) {
                  const added = next.system.elements[selected.index + 1];
                  if (added) select(added.uid);
                  onEdit(next);
                }
              }}
            >
              {ui('⧉ 复制','⧉ Duplicate')}
            </button>
            {selected.element.uid && (
              <button
                type="button"
                disabled={disabled || (sourceOptions.pathLimit && !sourceOptions.allowPrimary)}
                title={ui('选择光源接入位置','Choose where to launch the source')}
                onClick={() => addPath(selected.element.uid)}
              >
                {ui('＋ 光源','＋ Source')}
              </button>
            )}
          </div>
        )}
      {viewingArm ? <button type="button" className="bench-text-btn bench-ask-object" onClick={()=>onAsk('关于支路「'+activeRoute.path.name+'」的'+(armRow?'元件「'+armRow.element.name+'」':'光源')+'：\n',
        {project_revision_id:linkedRevision, project_objects:[{path_uid:ownerUid, element_uid:armRow?.element.uid ?? null}]})}>{ui(`引用支路问 ${assistantName} ↗`,`Ask ${assistantName} about branch ↗`)}</button> :
        <button type="button" className="bench-text-btn bench-ask-object"
          onClick={()=>onAsk('关于当前光路的「'+selected.element.name+'」：\n',
            {project_revision_id:linkedRevision, element_uids:selected.element.uid ? [selected.element.uid] : []})}>{ui(`引用元件问 ${assistantName} ↗`,`Ask ${assistantName} about optic ↗`)}</button>}
        {focusElement?.component_origin && <p className="bench-hint">模型来源 · {focusElement.component_origin.name} v{focusElement.component_origin.version}，
          第 {focusElement.component_origin.ordinal} 个元素。参数可在本工程独立调整。{focusElement.component_origin.note}</p>}
        <ElementPowerReading revision={!dirty && current?.revision_id} onUseQuantity={item=>leaveCanvas(()=>onUseQuantity(item))} budgets={result?.sections?.power_budgets} uid={focusElement?.uid} pathUid={viewingArm?ownerUid:null}/>
        {!viewingArm && catalog.models[focusElement?.kind]?.parameters.includes('n') && <SharedMediumReadings
          routes={routes} uid={focusElement.uid} traces={result?.sections?.paths} open={openShared}/>}
        {!viewingArm && focusElement?.kind==='mirror' && routes.some(route=>route.shared.some(row=>row.element.uid===focusElement.uid)) &&
          <section className="bench-shared-indices" aria-label="镜面在各光路中的作用">
            <h5>主光路 · 镜面反射</h5>
            {routes.filter(route=>route.shared.some(row=>row.element.uid===focusElement.uid)).map(({path})=>
              <button key={path.uid} type="button" onClick={()=>openShared(path.uid,focusElement.uid)}>
                <strong>{path.name}{path.wavelength_nm!=null && ' · '+path.wavelength_nm+' nm'}</strong>
                <span>{actionLabel(path,focusElement)} ↘</span>
              </button>)}
          </section>}
        <AssemblyEditor key={'assembly:'+ownerUid+':'+selectedKey} project={draft} pathUid={ownerUid}
          rows={viewingArm?activeRoute.rows:positions} index={viewingArm?armRow?.index:selected?.index} disabled={disabled} onEdit={onEdit}/>
        {focusElement && <fieldset className="bench-element-fields" disabled={disabled}>
          <legend>{ui('元件参数','Element parameters')}</legend>
          <OpticalElementFields catalog={catalog} element={focusElement} wavelengthNm={wavelength} nameLabel={ui('画布元件名称','Canvas element name')} prefix={ui('画布元件 ','Canvas element ')} matrixPrefix={ui('画布元件 ','Canvas element ')}
            stockBound={focusPart?.inventory_id!=null} frozenModel={focusPart?.inventory_id!=null && frozenIndexModel(draft,ownerUid,focusElement.uid)} materialReading={materialReadings?.find(row=>row.path_uid===ownerUid && row.element_uid===focusElement.uid)}
            className="bench-parameter-grid" locked={key=>lockedFields.includes(key)} change={updateSelected} commitNumbers onNumberNotice={setNetworkInputStatus}/>
          {focusPart && <small>{focusPart.inventory_id!=null && '库存 #'+focusPart.inventory_id+' · '}{focusPart.source}{!!lockedFields.length && ' · 已锁定'}</small>}
        </fieldset>}
        <details className="inspector-advanced">
          <summary>{ui('元件操作（排序 / 泵浦接入 / 删除）','Actions (order / pump / remove)')}</summary>
          <div className="inspector-advanced-body">
            {!viewingArm && adjustableGap(draft, selected.index) && (
              <div className="compact-fields">
                <label className="compact-select-row">
                  <span>{ui('段中插入','Insert')}</span>
                  <select value={insertKind} onChange={e => setInsertKind(e.target.value)}>
                    {Object.entries(benchCatalog).map(([key, model]) => <option key={key} value={key}>{model.name}</option>)}
                  </select>
                </label>
                <button type="button" className="btn btn-secondary btn-compact" disabled={disabled || !(selected.element.length_mm > 0) || selected.element.length_mm < (benchCatalog[insertKind].length_mm || 0) || positions.length > 78} onClick={()=>insert()}>
                  {ui('中点插入 · ','Insert at midpoint · ')}{benchCatalog[insertKind].name}
                </button>
              </div>
            )}
            {focusElement && <><ElementOrder project={draft} pathUid={ownerUid} index={viewingArm ? armRow.index : selected.index} disabled={disabled} onEdit={onEdit}/>
              <ElementRemoval project={draft} pathUid={ownerUid} index={viewingArm ? armRow.index : selected.index} unlocked={unlock} disabled={disabled} onEdit={onEdit}/></>}
            {stockObject?.category && <button type="button" className="bench-text-btn" disabled={disabled || Boolean(inventoryBlock)}
              onClick={()=>{inspector.dismiss();onPickStock(stockObject);}}>{ui('更换库存实物','Replace with stock item')}</button>}
            {viewingArm ? <button type="button" className="bench-text-btn" onClick={()=>{inspector.dismiss();setOpenRequest({uid:ownerUid,index:armRow?.index});}}>{ui('编辑支路参数 ↘','Edit branch ↘')}</button> :
              <button type="button" className="bench-text-btn" onClick={() => leaveCanvas(onParameters)}>{ui('完整工程参数表 ↘','Full parameter table ↘')}</button>}
          </div>
        </details>
      </>}
      </>}
      <button type="button" className="btn btn-primary btn-compact" disabled={disabled} onClick={()=>togglePalette(true)}>{ui('＋ 添加器件 / 组合 / 模板','＋ Add optic / combo / template')}</button>
    </aside></div>
    {stockPicker}
    {[...(result?.model_warnings || []), ...(result?.sections?.model_warnings || [])].filter(note=>networkView
      ? !issues.some(issue=>issue.path?.[0]==='network' && issue.summary===note)
      : !positions.length || !visibleIssues.has(note)).map(note =>
      <p className="bench-hint" role="note" key={note}>{note}</p>)}
    <RegisteredSections catalog={catalog} caseId={caseId} onAsk={onAsk} onOpenStudy={id=>leaveCanvas(()=>onOpenStudy(id))}
      onUseQuantity={item=>leaveCanvas(()=>onUseQuantity(item))} draft={draft} current={current} readWorkingDraft={readWorkingDraft} selectedElement={viewingArm?activeRoute.entrance?.element:selected?.element}
      positions={positions} routes={routes} meterSelection={{pathUid:ownerUid, elementUid:focusElement?.uid}} files={files} onUseFit={id=>setLaunchFit({id})}
      dirty={edited} disabled={disabled} unlock={unlock} result={result} onEdit={onEdit} beginGesture={beginGesture} refreshToken={refreshToken} beamReadings={beamReadings} chosen={planeUid} setChosen={selectProbe}
      chosenPath={activeRoute?.path.uid} setChosenPath={uid=>{setPathUid(uid);setArmKey(null);setOpenRequest(null);setPlotTarget({kind:'probe',reveal:true});}}
      onAddPath={addPath} openRequest={openRequest}/>
    <footer className="bench-footer"><span>{spatial?ui('装配示意 · 准确读数请查看二维光路','Illustrative mounts · Inspect values in 2D'):ui('近轴 ABCD 实时求解 · 支持滑条微调与参数扫描','Live paraxial ABCD solver · Scrub parameters or run a scan')}</span>
      {!current && !dirty && <button onClick={() => onEdit(starterProject(cavity ? 'single_pass' : 'standing_wave'))}>从{cavity ? '单程' : '平凹腔'}示例开始</button>}

    </footer></>}
    {current && <StudyUsage key={current.revision_id} caseId={caseId} recordId={current.revision_id}
      versions={versions} parentId={current.parent_revision_id} onOpen={(...args)=>leaveCanvas(()=>onOpenStudy(...args))}/>}

    {(error || screenError) && <p role="alert" className="wb-error">{error || screenError}</p>}
    </div><div id="bench-conversation" className="bench-conversation-host" ref={setConversationHost}/></div>
  </section></CanvasScope>;
}
