import React, {useEffect, useState} from 'react';
import {workbenchApi} from '../api/workbench';
import {FitOriginRecord} from './BeamStudy';
import {DeferredDetails, JsonDetails, JsonText} from './DeferredDetails';
import {useErrorText,useUiText} from '../LanguageContext';
import {studySpecText} from './studyTerms';

const localizedReading = ui => value => Number.isFinite(value) ? String(Number(value.toPrecision(8))) : ui('未知','Unknown');

function BeamAtPlane({state, legacy}) {
  const ui=useUiText(),reading=localizedReading(ui);
  const axes = [state.tangential, state.sagittal];
  const ray = state.launch_ray;
  const rayValue = (key, axis) => {
    const field = (axis === 0 ? 't_' : 's_') + key;
    return ray == null || !Object.hasOwn(ray,field) ? 0 : ray[field];
  };
  const wavefront = axis => axis?.wavefront === 'waist' ? ui('平面（束腰）','Plane (waist)')
    : axis?.wavefront === 'curved' ? reading(axis.curvature_mm) : ui('未知','Unknown');
  const width = (axis,index) => {
    const basis = state.width_basis?.[index === 0 ? 'tangential' : 'sagittal'];
    if (!basis && axis?.m2 == null && axis?.radius_mm == null && !axis?.fit_origin) return ui('未知','Unknown');
    return basis === 'second_moment' || axis?.second_moment_radius ? ui('二阶矩 2σ','Second moment 2σ')
      : basis === 'equivalent' || axis?.equivalent_radius ? ui('等效半径','Equivalent radius') : axis?.m2 === 1 && !axis.fit_origin ? ui('高斯 1/e²','Gaussian 1/e²') : ui('等效半径','Equivalent radius');
  };
  const rows = legacy ? [
    [ui('q 实部 / mm','Re(q) / mm'), ...axes.map(axis => reading(axis?.real_mm))],
    [ui('q 虚部 / mm','Im(q) / mm'), ...axes.map(axis => reading(axis?.imag_mm))],
    ['M²', reading(state.beam_quality_m2), reading(state.beam_quality_m2)],
  ] : [
    [ui('光束半径 / mm','Beam radius / mm'), ...axes.map(axis => reading(axis?.radius_mm))],
    [ui('半径口径','Radius convention'), ...axes.map(width)],
    [ui('波前 R / mm','Wavefront R / mm'), ...axes.map(wavefront)],
    ['M²', ...axes.map(axis => reading(axis?.m2))],
    [ui('束心偏移 / mm','Beam-center offset / mm'), ...axes.map((_, i) => reading(rayValue('offset_mm', i)))],
    [ui('指向 / mrad','Pointing / mrad'), ...axes.map((_, i) => reading(rayValue('angle_mrad', i)))],
  ];
  return <>
    <table><caption>{state.medium_n == null ? ui('空气参考面','Reference plane in air') : ui('介质参考面','Reference plane in medium')+' · n = '+reading(state.medium_n)} · {ui('真空波长','Vacuum wavelength')} {reading(state.wavelength_nm)} nm</caption>
      <thead><tr><th scope="col">{ui('物理量','Quantity')}</th><th scope="col">{ui('切向 T','Tangential T')}</th><th scope="col">{ui('弧矢 S','Sagittal S')}</th></tr></thead>
      <tbody>{rows.map(([label, t, s]) => <tr key={label}><th scope="row">{label}</th>
        {[t,s].map((value,index) => <td key={index}>{Number.isFinite(Number(value)) ? <span className="state-number">{value}</span> : value}</td>)}
      </tr>)}</tbody>
    </table>
    {state.medium_n != null && <details><summary>{ui('折射率与矩阵坐标的换算','Refractive index and matrix coordinates')}</summary>
      <p>{ui('上表是当地介质内的物理读数。矩阵传播使用折合指向 nθ 和折合波前曲度 n/R。','Values describe the local medium. The transfer matrix uses the reduced ray angle nθ and reduced wavefront curvature n/R.')}</p>
      {axes.map((axis,i)=>{
        const angle=rayValue('angle_mrad',i);
        const vergence=axis?.wavefront==='waist' ? 0 : axis?.wavefront==='curved' && axis.curvature_mm ? state.medium_n/axis.curvature_mm : null;
        return <p key={i}>{i===0?'T':'S'} · nθ = {reading(angle==null?null:state.medium_n*angle)} mrad · n/R = {reading(vergence)} mm⁻¹</p>;
      })}
    </details>}
    {!!Object.keys(state.origins || {}).length && <p>
      {Object.keys(state.origins).map(axis => axis === 'tangential' ? 'T' : 'S').join(ui('、',', '))} {ui('轴保留了更早参考面的传播约束。','axes retain propagation constraints from an upstream reference plane.')}
    </p>}
    {state.model_warnings?.map(note => <p key={note}>{note}</p>)}
    {!legacy && axes.map((axis, i) => axis?.fit_origin && <FitOriginRecord key={i} prefix={i === 0 ? 'T ' : 'S '} origin={axis.fit_origin}/>)}
  </>;
}

function CoherentFieldAtPlane({state}) {
  const ui=useUiText(),reading=localizedReading(ui);
  const {plane, operations} = state;
  const stops = operations.filter(element => element.clear_aperture).length;
  const rows = [
    [ui('参考面','Reference plane'), plane.name || plane.plane_uid || ui('所选光路末端','Selected path exit')],
    [ui('所属光路','Optical path'), plane.beam_uid === 'primary' ? ui('单程主光路','Main single-pass path') : plane.beam_uid],
    [ui('此段参考面位置 z','Reference position z in this segment'), reading(plane.z_mm) + ' mm'],
    [ui('自光源起累计传播','Total propagation from source'), reading(state.distance_mm) + ' mm'],
    [ui('已通过的有限孔径','Finite apertures traversed'), stops],
  ];
  return <>
    <table><caption>{ui('相干复振幅 · 真空波长','Coherent complex amplitude · Vacuum wavelength')} {reading(state.wavelength_nm)} nm</caption>
      <tbody>{rows.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
    </table>
    <p>{ui('续算按新视场和采样从原始光源重算，保留孔径截光和横向相位。各段通过功率均以最初入射总功率为 1。','Downstream propagation recomputes from the original source at the new field of view and sampling. It retains aperture clipping and transverse phase. Transmitted power is normalized to the original total input.')}</p>
    <p>{ui('请将此面与下一段入口重合，对齐展开光轴、横向原点和 T/S 方向。','Match this plane to the next entrance, with the same optical axis, transverse origin and T/S directions.')}</p>
    {state.model_notes?.map((note, index) => <p key={index}>{note}</p>)}
  </>;
}

function OrderedLayout({state}) {
  const ui=useUiText(),reading=localizedReading(ui);
  const {system}=state, elements=system.elements;
  const modes={single_pass:ui('单程光路','Single-pass path'),standing_wave:ui('驻波腔','Standing-wave cavity'),ring:ui('环形腔','Ring cavity')};
  return <table><caption>{modes[system.mode] || ui('工程光路','Project optical path')} · {reading(system.wavelength_nm)} nm</caption>
    <tbody><tr><th scope="row">{ui('顺序元件','Sequential elements')}</th><td>{elements.length}</td></tr>
      {!!elements.length && <tr><th scope="row">{ui('首末元件','First and last elements')}</th><td>{elements[0].name}
        {elements.length>1 && ' → '+elements.at(-1).name}</td></tr>}
      {!!state.observation_planes?.length && <tr><th scope="row">{ui('观察面','Observation planes')}</th>
        <td>{state.observation_planes.map(p=>p.name).join(ui('、',', '))}</td></tr>}
      {!!state.incident_paths?.length && <tr><th scope="row">{ui('入射支路','Incident branches')}</th><td>{state.incident_paths.length}</td></tr>}
    </tbody></table>;
}

function IntensityMap({state}) {
  const ui=useUiText(),reading=localizedReading(ui);
  const {x_edges_mm:x,y_edges_mm:y}=state;
  const interval=edges=>reading(edges[0])+ui(' 至 ',' to ')+reading(edges.at(-1))+' mm';
  const rows=[[ui('网格（列 × 行）','Grid (columns × rows)'),(x.length-1)+' × '+(y.length-1)],
    [studySpecText(ui,state.x_label),interval(x)],[studySpecText(ui,state.y_label),interval(y)+(state.y_down?ui('，图中向下增加',', increases downward'):ui('，图中向上增加',', increases upward'))],
    [ui('单元积分单位','Cell integral units'),state.signal_unit]];
  if(state.plane)rows.push([ui('参考面','Reference plane'),state.plane]);
  if(state.wavelength_nm!=null)rows.push([ui('真空波长','Vacuum wavelength'),reading(state.wavelength_nm)+' nm']);
  return <><table><caption>{ui('横向分布的坐标与标定','Transverse map coordinates and calibration')}</caption><tbody>{rows.map(([term,value],i)=>
    <tr key={i}><th scope="row">{term}</th><td>{value}</td></tr>)}</tbody></table>
    <p>{state.basis}</p>{state.warnings?.map((message,i)=><p className="study-result-warning" key={i}>{message}</p>)}</>;
}

export default function StudyStateValue({title, port, value, caseId, source, onCopy}) {
  const ui=useUiText(),errorText=useErrorText(),reading=localizedReading(ui);
  const [opened, setOpened] = useState(false);
  const [read, setRead] = useState(null);
  const [attempt, retry] = useState(0);
  const run = source?.run_id, revision = source?.revision_id, path = source?.port;
  useEffect(() => {
    if (!opened || value !== undefined || !path) return;
    let active = true;
    const controller = new AbortController();
    const request = run ? workbenchApi.studyOutput(caseId, run, path, controller.signal).then(record => record.value)
      : workbenchApi.projectOutputs(caseId, revision, path, controller.signal).then(record => record.outputs[path]?.value);
    request.then(result => {
      if (active) setRead(result == null ? {missing:true} : {value:result});
    }).catch(error => {if (active) setRead({error});});
    return () => {active = false;controller.abort();};
  }, [opened, value, caseId, run, revision, path, attempt]);
  const state = value ?? read?.value;
  const legacy = port?.quantity === 'optics.centered-paraxial-field.ts-air.v1' && state?.frame === 'air.aligned-forward-ts.v1';
  const beam = (port?.quantity === 'optics.paraxial-beam.ts-air.v2' && state?.frame === 'air.aligned-forward-ts.v2')
    || (port?.quantity === 'optics.paraxial-beam.ts-medium.v3' && state?.frame === 'medium.aligned-forward-ts.v3');
  const coherent = port?.quantity === 'optics.coherent-fresnel-field.v1' && state?.schema_version === 1
    && state.plane && Array.isArray(state.operations);
  const layout = port?.quantity === 'optics.ordered-layout.v1' && Array.isArray(state?.system?.elements);
  const intensityMap = port?.quantity === 'optics.transverse-intensity-map.v1' && Array.isArray(state?.x_edges_mm) && Array.isArray(state?.y_edges_mm);
  const powerWave = port?.quantity==='laser.power-waveform' && Array.isArray(state?.channels) && Array.isArray(state?.time_ns);
  return <DeferredDetails title={title} className="study-state-value" onOpen={()=>setOpened(true)}>
    {state != null ? <>
      {(legacy || beam || coherent || layout || intensityMap || powerWave) ? <>
        {powerWave ? <><table><caption>{ui('冻结功率波形','Frozen power waveform')} · {state.time_ns.length} {ui('点','samples')} · {reading(state.time_ns[0])} → {reading(state.time_ns.at(-1))} ns</caption><thead><tr><th>{ui('通道标识','Channel ID')}</th><th>{ui('真空波长 / nm','Vacuum wavelength / nm')}</th><th>{ui('数组单位','Array units')}</th></tr></thead><tbody>{state.channels.map(c=><tr key={c.uid}><td>{c.uid}</td><td>{reading(c.wavelength_nm)}</td><td>W</td></tr>)}</tbody></table><p>{ui('级联按此标识连接；不同偏振可拥有相同波长，不能仅按波长合并。','Connect cascade stages by channel ID. Channels with equal wavelengths can have different polarizations.')}</p></> : intensityMap ? <IntensityMap state={state}/> : layout ? <OrderedLayout state={state}/> : coherent ? <CoherentFieldAtPlane state={state}/> : <BeamAtPlane state={state} legacy={legacy}/>}
        <JsonDetails title={ui('完整状态数据','Full state data')} value={state}/>
      </> : <JsonText value={state}/>}
      {onCopy && <button type="button" className="btn btn-secondary" onClick={() => onCopy(state)}>{ui('复制为手填值并解除引用','Copy as a manual value and unlink source')}</button>}
    </> : (read?.error || read?.missing) ? <p role="alert">{read.missing?ui('来源中缺少所选状态。','The source does not provide the selected state.'):errorText(read.error)} <button type="button" onClick={() => {setRead(null);retry(n => n+1);}}>{ui('重读状态','Reload state')}</button></p>
      : <p role="status">{source ? ui('正在读取来源…','Loading source…') : ui('来源中缺少所选状态。','The source does not provide the selected state.')}</p>}
  </DeferredDetails>;
}
