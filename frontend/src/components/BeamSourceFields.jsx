import React from 'react';
import {FitOriginRecord} from './BeamStudy';
import {declaredRadiusBasis, setRadiusBasis} from './beamWidths';
import {useUiText} from '../LanguageContext';

export function Num({label,value,change, accessiblePrefix = ''}) {
  return <label>{label}<input type="number" step="any" value={value??''} aria-label={accessiblePrefix ? accessiblePrefix + label : undefined}
    onChange={e=>change(e.target.value===''?null:Number(e.target.value))}/></label>;
}

function AxisInputs({axis,set,prefix,accessiblePrefix}) {
  const ui=useUiText();
  const edit=(key,v)=>set({...axis,[key]:v});
  const origin=axis.fit_origin;
  const wavefront=prefix+ui('波前','Wavefront');
  return <div className="section-fields"><Num label={prefix+ui('输入半径 / mm','Input radius / mm')} value={axis.radius_mm} change={v=>edit('radius_mm',v)} accessiblePrefix={accessiblePrefix}/>
    <label>{wavefront}<select aria-label={accessiblePrefix+wavefront} value={axis.wavefront ?? 'unknown'}
      onChange={e=>set({...axis,wavefront:e.target.value,curvature_mm:e.target.value==='curved'?axis.curvature_mm??null:null})}><option value="unknown">{ui('尚未确定','Unknown')}</option><option value="waist">{ui('源面在束腰','Source plane at waist')}</option><option value="curved">{ui('已知曲率','Known curvature')}</option></select></label>
    {(axis.wavefront==='curved' || axis.curvature_mm!=null) && <Num label={prefix+ui('波前 R / mm','Wavefront R / mm')} value={axis.curvature_mm} change={v=>edit('curvature_mm',v)} accessiblePrefix={accessiblePrefix}/>}
    {axis.wavefront!=='curved' && axis.curvature_mm!=null && <small>{prefix}{ui('方向仍登记了有限曲率。可清空 R 或选择“已知曲率”。','still has a finite curvature. Clear R or select Known curvature.')}</small>}
    <Num label={prefix+'M²'} value={axis.m2} change={v=>edit('m2',v)} accessiblePrefix={accessiblePrefix}/>
    <label>{prefix}{ui('输入半径约定','Input radius convention')}<select aria-label={accessiblePrefix+prefix+ui('输入半径约定','Input radius convention')} value={declaredRadiusBasis(axis)}
      onChange={e=>set(setRadiusBasis(axis,e.target.value))}>
      <option value="model">{ui('按光源模型判定','From source model')}</option><option value="second_moment">{ui('二阶矩 2σ 半径','Second-moment 2σ radius')}</option>
      <option value="equivalent">{ui('等效半径','Equivalent radius')}</option>
    </select></label>
    {origin && <FitOriginRecord key={origin.study_id} prefix={prefix} origin={origin}/>}</div>;
}

export function BeamSourceFields({source, change, accessiblePrefix = ''}) {
  const ui=useUiText();
  const edit=(key,value)=>change({...source,[key]:value});
  return <>
    <AxisInputs prefix="T " accessiblePrefix={accessiblePrefix} axis={source.tangential} set={a=>edit('tangential',a)}/>
    <details><summary>{ui('源面位置与指向','Source position and pointing')}</summary><p>{ui('以空气中的源参考面为起点，沿展开光路的 T/S 轴给出偏移和小角度。默认沿光轴，清空一项表示该量未知。','Specify offsets and small angles on the T/S axes from the source plane in air. The default is centered and on axis. Clear an entry to mark it unknown.')}</p>
      <div className="section-fields">{['t','s'].flatMap(axis=>[['offset_mm',ui('中心偏移 / mm','Center offset / mm')],['angle_mrad',ui('指向 / mrad','Pointing / mrad')]].map(([key,text])=>{
        const field=axis+'_'+key, ray=source.launch_ray || {};
        return <Num key={field} label={axis.toUpperCase()+' '+text} accessiblePrefix={accessiblePrefix} value={Object.hasOwn(ray,field)?ray[field]:0}
          change={value=>edit('launch_ray',{...ray,[field]:value})}/>;
      }))}</div></details>
    <label className="section-inline"><input type="checkbox" aria-label={accessiblePrefix+ui('分别指定 S 轴光源参数','Set S-axis source separately')} checked={source.sagittal!=null} onChange={e=>edit('sagittal',e.target.checked?{...source.tangential}:null)}/>{ui('分别指定 S 轴光源参数','Set S-axis source separately')}</label>
    {source.sagittal && <AxisInputs prefix="S " accessiblePrefix={accessiblePrefix} axis={source.sagittal} set={a=>edit('sagittal',a)}/>}
  </>;
}
