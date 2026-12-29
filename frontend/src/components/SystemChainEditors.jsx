import React,{useId,useState} from 'react';
import {useUiText,useErrorText} from '../LanguageContext';
import {localId} from '../api/localId';
import OpticalElementFields from './OpticalElementFields';
import SystemBeamFields from './SystemBeamFields';
import {changeMainBeam} from './sourcePlacement';
import {BeamSourceFields} from './BeamSourceFields';
import ElementOrder from './ElementOrder';
import ElementRemoval from './ElementRemoval';
import {Quantity} from './PathPower';
import {withElementParameter} from './benchGeometry';
import {chainPlacementTarget,placeChainBranch} from './chainOpticalPlacement';
import CustomSourceForm from './CustomSourceForm';
import SharedMirrorChoice from './SharedMirrorChoice';
import {SharedIndexRow} from './SharedMediumIndices';
import {withIncidentWavelength} from './sharedMedium';
import {InputField,shape,valueFor} from './ScientificInput';
import {usesMediumPreset} from './studyObjectSchema';
import {StudyInputContext} from './StudyInputContext';
import {chainFieldKind,chainStudyChoices} from './chainStudyChoices';
import {fitsPort} from './studyConnections';
import {studySpecText,studyOutputText} from './studyTerms';
import {englishInputTitle} from './studyEnglishLabels';
import {layoutRecord} from './systemChainModel';
import {enteredPosition} from './positionIntent';
import {positionText} from './plotViewport';
import OpticCatalogPalette from './OpticCatalogPalette';

export function ChainJsonEditor({label,value,onApply,disabled,onPending=()=>{},draft,onDraft,fileInput=false}) {
  const ui=useUiText(),[localRaw,setLocalRaw]=useState(null),[error,setError]=useState('');
  const raw=onDraft?draft??null:localRaw,setRaw=onDraft||setLocalRaw;
  return <details className="chain-json"><summary>{label}</summary>
    {fileInput&&<label>{ui('读取系统图 JSON 文件到编辑区','Load a system graph JSON file into the editor')}<input type="file" accept=".json,application/json" disabled={disabled} onChange={async event=>{
      const file=event.target.files?.[0];event.target.value='';if(!file)return;
      try{const text=await file.text();JSON.parse(text);setRaw(text);setError('');onPending(true);}
      catch(cause){setError(ui('文件尚未应用：','File not applied: ')+cause.message);}
    }}/></label>}
    <textarea aria-label={label} rows={12} value={raw??JSON.stringify(value,null,2)} disabled={disabled} spellCheck={false}
      onChange={event=>{setRaw(event.target.value);setError('');onPending(true);}}/>
    <div className="action-row"><button type="button" disabled={disabled || raw==null} onClick={()=>{
      try{const parsed=JSON.parse(raw);if(!parsed || typeof parsed!=='object' || Array.isArray(parsed))throw Error(ui('需要 JSON 对象。','A JSON object is required.'));onApply(parsed);setRaw(null);setError('');onPending(false);}
      catch(cause){setError(cause.message);}
    }}>{ui('应用文本修改','Apply text edits')}</button>
    <button type="button" disabled={raw==null || disabled} onClick={()=>{setRaw(null);setError('');onPending(false);}}>{ui('撤回文本修改','Discard text edits')}</button></div>
    {raw!=null && <p role="status">{ui('文本尚未应用；保存系统前需应用或撤回。','Text edits have not been applied. Apply or discard them before saving the system.')}</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function ChainMetadata({metadata,onChange,disabled}) {
  const ui=useUiText();
  return <details className="chain-metadata"><summary>{ui('来源依据与建模假设','Source evidence and modeling assumptions')}</summary>
    <label>{ui('来源依据（资料、原件编号、版本或实验记录）','Evidence (document, file ID, revision or measurement record)')}<textarea rows={3} maxLength={8000} disabled={disabled}
      value={metadata?.evidence||''} onChange={event=>onChange({...metadata,evidence:event.target.value})}/></label>
    <label>{ui('假设与尚未确认项','Assumptions and unverified items')}<textarea rows={3} maxLength={8000} disabled={disabled}
      value={metadata?.assumptions||''} onChange={event=>onChange({...metadata,assumptions:event.target.value})}/></label>
  </details>;
}

const placementErrors={
  noTarget:['先选中画布上的一个光路区段。','Select an optical section on the canvas.'],
  noGap:['请点击画布上的一段空气光路。','Click an air gap on the canvas.'],
  position:['请在高亮的空气段内选择放置位置。','Choose a position inside the highlighted air gap.'],
  capacity:['此路径已达到元件上限。可改选其他区段。','This path is at its element limit. Select another section.'],
  lockedGap:['此空气段受装配或参数约束。请选择另一段空气间距。','This air gap is constrained by an assembly or a locked parameter. Select another air gap.'],
  tooShort:['此空气段容不下所选元件。可选择零厚度模型或更长的间距。','This gap is too short for the selected optic. Choose a zero-thickness model or a longer gap.'],
  usedGap:['此空气段正被计算接线或功率模型引用。请选另一段间距。','This air gap is referenced by a calculation connection or a power model. Select another gap.'],
  branch:['此位置有入射支路，需要保留它当前的传播路径。请选择另一段间距。','An incident path shares this position and requires its registered route. Select another gap.'],
  station:['插入会占用已有观察面的测量位置。请换一个空气间距或更薄的元件。','This optic would occupy an existing observation plane. Select another gap or a thinner optic.'],
  registration:['插入会改变区段参考面的配准。请换一个位置。','This placement would change a registered reference plane. Select another position.'],
};

export function ChainPlacementEditor({node,selection,catalog,disabled,preset,onPreset,onPlace,failure}) {
  const ui=useUiText();
  const target=chainPlacementTarget(node,selection);
  if(!target)return <p role="status">{ui(...placementErrors.noTarget)}</p>;
  if(!catalog)return <p role="status">{ui('正在读取器件库…','Loading the element catalog…')}</p>;
  const model=preset?.model;
  const pathName=target.route?target.path.name:ui('主光路','Main path');
  const destination={
    gap:ui('空气段中点','Air gap midpoint')+' · '+target.gap?.name,
    join:ui('支路接入点前','Before the branch joins'),
    beforeMirror:ui('腔的末端镜前','Before the cavity end mirror'),
    append:ui('路径末端','Path end'),
  }[target.mode];
  return <fieldset className="chain-add-element chain-placement-editor" disabled={disabled}>
    {!model && <OpticCatalogPalette
      mode="chain"
      compact
      disabled={disabled}
      presets={catalog.presets} models={catalog.models}
      wavelengthNm={target.path.wavelength_nm}
      onSelectItem={onPreset}
    />}
    {model && <>
      <strong>{model.name}</strong>
      <p className="field-note">{[
        model.kind === 'lens' && 'f = '+model.focal_mm+' mm',
        model.kind === 'mirror' && (model.radius_mm == null ? ui('平面','Flat') : 'R = '+model.radius_mm+' mm'),
        model.kind === 'thick_lens' && 'R₁ / R₂ = '+(model.front_radius_mm ?? '∞')+' / '+(model.back_radius_mm ?? '∞')+' mm',
        model.length_mm > 0 && model.length_mm+' mm',
        model.n > 1 && 'n = '+model.n,
        model.aoi_deg > 0 && model.aoi_deg+'°',
        model.clear_aperture && 'Ø '+model.clear_aperture.width_mm+' mm',
      ].filter(Boolean).join(' · ')}</p>
      <p className="field-note">{ui('点击画布高亮光路，或选择下方位置。','Click the highlighted path or use the position below.')}</p>
      <div className="action-row">
        <button type="button" className="btn btn-secondary btn-compact" onClick={()=>onPreset(null)}>{ui('重选器件','Choose again')}</button>
        <button type="button" className="btn btn-primary btn-compact" title={node.label+' / '+pathName} onClick={()=>onPlace(selection)}>{ui('放到 · ','Place at · ')}{destination}</button>
      </div>
    </>}
    {failure&&<p role="alert">{ui(...(placementErrors[failure]||placementErrors.noTarget))}</p>}
  </fieldset>;
}

function elementKindLabel(element,ui) {
  if(!element)return '';
  if(element.kind==='mirror')return element.radius_mm==null?ui('平面反射镜','Plane mirror'):ui('曲面反射镜','Curved mirror');
  if(element.kind==='thin_lens'||element.kind==='lens')return ui('薄透镜','Thin lens');
  if(element.kind==='thick_lens')return ui('厚透镜','Thick lens');
  if(element.kind==='matrix')return ui('等效光学元件','Equivalent optical element');
  if(element.kind==='space'){
    const hasCrystal=element.index_reference?.model&&element.index_reference.model!=='air'||Number.isFinite(element.n)&&element.n>1.001;
    return hasCrystal?ui('介质 / 晶体段','Medium / crystal segment'):ui('自由传播间距','Free-space interval');
  }
  return element.kind;
}

function ChainPositionField({position,onMove,disabled}) {
  const ui=useUiText(),errorText=useErrorText(),hintId=useId();
  const [error,setError]=useState('');
  const {control,anchor,registered,draft,setDraft}=position;
  const scope=registered?ui('整机坐标','System coordinates'):ui('区段坐标','Section coordinates');
  const label=ui('元件位置 z / mm','Optic position z / mm');
  if(!control)return <div className="chain-position-field">
    <p><strong>{label}</strong> · {positionText(anchor?.placement_valid?anchor.z_mm:null)}</p>
    <p className="field-note">{anchor?.valid&&anchor.placement_valid?
      ui('当前位置由布局约束固定，或需通过传播段长度调整。','This position is fixed by the layout or is set by the propagation length.'):
      ui('当前布局无法确定此元件的轴向位置。','The current layout does not establish an axial position for this optic.')}</p>
  </div>;
  const hasSpan=Number.isFinite(control.min)&&Number.isFinite(control.max)&&control.max>control.min;
  const stepBy=delta=>{
    if(disabled)return;
    const target=Math.max(control.min,Math.min(control.max,Number((control.value+delta).toFixed(6))));
    if(onMove(control,target)){setDraft(null);setError('');}
  };
  return <form className="chain-position-field" onSubmit={event=>{
    event.preventDefault();
    if(disabled||draft===null)return;
    try{
      const target=enteredPosition(draft,control);
      if(!onMove(control,target))throw Error(ui('此位置会破坏光路配准。请选择其他 z 值。','This position would break the optical registration. Choose a different z value.'));
      setDraft(null);setError('');
    }catch(cause){setError(errorText(cause));}
  }}>
    <label>{label}
      <span className="chain-position-entry">
        <input aria-label={label} type="text" inputMode="decimal" autoComplete="off" aria-describedby={hintId}
          aria-invalid={Boolean(error)||undefined} value={draft??positionText(control.value)} disabled={disabled}
          onChange={event=>{setDraft(event.target.value);setError('');}}
          onKeyDown={event=>{
            if(event.key==='Escape'&&draft!==null){event.preventDefault();event.stopPropagation();setDraft(null);setError('');}
            else if(event.key==='ArrowUp'||event.key==='ArrowDown'){
              event.preventDefault();stepBy((event.key==='ArrowUp'?1:-1)*(event.shiftKey?1:.1));
            }
          }}/>
        <button type="submit" className="chain-return" disabled={disabled||draft===null}>{ui('应用','Apply')}</button>
      </span>
    </label>
    {hasSpan&&<div className="chain-position-nudge" role="group" aria-label={ui('位置微调','Nudge optic position')}>
      <button type="button" disabled={disabled||control.value<=control.min} onClick={()=>stepBy(-1)}>−1</button>
      <button type="button" disabled={disabled||control.value<=control.min} onClick={()=>stepBy(-.1)}>−0.1</button>
      <input type="range" aria-label={ui('拖动微调元件位置','Slide optic position')} min={control.min} max={control.max}
        step={Math.max(.01,Number(((control.max-control.min)/500).toPrecision(2)))} value={control.value} disabled={disabled}
        onChange={event=>{const next=Number(event.target.value);if(Number.isFinite(next)&&onMove(control,next,true)){setDraft(null);setError('');}}}/>
      <button type="button" disabled={disabled||control.value>=control.max} onClick={()=>stepBy(.1)}>+0.1</button>
      <button type="button" disabled={disabled||control.value>=control.max} onClick={()=>stepBy(1)}>+1</button>
    </div>}
    <p id={hintId} className={error&&draft!==null?'field-note alert':'field-note'} role={error&&draft!==null?'alert':undefined}>{(draft!==null&&error)||
      `${scope} · ${ui('可调范围','Range')} ${positionText(control.min)} – ${positionText(control.max)} mm`}</p>
  </form>;
}

function ChainBranchForm({node,selection,onChange,onSelect,disabled}) {
  const ui=useUiText();
  const [open,setOpen]=useState(false);
  const {system,incident_paths}=node.project;
  const pathLimit=incident_paths?.length>=12;
  if(!open)return <button type="button" disabled={disabled||pathLimit||!selection.uid} onClick={()=>setOpen(true)}>
    {pathLimit?ui('已达到支路上限','Branch limit reached'):ui('在此元件接入新支路','Add incident branch here')}
  </button>;
  return <div>
    <p className="field-note">{ui('距离为零时从元件入口入射。支路独立传播，泵浦与波形计算需单独接线。',
      'Zero distance launches at the entrance. Pump and waveform studies require separate connections.')}</p>
    <CustomSourceForm elements={system.elements} selected={selection.uid} pathLimit={pathLimit}
      disabled={disabled} defaultWave={system.wavelength_nm} directEntry onCancel={()=>setOpen(false)}
      onAdd={settings=>{
        const placed=placeChainBranch(node,selection,settings);
        if(!placed.project)return;
        onChange(placed.project);
        onSelect(placed.selection);
      }}/>
  </div>;
}

export function ChainLayoutEditor({node,selection,onSelect,catalog,disabled,onChange,onPending,rawFields,setRawFields,conditionalPaths,position,onMove,sourceStudy,onSourceEdit,branchDisabled}) {
  const ui=useUiText(),project=node.project;
  const deferPrimary=project.system.mode==='single_pass'&&conditionalPaths?.has('primary');
  const pathUid=selection?.path||'primary',primary=pathUid==='primary';
  const fieldDeferred=primary?deferPrimary:conditionalPaths?.has(pathUid);
  const path=primary?project.system:project.incident_paths?.find(item=>item.uid===pathUid);
  const index=path?.elements?.findIndex(element=>element.uid===selection?.uid)??-1,element=path?.elements?.[index];
  const plane=project.observation_planes?.find(item=>item.uid===selection?.uid);
  const networkComponent=selection?.kind==='network'&&project.network?.components.find(item=>item.uid===selection.uid);
  const editNetwork=next=>onChange({...project,network:{...project.network,components:project.network.components.map(item=>item.uid===next.uid?next:item)}});
  const editPath=next=>{
    if(primary && sourceStudy && path.wavelength_nm!==next.wavelength_nm){
      onSourceEdit({...node,project:changeMainBeam(project,next),stage_output:{...node.stage_output,wavelength_nm:next.wavelength_nm}});
    }else onChange(primary?changeMainBeam(project,next):{...project,incident_paths:project.incident_paths.map(item=>item.uid===pathUid?next:item)});
  };
  const budget=primary?project.single_pass_power:path?.power_budget;
  const changePower=input_w=>{
    const next={wavelength_nm:path.wavelength_nm,stages:[],...budget,input_w};
    if(primary)onChange({...project,single_pass_power:next});
    else editPath({...path,power_budget:next});
  };
  const targets=project.system.elements||[];
  const entrance=!primary && targets.find(el=>el.uid===path?.target_uid);
  const selectionValue=JSON.stringify(selection?.kind==='element'?['element',pathUid,selection.uid]:selection?.kind==='plane'?['plane','primary',selection.uid]:['source',pathUid,pathUid]);
  return <div className="chain-layout-editor">
    <label>{ui('选择光学对象','Select optical object')}<select value={selectionValue} onChange={event=>{
      const [kind,path,uid]=JSON.parse(event.target.value);onSelect({node:node.uid,kind,path,uid});
    }}><option value={JSON.stringify(['source','primary','primary'])}>{deferPrimary?ui('上游光场接口','Upstream field interface'):ui('主光源 / 腔模','Main source / cavity mode')}</option>
      {targets.map(e=><option key={e.uid} value={JSON.stringify(['element','primary',e.uid])}>{e.name}</option>)}
      {(project.incident_paths||[]).map(p=><optgroup key={p.uid} label={p.name}><option value={JSON.stringify(['source',p.uid,p.uid])}>{conditionalPaths?.has(p.uid)?ui('横向场接口','Transverse field interface'):ui('支路光源','Branch source')} · {p.name}</option>
        {p.elements.map(e=><option key={e.uid} value={JSON.stringify(['element',p.uid,e.uid])}>{e.name}</option>)}</optgroup>)}
      {(project.observation_planes||[]).map(p=><option key={p.uid} value={JSON.stringify(['plane','primary',p.uid])}>{ui('观察面','Observation plane')} · {p.name}</option>)}</select></label>
    {selection?.kind==='element'&&element&&position&&<ChainPositionField key={JSON.stringify([node.uid,pathUid,element.uid])}
      position={position} onMove={onMove} disabled={disabled||position.disabled}/>}
    <fieldset disabled={disabled}>
      {networkComponent?<>
        <label>{ui('网络元件名称','Network component name')}<input value={networkComponent.name||''} onChange={event=>editNetwork({...networkComponent,name:event.target.value})}/></label>
        <p>{ui('端口模型','Port model')}: {networkComponent.model.kind}</p>
        {Object.entries(networkComponent.model).filter(([key,value])=>key!=='kind'&&['number','boolean','string'].includes(typeof value)).map(([key,value])=><label key={key}>{englishInputTitle(key,key)}
          {typeof value==='boolean'?<select value={String(value)} onChange={event=>editNetwork({...networkComponent,model:{...networkComponent.model,[key]:event.target.value==='true'}})}>
            <option value="true">{ui('是','Yes')}</option><option value="false">{ui('否','No')}</option></select>:
            <input type={typeof value==='number'?'number':'text'} step="any" value={value} onChange={event=>editNetwork({...networkComponent,model:{...networkComponent.model,[key]:typeof value==='number'?event.target.value===''?null:Number(event.target.value):event.target.value}})}/>}</label>)}
        <p>{ui('复杂端口矩阵、驱动与几何连接可在下方完整光路模型中编辑。','Edit complex port matrices, drives and geometric links in the complete layout below.')}</p>
      </>:selection?.kind==='plane' && plane ? <>
        <label>{ui('观察面名称','Observation plane name')}<input value={plane.name} onChange={event=>onChange({...project,observation_planes:project.observation_planes.map(p=>p.uid===plane.uid?{...p,name:event.target.value}:p)})}/></label>
        <label>{ui('位置 / mm','Position / mm')}<input type="number" min="0" step="any" value={plane.z_mm??plane.depth_mm??''} onChange={event=>onChange({...project,observation_planes:project.observation_planes.map(p=>p.uid===plane.uid?{...p,[p.position_reference==='fixed_z'?'z_mm':'depth_mm']:event.target.value===''?null:Number(event.target.value)}:p)})}/></label>
        <p>{plane.position_reference==='fixed_z'?ui('相对主光路起点的固定轴向坐标。','Fixed axial coordinate relative to the main-path origin.'):ui('从绑定元件入口测量的深度。','Depth measured from the bound element entrance.')}</p>
      </> : element && catalog ? <>
        <span className="chain-element-kind">{elementKindLabel(element,ui)}</span>
        <OpticalElementFields catalog={catalog} element={element} wavelengthNm={path.wavelength_nm} prefix={(element.name||element.uid)+' '}
          className="chain-fields" commitNumbers change={(key,value)=>editPath({...path,elements:path.elements.map((e,i)=>i===index?withElementParameter(e,key,value,path.wavelength_nm):e)})}
          locked={key=>Boolean((primary?project.parts:path.parts)?.find(part=>part.element_index===index)?.locked_parameters?.includes(key))}/>
        <ElementOrder project={project} index={index} pathUid={pathUid} disabled={disabled} onEdit={onChange}/>
        <ElementRemoval project={project} index={index} pathUid={pathUid} disabled={disabled} onEdit={onChange} allowFixedObservations/>
      </> : fieldDeferred?<p className="field-note">{ui('这条路径的光应由上游计算提供。当前求解记录没有给出可继续传播的横向场。','Light on this path depends on upstream calculations. The current results do not provide a transverse field to propagate.')}</p>:path && <>
        {primary?<SystemBeamFields system={path} change={editPath} prefix={ui('系统光源 ','System source ')}/>:<>
          <label>{ui('支路名称','Branch name')}<input value={path.name} onChange={event=>editPath({...path,name:event.target.value})}/></label>
          <label>{ui('波长 / nm','Wavelength / nm')}<input type="number" min="0" step="any" value={path.wavelength_nm??''} onChange={event=>editPath(withIncidentWavelength(path,event.target.value===''?null:Number(event.target.value)))}/></label>
          <BeamSourceFields source={path} change={editPath} accessiblePrefix={path.name+' '}/>
          <p>{ui('连接主光路元件','Joins main-path element')} · {entrance?.name||path.target_uid} → {targets.find(el=>el.uid===path.through_uid)?.name||path.through_uid||'—'}</p>
          {entrance?.kind==='mirror' && <SharedMirrorChoice element={entrance} path={path} change={editPath}
            label={ui('入口镜面传播方向','Entrance mirror interaction')}/>}
          {entrance && catalog?.models?.[entrance.kind]?.parameters?.includes('n') &&
            <SharedIndexRow element={entrance} path={path} sameWavelength={path.wavelength_nm===project.system.wavelength_nm} change={editPath}/>}
        </>}
        {primary && sourceStudy && <label>{ui('连续光源功率 / W','CW source power / W')}
          <input type="number" min="0" step="any" value={sourceStudy.inputs?.power_w ?? ''}
            onChange={event=>onSourceEdit({...sourceStudy,inputs:{...sourceStudy.inputs,power_w:event.target.value===''?null:Number(event.target.value)}})}/>
        </label>}
        {(!primary || (path.mode==='single_pass' && !sourceStudy) || budget) &&
          <Quantity label={ui('源面输入光功率 / W','Source-plane optical power / W')} value={budget?.input_w} change={changePower}/>}
      </>}
      {primary && element && selection.kind==='element' && <div className="action-row">
      <ChainBranchForm key={element.uid} node={node} selection={selection} onChange={onChange} onSelect={onSelect}
        disabled={disabled||branchDisabled}/>
      {element.kind==='space' && <button type="button" onClick={()=>{
        const plane={uid:localId(),name:ui('观察面','Observation plane')+' '+((project.observation_planes?.length||0)+1),target_uid:element.uid,depth_mm:0};
        onChange({...project,observation_planes:[...(project.observation_planes||[]),plane]});onSelect({node:node.uid,kind:'plane',uid:plane.uid});
      }}>{ui('添加观察面','Add observation plane')}</button>}</div>}
    </fieldset>
    <ChainJsonEditor key={node.uid+'-project'} label={ui('完整光路模型（含功率、端口与空间依据）','Complete layout (power, ports and spatial evidence)')} value={project}
      draft={rawFields[node.uid+':layout-json']} onDraft={value=>setRawFields(previous=>({...previous,[node.uid+':layout-json']:value}))}
      disabled={disabled} onPending={onPending} onApply={value=>{
        if(!layoutRecord(value))throw Error(ui('光路须包含有效的 system.elements、支路、观察面与端口网络数组。','The layout requires valid system.elements, branch, observation-plane and port-network arrays.'));
        onChange(value);
      }}/>
  </div>;
}

function RamanFieldBinding({layouts,binding,disabled,onApply}) {
  const ui=useUiText();
  const [draft,setDraft]=useState(binding||{});
  const layout=layouts.find(item=>item.uid===draft.layout_uid);
  const crystals=(layout?.project.system.elements||[]).filter(element=>element.kind==='space'&&element.n>1);
  const crystal=crystals.find(element=>element.uid===draft.element_uid);
  const seeds=(layout?.project.incident_paths||[]).filter(path=>path.target_uid===crystal?.uid);
  const numberInRange=value=>Number.isFinite(Number(value))&&Number(value)>=1&&Number(value)<=5;
  const ready=crystal&&seeds.some(path=>path.uid===draft.stokes_path_uid)&&numberInRange(draft.pump_index)&&
    numberInRange(draft.stokes_index);
  const update=(key,value)=>setDraft({...draft,[key]:value});
  return <details className="chain-input-port">
    <summary>{ui('拉曼晶体与种子支路','Raman crystal and seed path')} · {binding?ui('已登记','Registered'):ui('待登记','Unregistered')}</summary>
    <fieldset disabled={disabled}>
      <label>{ui('单程光路','Single-pass layout')}
        <select value={layout?.uid||''} onChange={event=>setDraft({layout_uid:event.target.value})}>
          <option value="">{ui('选择光路','Select a layout')}</option>
          {layouts.map(item=><option key={item.uid} value={item.uid}>{item.label}</option>)}
        </select>
      </label>
      <label>{ui('实体晶体','Physical crystal')}
        <select value={crystal?.uid||''} disabled={!layout} onChange={event=>{
          const element=crystals.find(item=>item.uid===event.target.value);
          setDraft({layout_uid:layout.uid,element_uid:element?.uid,pump_index:element?.n});
        }}>
          <option value="">{ui('选择晶体','Select a crystal')}</option>
          {crystals.map(element=><option key={element.uid} value={element.uid}>{element.name}</option>)}
        </select>
      </label>
      <label>{ui('Stokes 种子入射支路','Incident Stokes seed path')}
        <select value={seeds.some(path=>path.uid===draft.stokes_path_uid)?draft.stokes_path_uid:''} disabled={!crystal}
          onChange={event=>update('stokes_path_uid',event.target.value)}>
          <option value="">{ui('选择接入晶体的支路','Select a path that enters the crystal')}</option>
          {seeds.map(path=><option key={path.uid} value={path.uid}>{path.name}</option>)}
        </select>
      </label>
      <label>{ui('泵浦波长折射率（取自晶体）','Pump index (from the crystal)')}
        <output>{draft.pump_index??'—'}</output>
      </label>
      <label>{ui('Stokes 波长折射率','Stokes refractive index')}
        <input type="number" min="1" max="5" step="any" value={draft.stokes_index??''}
          onChange={event=>update('stokes_index',event.target.value)} />
      </label>
      <label>{ui('折射率依据','Index basis')}
        <input maxLength={1000} value={draft.index_basis??''} onChange={event=>update('index_basis',event.target.value)} />
      </label>
      <div className="action-row">
        <button type="button" disabled={!ready} onClick={()=>onApply({...draft,pump_index:Number(draft.pump_index),
          stokes_index:Number(draft.stokes_index),index_basis:(draft.index_basis||'').trim()})}>
          {ui('应用晶体与种子登记','Apply crystal and seed binding')}</button>
        {binding&&<button type="button" onClick={()=>onApply(null)}>{ui('解除登记','Remove binding')}</button>}
      </div>
    </fieldset>
  </details>;
}

export function ChainStudyEditor({node,graph,definition,definitions,ports,declaredPorts={},files,disabled,onChange,onEdge,onRemoveEdge,onPending,rawFields,setRawFields}) {
  const ui=useUiText(),errorText=useErrorText(),[fieldError,setFieldError]=useState('');
  if(!definition)return <p role="status">{ui('正在读取此方法的输入与端口定义…','Loading method inputs and port definitions…')}</p>;
  const properties=definition.inputs?.properties||{},required=definition.inputs?.required||[];
  const context=chainStudyChoices(graph,node,definitions,ports);
  const outputs=graph.nodes.filter(source=>source.uid!==node.uid).flatMap(source=>{
    const declared=source.kind==='study'?definitions[source.uid]?.output_ports||{}:{};
    const offered={...Object.fromEntries(Object.entries(declared).map(([key,port])=>[key,{port}])),...declaredPorts[source.uid],...(ports[source.uid]?.outputs||{})};
    return Object.entries(offered).map(([path,item])=>({source,path,...item}));
  });
  const editInput=(key,value,field)=>{
    const token=node.uid+':'+key;
    setRawFields(previous=>({...previous,[token]:value}));
    try{
      const inputs={...node.inputs};if(value==='')delete inputs[key];else inputs[key]=valueFor({...shape(field),interval:definition.input_ports?.[key]?.shape==='interval'},value);
      onChange({...node,inputs});onPending(token,false);setFieldError('');
    }catch(cause){onPending(token,true);setFieldError(englishInputTitle(key,key)+' · '+errorText(cause));}
  };
  return <StudyInputContext.Provider value={context}><div className="chain-study-editor"><p>{definition.scope}</p>
    <label>{ui('对应的实体光路（只标注空间归属）','Associated optical layout (spatial grouping only)')}<select disabled={disabled} value={node.section||''} onChange={event=>onChange({...node,section:event.target.value||null})}>
      <option value="">{ui('尚未指定','Not specified')}</option>{graph.nodes.filter(n=>n.kind==='layout').map(layout=><option value={layout.uid} key={layout.uid}>{layout.label}</option>)}</select></label>
    {node.method==='nonlinear_waveform_cascade'&&(node.field_binding||Array.isArray(node.inputs?.stages)&&
      node.inputs.stages.some(stage=>stage?.model?.process==='raman'))&&
      <RamanFieldBinding key={node.uid+JSON.stringify(node.field_binding)} binding={node.field_binding} disabled={disabled}
        layouts={graph.nodes.filter(item=>item.kind==='layout'&&item.project.system.mode==='single_pass')}
        onApply={field_binding=>onChange({...node,field_binding})}/>}
    <fieldset disabled={disabled}>
      {Object.entries(properties).map(([key,field])=>{
        const target=definition.input_ports?.[key],edge=graph.edges.find(e=>e.to_node===node.uid&&e.to_input===key),external=node.connections?.[key];
        const offered=target?outputs.filter(output=>fitsPort(target,output.port)):[];
        const selected=edge?JSON.stringify([edge.from_node,edge.from_port]):external?'external':'';
        const raw=rawFields[node.uid+':'+key]??(Object.hasOwn(node.inputs||{},key)?typeof node.inputs[key]==='object'||field.enum?JSON.stringify(node.inputs[key]):String(node.inputs[key]):'');
        const preset=usesMediumPreset(key,node.inputs?.medium_preset);
        return <section key={key} className="chain-input-port">
          {target && <><label>{ui('输入来源：','Source: ')}{ui(field.title||key,englishInputTitle(key,field.title||key))}<select value={selected} onChange={event=>{
            if(event.target.value==='external')return;
            onPending(node.uid+':'+key,false);
            if(!event.target.value){onRemoveEdge(key);return;}
            const [from_node,from_port]=JSON.parse(event.target.value);onEdge({from_node,from_port,to_node:node.uid,to_input:key,registration:''});
          }}><option value="">{ui('手动参数','Manual value')}</option>{external && <option value="external">{ui('已绑定外部记录（高级输入可核对）','Linked external record (review in advanced inputs)')}</option>}
            {edge && !offered.some(o=>o.source.uid===edge.from_node&&o.path===edge.from_port) && <option value={selected}>{edge.from_node} / {edge.from_port} · {ui('端口待核验','Port needs verification')}</option>}
            {offered.map(output=>{
              const loc = output.location ? studySpecText(ui, output.location) : output.path;
              const portLabel = studyOutputText(ui, output.port.label);
              const detail = loc && loc !== portLabel ? `${loc} · ${portLabel}` : portLabel;
              return <option key={JSON.stringify([output.source.uid,output.path])} value={JSON.stringify([output.source.uid,output.path])}>{output.source.label} · {detail} · {output.port.unit} ({output.path})</option>;
            })}</select></label>
            <small>{target.quantity} · {target.shape} · {target.unit}</small></>}
          {edge?<label>{ui('坐标 / 工况对应依据','Coordinate / condition registration')}<input maxLength={500} value={edge.registration||''} onChange={event=>onEdge({...edge,registration:event.target.value})}/></label>:
            external?<p>{JSON.stringify(external)}</p>:<InputField name={key} field={field} schema={definition.inputs} required={required.includes(key)}
              value={raw} preset={preset} onChange={value=>editInput(key,value,field)} port={target} files={files}
              choices={context.choices[chainFieldKind(key,field)]} disabled={disabled}/>}
          {!edge&&!external&&!preset&&raw===''&&Object.hasOwn(field,'default')&&<small>{ui('未填时采用方法默认值：','Method default when omitted: ')}{JSON.stringify(field.default)}</small>}
        </section>;
      })}
    </fieldset>
    {fieldError && <p role="alert">{fieldError}</p>}
    <details><summary>{ui('此方法声明的输出','Declared method outputs')}</summary>{Object.entries(definition.output_ports||{}).map(([key,port])=><p key={key}>
      <strong>{studyOutputText(ui,port.label)}</strong> · {key} · {port.quantity} · {port.shape} · {port.unit}</p>)}
      <p>{ui('声明可用于接线；数值与条件以本次实际执行回执为准。','Declarations support wiring; values and conditions come from the actual execution receipt.')}</p></details>
    <ChainJsonEditor key={node.uid+'-input'} label={ui('完整输入与外部引用','Complete inputs and external references')} value={{inputs:node.inputs,connections:node.connections||{}}}
      draft={rawFields[node.uid+':raw']} onDraft={value=>setRawFields(previous=>({...previous,[node.uid+':raw']:value}))}
      disabled={disabled} onPending={pending=>onPending(node.uid+':raw',pending)} onApply={value=>{
        if(!value.inputs||typeof value.inputs!=='object'||Array.isArray(value.inputs))throw Error(ui('需要 inputs 对象。','An inputs object is required.'));
        onChange({...node,inputs:value.inputs,connections:value.connections||{}});setRawFields(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>!key.startsWith(node.uid+':'))));
        for(const key of Object.keys(properties))onPending(node.uid+':'+key,false);
      }}/>
  </div></StudyInputContext.Provider>;
}

export function ChainPhysicalLinks({graph,onChange,disabled}) {
  const ui=useUiText(),[from,setFrom]=useState(''),[to,setTo]=useState(''),[basis,setBasis]=useState('');
  const endpoints=graph.nodes.filter(node=>node.kind==='layout').flatMap(node=>
    [{uid:'primary',name:ui('主光路','Main path')},...(node.project.incident_paths||[])].flatMap(path=>
      (node.project.observation_planes||[]).map(plane=>({value:JSON.stringify({node:node.uid,path_uid:path.uid,plane_uid:plane.uid}),
        label:[node.label,path.name,plane.name].join(' / ')}))));
  const label=value=>endpoints.find(item=>item.value===JSON.stringify(value))?.label||[value.node,value.path_uid,value.plane_uid].join(' / ');
  return <details className="chain-physical-editor"><summary>{ui('区段之间的实体传播连接','Physical propagation between sections')} · {graph.physical_links?.length||0}</summary>
    <p>{ui('以两个已登记观察面及其光束路径描述实际连接。对应依据必须明确；服务器核验波长与观察面，不会凭功率连线推断空间传播。','Connect registered observation planes on their specified beam paths. Supply the correspondence evidence. The server checks wavelength and plane identity; a power link does not imply spatial propagation.')}</p>
    {(graph.physical_links||[]).map((link,index)=><article key={index}><p>{label(link.from)} → {label(link.to)}</p><p>{link.basis}</p>
      <button type="button" disabled={disabled} onClick={()=>onChange({...graph,physical_links:graph.physical_links.filter((_,i)=>i!==index)})}>{ui('移除实体连接','Remove physical connection')}</button></article>)}
    <fieldset disabled={disabled}><label>{ui('起始观察面与路径','Source plane and path')}<select value={from} onChange={event=>setFrom(event.target.value)}><option value="">{ui('选择起点','Select source')}</option>
      {endpoints.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label>{ui('目标观察面与路径','Target plane and path')}<select value={to} onChange={event=>setTo(event.target.value)}><option value="">{ui('选择终点','Select target')}</option>
      {endpoints.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label>{ui('实际连接与参考系依据','Physical connection and reference-frame evidence')}<textarea value={basis} maxLength={1000} onChange={event=>setBasis(event.target.value)}/></label>
      <button type="button" disabled={!from||!to||from===to} onClick={()=>{
        onChange({...graph,physical_links:[...(graph.physical_links||[]),{from:JSON.parse(from),to:JSON.parse(to),basis:basis.trim()}]});setFrom('');setTo('');setBasis('');
      }}>{ui('加入实体传播连接','Add physical propagation connection')}</button></fieldset>
  </details>;
}

export function ChainPortReadback({ports}) {
  const ui=useUiText();
  return <div className="chain-port-list">{Object.entries(ports||{}).map(([key,item])=><details key={key}><summary>{studySpecText(ui,item.location||item.port?.label||key)} · {item.port?.unit} · {item.port?.shape}</summary>
    <p>{key} · {item.port?.quantity}</p>{Object.hasOwn(item,'value')?<pre>{JSON.stringify(item.value,null,2)}</pre>:<p>{ui('状态或大数组未在摘要中展开，请打开原计算记录。','State or large array omitted from this summary. Open the original calculation record.')}</p>}
    {item.port?.condition_values && <pre>{JSON.stringify(item.port.condition_values,null,2)}</pre>}</details>)}</div>;
}
