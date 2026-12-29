import React,{useMemo,useState} from 'react';
import {useUiText} from '../LanguageContext';
import LabViewport from './LabViewport';
import {labKey,sectionProfiles,sectionTools} from './chainLab';
import {thermalDisplay} from './chainOpticalGeometry';
import {tableSlide} from './lab3d/tableSlide';
import {significant} from './formatQuantity';

export default function ChainLabSection({graph,scene,section,analysis,stale,currentRun,updating,localReady,selection,onSelect,onDragSelect,beginMove,disabled,onSources,onReturn}) {
  const ui=useUiText();
  const tools=useMemo(()=>sectionTools(scene,section),[scene,section]);
  const mode=thermalDisplay(graph,section,currentRun,updating,localReady);
  const profiles=useMemo(()=>{
    if(!mode)return sectionProfiles(section,analysis);
    const local={...section,traces:section.traces.filter(t=>t.field_basis!=='solved-field')};
    return sectionProfiles(local,mode==='no-field'?{...analysis,planes:{}}:analysis);
  },[section,analysis,mode]);
  const note=mode==='cold-preview'?ui('冷腔预览 · 正在复算热腔','Cold cavity preview · Updating pumped cavity'):
    mode==='cold-only'?ui('仅冷腔预览 · 热腔出光待验证','Cold mode only · Pumped output unverified'):
    mode==='no-field'?ui('未得到热腔光场 · 冷腔模见 2D','No hot cavity field · See 2D for cold modes'):null;
  const [lastArm,setLastArm]=useState(null);
  const selectedArm=selection?.node===section.uid&&selection?.path!=='primary'?selection?.path:null;
  if(selectedArm&&lastArm!==selectedArm)setLastArm(selectedArm);
  const arm=section.routes.find(row=>row.path.uid===(selectedArm||lastArm))||section.routes.find(row=>row.entrance)||section.routes[0];
  function beginSlide(key,z) {
    onDragSelect?.(tools.target(key));
    return tableSlide(graph,z,beginMove(graph),(value,gapUid)=>tools.move(graph,key,value,gapUid));
  }
  const gap=scene.gaps.some(item=>item.from_node===section.uid||item.to_node===section.uid);
  return <div className="chain-section-view">
    {section.routes.length>1&&<label className="chain-arm-picker">{ui('入射支路','Incident path')}
      <select value={arm.path.uid} onChange={event=>{
        const path=event.target.value;
        (onDragSelect||onSelect)({node:section.uid,path,kind:'source',uid:path});
      }}>
        {section.routes.map(({path})=><option key={path.uid} value={path.uid}>{path.name||path.uid}</option>)}
      </select>
    </label>}
    <LabViewport project={section.project} analysis={profiles.analysis} stale={stale&&!mode} previewNote={note} onReturn={onReturn} pathUid={arm?.path.uid}
      selectedKey={labKey(section.uid,selection)} suppressSource={profiles.suppressSource}
      getBounds={disabled?undefined:tools.bounds} beginSlide={disabled?undefined:beginSlide}
      onSelect={key=>{const target=tools.target(key);if(target)onSelect(target);}}/>
    <footer className="chain-section-notes">
      <span>{ui('区段局部坐标','Section-local coordinates')}{section.registered&&section.offset_mm!==0&&
        ' · '+ui('整机 z = 本段 z','System z = local z')+(section.offset_mm>0?' + ':' − ')+significant(Math.abs(section.offset_mm),8)+' mm'}</span>
      {gap&&<button type="button" onClick={onSources}>{ui('区段间距待核实','Check section spacing')}</button>}
      {!stale&&section.deferredFields.length>0&&<button type="button" onClick={onSources}>{ui('缺上游光场，相关光束留空','Missing upstream field. Affected beams omitted.')}</button>}
      {!stale&&profiles.sampled.size>0&&<span>{ui('包含整机空间采样','Includes system field samples')}</span>}
      {profiles.omitted.size>0&&<span>{ui('多通道未合并，可在光束半径中逐一核对。','Channels kept separate. Inspect them in Beam radius.')}</span>}
      {section.project.network?.components?.length>0&&<span>{ui('未配准的网络器件未显示','Unregistered network optics omitted')}</span>}
    </footer>
  </div>;
}
