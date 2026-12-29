import React,{useEffect,useRef,useState} from 'react';
import {useUiText,useErrorText} from '../LanguageContext';
import {conversionInput,conversionSpec,conversions,defaultStageRadius,mixes,stageAreaHint} from './chainConversion';
import './ChainOscillator.css';

export default function ChainConversion({graph,busy,onApply,onCancel}){
  const ui=useUiText(), errorText=useErrorText(), dialog=useRef(null);
  const input=conversionInput(graph);
  const [fields,setFields]=useState({operation:'auto'});
  const [error,setError]=useState(null);
  const {operation,inject}=fields;
  const raman=operation==='raman', second=mixes(operation);
  const chooseInputs=second&&input.channels.length>1;
  const chooseSecond=chooseInputs&&!inject;
  const firstChannel=fields.first_channel||input.channel;
  const duplicate=second&&firstChannel&&firstChannel===fields.second_channel?.trim();
  const channelLabel=wave=>wave.channel+' · '+Number(wave.wavelength.toPrecision(10))+' nm';
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  function update(patch){setFields(prev=>({...prev,...patch}));setError(null);}
  function field(key,label,placeholder='',required=false,type='number'){
    return <label>{label}<input type={type} value={fields[key]??''} placeholder={placeholder}
      required={required} step={type==='number'?'any':undefined} onChange={e=>update({[key]:e.target.value})}/></label>;
  }
  async function apply(event){
    event.preventDefault();
    if(busy)return;
    setError(null);
    try{await onApply(conversionSpec(input,fields,ui));}catch(cause){setError(cause);}
  }
  return <dialog className="chain-oscillator" ref={dialog} aria-labelledby="converter-title"
    onKeyDown={event=>event.stopPropagation()} onCancel={event=>{event.preventDefault();if(!busy)onCancel();}}>
    <form onSubmit={apply}>
      <header><h3 id="converter-title">{ui('添加频率转换级','Add frequency conversion')}</h3>
        <button type="button" disabled={busy} aria-label={ui('关闭','Close')} onClick={onCancel}>×</button></header>
      <fieldset disabled={busy}>
        {input.wavelength?<p>{ui('上游输出','Upstream output')} · {input.channel} · {input.wavelength} nm</p>:
          <p>{ui('上游输出未明确。请在仿真前核对波形连接。','No declared output. Check the waveform connection before running.')}</p>}
        <div className="osc-grid">
          <label>{ui('转换过程','Conversion process')}
            <select value={operation} onChange={e=>update({operation:e.target.value,inject:false,power_w:'',
              first_channel:'',second_channel:'',second_nm:'',manual_second:false})}>
              {conversions.map(([key,zh,en])=><option key={key} value={key}>{ui(zh,en)}</option>)}
            </select></label>
          {input.empty&&field('wavelength_nm',ui('入射波长 / nm','Input wavelength / nm'),ui('使用系统默认','System default'))}
          {operation!=='opo'&&field('channel_uid',ui('输出通道名','Output channel'),ui('自动命名','Automatic'),false,'text')}
        </div>
        {operation==='auto'&&<p>{ui('自动模式通常倍频。上一级倍频保留基频时，默认与余基频和频。可直接指定其他过程。','Auto usually doubles the frequency. After SHG it mixes with the retained fundamental. Choose a process to override.')}</p>}
        {['thg','4hg'].includes(operation)&&<p>{ui('级联各级共用下方晶体参数。需要不同材料时请分次添加。','Cascaded stages share these parameters. Add separate stages for different crystals.')}</p>}
        {chooseInputs&&<div className="osc-grid">
          <label>{ui('第一束 · 上游通道','First beam · upstream channel')}
            <select value={fields.first_channel||''} onChange={e=>update({first_channel:e.target.value})}>
              {input.channels.map(wave=><option key={wave.channel} value={wave.channel===input.channel?'':wave.channel}>
                {channelLabel(wave)}{wave.channel===input.channel&&ui('（主输出）',' (main output)')}
              </option>)}
            </select></label>
        </div>}
        {second&&<div className="osc-choice">
          {[[false,ui('使用已有通道','Existing channel')],[true,ui('注入连续种子','Inject CW seed')]].map(([v,label])=>
            <button type="button" key={label} aria-pressed={!!inject===v} onClick={()=>update({inject:v,second_channel:'',second_nm:'',power_w:'',manual_second:false})}>{label}</button>)}
        </div>}
        {second&&!inject&&input.residual&&input.residual.channel!==firstChannel&&<button type="button"
          onClick={()=>update({second_channel:input.residual.channel,second_nm:input.residual.wavelength,manual_second:false})}>
          {ui('填入余基频','Use residual fundamental')} · {input.residual.channel} · {input.residual.wavelength} nm</button>}
        {chooseSecond&&<div className="osc-grid">
          <label>{ui('第二束 · 上游通道','Second beam · upstream channel')}
            <select required value={fields.manual_second?'manual':fields.second_channel?'id:'+fields.second_channel:''}
              onChange={e=>{
                const value=e.target.value;
                const wave=input.channels.find(w=>'id:'+w.channel===value);
                update({manual_second:value==='manual',second_channel:wave?.channel||'',second_nm:wave?.wavelength??''});
              }}>
              <option value="" disabled>{ui('选择第二束光','Choose the second beam')}</option>
              {input.channels.map(wave=><option key={wave.channel} value={'id:'+wave.channel}>{channelLabel(wave)}</option>)}
              <option value="manual">{ui('手动填写名称和波长','Enter name and wavelength')}</option>
            </select></label>
        </div>}
        {duplicate&&<p role="alert">{ui('两束光使用了同一通道，请选择两个不同的通道。','Both beams use the same channel. Choose two distinct channels.')}</p>}
        <div className="osc-grid">
          {second&&(!chooseSecond||fields.manual_second)&&field('second_channel',ui('第二通道名','Second channel'),'',true,'text')}
          {((second&&(!chooseSecond||fields.manual_second))||operation==='opo')&&field('second_nm',ui('第二波长 / nm','Second wavelength / nm'),'',true)}
          {second&&inject&&field('power_w',ui('种子功率 / W','Seed power / W'),'',true)}
          {field('material',ui('晶体材料','Crystal material'),raman?'':'BBO',raman,'text')}
          {raman?<>{field('raman_shift_cm1',ui('拉曼位移 / cm⁻¹','Raman shift / cm⁻¹'),'',true)}
            {field('gain_m_per_w',ui('拉曼增益 / (m/W)','Raman gain / (m/W)'),'',true)}
            {field('dephasing_time_ps',ui('退相干时间 / ps','Dephasing time / ps'),'',true)}
            {field('n_pump',ui('泵浦折射率','Pump index'),'',true)}
            {field('n_stokes',ui('斯托克斯折射率','Stokes index'),'',true)}
            {field('power_w',ui('另注入种子 / W','Additional seed / W'),ui('沿用已有通道','Existing channel'))}
            {field('basis',ui('增益与偏振依据','Gain and polarization basis'),'',true,'text')}</>:
            <label>{ui('相位匹配','Phase matching')}<select value={fields.pm_type||''} onChange={e=>update({pm_type:e.target.value})}>
                <option value="">{ui('默认 Type I','Default Type I')}</option><option value="II">Type II</option></select></label>}
          {field('length_mm',ui('晶体长度 / mm','Crystal length / mm'),'2')}
          {field('temperature_c',ui('温度 / °C','Temperature / °C'),'20')}
          {field('input_radius_mm',ui('本级输入半径 r / mm','Stage input radius r / mm'),String(defaultStageRadius))}
          {field('effective_area_mm2',ui('有效面积 / mm²','Effective area / mm²'),stageAreaHint(fields.input_radius_mm))}
        </div>
        <p>{ui('功率模型优先采用填写的面积。留空按本级 πr² 估算，默认 r = 0.3 mm，不自动读取上游光斑。',
          'The power model uses the entered area or πr² for this stage. The local radius defaults to 0.3 mm and is independent of the upstream spot.')}</p>
        <p>{ui('留空的非必填项采用模型默认值。添加后仍可在阶段属性中修改。','Blank optional fields use model defaults. Edit the stage after adding it.')}</p>
      </fieldset>
      {error&&<div role="alert" className="wb-error">{errorText(error)}</div>}
      <footer><button type="button" disabled={busy} onClick={onCancel}>{ui('取消','Cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={busy||Boolean(duplicate)}>{busy?ui('生成中…','Preparing…'):ui('添加转换级','Add conversion')}</button></footer>
    </form>
  </dialog>;
}
