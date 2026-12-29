import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { adjustableGap, assemblyAt, elementMarkerZ, moveAlongAxis, moveObservationPlane, objectRange, positionControl } from './benchGeometry';
import IncidentRails from './IncidentRails';
import {CanvasActivity} from './CanvasActivity';
import IncidentTrainOverlay from './IncidentTrainOverlay';
import AssemblySpan from './AssemblySpan';
import ThinLensSymbol from './ThinLensSymbol';
import {ApertureGlyph, LensBody, MirrorGlyph, ProjectedPupilGlyph, projectedPupilTitle} from './OpticGlyph';
import {opticDisplayHeight} from './opticDisplayHeight';
import {mirrorOrientation} from './opticSurface';
import MaterialGlyph from './MaterialGlyph';
import {opticalMedia} from './opticalMedia';
import {groupPlotLabels} from './plotLabels';
import BeamReadingRail from './BeamReadingRail';
import PlotNavigation from './PlotNavigation';
import {useUiText} from '../LanguageContext';
import {axialLabel} from './axialLabels';
import BenchCursor from './BenchCursor';
import {cursorBeamReadings, sampleAtZ} from './benchCursorSamples';
import {svgButton,useAxialGesture} from './usePointerGesture';
import {axialPixel, axisTicks, cavityInterval, cavityModeExtent, displayProfile, fitInterval, positionText, profileInView, revealPosition, transverseExtent, updateAxialFrame, workspaceInterval} from './plotViewport';
import {stationRadiusMarks} from './beamWidths';
import EngineeringBeam from './EngineeringBeam';
import BeamLight from './BeamLight';
import {engineeringInView,engineeringProfile} from './beamProjection';

const minimumChartHeight = 336;
const number = n => Number(n.toPrecision(4)).toString();

// A read-only cursor changes on every pointer move; its position does not
// invalidate the sampled polylines or their SVG serialization.
const ProjectedTrace = React.memo(EngineeringBeam);
const Envelope = React.memo(function Envelope({parts, x, y, radiusTolerance}) {
  const ui = useUiText();
  const isolated=parts.filter(part=>part.length===1);
  const lines=parts.filter(part=>part.length>1).map(part=>displayProfile(part,radiusTolerance));
  const boundaries = [1,-1].map(sign=>lines.map(part=>part.map(([z,r])=>
    x(z).toFixed(2)+' '+y(sign*r).toFixed(2))));
  return <>{[1,-1].map((sign,side)=><React.Fragment key={sign}>
    {lines.length>0 && <path d={boundaries[side].map(points=>'M'+points.join(' L')).join(' ')}/>}
    {isolated.map(([[z,r]],i)=><circle key={i} cx={x(z)} cy={y(sign*r)} r="3"><title>{`z = ${positionText(z)} mm · ${ui('已知半径','Known radius')} ${number(r*1000)} μm`}</title></circle>)}
  </React.Fragment>)}</>;
});

function MaterialSpan({row, x, mid, extra, medium, selected, halfHeight}) {
  const a=x(row.start), b=x(row.end), width=Math.max(1,b-a);
  if (row.element.kind==='thick_lens') {
    return <LensBody className="bench-glass-body" element={row.element} x1={a} x2={b} y={mid} halfHeight={halfHeight} selected={selected}/>;
  }
  if (medium && medium.region !== 'air') return <MaterialGlyph x1={a} x2={b} y={mid} halfHeight={halfHeight} medium={medium} selected={selected}/>;
  return <rect className={'bench-material'+(row.element.kind==='matrix'?' bench-equivalent-body':'')}
    x={a} width={width} y="78" height={148+extra}/>;
}

function traceLegend(project, activeRoute, analysis, projection, previous, ui = zh => zh) {
  if (!analysis) return [];
  const projected=projection==='tangential' || projection==='sagittal';
  const routes=[{uid:'primary', name:(analysis.mode ?? project.system.mode)==='single_pass'?ui('主光束','Main beam'):ui('腔模','Cavity mode'),
    wavelength:project.system.wavelength_nm, axes:analysis.planes, center:analysis.primary_center_axes}];
  if (activeRoute) {
    const path=activeRoute.path;
    routes.push({uid:path.uid, name:path.name || ui('入射支路','Incident arm'), wavelength:path.wavelength_nm,
      axes:analysis.sections?.paths?.find(trace=>trace.uid===path.uid)?.axes});
  }
  return routes.flatMap(route=>{
    const samples=['tangential','sagittal'].flatMap(axis=>{
      const plane=route.axes?.[axis] ?? route.center?.[axis];
      if (projected && axis!==projection) return [];
      const values=projected?plane?.center_profile:plane?.profile;
      if (!values?.length) return [];
      const breaks=projected?plane.center_profile_breaks:plane.profile_breaks;
      return [{axis,short:axis==='tangential'?'T':'S',pointsOnly:values.length<=(breaks?.length || 0)+1}];
    });
    if (!samples.length) return [];
    const wavelength=Number.isFinite(route.wavelength) ? route.wavelength+' nm' : ui('波长待定','Wavelength TBD');
    const nameHasWavelength=Array.from(route.name.matchAll(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*nm\b/gi))
      .some(match=>Number(match[1])===route.wavelength);
    const label=previous ? ui('上次计算 · ','Previous · ')+(route.uid==='primary'?route.name:ui('入射支路','Incident arm'))
      : nameHasWavelength?route.name:route.name+' · '+wavelength;
    return [{uid:route.uid,label,samples}];
  });
}

function TraceLegend({entries,width,height,engineering,previous}) {
  const ui=useUiText();
  if (!entries.length) return null;
  const columns=width>=670 ? entries.length : 1;
  const cell=(width-28)/columns;
  return <g className="bench-trace-legend" role="group" aria-label={previous?ui('上次计算的光束图例','Previous calculated beam legend'):ui('当前计算的光束图例','Current calculated beam legend')}>
    {entries.map(({uid,label,samples},i)=>{
      const arm=uid!=='primary';
      const y=-34-height+17+24*Math.floor(i/columns);
      const x=14+(i%columns)*cell;
      return <g key={uid} data-legend-beam={uid} role="img"
        aria-label={label+', '+samples.map(({axis,short,pointsOnly})=>(short==='T'?ui('切向 T','Tangential T'):ui('弧矢 S','Sagittal S'))+' '+
          (pointsOnly?ui('独立采样点','sample points'):arm?(engineering || axis==='tangential'?ui('长虚线','long dashes'):ui('点划线','dash-dot')):(engineering || axis==='tangential'?ui('实线','solid line'):ui('短虚线','short dashes')))).join(', ')}>
        <title>{label}</title>
        {samples.map(({axis,short,pointsOnly},n)=><g key={axis} transform={'translate('+ (x+n*56)+' '+y+')'}
          className={'bench-legend-sample '+(arm?'incident':'primary')+' '+(engineering?'projection':axis)}>
          <text y="3">{short}</text>{pointsOnly?<circle cx="29" cy="0" r="3" fill="currentColor"/>:<path d="M13 0 h32"/>}
        </g>)}
        <svg x={x+samples.length*56+3} y={y-13} width={Math.max(1,cell-samples.length*56-11)} height="20" overflow="hidden">
          <text x="0" y="16" className="bench-legend-name">{label}</text>
        </svg>
      </g>;
    })}
  </g>;
}

export default function BeamBenchPlot({ project, positions, activeIndex, onSelect, onInspect, plotTarget, onSelectProbe, result, saved, previous, projection, disabled, beginGesture, onEdit, probe, probeControl, probeSample, routes, activeRoute, armSelection, onSelectArm, readings, onOpenReading, readoutZ, awaiting }) {
  const ui=useUiText();
  const svg = useRef(null);
  const gesture = useAxialGesture(disabled, project, beginGesture);
  const chooser = useRef(null), trigger = useRef(null), chooserId=useId();
  const [groupKey,setGroupKey] = useState(null);
  const [size,setSize] = useState({width:960,chartHeight:minimumChartHeight});
  const {width,chartHeight}=size;
  const legend=useMemo(()=>traceLegend(project,activeRoute,result ?? previous,projection,!result,ui),
    [project,activeRoute,result,previous,projection,ui]);
  const legendRows=width>=670 ? Math.min(1,legend.length) : legend.length;
  const legendHeight=legendRows ? legendRows*24+8 : 0;
  const railHeight=routes.length ? 46*routes.length+14 : 0;
  const marginalHeight=legendHeight+railHeight;
  const [camera, setCamera] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [hover,setHover]=useState(null);
  const [transverseScale,setTransverseScale]=useState('window');
  const clipId = useId(), beamClipId = useId();
  useLayoutEffect(()=>{
    const el=svg.current;
    const resize=()=>{
      const width=el.clientWidth, chartHeight=el.clientHeight-marginalHeight;
      if (width>0 && chartHeight>0) setSize(old=>old.width===width && old.chartHeight===chartHeight
        ? old : {width,chartHeight});
    };
    resize();
    const observer=new ResizeObserver(resize);observer.observe(el);
    return ()=>observer.disconnect();
  },[marginalHeight]);
  // The axis and data get the additional height. Labels, handles and branch rows keep their physical pixel size.
  const extra=chartHeight-minimumChartHeight;
  const mid=152+extra/2, vertical=78+extra/2;
  const left=width<520?53:72, right=width-(width<520?16:34);
  const [frozenDomain, setFrozenDomain] = useState(null);
  const physicalLength = positions.at(-1)?.end || 0;
  const incident = analysis => analysis?.sections?.paths?.find(p=>p.uid===activeRoute?.path.uid);
  const engineering=projection==='tangential' || projection==='sagittal';
  const branchUid=activeRoute?.path.uid;
  const projected=useMemo(()=>{
    if (!engineering) return [];
    const traces=[];
    for (const [layer,analysis] of [['baseline',saved],['previous',previous===saved?null:previous],['current',result]]) {
      if (!analysis) continue;
      const primary=analysis.planes?.[projection] ?? analysis.primary_center_axes?.[projection];
      if (primary) traces.push({layer,uid:'primary',...engineeringProfile(primary)});
      const arm=analysis.sections?.paths?.find(p=>p.uid===branchUid)?.axes?.[projection];
      if (arm) traces.push({layer,uid:branchUid,...engineeringProfile(arm)});
    }
    return traces;
  },[engineering,projection,branchUid,saved,previous,result]);
  const planes=useMemo(()=>[...new Set([result,saved,previous].filter(Boolean).flatMap(analysis=>[
    ...Object.values(analysis.planes),
    ...Object.values(analysis.sections?.paths?.find(p=>p.uid===branchUid)?.axes || {}),
  ]))],[result,saved,previous,branchUid]);
  let widest = 0, longest = physicalLength, earliest = Math.min(0,...routes.map(r=>r.sourceZ??0));
  for (const plane of planes) {
    for (const [z,radius] of plane.profile || []) {
      if (!engineering) widest=Math.max(widest,radius);
      longest=Math.max(longest,z);
      earliest=Math.min(earliest,z);
    }
  }
  for (const projectedBeam of projected) {
    widest=Math.max(widest,projectedBeam.extent);
    for (const segment of projectedBeam.centers) {
      earliest=Math.min(earliest,segment[0][0]);
      longest=Math.max(longest,segment.at(-1)[0]);
    }
  }
  const observations = engineering ? [] : readings.flatMap(reading =>
    Object.keys(reading.measured_minus_model_mm).map(axis => ({reading, axis, radius: reading.radii_mm[axis]}))
      .filter(point => Number.isFinite(point.radius) && point.radius > 0 && Number.isFinite(reading.z_mm)));
  for (const {radius} of observations) widest = Math.max(widest, radius);
  const stationMarks = !engineering && activeRoute ? stationRadiusMarks(probeSample?.beams, activeRoute.path.uid) : [];
  for (const mark of stationMarks) widest = Math.max(widest, mark.radius);
  for (const reading of readings.filter(r=>Number.isFinite(r.z_mm))) {
    earliest = Math.min(earliest, reading.z_mm);
    longest = Math.max(longest, reading.z_mm);
  }
  // A newly built train can have only coincident faces. Give the ruler a
  // physical scale for the first drag without adding length to the model.
  const physicalBounds = {start:earliest, end:longest > earliest ? longest : earliest + 100};
  const fullView = workspaceInterval(physicalBounds);
  const cavity = cavityInterval(project.system.mode, positions);
  const coordinates = JSON.stringify([
    positions.map(({element,start,end})=>[element.uid,start,end]),
    routes.map(route=>[route.path.uid,route.sourceZ,route.rows.map(({element,start,end})=>[element.uid,start,end])]),
  ]);
  const [automaticFrame,setAutomaticFrame] = useState(null);
  const frame = updateAxialFrame(automaticFrame,coordinates,fullView);
  if (frame !== automaticFrame) setAutomaticFrame(frame);
  const hasRealSpan = longest > earliest;
  const spanRef = useRef({ hasRealSpan, routeCount: routes.length, span: fullView.end - fullView.start });
  const refitTick = useRef(0);
  useLayoutEffect(() => {
    const prev = spanRef.current;
    const nextSpan = fullView.end - fullView.start;
    const spanJumped = prev.span > 0 && nextSpan > 0 && (nextSpan / prev.span > 4 || prev.span / nextSpan > 4);
    const shouldRefit = (!prev.hasRealSpan && hasRealSpan) || routes.length > prev.routeCount || spanJumped;
    spanRef.current = { hasRealSpan, routeCount: routes.length, span: nextSpan };
    if (shouldRefit && !gesture.active.current) {
      refitTick.current += 1;
      setCamera(null);
      setAutomaticFrame(updateAxialFrame(null, coordinates, fullView));
    }
  }, [hasRealSpan, routes.length, fullView, coordinates, gesture.active]);
  const view = frozenDomain ?? camera ?? frame.anchor ?? fullView;
  // The ruler can contain empty space after an edit. Fitting the camera to
  // the current optics would pin a terminal element to the edge again.
  const bounds = {start:Math.min(fullView.start,view.start), end:Math.max(fullView.end,view.end)};
  const scale = transverseScale==='mode' && !cavity ? 'window' : transverseScale;
  const isLocal=view.start>physicalBounds.start || view.end<physicalBounds.end;
  const inView = z => Number.isFinite(z) && z >= view.start && z <= view.end;
  const overlaps = (start,end) => start <= view.end && end >= view.start;
  const axisEnd = left+(right-left)/1.08;
  const clipLeft = Math.max(0,left-(inView(earliest)?51:14));
  const clipRight = Math.min(width,axisEnd+(inView(longest)?51:14));
  const span = view.end-view.start;
  const mmPerPixel = span/(axisEnd-left);
  const {start:viewStart,end:viewEnd}=view;
  const visibleWidths=useMemo(()=>new Map(engineering ? [] : planes.map(plane=>[plane,
    profileInView(plane.profile || [],plane.profile_breaks,{start:viewStart,end:viewEnd})])),
  [engineering,planes,viewStart,viewEnd]);
  const visibleProjections=useMemo(()=> isLocal
    ? projected.map(trace=>engineeringInView(trace,{start:viewStart,end:viewEnd})) : projected,
  [isLocal,projected,viewStart,viewEnd]);
  if (isLocal && scale!=='full') {
    widest=0;
    for (const parts of visibleWidths.values()) widest=Math.max(widest,transverseExtent(parts));
    for (const trace of visibleProjections) widest=Math.max(widest,trace.extent);
    for (const {radius,reading} of observations) if (inView(reading.z_mm)) widest=Math.max(widest,radius);
    if (inView(probeSample?.z_mm)) for (const mark of stationMarks) widest=Math.max(widest,mark.radius);
  }
  const modeExtent = scale==='mode' ? cavityModeExtent(result?.planes,visibleWidths,visibleProjections,engineering) : 0;
  const modeScaled = modeExtent>0;
  const windowExtent = widest;
  if (modeScaled) widest = modeExtent;
  const range = widest > 0 ? widest * 1.12 : 1;
  const scaleNote = scale!=='mode' ? '' : !modeScaled ? ui('此区间暂无当前腔模包络，纵轴按可见数据缩放。','No cavity mode envelope in this range; Y-axis scaled to visible data.') :
    windowExtent>range ? ui('已按腔模放大。超出纵轴的光束或测点仅显示范围内的部分。','Zoomed to cavity mode. Beams or readings beyond Y-axis limits are clipped.') : '';
  const inHeight = h => Number.isFinite(h) && (!modeScaled || Math.abs(h)<=range);
  const x = useCallback(z=>axialPixel(z,{start:viewStart,end:viewEnd},left,axisEnd),[viewStart,viewEnd,left,axisEnd]);
  const boundedX = z => x(Math.max(view.start,Math.min(view.end,z)));
  const visibleRows = positions.filter(row=>overlaps(row.start,row.end));
  const media = useMemo(()=>opticalMedia(project.system.elements,project.component_context,project.parts),
    [project.system.elements,project.component_context,project.parts]);
  const heightForOptic = useMemo(()=>{
    const height=opticDisplayHeight(visibleWidths,visibleProjections,vertical/range);
    return modeScaled ? (start,end,minimum)=>Math.min(vertical+6,height(start,end,minimum)) : height;
  },[visibleWidths,visibleProjections,vertical,range,modeScaled]);
  const opticHeights = useMemo(()=>positions.map(({start,end,element},i)=>{
    if (element.kind==='mirror' || element.kind==='lens') return heightForOptic(start,start,element.kind==='mirror'?48:44);
    if (element.kind==='thick_lens' || media[i]?.region!=='air') return heightForOptic(start,end,45);
    if (element.clear_aperture) return heightForOptic(start,start,48);
    return 48;
  }),[positions,media,heightForOptic]);
  const showPhysicalPupils = engineering && widest>0;
  const groups=groupPlotLabels(visibleRows,x,width,row=>
    Math.max(row.start,view.start)+(Math.min(row.end,view.end)-Math.max(row.start,view.start))/2);
  const changeCamera = next => {
    if (gesture.active.current) return;
    setGroupKey(null);
    if (!next && transverseScale==='mode') setTransverseScale('window');
    if (!next) setAutomaticFrame(updateAxialFrame(null,coordinates,fullView));
    setCamera(next);
  };
  const frameCavity = () => {
    if (gesture.active.current || !cavity) return;
    setGroupKey(null);
    setCamera(cavity);
    setTransverseScale('mode');
  };
  const keyOf=g=>JSON.stringify(g.rows.map(row=>row.element.uid ?? row.index));
  const opened=groups.find(g=>keyOf(g)===groupKey);
  const isOpen=!!opened;
  useEffect(()=>{
    if(!isOpen)return;
    const first=chooser.current?.querySelector('button[aria-pressed=true]') || chooser.current?.querySelector('button');
    first?.focus({preventScroll:true});
    const outside=e=>{
      if(!chooser.current?.contains(e.target) && !trigger.current?.contains(e.target))setGroupKey(null);
    };
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[isOpen,groupKey]);
  const closeChooser=()=>{setGroupKey(null);trigger.current?.focus({preventScroll:true});};
  const y = useCallback(r=>mid-r/range*vertical,[mid,range,vertical]);
  const probeZ = probeControl?.value;
  const start = (event, control, apply, onPress) => {
    if (gesture.beginAxis(event, svg.current, control, mmPerPixel, apply, {
      onPress,
      onEnd(position) {
        if (position !== undefined) setCamera(view);
        setFrozenDomain(null);
      },
    })) {
      setFrozenDomain(view);
    }
  };
  const startPan = event => {
    if (view.end-view.start >= bounds.end-bounds.start) return;
    const inverse=svg.current.getScreenCTM().inverse();
    const x=e=>new DOMPoint(e.clientX,e.clientY).matrixTransform(inverse).x;
    const startX=x(event);
    if (gesture.begin(event, svg.current, {
      move:e=>setCamera(fitInterval(view.start-(x(e)-startX)*mmPerPixel, view.end-view.start, bounds)),
      finish() {},
      cancel:()=>setCamera(view),
    }, {readOnly:true})) {
      event.preventDefault();
      svg.current.focus({preventScroll:true});
      setGroupKey(null);
    }
  };
  const startHostMove=(event,index)=>{
    if (gesture.active.current || event.isPrimary===false || event.button!==0) return;
    onSelect(index);
    start(event,positionControl(project,index,positions),moveAlongAxis,onInspect);
  };
  const incidentTrain = {route:activeRoute, selected:armSelection, x, y, mid, view, left, right:axisEnd,vertical,
    heightForOptic, projection, hasPhysicalScale:showPhysicalPupils, disabled, onSelect:onSelectArm, onInspect, start};
  const draw = (analysis, baseline) => analysis && Object.entries(analysis.planes).map(([axis, plane]) => {
    return <g key={axis} data-curve={baseline ? 'baseline' : axis} className={baseline ? 'bench-base' : 'bench-' + axis}>
      <Envelope parts={visibleWidths.get(plane)} x={x} y={y} radiusTolerance={.25*range/vertical}/>
    </g>;
  });
  const drawIncident = (analysis, baseline) => Object.entries(incident(analysis)?.axes || {}).map(([axis, plane]) => {
    if (!plane.profile?.length) return null;
    return <g key={axis} data-envelope={activeRoute.path.uid} data-direction={axis} data-saved={baseline}
      className={'bench-arm-profile '+axis+(baseline?' saved':'')}>
      <Envelope parts={visibleWidths.get(plane)} x={x} y={y} radiusTolerance={.25*range/vertical}/>
    </g>;
  });
  const drawWidthLight = (axes, isIncident=false) => {
    const t = visibleWidths.get(axes?.tangential), s = visibleWidths.get(axes?.sagittal);
    const tangential = t?.some(part=>part.length>1);
    const widths = tangential ? t : s;
    if (!widths) return null;
    const palette = isIncident ? 'incident' : !tangential && !routes.length ? 'sagittal' : 'primary';
    return <BeamLight widths={widths} palette={palette} x={x} y={y} tolerance={.25*range/vertical}/>;
  };
  const {ticks,offset}=axisTicks(view,width<520?3:5);
  const focusRow=positions[activeIndex];
  const armRow=activeRoute?.rows[armSelection?.index];
  const mainZ=focusRow && elementMarkerZ(project,focusRow);
  const armZ=Number.isFinite(activeRoute?.sourceZ)
    ? activeRoute.sourceZ+(armRow ? elementMarkerZ(activeRoute.arm,armRow) : 0) : null;
  const onProbe=plotTarget?.kind==='probe';
  const validProbeZ=probeControl && probeZ>=probeControl.min && probeZ<=probeControl.max ? probeZ : null;
  const focusZ=onProbe ? validProbeZ : armSelection ? armZ : mainZ;
  const focusName=onProbe ? probe?.name : armSelection ? armRow?.element.name || activeRoute?.path.name : focusRow?.element.name;
  const selectedSpan=useMemo(()=>{
    if (scale!=='mode' || onProbe || armSelection || !focusRow) return null;
    const {first,last,group}=objectRange(project,focusRow.index);
    const start=positions[first]?.start, end=positions[last]?.end;
    return end>start ? {start,end,name:group?.name || focusRow.element.name} : null;
  },[scale,onProbe,armSelection,focusRow,project,positions]);
  const referenceZ=onProbe ? validProbeZ : readoutZ;
  const reference=Number.isFinite(referenceZ) && focusName
    ? focusName+(onProbe?ui('观察面',' observation plane'):armSelection && !armRow?ui('源面',' source plane'):ui('出射面',' exit plane')) : null;
  const pinned=cursor && cursor.target===plotTarget;
  const hovering=!pinned && hover && hover.target===plotTarget;
  const cursorZ=pinned ? cursor.z : hovering ? hover.z : Number.isFinite(referenceZ) ? referenceZ : earliest;
  const cursorRows=cursorBeamReadings(result,project.system.mode,activeRoute?.path,cursorZ,ui);
  const selectedBeam=armSelection && cursorRows[1] ? cursorRows[1] : cursorRows[0];
  const cursorBeam=armSelection ? incident(result)?.axes : result?.planes;
  const radii=selectedBeam.radii;
  const centerPlane=cursorBeam?.[projection] ?? (!armSelection && result?.primary_center_axes?.[projection]);
  const center=engineering ? sampleAtZ(centerPlane?.center_profile,centerPlane?.center_profile_breaks,cursorZ) : null;
  const revealCursor=z=>{
    if(!Number.isFinite(z))return;
    const next=revealPosition(view,bounds,z);
    if(next!==view)changeCamera(next);
  };
  const placeCursor=z=>{setHover(null);setCursor({target:plotTarget,z});revealCursor(z);};
  const eventZ=(e,insidePlot=false)=>{
    const matrix=svg.current?.getScreenCTM?.();
    if (!matrix || !(mmPerPixel>0)) return null;
    const point=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    if (insidePlot && (point.x<left || point.x>axisEnd || point.y<54 || point.y>229+extra)) return null;
    return Math.min(longest,Math.max(earliest,view.start+(point.x-left)*mmPerPixel));
  };
  const hoverCursor=e=>{
    if (pinned || gesture.active.current || e.buttons || e.pointerType==='touch') return;
    const z=eventZ(e,true);
    setHover(old=>z==null ? null : old?.z===z && old.target===plotTarget ? old : {target:plotTarget,z});
  };
  const dragCursor=e=>{
    const initial=cursor;
    const move=event=>{
      const z=eventZ(event);
      if(Number.isFinite(z))setCursor({target:plotTarget,z});
    };
    if(gesture.begin(e,svg.current,{move,finish(){},cancel:()=>setCursor(initial)},{readOnly:true})){
      e.preventDefault();e.currentTarget.focus({preventScroll:true});move(e);
    }
  };
  const seenRefit = useRef(0);
  useLayoutEffect(()=>{
    if (seenRefit.current !== refitTick.current) {
      seenRefit.current = refitTick.current;
      return;
    }
    if (!plotTarget?.reveal || gesture.active.current) return;
    const next=revealPosition(view,bounds,focusZ);
    if(next===view)return;
    const frame=requestAnimationFrame(()=>changeCamera(next));
    return ()=>cancelAnimationFrame(frame);
  },[plotTarget]);
  function followOptic(target){
    const route=routes.find(r=>r.path.uid===target.path);
    const row=(route?.rows||positions).find(r=>r.element.uid===target.uid);
    const z=target.kind==='plane'?project.observation_planes?.find(p=>p.uid===target.uid)?.z_mm:
      (route?.sourceZ||0)+(row?elementMarkerZ(route?.arm||project,row):0);
    if(!Number.isFinite(z)||gesture.active.current)return;
    const span=Math.min(view.end-view.start,(bounds.end-bounds.start)*.6);
    changeCamera(fitInterval(z-span/2,span,bounds));
  }
  return <><CanvasActivity view={view} focus={followOptic}/>
  <PlotNavigation view={view} bounds={bounds} fullView={fullView} focusZ={pinned?cursorZ:focusZ} selectionZ={focusZ} selectionName={focusName} onChange={changeCamera}
    transverseScale={scale} onTransverseScale={setTransverseScale} cavity={cavity} cavityFramed={Boolean(cavity && scale==='mode' && view.start===cavity.start && view.end===cavity.end)}
    onFrameCavity={frameCavity} selectedSpan={selectedSpan} scaleNote={scaleNote}/>
  <svg ref={svg} tabIndex={-1} className={'bench-svg'+(routes.length?' multipath':'')}
    onPointerMove={hoverCursor} onPointerLeave={()=>setHover(null)}
    style={{height:'calc(var(--bench-chart-height, 336px) + '+marginalHeight+'px)'}}
    data-z-start={view.start} data-z-end={view.end} data-y-extent-mm={widest>0 ? range : undefined}
    viewBox={'0 '+(-34-legendHeight)+' '+width+' '+(chartHeight+marginalHeight)} aria-label={ui('沿传播方向展开的光路与计算光束包络','Optical path and calculated beam envelope along propagation')}>
    <title>{ui('近轴光路。悬停读取光束，点选空白处固定游标，拖动游标改变读数位置。点选元件查看属性，拖动可调元件改变光路。球面剖面随半径变化，元件外形与光束采用独立的显示比例。','Paraxial optical path. Hover to read beam size, click empty space to pin cursor, drag cursor to move readout. Click optics to inspect properties, drag adjustable optics to edit layout.')}</title>
    <TraceLegend entries={legend} width={width} height={legendHeight} engineering={engineering} previous={!result}/>
    <defs><clipPath id={clipId}><rect x={clipLeft} y="33" width={clipRight-clipLeft} height={216+extra}/></clipPath>
      <clipPath id={beamClipId}><rect x={left-2} y={mid-vertical} width={axisEnd-left+4} height={2*vertical}/></clipPath></defs>
    <IncidentTrainOverlay {...incidentTrain} layer="labels"/>
    {groups.map(group=>{
      const rows=group.rows, multiple=rows.length>1, key=keyOf(group);
      const active=rows.some(row=>row.index===activeIndex);
      const named = new Map();
      for (const row of rows) {
        const {element,index}=row;
        if (element.kind==='space' && media[index]?.region==='air' && !element.clear_aperture) continue;
        const assembly=assemblyAt(project,index);
        named.set(assembly ?? index,assembly?.name || element.name);
      }
      const label=multiple ? [...named.values()].join(' / ') || ui(rows.length+' 个光路段',rows.length+' optical segments') : rows[0].element.name;
      const activate=e=>{
        if(!multiple){onSelect(rows[0].index);onInspect(e.currentTarget);return;}
        trigger.current=e.currentTarget;setGroupKey(groupKey===key?null:key);
      };
      return <g key={key} role="button" tabIndex={0} aria-label={multiple?ui('选择此处的 ','Select here: ')+label:ui('定位 ','Locate ')+label+'（'+(rows[0].index+1)+'）'}
        aria-expanded={multiple?key===groupKey:undefined} aria-controls={key===groupKey?chooserId:undefined}
        className={'bench-object-label'+(active?' selected':'')+(!multiple && adjustableGap(project,rows[0].index)?' bench-gap-label':'')} onClick={activate}
        onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();activate(e);}}}>
        <line x1={group.at} x2={group.at} y1="-7" y2="5"/>
        <rect x={group.boxLeft} y="-32" width={group.boxWidth} height="26" rx="5"/>
        <foreignObject x={group.boxLeft+3} y="-32" width={Math.max(1,group.boxWidth-6)} height="26" pointerEvents="none">
          <div className="bench-object-name">{label}{multiple?' ▾':''}</div>
        </foreignObject>
        <title>{rows.map(r=>(r.index+1)+'. '+r.element.name+' · '+axialLabel(r,ui)).join('\n')}</title>
      </g>;
    })}
    {ticks.map(({z,label},i)=><g key={i} data-z-tick={z}><line className="bench-grid" x1={x(z)} x2={x(z)} y1="46" y2={246+extra} /><text x={x(z)} y={264+extra} textAnchor="middle">{label}</text></g>)}
    {[-1, 0, 1].map(sign => <g key={sign}><line className={sign ? 'bench-grid' : 'bench-axis'} x1={left} x2={right} y1={y(sign * range)} y2={y(sign * range)} />
      <text x={left - 9} y={y(sign * range) + 4} textAnchor="end">{sign && !widest ? '—' : number(sign * range * 1000)}</text></g>)}
    <text x={left} y={routes.length ? 42 : 24} style={{fontSize:'11px'}}>{engineering?ui('相对工程光轴 · ','Relative to optical axis · ')+(projection==='tangential'?'T':'S'):ui('相对束心','Relative to beam center')} / μm</text><text x={right} y={289+extra} textAnchor="end">{longest===earliest?ui('参考面重合 · 放置标尺 / mm','Coincident planes · placement ruler / mm'):offset?ui('相对 z = '+offset+' mm 的距离 / mm','Offset from z = '+offset+' mm / mm'):ui('轴向距离 z / mm','Axial distance z / mm')}</text>
    {isLocal && <rect className="bench-pan-ruler" x={left-10} y={246+extra} width={right-left+12} height="47" fill="transparent" onPointerDown={startPan}>
      <title>{ui('拖动刻度平移视野','Drag ruler to pan view')}</title></rect>}
    <g clipPath={'url(#'+clipId+')'}>
    <rect className="bench-cursor-field" x={left} y="54" width={axisEnd-left} height={175+extra}
      onClick={e=>{const z=eventZ(e);if(Number.isFinite(z))placeCursor(z);}}>
      <title>{ui('点选空白处，移动测量游标','Click empty space to move measurement cursor')}</title></rect>
    <g pointerEvents="none">
    {visibleRows.filter(row => row.element.length_mm > 0 && (row.element.kind !== 'space' || media[row.index]?.region !== 'air')).map(row =>
      <MaterialSpan key={row.index} row={row} x={z=>Math.max(left-64,Math.min(axisEnd+64,x(z)))} mid={mid} extra={extra}
        medium={media[row.index]} selected={row.index===activeIndex} halfHeight={opticHeights[row.index]}/>)}
    {visibleRows.filter(row=>row.element.kind==='space' && row.element.length_mm>0 && media[row.index]?.region==='air' &&
      inView(row.start) && inView(row.end)).map(row=>{
      const start=x(row.start), end=x(row.end), label=number(row.end-row.start)+' mm';
      if(end-start < Math.max(62,label.length*7+24))return null;
      return <g className="bench-distance" key={row.index} transform={'translate(0 '+(243+extra)+')'}>
        <path d={`M${start} -3v6m0 -3H${end}m0 -3v6`}/>
        <text x={(start+end)/2} y="-4" textAnchor="middle">{label}</text>
        <title>{row.element.name+' · '+axialLabel(row,ui)}</title></g>;
    })}
    </g>
    <IncidentTrainOverlay {...incidentTrain} layer="body"/>
    <g pointerEvents="none" clipPath={modeScaled?'url(#'+beamClipId+')':undefined}>
      {engineering ? <>
        {visibleProjections.filter(trace=>trace.layer==='current').map(trace=>
          <BeamLight key={trace.uid} bands={trace.bands} palette={trace.uid==='primary'?'primary':'incident'}
            x={x} y={y} tolerance={.25*range/vertical}/>)}
        {visibleProjections.map(trace=><ProjectedTrace key={trace.layer+'/'+trace.uid} profile={trace} axis={projection}
          uid={trace.uid} layer={trace.layer} x={x} y={y} tolerance={.25*range/vertical}/>)}
      </> : <>
        {drawWidthLight(result?.planes)}{drawWidthLight(incident(result)?.axes,true)}
        {draw(saved,true)}{drawIncident(saved,true)}
        {previous && previous!==saved && <g className="bench-previous-profile" data-previous-profile="true">
          {draw(previous,false)}{drawIncident(previous,false)}</g>}
        {draw(result,false)}{drawIncident(result,false)}
      </>}
    </g>
    <IncidentTrainOverlay {...incidentTrain} layer="controls"/>
    <AssemblySpan project={project} rows={positions} index={activeIndex} x={boundedX} visible={overlaps} y={220+extra}/>
    {view.start < 0 && inView(0) && <text x={x(0)} y="72" textAnchor="middle">{ui('主光路起点','Main path origin')}</text>}
    {inView(probeZ) && probeZ>=0 && probeZ<=physicalLength && probeZ>=probeControl.min && probeZ<=probeControl.max && <g className="bench-probe-marker" data-plane={probe.uid} data-z-mm={probeZ}
      role="slider" tabIndex={0} aria-label={ui('移动观察面 ','Move observation plane ')+probe.name} aria-valuenow={probeZ} aria-valuemin={probeControl.min} aria-valuemax={probeControl.max}
      aria-valuetext={'z = '+positionText(probeZ)+' mm'} aria-orientation="horizontal" aria-disabled={disabled}
      onFocus={onSelectProbe}
      onPointerDown={e=>{onSelectProbe();start(e,probeControl,moveObservationPlane);}}
      onKeyDown={e=>{
        if(disabled || gesture.active.current || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
        e.preventDefault();
        const increment=Math.min((probeControl.max-probeControl.min)/1000,(view.end-view.start)/100);
        const step=Math.max(increment, Math.abs(probeZ)*Number.EPSILON, Number.MIN_VALUE)*(e.shiftKey?10:1);
        const desired=e.key==='Home'?probeControl.min:e.key==='End'?probeControl.max:probeZ+(e.key==='ArrowRight'?step:-step);
        const target=Math.max(probeControl.min,Math.min(probeControl.max,desired));
        if (isLocal && !inView(target)) changeCamera(revealPosition(view,bounds,target));
        onEdit(moveObservationPlane(project,probeControl,target));
      }}>
      <title>{`${probe.name} · z = ${positionText(probeZ)} mm · ${disabled ? ui('当前只读','Read only') : ui('拖动或按左右键移动观察面','Drag or press Left/Right to move observation plane')}`}</title>
      <line x1={x(probeZ)} x2={x(probeZ)} y1="64" y2={222+extra} strokeDasharray="4 4" />
      <circle className="bench-probe-grip" cx={x(probeZ)} cy="61" r="10" />
      <path d={`M ${x(probeZ)-5} 59 h10 l-5 7 z`}/>
      <rect x={x(probeZ)-11} y="52" width="22" height="22" fill="transparent" stroke="none" />
    </g>}
    {visibleRows.map(row => {
      const gap = adjustableGap(project, row.index);
      const air = row.element.kind==='space' && row.element.length_mm>0 && !row.element.clear_aperture && media[row.index]?.region==='air';
      const z = elementMarkerZ(project,row);
      if (!inView(z)) return null;
      const handle = x(z);
      const selected = row.index === activeIndex;
      const movable = span > 0 && Boolean(positionControl(project, row.index, positions)) && !disabled;
      const rowY = gap || air ? 238+extra : mid;
      const halfHeight = opticHeights[row.index];
      const hasPupil = Boolean(showPhysicalPupils && row.element.clear_aperture);
      const title = [row.element.name+' · '+axialLabel(row,ui),
        hasPupil && projectedPupilTitle(row.element.clear_aperture,projection)].filter(Boolean).join(' · ');
      return <g key={row.element.uid || row.index} className={'bench-handle' + (selected ? ' selected' : '') + (movable ? ' movable' : '')}
        data-element-uid={row.element.uid}
        {...svgButton(el=>{onSelect(row.index);onInspect(el);},true)}
        aria-label={ui('选择 ','Select ') + row.element.name + '（' + (row.index + 1) + '）'} aria-pressed={selected}
        onFocus={() => onSelect(row.index)}
        onPointerDown={e=>startHostMove(e,row.index)}>
        <title>{title}</title>
        {selected && <text x={handle-left<110?Math.max(handle,left+8):handle} y="41" style={{fontSize:'12px',fill:'var(--ui-champagne)',fontWeight:600}} textAnchor={handle-left<110?'start':axisEnd-handle<110?'end':'middle'}>{gap ? ui('段尾','End') : ui('入射面','Entrance')} · {Number.isFinite(z) ? Number(z.toFixed(4)).toString() : positionText(z)} mm</text>}
        {gap ? <path className="bench-glyph" d={'M' + (handle - 6) + ' '+(rowY-10)+' l6 9 6 -9 z'} /> :
          air ? <line className="bench-glyph" x1={handle} x2={handle} y1={rowY-6} y2={rowY+2}/> :
          row.element.kind === 'lens' ? <ThinLensSymbol className="bench-glyph" x={handle} y={mid} halfHeight={halfHeight} focal={row.element.focal_mm}/> :
          row.element.kind === 'mirror' ? <MirrorGlyph x={handle} y={mid} halfHeight={halfHeight} element={row.element}
            orientation={mirrorOrientation(project.system.mode,row.index)} className="bench-glyph bench-mirror" backing/> :
          row.element.kind === 'space' && row.element.clear_aperture && (!row.element.length_mm || media[row.index]?.region==='air') ?
            (hasPupil ? <path className="bench-face-mark" d={`M${handle} ${mid+halfHeight+2}v4`}/> :
              <ApertureGlyph x={handle} y={mid} halfHeight={halfHeight} aperture={row.element.clear_aperture} axis={projection} className="bench-glyph"/>) :
          row.element.kind === 'thick_lens' || media[row.index]?.region !== 'air' ?
            <path className="bench-face-mark" d={`M${handle} ${mid+halfHeight+2}v5`}/> :
          <line className="bench-glyph" x1={handle} x2={handle} y1={mid-50} y2={mid+50} strokeWidth="3" />}
        {hasPupil && <ProjectedPupilGlyph x={handle} y={y} top={mid-halfHeight} bottom={mid+halfHeight}
          aperture={row.element.clear_aperture} axis={projection}/>}
        <rect x={handle - 12} y={rowY - (gap || air ? 13 : halfHeight+2)} width="24" height={gap || air ? 28 : 2*halfHeight+4} fill="transparent"><title>{title}</title></rect>
      </g>;
    })}
    {inView(cursorZ) && <g className="bench-cursor-overlay" transform={'translate('+x(cursorZ)+' 0)'}>
      <line className="bench-cursor-line" x1="0" x2="0" y1="73" y2={212+extra}/>
      {engineering ? inHeight(center.value) && <circle className="bench-cursor-dot" r="3" cy={y(center.value)}/> :
        radii.map((sample,i)=>inHeight(sample.value) && <circle key={i} className={'bench-cursor-dot '+(i?'s':'t')} r={i?2:3.5} cy={y(sample.value)}/>)}
      <g className="bench-cursor-grip" role="slider" aria-label={ui('测量游标','Measurement cursor')} aria-orientation="horizontal" tabIndex={0}
        aria-valuenow={cursorZ} aria-valuemin={earliest} aria-valuemax={longest} aria-valuetext={positionText(cursorZ)+' mm'}
        onPointerDown={dragCursor} onKeyDown={e=>{
          if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key) || gesture.active.current)return;
          e.preventDefault();
          const step=Math.max(span/500,Math.abs(cursorZ)*Number.EPSILON)*(e.shiftKey?10:1);
          placeCursor(e.key==='Home'?earliest:e.key==='End'?longest:Math.max(earliest,Math.min(longest,cursorZ+(e.key==='ArrowRight'?step:-step))));
        }}>
        <title>{ui('测量游标 · 拖动或按左右键读数，Shift 加大步长','Measurement cursor · Drag or press Left/Right to sample, Shift for larger steps')}</title>
        <rect x="-13" y={202+extra} width="26" height="22" fill="transparent"/>
        <path d={`M -5 ${216+extra} l5 -6 5 6 z`}/>
      </g></g>}
    {inView(probeSample?.z_mm) && stationMarks.filter(mark=>inHeight(mark.radius)).map(({uid,axis,radius})=>{
      const primary = uid==='primary';
      const name = primary ? (project.system.mode==='single_pass'?ui('主光束','Main beam'):ui('腔模','Cavity mode')) : activeRoute.path.name;
      return <g key={uid+axis} data-probe-beam={uid} data-radius-mm={radius} aria-hidden="true" pointerEvents="none"
        className={'bench-station-mark '+(primary?'primary':'incident')} transform={'translate('+x(probeSample.z_mm)+' '+y(radius)+')'}>
        <title>{`${name} · ${axis} ${ui('半径','radius')} ${number(radius*1000)} μm`}</title>
        {primary ? <path d="M0 -7 7 0 0 7 -7 0Z"/> : <circle r="3.5"/>}
      </g>;
    })}
    {observations.filter(({reading,radius})=>inView(reading.z_mm) && inHeight(radius)).map(({reading, axis, radius}) => {
      const px=x(reading.z_mm), py=y(radius), axisName=axis==='tangential'?'T':'S';
      const label=ui(
        `实测 ${axisName} 半径 ${number(radius*1000)} μm · z = ${positionText(reading.z_mm)} mm · 工程 #${reading.revision_id} · ${reading.source_path}`,
        `Measured ${axisName} radius ${number(radius*1000)} μm · z = ${positionText(reading.z_mm)} mm · Rev #${reading.revision_id} · ${reading.source_path}`
      );
      return <g key={reading.id+axis} role="button" tabIndex={0} aria-label={ui('打开原件 · ','Open original · ')+label}
        className={'bench-observation'+(reading.beam_uid==='primary'?'':' incident')} data-reading={reading.id}
        data-axis={axis} data-z-mm={reading.z_mm} data-radius-mm={radius} onClick={()=>onOpenReading(reading)}
        onKeyDown={e=>{if(e.key==='Enter' || e.key===' '){e.preventDefault();onOpenReading(reading);}}}>
        <title>{`${label} · ${reading.wavelength_nm} nm · ${reading.locator || ''} · ${reading.conditions || ''}`}</title>
        {axis==='tangential' ? <circle cx={px} cy={py} r="4"/> : <rect x={px-6} y={py-6} width="12" height="12"/>}
      </g>;
    })}
    </g>
    <g transform={'translate(0 '+extra+')'}><IncidentRails project={project} media={media} projection={projection} routes={routes} activeUid={activeRoute?.path.uid} selected={armSelection}
      x={boundedX} inView={inView} overlaps={overlaps} left={left} right={right} disabled={disabled}
      onSelect={onSelectArm} onSelectHost={onSelect} onInspect={onInspect} startHostMove={startHostMove} start={start}/></g>
  </svg>
  <BenchCursor z={cursorZ} bounds={{start:earliest,end:longest}} reference={reference} pinned={pinned} hovering={hovering}
    rows={cursorRows} center={center} centerName={selectedBeam.name} axis={projection==='tangential'?'T':'S'} awaiting={awaiting} onSet={placeCursor}
    onFollow={()=>{setCursor(null);setHover(null);revealCursor(referenceZ);}}/>
  {plotTarget?.reveal && !Number.isFinite(focusZ) && <small role="status" className="bench-hint">
    {onProbe?ui('观察面尚无有效轴向位置。请核对观察面的参考位置及范围。','Observation plane has no valid axial position. Verify its reference element and range.'):ui('所选光学对象尚无有效轴向位置。请核对支路的接入位置。','Selected optical object has no valid axial position. Verify the branch attachment point.')}</small>}
  <BeamReadingRail readings={readings.filter(r=>inView(r.z_mm))} width={width} x={x} left={left} right={right} onOpenReading={onOpenReading}
    beamName={uid=>uid==='primary'?ui('主光束','Main beam'):routes.find(r=>r.path.uid===uid)?.path.name || uid}/>
  {opened && <div ref={chooser} id={chooserId} className="bench-object-chooser" role="group" aria-label={ui('选择相邻元件','Select adjacent element')}
    onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();closeChooser();}}}>
    <strong>{ui('选择元件','Select optic')}</strong>
    {opened.rows.map(row=><button type="button" key={row.element.uid || row.index} aria-pressed={activeIndex===row.index}
      onClick={()=>{onSelect(row.index);closeChooser();onInspect(trigger.current);}}>{row.index+1}. {row.element.name}<small>{axialLabel(row,ui)}</small></button>)}
    <button type="button" onClick={closeChooser}>{ui('关闭','Close')}</button>
  </div>}</>;
}
