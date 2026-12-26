import React from 'react';
import RayMatrixFields from './RayMatrixFields';
import DeviceParameters from './DeviceParameters';
import {installedDevice} from './deviceCatalog';
import {NumberEntry} from './NetworkNumeric';
import ScrubNumber from './ScrubNumber';
import {useUiText} from '../LanguageContext';

const indexDirections={ordinary:'o 光',extraordinary:'e 光',x:'X 轴',y:'Y 轴',z:'Z 轴'};

function IndexFields({catalog,element,stockBound,frozenModel,wavelengthNm,reading,change,locked,prefix}) {
  const ui=useUiText();
  const models=catalog.material_models || [];
  const ref=element.index_reference;
  const model=models.find(row=>row.key===ref?.model);
  const pinned=Boolean(ref?.model);
  const resolved=reading && reading.model===ref?.model && reading.wavelength_nm===wavelengthNm;
  const sameWave=!ref || ref.wavelength_nm===wavelengthNm;
  const n=resolved ? reading.n : sameWave ? element.n : null;
  const range=model?.valid_range_nm;
  const outside=range && wavelengthNm!=null && (wavelengthNm<range[0] || wavelengthNm>range[1]);
  const frozenRange=stockBound && models.find(item=>item.key===frozenModel)?.valid_range_nm;
  const outsideFrozen=frozenRange && wavelengthNm!=null && (wavelengthNm<frozenRange[0] || wavelengthNm>frozenRange[1]);
  const choices=stockBound ? models.filter(item=>item.key===(frozenModel || ref?.model)) : models;
  const useFrozen=Boolean(stockBound && frozenModel && !pinned && frozenRange && wavelengthNm!=null && !outsideFrozen);
  const modelOption=row=><option key={row.key} value={row.key}>{row.name}{indexDirections[row.index_basis] && ' · '+indexDirections[row.index_basis]}</option>;
  const modelLocked=(stockBound && !outsideFrozen && !(frozenModel && !pinned)) || locked('n') || locked('index_reference');
  const citationTitle = model
    ? [model.source, range?.length===2 ? range.map(v=>Number(v.toPrecision(7))).join('–')+' nm' : '', model.confidence==='representative' ? '代表性参数' : ''].filter(Boolean).join(' · ')
    : '';
  return <div className="op-index-source compact-fields">
    <label className="compact-select-row">
      <span>{ui('材料介质','Material')}</span>
      <select aria-label={prefix+'折射率依据'} value={ref?.model || ''} disabled={modelLocked} title={citationTitle}
        onChange={e=>change('index_reference',{model:e.target.value||null,wavelength_nm:wavelengthNm??null})}>
        <option value="">{ui('自定义折射率 n','Custom index n')}</option>
        {pinned && !model && <option value={ref.model}>{ref.model}</option>}
        <optgroup label={ui('常用光学介质','Optical media')}>{choices.filter(row=>row.index_basis==='scalar').map(modelOption)}</optgroup>
        <optgroup label={ui('双折射晶体轴向','Birefringent crystals')}>{choices.filter(row=>row.index_basis!=='scalar').map(modelOption)}</optgroup>
      </select>
    </label>
    <ScrubNumber
      label={ui('折射率 n','Index n')}
      accessibleName={prefix+catalog.parameters.n}
      dataField="n"
      value={n}
      min={1}
      max={5}
      step={0.005}
      defaultScrubValue={1.5}
      disabled={locked('n') || useFrozen || (pinned && (ref.model!=='air' || modelLocked))}
      placeholder={outside?ui('超波段','Out of band'):wavelengthNm==null?ui('待补波长','Need λ'):pinned?ui('自动','Auto'):'1.50'}
      onChange={val=>change('n',val)}
    />
    {outside && <small className="field-warn-inline">{ui('当前波长超出该材料拟合波段','Wavelength outside material range')}</small>}
    {!pinned && ref && !sameWave && <small className="field-warn-inline">{ui(`请核对 ${wavelengthNm ?? ''} nm 下的折射率`,`Verify n at ${wavelengthNm ?? ''} nm`)}</small>}
  </div>;
}

const parameterEnglish = {
  focal_mm: 'Focal length f / mm',
  radius_mm: 'Curvature R / mm',
  aoi_deg: 'Incidence angle / °',
  length_mm: 'Length / mm',
  n: 'Refractive index n',
  front_radius_mm: 'Front R / mm',
  back_radius_mm: 'Back R / mm',
  gradient_per_mm: 'GRIN g / mm⁻¹',
};

function isDielectricPlateOrMedium(element) {
  if (element?.kind !== 'space') return false;
  if (element.brewster || (Number.isFinite(element.aoi_deg) && element.aoi_deg > 0)) return true;
  if (element.medium_role) return true;
  if (element.index_reference && element.index_reference.model !== 'air') return true;
  return Number.isFinite(element.n) && element.n > 1;
}

export default function OpticalElementFields({catalog, element, wavelengthNm, materialReading, stockBound, frozenModel, change, locked = () => false, nameLabel = '元件名称', prefix = '', matrixPrefix = '', className, commitNumbers=false, onNumberNotice}) {
  const ui=useUiText();
  const device = installedDevice(catalog.devices, element.prescription);
  const aperture = element.clear_aperture;
  const baseParameters = catalog.models[element.kind]?.parameters || [];
  const parameterKeys = isDielectricPlateOrMedium(element) && !baseParameters.includes('aoi_deg')
    ? [...baseParameters, 'aoi_deg']
    : baseParameters;
  return <div className="compact-fields">
    <label className="compact-text-row">
      <span>{ui('名称','Name')}</span>
      <input aria-label={nameLabel} value={element.name} disabled={locked('name')}
        onChange={event => change('name', event.target.value)} />
    </label>
    <div className={className ? `${className} compact-fields` : 'compact-fields'}>{parameterKeys.map(key => {
      const originalLabel = catalog.parameters[key] || key;
      const label = ui(originalLabel,parameterEnglish[key] || originalLabel);
      if(key==='n' && element.kind==='space')return <IndexFields key={key} catalog={catalog} element={element}
        wavelengthNm={wavelengthNm} reading={materialReading} stockBound={stockBound} frozenModel={frozenModel} change={change} locked={locked} prefix={prefix}/>;
      const indexExpired=key==='n' && element.index_reference && element.index_reference.wavelength_nm!==wavelengthNm;
      const value=indexExpired?null:element[key]??null;
      const placeholder=indexExpired ? ui('新波长 n','New λ n') :
        key==='aoi_deg' && element.brewster && !element.aoi_deg ? ui('布儒斯特角','Brewster') :
        key.includes('radius') ? ui('∞ 平面','∞ Flat') : '';
      const isOptional=key.includes('radius') || key==='n';
      const minVal=key==='length_mm'||key==='aoi_deg'?0:undefined;
      const maxVal=key==='aoi_deg'?84.9:undefined;
      if (commitNumbers) return <NumberEntry key={JSON.stringify([element.uid,key])} field={key}
        label={label} accessibleName={prefix+label} value={value} min={minVal} max={maxVal} placeholder={placeholder} optional={isOptional}
        disabled={locked(key)} owner={element.name} notify={onNumberNotice} change={next=>change(key,next)}/>;
      return <ScrubNumber key={key} label={label} accessibleName={prefix + label} dataField={key}
        disabled={locked(key)} value={value} min={minVal} max={maxVal} placeholder={placeholder}
        onChange={next => change(key, next)} />;
    })}</div>
    {element.kind === 'matrix' && <RayMatrixFields element={element} locked={locked} change={change} prefix={matrixPrefix}/>}
    {device?.length_input && <ScrubNumber label={device.inputs.properties[device.length_input].title || ui('器件间距 / mm','Spacing / mm')}
      min={0} value={element.length_mm ?? null} disabled={locked('length_mm')} onChange={next=>change('length_mm',next)}/>}
    {element.prescription && <DeviceParameters key={element.uid} devices={catalog.devices} recipe={element.prescription}
      disabled={locked('prescription')} onChange={value=>change('prescription',value)}/>}
    <details className="inspector-advanced bench-aperture">
      <summary>{ui('通光口径','Aperture')}{aperture ? ` · ${aperture.width_mm ?? '…'} mm` : ''}</summary>
      <div className="inspector-advanced-body">
        <fieldset disabled={locked('clear_aperture')}>
          <label className="compact-select-row">
            <span>{ui('孔径形状','Shape')}</span>
            <select aria-label={prefix+'入射面有效开口'} value={aperture?.shape??''}
              onChange={e=>change('clear_aperture',e.target.value?{...(aperture || {width_mm:10}),shape:e.target.value}:null)}>
              <option value="">{ui('无限制','Unbounded')}</option>
              <option value="ellipse">{ui('圆 / 椭圆','Circle / Ellipse')}</option>
              <option value="rectangle">{ui('矩形','Rectangle')}</option>
            </select>
          </label>
          {aperture && <div className="compact-fields">{[
            ['width_mm',ui('全宽 / mm','Width / mm'),0.1],
            ['height_mm',ui('全高 / mm','Height / mm'),0.1],
            ['center_t_mm',ui('孔心 T / mm','Center T / mm'),0.05],
            ['center_s_mm',ui('孔心 S / mm','Center S / mm'),0.05],
            ['angle_deg',ui('转角 / °','Angle / °'),1],
          ].map(([key,label,st])=><ScrubNumber key={key} label={label} accessibleName={prefix+label}
            placeholder={key==='height_mm'?ui('同宽','= W'):'0'} step={st} defaultScrubValue={key==='width_mm'?10:0}
            value={aperture[key]??null}
            onChange={val=>{const next={...aperture}; if(val==null)delete next[key];else next[key]=val;change('clear_aperture',next);}}/>)}</div>}
        </fieldset>
      </div>
    </details>
  </div>;
}
