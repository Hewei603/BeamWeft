import React,{useEffect,useRef,useState} from 'react';
import {useUiText,useErrorText} from '../LanguageContext';
import {workbenchApi} from '../api/workbench';
import {cavityChoices,oscillatorConditions,thermalMethod} from './chainOscillator.js';
import './ChainOscillator.css';

// Source builds share the solver's card catalogue. Standalone frontend builds
// may not have the catalogue. The installed compiler still validates names.
const cards=Object.values(import.meta.glob('../../../backend/app/physics/data/laser_media.json',{eager:true,import:'default'}))[0]||{};
const fieldLabels={
  pump_powers_w:['入射泵浦功率 / W','Incident pump / W'],
  pump_radius_mm:['晶体内泵浦半径 / mm','Pump radius in crystal / mm'],
  output_transmission:['输出镜透过率（0–1）','Output transmission (0–1)'],
  roundtrip_passive_loss:['往返损耗（0–1）','Round-trip loss (0–1)'],
  repetition_rate_hz:['开关重复频率 / Hz','Switch repetition rate / Hz'],
  rod_radius_mm:['圆棒半径 / mm','Rod radius / mm'],
  cooling_w_m2k:['侧壁换热 / W·m⁻²·K⁻¹','Side cooling / W·m⁻²·K⁻¹'],
  coolant_k:['冷却介质温度 / K','Coolant / K'],
};

export default function ChainOscillator({caseId,graph,selected,busy,onApply,onCancel,onInspect,promote=false}){
  const ui=useUiText(),errorText=useErrorText(),dialog=useRef(null);
  const choices=cavityChoices(graph);
  const current=choices.find(c=>c.node.uid===(selected?.section||selected?.uid));
  const initial=current||choices.find(c=>!c.reason)||choices[0];
  const [uid,setUid]=useState(initial?.node.uid);
  const [separate,setSeparate]=useState(!initial);
  const [gainId,setGainId]=useState('');
  const [mediumId,setMedium]=useState('');
  const [signal,setSignal]=useState(null);
  const [pump,setPump]=useState(null);
  const [operation,setOperation]=useState('cw');
  const [confirmed,setConfirmed]=useState(false);
  const [values,setValues]=useState({});
  const [fields,setFields]=useState(null);
  const [error,setError]=useState(null),[attempt,retry]=useState(0);
  const choice=separate?null:choices.find(c=>c.node.uid===uid);
  const gain=choice?.gains.find(el=>el.uid===gainId)||choice?.gains[0];
  const medium=mediumId||(separate?Object.keys(cards)[0]||'':'');
  const card=cards[medium];
  const blocked=Boolean(choice?.reason);
  const lenses=choice?.lenses||[];
  const reasons={
    existing:ui('这个腔已有振荡输出或热模型，可打开现有计算核对。','This cavity already has a thermal model or output. Review it below.'),
    gain:ui('需要有实长、工作折射率和独立标识的增益段。请先编辑晶体。','Set a gain section with a length, index and unique ID first.'),
    mirrors:ui('驻波腔的首尾都需要反射镜。','A standing-wave cavity needs both end mirrors.'),
    wavelength:ui('请先填写腔的工作波长。','Set the cavity wavelength first.'),
  };
  useEffect(()=>{
    const el=dialog.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    workbenchApi.studyDefinition(caseId,thermalMethod,controller.signal).then(def=>{
      if(controller.signal.aborted)return;
      const conditions=oscillatorConditions(def);
      if(!conditions)throw Error(ui('当前版本缺少热腔工况定义。','Thermal conditions are unavailable.'));
      setFields(conditions);
    }).catch(cause=>{if(!controller.signal.aborted)setError(cause);});
    return ()=>controller.abort();
  },[caseId,attempt]);
  const chooseMedium=name=>{setMedium(name);setSignal(null);setPump(null);};
  const reset=()=>{setConfirmed(false);chooseMedium('');setGainId('');if(fields)setError(null);};
  const wave=choice?choice.node.project.system.wavelength_nm:signal??card?.signal_nm;
  const pumpWave=pump??card?.pump_nm;
  const invalidWave=wave!=null&&pumpWave!=null&&Number(wave)<=Number(pumpWave);
  // The thermal solver's default operating point comes from a list factory,
  // which older JSON schemas cannot expose as a field default.
  const pumpPower=values.pump_powers_w??(separate?fields?.pump_powers_w?.default?.[0]??30:'');
  const ready=fields&&!blocked&&!invalidWave&&medium.trim()&&(!lenses.length||confirmed);
  async function apply(event){
    event.preventDefault();
    if(!ready||busy)return;
    setError(null);
    try{
      await onApply({target:choice?.node,gain,operation,medium,wavelength_nm:wave,
        values:{...values,pump_powers_w:pumpPower,...(pump!=null?{pump_nm:pump}:{})}});
    }catch(cause){setError(cause);}
  }
  const row=key=>{
    const parameter=fields[key],field=parameter?.items||parameter;
    const value=key==='pump_powers_w'?pumpPower:values[key]??parameter?.default??'';
    return <label key={key}>{ui(...fieldLabels[key])}
      <input type="number" step="any" min={field?.minimum??field?.exclusiveMinimum} max={field?.maximum??field?.exclusiveMaximum}
        value={value} required onChange={event=>setValues({...values,[key]:event.target.value})}/>
    </label>;
  };
  return <dialog ref={dialog} className="chain-oscillator" aria-labelledby="oscillator-heading"
    onKeyDown={event=>event.stopPropagation()} onCancel={event=>{event.preventDefault();if(!busy)onCancel();}}>
    <form onSubmit={apply}>
      <header><h3 id="oscillator-heading">{promote?ui('从当前腔创建多级链路','Start a chain from this cavity'):ui('添加振荡源','Add oscillator')}</h3>
        <button type="button" disabled={busy} aria-label={ui('关闭','Close')} onClick={onCancel}>×</button>
      </header>
      <fieldset disabled={busy}>
        {promote?<p>{ui('将当前草稿和下列振荡工况保存为独立的多级链路。自由实验台仍保留原稿。','Save a new chain from this draft and these operating conditions. The bench draft is retained.')}</p>:choices.length>0&&<div className="osc-choice">
          {[[false,ui('使用当前腔','Use existing cavity')],[true,ui('新建独立腔','New independent cavity')]].map(([value,text])=>
            <button type="button" key={String(value)} aria-pressed={separate===value} onClick={()=>{if(separate!==value){reset();setSeparate(value);}}}>{text}</button>)}
        </div>}
        {choice?<div className="osc-grid">
          <label>{ui('实体腔','Cavity')}
            <select value={uid} onChange={e=>{reset();setUid(e.target.value);}}>
              {choices.map(c=><option key={c.node.uid} value={c.node.uid}>{c.node.label} · {c.node.project.system.wavelength_nm??'—'} nm</option>)}
            </select>
          </label>
          {gain&&<label>{ui('增益段','Gain segment')}
            <select value={gain.uid} onChange={e=>{setGainId(e.target.value);setConfirmed(false);chooseMedium('');}}>
              {choice.gains.map(el=><option key={el.uid} value={el.uid}>{el.name||el.uid} · {el.length_mm} mm · n {el.n}</option>)}
            </select>
          </label>}
        </div>:graph.nodes.length>0&&<p>{ui('新腔独立放置，已有光路保持原样。','The new cavity is independent of existing layouts.')}</p>}
        {blocked?<p role="status">{reasons[choice.reason]} <button type="button" onClick={()=>onInspect(choice.existing||choice.node)}>{ui('检查现有阶段','Inspect stage')}</button></p>:
        fields?<><div className="osc-grid">
          <label>{ui('热模型介质预设','Thermal medium preset')}
            {Object.keys(cards).length?<select value={medium} required onChange={e=>chooseMedium(e.target.value)}>
              {!separate&&<option value="">{ui('按材料、切向和偏振选择','Choose material, cut and polarization')}</option>}
              {Object.keys(cards).map(name=><option key={name} value={name}>{name}</option>)}
            </select>:<input type="text" required value={medium} placeholder={ui('填写已安装介质卡名','Installed card name')} onChange={e=>setMedium(e.target.value)}/>}
          </label>
          <label>{ui('运转方式','Operating mode')}
            <select value={operation} onChange={e=>setOperation(e.target.value)}>
              <option value="cw">{ui('连续 CW','CW')}</option>
              <option value="active_q">{ui('主动调 Q','Active Q-switch')}</option>
              <option value="passive_q">{ui('被动调 Q','Passive Q-switch')}</option>
            </select>
          </label>
        </div>
        <div className="osc-grid">
          <label>{ui('泵浦波长 / nm','Pump wavelength / nm')}
            <input type="number" min="0" step="any" required value={pumpWave??''} onChange={e=>setPump(e.target.value)}/>
          </label>
          <label>{ui('腔内信号波长 / nm','Cavity wavelength / nm')}
            <input type="number" min="0" step="any" required readOnly={Boolean(choice)} value={wave??''} onChange={e=>setSignal(e.target.value)}/>
          </label>
        </div>
        {card&&<p>{ui('介质卡参考值','Card reference')} · {card.pump_nm} → {card.signal_nm} nm · n {card.crystal_index}
          {choice&&<> · {ui('沿用原腔波长和折射率。','Retains the cavity wavelength and index.')}</>}</p>}
        {invalidWave&&<p role="alert">{ui('该热模型要求腔波长大于泵浦波长。请核对介质卡或原腔。','The cavity wavelength must exceed the pump wavelength. Check the medium and layout.')}</p>}
        {operation==='passive_q'&&<p>{ui('吸收体按方法默认值，可在热腔属性修改。','Absorber defaults can be edited in the thermal stage.')}</p>}
        <div className="osc-grid">
          {['pump_powers_w','pump_radius_mm','output_transmission','roundtrip_passive_loss'].map(row)}
          {operation==='active_q'&&row('repetition_rate_hz')}
        </div>
        <details><summary>{ui('棒径和冷却条件','Rod and cooling conditions')}</summary>
          <div className="osc-grid">{['rod_radius_mm','cooling_w_m2k','coolant_k'].map(row)}</div>
        </details>
        {lenses.length>0&&<div className="osc-warning">
          <strong>{ui('核对热透镜','Review thermal lensing')}</strong> · {lenses.map(l=>l.name||l.uid).join(' / ')}
          <p>{ui('热模型将另算热焦度。若已有透镜模拟同一热效应，请先移除或旁路该等效透镜，避免重复计算。','The thermal model adds lens power. Remove or bypass any lens already modeling that heat source.')}</p>
          <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{ui('我已核对，保留现有透镜','I have checked and wish to keep these lenses')}</label>
        </div>}
        </>:!error&&<p role="status">{ui('正在读取热模型工况…','Loading thermal conditions…')}</p>}
      </fieldset>
      {error&&<div role="alert" className="wb-error">{errorText(error)} {!fields&&<button type="button" onClick={()=>{setError(null);retry(i=>i+1);}}>{ui('重试','Retry')}</button>}</div>}
      <footer>
        <button type="button" disabled={busy} onClick={onCancel}>{ui('取消','Cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={!ready||busy}>{busy?ui('生成中…','Preparing…'):
          promote?ui('按所选工况创建并保存','Create and save'):separate?ui('建立独立振荡源','Create independent source'):ui('将振荡源接入当前腔','Bind to cavity')}</button>
      </footer>
    </form>
  </dialog>;
}
