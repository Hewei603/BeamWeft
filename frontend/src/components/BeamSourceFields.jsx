import React from 'react';
import {FitOriginRecord} from './BeamStudy';
import {declaredRadiusBasis, setRadiusBasis} from './beamWidths';
import {useUiText} from '../LanguageContext';
import ScrubNumber from './ScrubNumber';

export function Num({label, value, change, accessiblePrefix = '', min, max, step, defaultScrubValue}) {
  return (
    <ScrubNumber
      label={label}
      accessibleName={accessiblePrefix ? accessiblePrefix + label : label}
      value={value}
      onChange={change}
      min={min}
      max={max}
      step={step}
      defaultScrubValue={defaultScrubValue}
    />
  );
}

function AxisCoreInputs({axis, set, prefix, accessiblePrefix}) {
  const ui=useUiText();
  const edit=(key,v)=>set({...axis,[key]:v});
  const origin=axis.fit_origin;
  const wavefront=prefix+ui('波前','Wavefront');
  return <div className="section-fields compact-fields">
    <Num label={prefix+ui('束腰/半径 / mm','Radius / mm')} value={axis.radius_mm} change={v=>edit('radius_mm',v)} accessiblePrefix={accessiblePrefix} min={0.001} step={0.02} defaultScrubValue={0.5}/>
    <label className="compact-select-row"><span>{wavefront}</span><select aria-label={accessiblePrefix+wavefront} value={axis.wavefront ?? 'waist'}
      onChange={e=>set({...axis,wavefront:e.target.value,curvature_mm:e.target.value==='curved'?axis.curvature_mm??null:null})}>
      <option value="waist">{ui('束腰平面','At waist')}</option>
      <option value="curved">{ui('已知曲率 R','Curved wavefront')}</option>
      <option value="unknown">{ui('未指定','Unknown')}</option>
    </select></label>
    {(axis.wavefront==='curved' || axis.curvature_mm!=null) && (
      <Num label={prefix+ui('波前曲率 R / mm','Wavefront R / mm')} value={axis.curvature_mm} change={v=>edit('curvature_mm',v)} accessiblePrefix={accessiblePrefix} step={5} defaultScrubValue={200}/>
    )}
    <Num label={prefix+'M²'} value={axis.m2} change={v=>edit('m2',v)} accessiblePrefix={accessiblePrefix} min={1} step={0.05} defaultScrubValue={1}/>
    {origin && <FitOriginRecord key={origin.study_id} prefix={prefix} origin={origin}/>}
  </div>;
}

export function BeamSourceFields({source, change, accessiblePrefix = ''}) {
  const ui=useUiText();
  const edit=(key,value)=>change({...source,[key]:value});
  const hasAdvanced = Boolean(source.sagittal) || Boolean(source.launch_ray && Object.values(source.launch_ray).some(v => v)) || declaredRadiusBasis(source.tangential) !== 'model';

  return <>
    <AxisCoreInputs prefix={source.sagittal ? 'T ' : ''} accessiblePrefix={accessiblePrefix} axis={source.tangential} set={a=>edit('tangential',a)}/>
    <details className="inspector-advanced" open={hasAdvanced || undefined}>
      <summary>{ui('高级光源参数（S 轴 / 偏移 / 半径定义）','Advanced source (S-axis / offset / convention)')}</summary>
      <div className="inspector-advanced-body">
        <label className="section-inline">
          <input type="checkbox" aria-label={accessiblePrefix+ui('分别指定 S 轴光源参数','Set S-axis source separately')} checked={source.sagittal!=null}
            onChange={e=>edit('sagittal',e.target.checked?{...source.tangential}:null)}/>
          {ui('独立设置 S 轴参数（椭圆光束）','Separate S-axis parameters (elliptical)')}
        </label>
        {source.sagittal && <AxisCoreInputs prefix="S " accessiblePrefix={accessiblePrefix} axis={source.sagittal} set={a=>edit('sagittal',a)}/>}
        <div className="section-fields compact-fields">
          {['t','s'].flatMap(axis=>[['offset_mm',ui('中心偏移 / mm','Offset / mm'),0.05],['angle_mrad',ui('指向角 / mrad','Angle / mrad'),0.1]].map(([key,text,st])=>{
            const field=axis+'_'+key, ray=source.launch_ray || {};
            return <Num key={field} label={axis.toUpperCase()+' '+text} accessiblePrefix={accessiblePrefix} value={Object.hasOwn(ray,field)?ray[field]:0}
              step={st} defaultScrubValue={0} change={value=>edit('launch_ray',{...ray,[field]:value})}/>;
          }))}
        </div>
        <label className="compact-select-row">
          <span>{ui('半径定义','Radius basis')}</span>
          <select aria-label={accessiblePrefix+'T '+ui('输入半径约定','Input radius convention')} value={declaredRadiusBasis(source.tangential)}
            onChange={e=>edit('tangential',setRadiusBasis(source.tangential,e.target.value))}>
            <option value="model">{ui('自动（高斯 1/e²）','Auto (Gaussian 1/e²)')}</option>
            <option value="second_moment">{ui('二阶矩 2σ','Second-moment 2σ')}</option>
            <option value="equivalent">{ui('等效半径','Equivalent')}</option>
          </select>
        </label>
      </div>
    </details>
  </>;
}
