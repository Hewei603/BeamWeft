import React,{useCallback,useMemo,useState} from 'react';
import {useUiText} from '../LanguageContext';
import LabViewport from './LabViewport';
import {ActivitySection} from './CanvasActivity';
import {labKey,labProfiles,sectionTools,systemLabKey} from './chainLab';
import {chainLabScene} from './chainLabScene';
import {tableSlide} from './lab3d/tableSlide';
import {significant} from './formatQuantity';

function modeNote(mode,ui){
  return mode==='cold-preview'?ui('冷腔预览 · 正在复算热腔','Cold cavity preview · Updating pumped cavity'):
    mode==='cold-only'?ui('仅冷腔预览 · 热腔出光待验证','Cold mode only · Pumped output unverified'):
    mode==='no-field'?ui('未得到热腔光场 · 冷腔模见 2D','No hot cavity field · See 2D for cold modes'):null;
}

export default function ChainLabSection({graph,scene,section,analyses,requests,changed,reference,currentRun,selection,onSelect,onDragSelect,beginMove,laneOffsets,disabled,onSources,onReceivers,onReturn,missionFx}) {
  const ui=useUiText();
  const [singleArm,setSingleArm]=useState(false);
  const manyArms=scene.sections.length===1&&section?.routes.length>1;
  const overview=!section||(manyArms&&!singleArm);
  const tools=useMemo(()=>sectionTools(scene,overview?null:section),[scene,section,overview]);
  const profiles=useMemo(()=>{
    const active=new Map(requests.map(r=>[r.node.uid,r.active]));
    return (section?[section]:scene.sections).map(row=>{
      const current=active.get(row.uid),updating=changed?.has(row.uid);
      const profile=labProfiles(graph,row,analyses[row.uid],currentRun,updating,Boolean(current?.data),overview);
      const stale=Boolean(updating&&reference&&(!profile.mode||profile.sampled.size))||(!current&&row.has_analysis);
      return {...profile,stale};
    });
  },[section,scene,graph,analyses,requests,currentRun,changed,reference,overview]);
  const buildScene=useCallback((preferences,ui)=>chainLabScene(profiles,preferences,ui,laneOffsets),[profiles,laneOffsets]);
  const stale=profiles.some(row=>row.stale);
  const notes=profiles.filter(p=>p.mode).map(p=>
    (section?'':(p.section.label||p.section.uid)+' · ')+modeNote(p.mode,ui));
  const note=stale?null:notes.join(' / ');
  const [lastArm,setLastArm]=useState(null);
  const selectedArm=section&&selection?.node===section.uid&&selection?.path!=='primary'?selection?.path:null;
  if(selectedArm&&lastArm!==selectedArm)setLastArm(selectedArm);
  const arm=section?.routes.find(row=>row.path.uid===(selectedArm||lastArm))||section?.routes.find(row=>row.entrance)||section?.routes[0];
  function beginSlide(key,z,item,table) {
    onDragSelect?.(tools.target(key));
    return tableSlide(graph,z,beginMove(graph,table),(value,gapUid)=>tools.move(graph,key,value,gapUid));
  }
  const gap=scene.gaps.some(item=>!section||item.from_node===section.uid||item.to_node===section.uid);
  const independent=scene.components.length>1||scene.components.some(c=>!c.consistent);
  const receiver=currentRun?.spatial?.receivers?.find(row=>selection?.kind==='plane'&&
    selection.node===row.node_uid&&selection.uid===row.field?.plane?.plane_uid);
  return <div className="chain-section-view">
    {section?.routes.length>1&&<label className="chain-arm-picker">{ui('入射支路','Incident path')}
      <select value={overview?'':arm.path.uid} onChange={event=>{
        const path=event.target.value;
        setSingleArm(Boolean(path));
        if(!path)return;
        (onDragSelect||onSelect)({node:section.uid,path,kind:'source',uid:path});
      }}>
        {manyArms&&<option value="">{ui('全部支路','All incident paths')}</option>}
        {section.routes.map(({path})=><option key={path.uid} value={path.uid}>{path.name||path.uid}</option>)}
      </select>
    </label>}
    <ActivitySection.Provider value={overview?null:section.uid}>
    <LabViewport project={section?.project} analysis={!overview&&profiles[0].analysis} stale={stale} previewNote={note} onReturn={onReturn} pathUid={overview?undefined:arm?.path.uid}
      buildScene={overview?buildScene:undefined} foldScope={scene.sections.map(s=>s.uid)}
      selectedKey={overview?systemLabKey(selection):labKey(section.uid,selection)} suppressSource={!overview&&profiles[0].suppressSource}
      getBounds={disabled?undefined:tools.bounds} beginSlide={disabled?undefined:beginSlide}
      missionFx={missionFx}
      onSelect={key=>{const target=tools.target(key);if(target)onSelect(target);}}/>
    </ActivitySection.Provider>
    <footer className="chain-section-notes">
      {!stale&&receiver&&onReceivers&&<button type="button" onClick={onReceivers}>
        {ui('查看接收面光斑与功率密度','Receiver spot and irradiance')} ↗
      </button>}
      {section?<span>{ui('区段局部坐标','Section-local coordinates')}{section.registered&&section.offset_mm!==0&&
        ' · '+ui('整机 z = 本段 z','System z = local z')+(section.offset_mm>0?' + ':' − ')+significant(Math.abs(section.offset_mm),8)+' mm'}</span>:
        <span>{independent?ui('未配准区段分行显示，各用独立原点','Unregistered sections use separate rows and origins'):
          ui('整机轴向坐标','System axial coordinates')}</span>}
      {gap&&<button type="button" onClick={onSources}>{ui('区段间距待核实','Check section spacing')}</button>}
      {!stale&&profiles.some(p=>p.section.deferredFields.length)&&<button type="button" onClick={onSources}>{ui('缺上游光场，相关光束留空','Missing upstream field. Affected beams omitted.')}</button>}
      {!stale&&profiles.some(p=>p.sampled.size)&&<span>{ui('包含整机空间采样','Includes system field samples')}</span>}
      {profiles.some(p=>p.omitted.size)&&<span>{ui('多通道未合并，可在光束半径中逐一核对。','Channels kept separate. Inspect them in Beam radius.')}</span>}
      {profiles.some(p=>p.section.project.network?.components?.length)&&<span>{ui('未配准的网络器件未显示','Unregistered network optics omitted')}</span>}
    </footer>
  </div>;
}
