import React, {useEffect,useMemo,useState} from 'react';
import {peakGridDensity} from './beamProbe';
import {chainsApi} from '../api/chains';
import {useErrorText,useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';

export default function ChainReceiverSpot({caseId,chainId,runId,receiverId,wavelength,measurement,absolute}) {
  const ui=useUiText(), errorText=useErrorText();
  const [archive,setArchive]=useState(null);
  const result=measurement?{data:measurement}:archive;
  const [fullWindow,setFullWindow]=useState(false);
  useEffect(()=>{
    if(measurement||!runId||!chainId)return;
    const controller=new AbortController();
    chainsApi.receiverIntensity(caseId,chainId,runId,receiverId,controller.signal).then(
      data=>{if(!controller.signal.aborted)setArchive({data});},
      error=>{if(!controller.signal.aborted)setArchive({error});},
    );
    return ()=>controller.abort();
  },[caseId,chainId,runId,receiverId,measurement]);

  const image=result?.data?.intensity, radii=result?.data?.radii_mm, centers=result?.data?.centers_mm;
  const peak=useMemo(()=>peakGridDensity(result?.data),[result?.data]);
  const label=(absolute?ui('接收面实算光强','Computed receiver irradiance'):ui('接收面相对光强','Relative receiver intensity'))+' · '+wavelength+' nm';
  const units=absolute?'W/cm²':'a.u.';
  const intensity=useMemo(()=>image?.density_w_per_mm2.map(row=>
    row.map(v=>absolute?v*100:v/(peak?.value||1))),[image,peak,absolute]);
  const coordinates=image?.edges_mm.slice(0,-1).map((edge,i)=>(edge+image.edges_mm[i+1])/2);
  const largestRadius=Math.max(radii?.tangential||0,radii?.sagittal||0);
  const canFit=largestRadius>0 && Number.isFinite(centers?.tangential) && Number.isFinite(centers?.sagittal);
  const axisRange=axis=>{
    if(!image)return undefined;
    const lo=image.edges_mm[0], hi=image.edges_mm.at(-1);
    if(!canFit||fullWindow)return [lo,hi];
    const half=Math.max(2.25*largestRadius,4*(image.edges_mm[1]-lo)), center=centers[axis];
    return [Math.max(lo,center-half),Math.min(hi,center+half)];
  };
  return <div className="chain-receiver-chart">
    <div className="chain-receiver-chart-bar">
      <strong>{label}</strong>
      {absolute&&peak&&<span>{peak.original?ui('网格最大值','Grid maximum'):ui('显示网格最大值','Display grid maximum')}
        {' '+Number((peak.value*100).toPrecision(5))} W/cm²</span>}
      {image&&canFit&&<button type="button" aria-pressed={fullWindow}
        onClick={()=>setFullWindow(value=>!value)}>{fullWindow?ui('缩放到光斑','Fit spot'):ui('查看完整计算窗口','Show full calculation window')}</button>}
    </div>
    {!result&&<p role="status">{ui('读取此接收面的计算网格…','Loading the computed receiver grid…')}</p>}
    {result?.error&&<p role="alert">{errorText(result.error)}</p>}
    {image&&<ScientificPlot defer ariaLabel={label} data={[{
      type:'heatmap', x:coordinates, y:coordinates, z:intensity, zmin:0, zsmooth:false,
      colorscale:'Viridis', colorbar:{title:{text:units},thickness:12},
      hovertemplate:'x = %{x:.4f} mm<br>y = %{y:.4f} mm<br>%{z:.4g} '+units+'<extra></extra>',
    }]} layout={{
      height:368, autosize:true, paper_bgcolor:'#111c28', plot_bgcolor:'#111c28',
      margin:{l:58,r:68,t:18,b:58}, font:{color:'#d6e2ef',size:12},
      xaxis:{title:{text:ui('切向 x / mm','Tangential x / mm'),standoff:10},range:axisRange('tangential'),constrain:'domain',automargin:true,zeroline:false},
      yaxis:{title:{text:ui('弧矢 y / mm','Sagittal y / mm'),standoff:8},range:axisRange('sagittal'),scaleanchor:'x',scaleratio:1,automargin:true,zeroline:false},
      uirevision:`${runId}:${receiverId}:${fullWindow}`,
    }} />}
  </div>;
}
