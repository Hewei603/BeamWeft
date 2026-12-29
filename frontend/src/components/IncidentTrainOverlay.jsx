import React, {useMemo} from 'react';
import {incidentControl, moveIncidentElement} from './benchGeometry';
import {groupPlotLabels} from './plotLabels';
import {opticalMedia} from './opticalMedia';
import {positionText} from './plotViewport';
import {svgButton} from './usePointerGesture';
import {ApertureGlyph, LensBody, MirrorGlyph, ProjectedPupilGlyph, projectedPupilTitle} from './OpticGlyph';
import ThinLensSymbol from './ThinLensSymbol';
import MaterialGlyph from './MaterialGlyph';
import './IncidentTrainOverlay.css';

function TrainLabels({items, x, left, right, selectedIndex, activate}) {
  if (!items.length) return null;
  // The second lane sits below the host labels. Reserve their possible 150px
  // nameplate at the host entrance in the upper lane.
  const laneEnd = Math.min(right+12, x(0)+12);
  const groups = groupPlotLabels(items,z=>x(z),laneEnd, item=>item.anchor);
  return groups.map((group,i)=>{
    const upperEnd = Math.min(group.boxLeft+group.boxWidth,x(0)-77);
    const lanes = group.rows.length===2 && upperEnd-group.boxLeft>=34 ? [[group.rows[0]],[group.rows[1]]] : [group.rows];
    return lanes.map((rows,k)=>{
      const upper = lanes.length===2 && k===0;
      const boxStart = Math.max(2,left-58,group.boxLeft);
      const width = (upper ? upperEnd : Math.min(laneEnd,group.boxLeft+group.boxWidth))-boxStart;
      if (width<16) return null;
      const top = upper ? -29 : -3, item=rows[0];
      const active = rows.some(r=>r.index===selectedIndex);
      const title = rows.map(r=>r.name+' · '+positionText(r.start)+' mm').join('\n');
      if (rows.length===1) return <g key={item.key} className={'incident-train-label'+(active?' chosen':'')}
        {...svgButton(el=>activate(item.index,el))} aria-label={'查看支路 '+item.name} aria-pressed={active}>
        <title>{title}</title>
        <line x1={x(item.anchor)} x2={x(item.anchor)} y1={top+18} y2={top+22}/>
        <rect x={boxStart} y={top} width={width} height="18" rx="3"/>
        <foreignObject x={boxStart+2} y={top} width={Math.max(1,width-4)} height="18" pointerEvents="none">
          <span className="incident-train-name">{item.name}</span></foreignObject>
      </g>;
      return <foreignObject key={'group-'+i} x={boxStart} y={top} width={width} height="20">
        <select aria-label={'选择邻近的支路元件：'+title} className="incident-train-select" title={title}
          value={active ? rows.find(r=>r.index===selectedIndex).key : ''}
          onChange={e=>{const item=rows.find(r=>r.key===e.target.value);if(item)activate(item.index,e.currentTarget);}}>
          <option value="" disabled>{rows.map(r=>r.name).join(' / ')}</option>
          {rows.map(r=><option key={r.key} value={r.key}>{r.name+' · '+positionText(r.start)+' mm'}</option>)}
        </select></foreignObject>;
    });
  });
}

export default function IncidentTrainOverlay({route, selected, x, y, mid, view, left, right, heightForOptic,vertical,
  projection, hasPhysicalScale, disabled, onSelect, onInspect, start, layer}) {
  const arm=route?.arm;
  const media=useMemo(()=>arm ? opticalMedia(arm.system.elements,arm.component_context,arm.parts) : [],[arm]);
  if (!route?.entrance || !(route.sourceZ<0) || view.start>=0) return null;
  const {path,sourceZ}=route;
  const selectedIndex=selected?.uid===path.uid ? selected.index ?? null : undefined;
  const visible=z=>z>=view.start && z<=view.end;
  const bound=z=>Math.max(left-64,Math.min(right+64,x(z)));
  const choose=index=>onSelect(path.uid,index);
  const activate=(index,el)=>{choose(index);onInspect(el);};
  const optics=route.rows.flatMap(row=>{
    const {element,index}=row, first=sourceZ+row.start, last=sourceZ+row.end;
    // Each path has its own axial origin. Show only the unambiguous part
    // before the host; the rail still owns the complete branch and shared tail.
    if (first>=0 || last>0 || first>view.end || last<view.start) return [];
    if (element.kind==='space' && media[index].region==='air' && !element.clear_aperture) return [];
    const anchor=(Math.max(view.start,first)+Math.min(view.end,last))/2;
    return [{...row,start:first,end:last,anchor,key:element.uid || 'element-'+index,name:element.name}];
  });
  const showSource=visible(sourceZ);
  const sourceName=path.name || '光源';
  const radius=path.tangential?.radius_mm;
  const extent=projection==='width' && Number.isFinite(radius) ? Math.min(vertical,mid-y(radius)) : 0;
  if (layer==='labels') {
    const items=showSource ? [{start:sourceZ,anchor:sourceZ,index:null,key:'source:'+path.uid,name:sourceName},...optics] : optics;
    return <TrainLabels items={items} x={x} left={left} right={right} selectedIndex={selectedIndex} activate={activate}/>;
  }
  return <g data-incident-train={path.uid} data-train-layer={layer}>
    {layer==='controls' && showSource && <g className={'incident-source'+(selectedIndex===null?' chosen':'')}
      {...svgButton(el=>activate(null,el))} aria-label={'查看光源 '+sourceName} aria-pressed={selectedIndex===null}
      transform={`translate(${x(sourceZ)} ${mid})`} data-source-z={sourceZ}>
      <title>{sourceName+' · 输入面 '+positionText(sourceZ)+' mm'+(Number.isFinite(radius)?' · T '+positionText(radius*1000)+' µm':'')}</title>
      {extent>0 && <path className="incident-source-face" d={`M5 ${-extent}H0V${extent}H5`}/>}
      <path className="incident-source-port" d="M-8 -4L-2 0L-8 4Z"/>
      <rect x="-22" y={-Math.max(9,extent)} width="23" height={2*Math.max(9,extent)} fill="transparent"/>
    </g>}
    {optics.map(row=>{
      const {element,index,start:first,end:last}=row, medium=media[index], selected=selectedIndex===index;
      const h=heightForOptic(first,last,element.kind==='mirror'?48:45);
      const a=bound(first), b=bound(last), entranceVisible=visible(first);
      if (layer==='body') {
        if (element.kind==='thick_lens') return <g key={row.key} pointerEvents="none">
          <LensBody x1={a} x2={b} y={mid} halfHeight={h} element={element} className="bench-glass-body" selected={selected}/></g>;
        if (medium.region!=='air') return <MaterialGlyph key={row.key} x1={a} x2={b} y={mid} halfHeight={h} medium={medium} selected={selected}/>;
        if (last>first && element.kind!=='space') return <rect key={row.key} x={a} y={mid-h} width={b-a} height={2*h}
          className="bench-equivalent-body bench-material" pointerEvents="none"/>;
        return null;
      }
      if (!entranceVisible) return null;
      const control=incidentControl(route,index), pupil=element.clear_aperture;
      const info=hasPhysicalScale && pupil ? projectedPupilTitle(pupil,projection) : '';
      const title=path.name+' / '+element.name+' · '+positionText(first)+' mm'+(info?' · '+info:'');
      return <g key={row.key} data-incident-element-z={first} data-element-uid={element.uid}
        className={'bench-handle incident-face'+(selected?' selected':'')+(control && !disabled?' movable':'')}
        {...svgButton(el=>activate(index,el),true)} aria-label={'选择 '+path.name+' / '+element.name+'（'+(index+1)+'）'} aria-pressed={selected}
        onPointerDown={e=>{if(e.button===0 && e.isPrimary!==false){choose(index);start(e,control,moveIncidentElement,onInspect);}}}>
        <title>{title}</title>
        {element.kind==='mirror' ? <MirrorGlyph x={a} y={mid} halfHeight={h} element={element} orientation={-1} className="bench-glyph bench-mirror" backing/> :
          element.kind==='lens' ? <ThinLensSymbol x={a} y={mid} halfHeight={h} focal={element.focal_mm} className="bench-glyph"/> :
          pupil && !hasPhysicalScale && element.kind==='space' && medium.region==='air' ? <ApertureGlyph x={a} y={mid} halfHeight={h} aperture={pupil} axis={projection} className="bench-glyph"/> :
          last===first && !pupil ? <line x1={a} x2={a} y1={mid-h} y2={mid+h} className="bench-glyph" strokeWidth="2"/> : null}
        {hasPhysicalScale && pupil && <ProjectedPupilGlyph x={a} y={y} top={mid-h} bottom={mid+h} axis={projection} aperture={pupil}/>}
        <rect x={a-7} y={mid-h} width="14" height={2*h} fill="transparent"><title>{title}</title></rect>
      </g>;
    })}
  </g>;
}
