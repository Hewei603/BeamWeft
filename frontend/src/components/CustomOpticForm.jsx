import React, { useRef, useState } from 'react';
import { useUiText } from '../LanguageContext';
import { allowsFlat, customPrescription, opticDraft, opticFields } from './opticPrescription.js';

export const labels = {
  name:['元件名称','Name'], focal_mm:['焦距 f / mm','Focal length f / mm'],
  radius_mm:['曲率半径 R / mm','Radius R / mm'], aoi_deg:['入射角 / °','Incidence / °'],
  length_mm:['长度 / mm','Length / mm'], n:['折射率 n','Index n'],
  gradient_per_mm:['梯度 g / mm⁻¹','Gradient g / mm⁻¹'],
  front_radius_mm:['前面 R₁ / mm','Front R₁ / mm'], back_radius_mm:['后面 R₂ / mm','Back R₂ / mm'],
  tangential_dpt:['切向 T / m⁻¹','Tangential T / m⁻¹'], sagittal_dpt:['弧矢 S / m⁻¹','Sagittal S / m⁻¹'],
  width_mm:['通光直径 / mm','Clear diameter / mm'],
  A:['A','A'], B:['B / mm','B / mm'], C:['C / mm⁻¹','C / mm⁻¹'], D:['D','D'],
};

function guidance(item, ui) {
  const spec=item.build();
  if (item.radiusSign===1) return ui('凹面镜 R 取正。','Concave mirrors use positive R.');
  if (item.radiusSign===-1) return ui('凸面镜 R 取负。','Convex mirrors use negative R.');
  if (spec.kind==='mirror') return ui('凹面 R 为正，凸面为负。此处只定义镜面几何，透反比在功率模型设置。','Positive R is concave, negative R convex. Set transmission and reflection in the power model.');
  if (spec.kind==='thick_lens') return ui('沿光束方向，曲率中心位于该面下游时 R 取正。','R is positive when the center of curvature is downstream.');
  if (spec.kind==='lens') return ui('会聚取正焦距，发散取负焦距。','Positive f converges, negative f diverges.');
  if (spec.kind==='matrix') return ui('两轴共用 ABCD。放置后可分轴调整。','Both axes share ABCD. Edit independently after placement.');
  if (spec.brewster) return ui('入射角为 0 时按布儒斯特角计算。','Zero incidence selects the Brewster angle.');
  if (item.category === 'modulators' || ['gain','nonlinear'].includes(spec.medium_role))
    return ui('这里定义介质传播。增益、调制或频率转换需在相应模型中设置。','This describes propagation. Configure gain, modulation or conversion in the relevant model.');
  return '';
}

export default function CustomOpticForm({item, mode, disabled, wavelengthNm, presets, models, onApply, onCancel}) {
  const ui = useUiText();
  const defaults = opticDraft(item,presets,models);
  const [draft,setDraft] = useState(() => ({}));
  const [fault,setFault] = useState(null);
  const host = useRef(null);
  const fields = ['name', ...opticFields(item,models,presets)];
  const change = (key,value) => {
    setDraft(previous => ({...previous,[key]:value}));
    setFault(null);
  };
  const confirm = () => {
    if (disabled) return;
    const result = customPrescription(item,draft,wavelengthNm,presets,models);
    if (result.problem) {
      setFault(result);
      host.current.querySelector('[name="'+result.field+'"]')?.focus();
    } else onApply({...item,custom:result.model});
  };
  return <fieldset className="optic-entry" disabled={disabled} ref={host}>
    <legend>{ui(item.zh,item.en)} · {ui('元件参数','Element parameters')}</legend>
    <p>{ui('可直接添加，留空使用框内默认值。','Add directly or replace the defaults shown in empty fields.')}
      {' '}{guidance(item,ui)} {fields.includes('n') && wavelengthNm && ui('工作波长 ','At ')}{fields.includes('n') && wavelengthNm && wavelengthNm+' nm'}</p>
    <div className="optic-entry-grid">
      {fields.map(key => {
        const allowPlane = allowsFlat(item,key);
        const planar = allowPlane && draft[key] === null;
        const placeholder = defaults[key] || (key === 'width_mm' ? ui('不限制','Unbounded') : ui('∞ 平面','∞ Flat'));
        return <div key={key}>
          <label>
            <span>{ui(...(labels[key]??[key,key]))}</span>
            <input type="text" name={key} inputMode={key === 'name' ? 'text' : 'decimal'}
              value={draft[key] ?? ''} disabled={planar} aria-invalid={fault?.field === key || undefined}
              maxLength={key === 'name' ? 100 : 48} placeholder={planar ? ui('∞ 平面','∞ Flat') : placeholder}
              onChange={event => change(key,event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); confirm(); }
              }}/>
          </label>
          {allowPlane && defaults[key] && <label className="optic-entry-flat">
            <input type="checkbox" checked={planar} onChange={e=>change(key,e.target.checked ? null : '')}/>
            {ui(...(labels[key]??[key,key])).split(' / ')[0]} · {ui('平面','Flat')}
          </label>}
        </div>;
      })}
    </div>
    {fault && <p role="alert">{ui(...(labels[fault.field]??[fault.field,fault.field]))} · {ui(...fault.problem)}</p>}
    <div className="optic-entry-actions">
      <button type="button" className="btn btn-secondary" onClick={onCancel}>{ui('返回器件库','Back to optics')}</button>
      <button type="button" className="btn btn-primary" onClick={confirm}>
        {mode === 'chain' ? ui('确定参数，选择位置','Choose placement') : ui('添加元件','Add optic')}
      </button>
    </div>
  </fieldset>;
}
