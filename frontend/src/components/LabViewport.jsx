import React, {lazy, Suspense, useMemo, useState} from 'react';
import {useUiText} from '../LanguageContext';
import {benchScene,foldIncidence,launchAt,placementZ} from './labScene';
import {withTableBounds} from './labPath';
import {terminalItems} from './observationMotion';
import {adjustableGap} from './benchGeometry';
import {PALETTE_ITEMS} from './benchPresets';
import {customPrescription,opticDraft,opticFields,placementCards} from './opticPrescription';
import {labels} from './CustomOpticForm';
import './LabViewport.css';

const LabTable=lazy(()=>import('./lab3d/LabTable'));
const fmt=value=>Number.isFinite(value)?String(Number(value.toPrecision(6))):'—';

class TableBoundary extends React.Component {
  state={failed:false};
  componentDidCatch(){this.props.onFailure();}
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?this.props.fallback:this.props.children;}
}

export function LabViewSwitch({view,onChange}){
  const ui=useUiText();
  return <div className="lab-view-switch" role="group" aria-label={ui('光学视图','Optical view')}>
    <button type="button" aria-pressed={view==='2d'} onClick={()=>onChange('2d')}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10h16M2 4c8 0 8 12 16 12M2 16C10 16 10 4 18 4"/></svg>
      {ui('2D 光路','2D path')}</button>
    <button type="button" aria-pressed={view==='3d'} onClick={()=>onChange('3d')}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m2 6 8-4 8 4v8l-8 4-8-4zM2 6l8 4 8-4m-8 4v8"/></svg>
      {ui('3D 实验台','3D lab')}</button>
  </div>;
}

function inputDescription(launch,ui){
  const axis=launch?.tangential;
  const radius=axis?.radius_mm;
  if(!Number.isFinite(radius))return ui('半径待补','Missing radius');
  const state=axis.wavefront==='unknown'?ui('波前未知','Unknown wavefront'):
    axis.wavefront==='waist'?ui('束腰','Waist'):Number.isFinite(axis.curvature_mm)?'R = '+fmt(axis.curvature_mm)+' mm':'';
  return ['T '+fmt(radius*1000)+' µm',state].filter(Boolean).join(' · ');
}

export function PathOrigin({system,route}){
  const ui=useUiText();
  const launch=launchAt(system);
  const branch=route?.path;
  return <details className="path-origin">
    <summary>{launch?ui('给定输入面','Specified input'):ui('冷腔模式','Cold cavity')}
      {launch?' · '+inputDescription(launch,ui):ui(' · 起振未判定',' · Threshold untested')}
      {branch && <> / {fmt(branch.wavelength_nm)} nm · {Number.isFinite(route.sourceZ)?'z '+fmt(route.sourceZ)+' mm':ui('位置未定','Unplaced')} · {inputDescription(branch,ui)}</>}
    </summary>
    <p>{launch?ui('从已知截面开始，上游发光过程未建模。仅有光斑尺寸且波前未知时，保留该截面，不外推传播。','The model starts at this plane. A measured radius alone does not establish the wavefront or subsequent propagation.'):
      ui('轮廓表示能往返自洽的腔模。判断能否起振还需要增益和损耗。','The mode repeats after a round trip. Lasing also depends on gain and loss.')}</p>
    {branch && <p>{branch.name} · {ui('支路起点为给定输入面，上游未建模。','This input plane has no modeled upstream source.')} {branch.source_note}</p>}
    {system.source_note && <p>{system.source_note}</p>}
  </details>;
}

function PlaceOptic({placement,project,picked}){
  const ui=useUiText();
  const {positions,catalog,models,insert}=placement;
  const [choice,setChoice]=useState('lens_thin');
  const options=useMemo(()=>placementCards(PALETTE_ITEMS,catalog),[catalog]);
  const [target,setTarget]=useState(null);
  const [value,setValue]=useState('');
  const [params,setParams]=useState({});
  const hint=React.useId();
  const gaps=positions.filter(row=>row.end>row.start && adjustableGap(project,row.index));
  if(!gaps.length)return null;
  const gap=gaps.find(row=>row.index===target) ||
    gaps.find(row=>row.index===picked?.index && picked?.pathUid==='primary') || gaps[0];
  if(!options.length)return null;
  const card=options.find(item=>item.id===choice)??options[0];
  const defaults=opticDraft(card,catalog,models);
  const mirror=card.build().kind==='mirror';
  const fields=opticFields(card,models,catalog).filter(field=>!mirror||field!=='aoi_deg');
  const edited=customPrescription(card,params,project.system.wavelength_nm,catalog,models);
  const spec=edited.model??card.build();
  const limit=gap.end-(spec.length_mm||0);
  const z=placementZ(value,gap.start,limit);
  const aoi=mirror?foldIncidence(params.aoi_deg?.trim()||'15'):undefined;
  const needsAngle=mirror&&aoi===null;
  const valid=Number.isFinite(z)&&!needsAngle&&!edited.problem;
  const submit=e=>{
    e.preventDefault();
    if(!valid)return;
    e.currentTarget.parentElement.open=false;
    insert(gap,card.presetKey,z-gap.start,aoi,spec);
    setValue('');setTarget(null);setParams({});
  };
  return <details className="lab-place">
    <summary>{ui('＋ 放入器件','＋ Place optic')}</summary>
    <form onSubmit={submit}>
      <label>{ui('主光路空气段','Main path gap')}
        <select value={gap.index} onChange={e=>{setTarget(Number(e.target.value));setValue('');}}>
          {gaps.map(row=><option key={row.index} value={row.index}>{row.element.name} · {fmt(row.start)} – {fmt(row.end)} mm</option>)}
        </select></label>
      <label>{ui('器件','Optic')}<select value={card.id} onChange={e=>{setChoice(e.target.value);setValue('');setParams({});}}>
        {options.map(item=><option value={item.id} key={item.id}>{ui(item.zh,item.en)}</option>)}
      </select></label>
      {fields.map(field=><label key={field}>{ui(...(labels[field]??[field,field]))}
        <input inputMode="decimal" value={params[field]??''} placeholder={defaults[field]||(field==='width_mm'?ui('不限制','Unbounded'):ui('平面','Flat'))}
          aria-invalid={edited.field===field} onChange={e=>setParams({...params,[field]:e.target.value})}/>
      </label>)}
      <label>{ui('入射面 z / mm','Entrance z / mm')}
        <input inputMode="decimal" value={value} placeholder={fmt(z)} aria-invalid={!Number.isFinite(z)} onChange={e=>setValue(e.target.value)}/>
      </label>
      {mirror&&<label>{ui('入射角 / °','AOI / °')}
        <input inputMode="decimal" value={params.aoi_deg??''} placeholder="15" aria-invalid={needsAngle} aria-describedby={hint}
          onChange={e=>setParams({...params,aoi_deg:e.target.value})}/>
      </label>}
      <button type="submit" className="btn btn-primary" disabled={!valid}>{ui('放置','Place')}</button>
      <small id={hint} role="status">{edited.problem?ui(...edited.problem):limit<gap.start?ui('器件长度超出该段','Optic longer than gap'):
        needsAngle?ui('折镜入射角须大于 0° 且小于 85°。','Enter a fold mirror angle greater than 0° and less than 85°.'):
        (valid?ui('可用范围 ','Available range '):ui('请输入范围内的十进制数 ','Enter a decimal within '))+fmt(gap.start)+' – '+fmt(limit)+' mm'}
        {valid&&<> · {ui('留空使用所示默认值','Blank fields use the displayed defaults')}</>}
        {valid&&mirror&&<> · {ui('两臂夹角 ','Arm angle ')}{fmt(aoi*2)}°</>}
      </small>
    </form>
  </details>;
}

// Fold handedness is a local viewing preference. The optical prescription
// contains incidence angles, and has no left/right installation coordinate.
function foldKey(project){
  const {mode,elements}=project.system;
  // Inserting another folding mirror must not reset the preceding folds.
  const end=mode==='standing_wave'?elements.at(-1)?.uid:null;
  return 'beamweft:fold:'+JSON.stringify([globalThis.location?.pathname,mode,elements[0]?.uid,end]);
}

function readFolds(key){
  try{
    const saved=JSON.parse(globalThis.localStorage?.getItem(key) || '{}');
    return saved && typeof saved==='object'?saved:{};
  }catch{return {};}
}

function TableFolds({scene,picked,preferences,update,select}){
  const ui=useUiText();
  const issue=scene.foldIssue&&<div className="lab-fold-issue">{scene.foldIssue}
    {scene.invalidFold&&<button type="button" className="bench-text-btn" onClick={()=>select(scene.invalidFold)}>{ui('定位折镜','Select mirror')}</button>}
  </div>;
  if(!scene.turns?.length || (issue&&!scene.allPaths))return issue||null;
  const {folded,turns}=scene;
  const turn=turns.find(t=>t.key===picked?.key)||turns[0];
  const label=t=>t.label+' · '+fmt(t.z)+' mm';
  return <>{issue}<div className="lab-fold" role="group" aria-label={ui('台面布局','Table layout')}>
    <div className="lab-fold-switch">
      <button type="button" aria-pressed={folded} onClick={()=>update({...preferences,unfolded:false})}>{ui('平面折叠','Folded')}</button>
      <button type="button" aria-pressed={!folded} onClick={()=>update({...preferences,unfolded:true})}>{ui('展开','Unfolded')}</button>
    </div>
    {folded&&<>
      <select aria-label={ui('选择折镜','Folding mirror')} value={turn.key} onChange={e=>select(e.target.value)}>
        {turns.map(t=><option key={t.key} value={t.key}>{label(t)}</option>)}
      </select>
      <div className="lab-fold-switch" role="group" aria-label={ui('折向','Fold direction')}>
        {[-1,1].map(side=><button key={side} type="button" aria-pressed={turn.sign===side}
          onClick={()=>update({...preferences,[turn.key]:side})}>{side<0?ui('左折','Left'):ui('右折','Right')}</button>)}
      </div>
      <span title={ui('两臂夹角为入射角的两倍。折向仅在本机记忆，不改求解参数。','Arm angle is twice the angle of incidence. Fold direction is a local display preference and leaves the solver unchanged.')}>
        {ui('两臂夹角 ','Arm angle ')}{fmt(2*turn.aoi)}° · {ui('折向仅供布局','Display only')}
      </span>
    </>}
  </div></>;
}

export default function LabViewport({project,analysis,stale,previewNote,selectedKey,onSelect,beginSlide,getBounds,pathUid,suppressSource,onReturn,placement,blank=false,buildScene,foldScope,missionFx}){
  const ui=useUiText();
  const [failed,setFailed]=useState(false);
  const [showGuide,setShowGuide]=useState(true);
  const [linkedKey,setLinkedKey]=useState(null);
  if(linkedKey && linkedKey!==selectedKey)setLinkedKey(null);
  const prefKey=buildScene?'beamweft:system-fold:'+JSON.stringify([globalThis.location?.pathname,foldScope]):foldKey(project);
  const [preference,setPreference]=useState(()=>({key:prefKey,data:readFolds(prefKey)}));
  if(preference.key!==prefKey)setPreference({key:prefKey,data:readFolds(prefKey)});
  function updateFolds(next){
    setPreference({key:prefKey,data:next});
    try{globalThis.localStorage?.setItem(prefKey,JSON.stringify(next));}catch{/* Session-only in private mode. */}
  }
  const data=useMemo(()=>blank?{min:0,max:0,items:[],beams:[],widths:[],magnification:1,gaps:[],channels:[]}:
    buildScene?buildScene(preference.data,ui):
    benchScene(project,analysis,{pathUid,suppressSource,preferences:preference.data,ui}),
    [blank,buildScene,project,analysis,pathUid,suppressSource,preference,ui]);
  const movable=Boolean(beginSlide);
  const scene=useMemo(()=>{
    if(!getBounds || !movable)return {...data,showGuide,stale};
    const items=terminalItems(data,getBounds,ui).map(item=>{
      const bounds=getBounds(item.slideKey||item.key);
      // Let users deliberately move a linked assembly/branch as one, but
      // never override a missing solver control or a shared folded vertex.
      if(item.locked && !data.normals?.has(item.key) && bounds?.min<bounds?.max){
        const active=linkedKey===item.key && selectedKey===item.key;
        return withTableBounds({...item,linked:true,locked:!active},bounds,data);
      }
      return withTableBounds(item,bounds,data);
    });
    return {...data,items,showGuide,stale};
  },[data,getBounds,movable,showGuide,stale,linkedKey,selectedKey,ui]);
  const picked=scene.items.find(item=>item.key===selectedKey) || scene.gaps.find(item=>item.key===selectedKey);
  const select=key=>{
    const item=scene.items.find(row=>row.key===key)||scene.gaps.find(row=>row.key===key);
    if(item)onSelect?.(key,item);
  };
  const fallback=<div className="lab-offline" role="status">
    <strong>{ui('三维视图暂不可用','3D view unavailable')}</strong>
    <span>{ui('请检查 WebGL 2 或图形加速。草稿保留，可在 2D 继续编辑。','Check WebGL 2 and graphics acceleration. Continue editing the same draft in 2D.')}</span>
    {onReturn && <button type="button" onClick={onReturn}>{ui('返回 2D 光路','Return to 2D')}</button>}
  </div>;
  return <div className="lab-viewport">
    {!failed&&!blank&&<TableFolds scene={scene} picked={picked} preferences={preference.data} update={updateFolds} select={select}/>}
    <div className="lab-stage">
      {failed?fallback:<TableBoundary fallback={fallback} onFailure={()=>setFailed(true)}>
        <Suspense fallback={<div className="lab-offline" role="status">{ui('正在载入实验台…','Loading lab…')}</div>}>
          <LabTable scene={scene} previewNote={previewNote} selectedKey={selectedKey} onSelect={select}
            beginSlide={beginSlide&&((key,z,item)=>beginSlide(item.slideKey||key,z,item,scene))}
            missionFx={missionFx} onFailure={()=>setFailed(true)}/>
        </Suspense>
      </TableBoundary>}
    </div>
    {!failed && !blank && <div className="lab-meter">
      {placement && <PlaceOptic placement={placement} project={project} picked={picked}/>}
      {(scene.items.length>0||scene.gaps.length>0) && <select aria-label={ui('实验台对象','Lab object')} value={picked?.key||''} onChange={e=>select(e.target.value)}>
        <option value="" disabled>{ui('选择实验台对象','Select an object')}</option>
        {scene.items.map(item=><option value={item.key} key={item.key}>{item.label} · {fmt(item.z)} mm</option>)}
        {!!scene.gaps.length && <optgroup label={ui('空气段','Air gaps')}>{scene.gaps.filter(gap=>!scene.items.some(item=>item.terminal&&item.key===gap.key)).map(gap=>
          <option key={gap.key} value={gap.key}>{gap.label} · {fmt(gap.z)} – {fmt(gap.end)} mm</option>)}</optgroup>}
      </select>}
      {picked && <output>z {fmt(picked.z)}{picked.end>picked.z?' – '+fmt(picked.end):''} mm
        {picked.kind==='source' && <> · {Number.isFinite(picked.radius)?ui('给定截面','Input')+' · T '+fmt(picked.radius*1000)+' µm':ui('参考面 · 半径待补','Reference · Missing radius')}</>}
        {picked.kind==='gap' && <> · {ui('空气段，无实体','Air gap, no mount')}</>}
        {picked.terminal && <> · {ui('拖动会改变末段传播距离并复算','Drag to resize the final free-space interval and recalculate')}</>}
        {picked.kind==='probe'&&!picked.terminal && <> · {ui('取样位置，不截断光束','Sampling station · no beam stop')}</>}
        {picked.locked && <> · {picked.lockReason}</>}
        {picked.linked && <button type="button" className="bench-text-btn" aria-pressed={!picked.locked}
          onClick={()=>setLinkedKey(picked.locked?picked.key:null)}>
          {picked.locked?ui('允许关联对象一起移动','Enable linked motion'):ui('关闭联动拖动','Disable linked motion')}
        </button>}
        {picked.locked && scene.normals?.has(picked.key) && movable &&
          <button type="button" className="bench-text-btn" onClick={()=>updateFolds({...preference.data,unfolded:true})}>
            {ui('展开调整位置','Unfold to adjust position')}
          </button>}
        {!picked.terminal&&picked.min!=null && <> · {ui('可轴向拖动','Drag along axis')} {fmt(picked.min)} – {fmt(picked.max)} mm</>}
        {!picked.locked && picked.min==null && picked.kind!=='gap' && movable && <> · {picked.kind==='source'?
          ui('输入参考面，调整相邻间距可改变物距','Input reference. Adjust adjacent spacing for object distance.'):
          ui('当前无可移动余量，请检查相邻空气段、端面或参考面','No travel available. Check adjacent gaps and reference planes.')}</>}
      </output>}
      {!!scene.sharedStations?.length&&<span title={scene.sharedStations.flatMap(s=>s.labels).join('\n')}>
        {scene.sharedStations.length===1?'z '+fmt(scene.sharedStations[0].z)+' mm · ':''}
        {ui('同位元件可在列表中逐一选择','Select coincident optics individually in the list')}
      </span>}
      <div className="lab-traces">{(scene.legend||scene.channels).map(c=><span key={c.key} title={c.label}>
        <i style={{backgroundColor:c.color}}/>{fmt(c.wavelength)} nm
        {c.mode==='cavity' && ' '+(c.modeLabel??c.label)}
        {c.status==='missing'?ui(' · 暂无 T 包络',' · No T envelope'):c.status==='spot'?ui(' · 仅截面',' · Plane only'):null}
        {c.status!=='missing'&&!c.paired && ui(' · 仅 T 示意',' · T guide only')}
      </span>)}</div>
    </div>}
    {blank?<div className="lab-note">{ui('实验台为空。选择器件或载入模板后显示光路。','Select an optic or a template to start building the path.')}</div>:<div className="lab-note">
      {scene.unplaced && ui('支路位置未定。','Incident path unplaced. ')}
      {scene.armCount>1&&!scene.allPaths && ui('仅显示当前支路。','Selected branch only. ')}
      {scene.separated && ui('分行间距仅供示意。','Row spacing is illustrative. ')}
      {!failed&&scene.beams.length>0 && <label className="lab-guide" title={ui('半透明层按 T 半径绘制。取消勾选只看等比层，细束可能小于一个像素。','The translucent guide uses the T radius. Without it, thin beams may be smaller than one pixel.')}>
        <input type="checkbox" checked={showGuide} onChange={e=>setShowGuide(e.target.checked)}/>
        {ui('T 轴辅助包络','T guide')} ×{Number(scene.magnification.toPrecision(3))}
      </label>}
      {!failed&&scene.widths.length>0 && <span title={ui('仅在两轴数据齐全处，沿参考轴按传播距离同一比例显示模型半径。束心偏移和宽度定义请查 2D。','Both model radii use the axial scale where both are available. See 2D for beam offsets and width definitions.')}>{ui('T/S 半径等比 · ','T/S radii to scale · ')}</span>}
      {ui('展开范围 ','Unfolded range ')}{fmt(scene.min)} – {fmt(scene.max)} mm · {ui('伪彩 · 外壳与支架示意，未校验机械干涉','False color · Symbolic housings and mounts · Clearances unchecked')}
    </div>}
  </div>;
}
