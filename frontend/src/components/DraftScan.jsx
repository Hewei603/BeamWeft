import React, {useEffect,useMemo,useRef,useState} from 'react';
import {workbenchApi} from '../api/workbench';
import {useUiText,useErrorText} from '../LanguageContext';
import {initialScanAxes,reconcileScanAxes,scanAxis,scanFields,validScanPair} from './scanAxes';
import OpticalScanView from './OpticalScanView';

const paramLabels = {
  length_mm: ['长度 / mm', 'Length / mm'],
  focal_mm: ['焦距 f / mm', 'Focal length f / mm'],
  radius_mm: ['曲率半径 R / mm', 'Radius R / mm'],
  aoi_deg: ['入射角 / °', 'AOI / °'],
  n: ['折射率 n', 'Index n'],
  gradient_per_mm: ['GRIN 梯度 / mm⁻¹', 'GRIN gradient / mm⁻¹'],
  front_radius_mm: ['前表面 R / mm', 'Front R / mm'],
  back_radius_mm: ['后表面 R / mm', 'Back R / mm'],
};

export default function DraftScan({caseId,catalog,project,readProject,onApplyPoint,onClose}) {
  const ui=useUiText(),errorText=useErrorText();
  const [rawAxes,setAxes]=useState(()=>initialScanAxes(catalog,project));
  const axes=useMemo(()=>reconcileScanAxes(catalog,project,rawAxes),[catalog,project,rawAxes]);
  const [dimension,setDimension]=useState(1),[result,setResult]=useState(null),[error,setError]=useState(null),[busy,setBusy]=useState(false);
  const pending=useRef(null),elements=project.system.elements;
  useEffect(()=>()=>pending.current?.abort(),[]);
  const setAxis=(i,next)=>setAxes(()=>axes.map((axis,index)=>index===i?next:axis));
  const scanRequest=system=>dimension===2 ? {system,x:axes[0],y:axes[1]} : {system,...axes[0]};
  const canRun = !busy && (dimension===2
    ? validScanPair(...axes)
    : Boolean(axes[0] && Number.isFinite(axes[0].start) && Number.isFinite(axes[0].stop) &&
        axes[0].start < axes[0].stop && Number.isInteger(axes[0].count) && axes[0].count >= 2 && axes[0].count <= 501));
  const isStale = Boolean(result && result.request !== JSON.stringify(scanRequest(project.system)));
  async function calculate(){
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;setBusy(true);setError(null);
    try {
      const system=readProject().system;
      const request=scanRequest(system);
      const scan=await workbenchApi.scanPreview(caseId,request,controller.signal);
      if(!controller.signal.aborted)setResult({scan,system,request:JSON.stringify(request),axisElementIndex:request.element_index,axisParameter:request.parameter});
    } catch(cause){if(!controller.signal.aborted)setError(cause);}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  return <section className="draft-scan-drawer" aria-label={ui('参数扫描','Parameter scan')}>
    <header className="draft-scan-header">
      <div className="draft-scan-title">
        <strong>{ui('参数扫描','Parameter scan')}</strong>
        <div className="draft-scan-dims" role="group" aria-label={ui('扫描维度','Scan dimensions')}>
          <button type="button" aria-pressed={dimension===1} onClick={()=>setDimension(1)}>{ui('一维扫描','1D sweep')}</button>
          <button type="button" aria-pressed={dimension===2} disabled={project.system.mode==='single_pass'} onClick={()=>setDimension(2)}>{ui('二维稳定图','2D stability')}</button>
        </div>
      </div>
      {onClose && <button type="button" className="draft-scan-close" aria-label={ui('关闭参数扫描','Close parameter scan')} onClick={onClose}>×</button>}
    </header>
    <div className={'draft-scan-body'+(result?' has-result':'')}>
      <div className="draft-scan-controls">
        {axes.slice(0,dimension).map((axis,i)=>axis&&<fieldset key={i} className="draft-scan-axis">
          <legend>{i ? ui('Y 轴参数','Y-axis parameter') : ui('X 轴参数','X-axis parameter')}</legend>
          <div className="draft-scan-row">
            <label>{ui('光学元件','Element')}<select value={axis.element_index} onChange={e=>{
              const index=Number(e.target.value);setAxis(i,scanAxis(catalog,elements,index,Object.keys(scanFields(catalog,elements[index]))[0],axis.count));
            }}>{elements.map((el,index)=>Object.keys(scanFields(catalog,el)).length>0&&<option key={el.uid||index} value={index}>{el.name}</option>)}</select></label>
            <label>{ui('扫描参数','Parameter')}<select value={axis.parameter} onChange={e=>setAxis(i,scanAxis(catalog,elements,axis.element_index,e.target.value,axis.count))}>
              {Object.entries(scanFields(catalog,elements[axis.element_index])).map(([key,spec])=><option key={key} value={key}>{paramLabels[key] ? ui(...paramLabels[key]) : spec.label}</option>)}</select></label>
          </div>
          <div className="draft-scan-range">
            {[['start','起点','Start'],['stop','终点','Stop'],['count','点数','Samples']].map(([key,zh,en])=><label key={key}>{ui(zh,en)}
              <input type="number" value={axis[key]} step={key==='count'?1:'any'} onChange={e=>setAxis(i,{...axis,[key]:e.target.value===''?'':e.target.valueAsNumber})}/></label>)}
          </div>
        </fieldset>)}
        <div className="draft-scan-actions">
          <button type="button" className="btn btn-primary" disabled={!canRun} onClick={calculate}>
            {busy ? ui('正在扫描…','Scanning…') : ui('计算扫描','Run scan')}
          </button>
          {isStale && <span className="draft-scan-stale-tag">{ui('参数已改 · 待重算','Parameters changed')}</span>}
        </div>
        {error&&<output className="wb-error" role="alert">{errorText(error)}</output>}
      </div>
      <div className={'draft-scan-result'+(isStale?' is-stale':'')}>
        {result ? <>
          {isStale && <div className="draft-scan-stale-bar" role="status">
            <span>{ui('当前显示上次扫描结果，参数已变更。','Showing previous scan; parameters have changed.')}</span>
            <button type="button" className="btn btn-secondary" disabled={!canRun} onClick={calculate}>{ui('按新参数重算','Recalculate')}</button>
          </div>}
          <OpticalScanView draft scan={result.scan} system={result.system} defaultElementIndex={result.axisElementIndex} defaultParameter={result.axisParameter} recordLabel={ui('画布草稿','Canvas draft')} onApplyPoint={onApplyPoint}/>
        </> : <div className="draft-scan-empty">
          <p>{ui('选择要扫描的元件参数与区间，点击「计算扫描」实时绘制稳定性曲线或二维稳区热图。','Select an element parameter and range, then run the scan to plot stability curves or 2D stability maps.')}</p>
        </div>}
      </div>
    </div>
  </section>;
}
