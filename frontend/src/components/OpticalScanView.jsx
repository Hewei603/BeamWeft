import React, { useMemo, useRef, useState } from 'react';
import {useUiText} from '../LanguageContext';
import ScientificPlot from './ScientificPlot';
import {SolverReceipt} from './SolverReceipt';
import {buildScanPointUpdates, scanSamples, scanCsv} from './scanSamples';

export const opticalParameterLabels = {
  length_mm: '长度 / mm', focal_mm: '空气等效焦距 f / mm', radius_mm: '曲率半径 R / mm',
  aoi_deg: '入射角 / °', n: '折射率 n', gradient_per_mm: 'GRIN 梯度 / mm⁻¹',
  front_radius_mm: '前表面曲率 R / mm', back_radius_mm: '后表面曲率 R / mm',
};
const opticalParameterLabelsEn = {
  length_mm: 'Length / mm', focal_mm: 'Focal length f / mm', radius_mm: 'Radius R / mm',
  aoi_deg: 'AOI / °', n: 'Index n', gradient_per_mm: 'GRIN gradient / mm⁻¹',
  front_radius_mm: 'Front R / mm', back_radius_mm: 'Back R / mm',
};
const parameterLabel = (param, ui = zh => zh) =>
  opticalParameterLabels[param] ? ui(opticalParameterLabels[param], opticalParameterLabelsEn[param] || opticalParameterLabels[param]) : param;
const axisName = (axis, system, ui = zh => zh) => {
  const name = system?.elements?.[axis.element_index]?.name || ui(`元件 ${axis.element_index + 1}`, `Element ${axis.element_index + 1}`);
  return { name, parameter: parameterLabel(axis.parameter, ui) };
};

function exportSamples(scan, rows, label) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', scanCsv(scan,rows)], {type:'text/csv;charset=utf-8'}));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = (scan.maps?'stability-':'scan-')+label+'.csv'; anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function SampleFeedback({rows, grid, xLabel, yLabel}) {
  const ui = useUiText();
  const invalid = rows.filter(r=>r.status==='invalid');
  const partial = rows.filter(r=>r.status==='partial');
  const stable = rows.filter(r=>r.stable===1).length;
  const checked = rows.filter(r=>r.stable!=null).length;
  const issues = new Map();
  for (const row of [...invalid,...partial]) {
    if (!row.reason) continue;
    const group = issues.get(row.reason);
    if (group) group.count += 1;
    else issues.set(row.reason,{count:1,row});
  }
  return <>
    <p className="field-caption" role="status">{invalid.length===rows.length ? ui('需要调整输入','Adjust inputs') : invalid.length || partial.length ? ui('部分完成','Partially completed') : ui('扫描完成','Scan completed')}
      {ui(` · 共 ${rows.length} 点，有效 ${rows.length-invalid.length} 点，无效 ${invalid.length} 点。`, ` · ${rows.length} points (${rows.length-invalid.length} valid, ${invalid.length} invalid).`)}
      {partial.length>0 && ui(`有效点中有 ${partial.length} 点仅得到部分物理量。`, ` ${partial.length} points returned partial metrics.`)}
      {checked>0 && ui(`双轴稳定 ${stable} 点，临界或失稳 ${checked-stable} 点。`, ` ${stable} dual-axis stable, ${checked-stable} marginal/unstable.`)}</p>
    {issues.size>0 && <details open={invalid.length===rows.length || undefined}>
      <summary>{ui(`采样问题与参数位置（${issues.size} 类）`, `Sampling issues & coordinates (${issues.size} types)`)}</summary>
      <ul>{[...issues].slice(0,12).map(([reason,{count,row}])=><li key={reason}>
        {reason} · {count} {ui('点','pts')} · {xLabel} = {row.x}{grid && <>{ui('，',', ')}{yLabel} = {row.y}</>}
      </li>)}</ul>
      <small>{ui('每类列出一个采样位置。CSV 含逐点坐标、状态及已记录的原因。','One sample coordinate shown per issue type. Exported CSV includes all coordinates, statuses, and reasons.')}</small>
    </details>}
  </>;
}

function LinearScan({scan, system, recordLabel, rows, notes, defaultElementIndex, defaultParameter, onApplyPoint}) {
  const ui = useUiText();
  const plot=useRef(null), [error,setError]=useState('');
  const [picked,setPicked]=useState(null);
  const [appliedKey,setAppliedKey]=useState('');
  const [observable,setObservable]=useState('stability');
  const elementIndex = scan.element_index ?? defaultElementIndex;
  const parameter = scan.parameter ?? defaultParameter;
  const elementName = scan.element || (Number.isInteger(elementIndex) ? system?.elements?.[elementIndex]?.name : '');
  const xLabel=(elementName ? elementName+' · ' : '')+parameterLabel(parameter, ui);
  const pickedKey = picked ? JSON.stringify(picked) : '';
  const applied = Boolean(pickedKey && appliedKey === pickedKey);
  const cavity=scan.mode ? scan.mode!=='single_pass' : rows.some(r=>r.mt!=null || r.ms!=null);
  const stability=cavity && observable==='stability';
  const curves=(stability ? ['mt','ms'] : ['rt','rs']).map((key,i)=>({
    x:rows.map(r=>r.x),y:rows.map((r,index)=>{
      const axis=scan.points[index][i?'sagittal':'tangential'];
      return observable==='waist' ? axis?.waist_radius_mm ?? axis?.downstream_waist_in_air?.radius_mm ?? null : r[key] ?? null;
    }),type:'scatter',mode:'lines+markers',connectgaps:false,
    name:i ? ui('弧矢 S','Sagittal S') : ui('切向 T','Tangential T'),line:{color:i?'#d8b98a':'#5eead4',dash:i?'dash':'solid'},
  }));
  const hasData=curves.some(c=>c.y.some(Number.isFinite));
  return <section className="field-view" aria-label={ui('单参数光学扫描','1D optical parameter sweep')}>
    <div className="field-heading"><h3>{ui('单参数扫描','1D parameter sweep')}{recordLabel && ' · '+recordLabel}</h3></div>
    <SolverReceipt saved={scan.solver_receipt}/>
    <p className="field-caption">{xLabel}</p>
    <SampleFeedback rows={rows} xLabel={xLabel}/>
    <div className="field-toolbar">
      <label>{ui('扫描量','Observable')}<select value={cavity?observable:observable==='waist'?'waist':'radius'} onChange={e=>setObservable(e.target.value)}>
        {cavity&&<option value="stability">{ui('往返半迹','Round-trip half-trace')}</option>}<option value="radius">{ui('光斑半径','Beam radius')}</option><option value="waist">{ui('束腰半径','Waist radius')}</option></select></label>
      <div className="field-export">
        <button type="button" onClick={()=>exportSamples(scan,rows,recordLabel)}>CSV</button>
        {hasData && <button type="button" onClick={()=>plot.current?.exportImage('svg').catch(e=>setError(e.message))}>SVG</button>}
        {hasData && <button type="button" onClick={()=>plot.current?.exportImage('png').catch(e=>setError(e.message))}>PNG</button>}
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {picked && onApplyPoint && (
      <div className="scan-apply-bar" role="status">
        <span>{ui('已选扫描点','Selected point')}：{xLabel} = <strong>{Number(picked.x).toPrecision(5)}</strong></span>
        <div className="scan-apply-actions" style={{display:'inline-flex',alignItems:'center',gap:'.5rem',flexWrap:'wrap'}}>
          {applied && <span className="scan-applied-feedback">{ui('已应用到画布','Applied to bench')}</span>}
          <button type="button" className="btn btn-primary btn-compact" onClick={() => {
            const updates = buildScanPointUpdates(scan, picked, { elementIndex: defaultElementIndex, parameter: defaultParameter });
            if (!updates.length) return;
            const ok = onApplyPoint(updates);
            if (ok !== false) setAppliedKey(pickedKey);
          }}>
            {ui('✓ 应用此参数到画布','✓ Apply to bench')}
          </button>
        </div>
      </div>
    )}
    {hasData && <ScientificPlot ref={plot} onPoint={onApplyPoint ? (xVal) => { if (Number.isFinite(xVal)) setPicked({ x: xVal }); } : undefined} data={curves} layout={{autosize:true,height:360,
      margin:{l:72,r:24,t:36,b:68},paper_bgcolor:'rgba(0,0,0,0)',plot_bgcolor:'#080e14',font:{color:'#d7e6ec',size:12},
      xaxis:{title:{text:xLabel},gridcolor:'rgba(186,214,224,0.08)',zerolinecolor:'rgba(186,214,224,0.18)'},
      yaxis:{title:{text:stability?ui('往返矩阵 m = (A+D)/2','Half-trace m = (A+D)/2'):observable==='waist'?ui('束腰半径 / mm','Waist radius / mm'):ui('输出面光束半径 / mm','Exit beam radius / mm')},gridcolor:'rgba(186,214,224,0.08)',zerolinecolor:'rgba(186,214,224,0.18)'},
      legend:{orientation:'h',y:1.12},hovermode:'x unified',
      shapes:stability?[-1,1].map(y=>({type:'line',xref:'paper',x0:0,x1:1,y0:y,y1:y,line:{color:'#d8b98a',dash:'dot'}})):[],
    }} filename={'scan-'+recordLabel}/>}
    {notes.map(note=><p key={note} role="note">{note}</p>)}
  </section>;
}

function GridScan({ scan, system, recordLabel, rows, notes, draft, onApplyPoint }) {
  const ui = useUiText();
  const [metric, setMetric] = useState('stable_both'), [error, setError] = useState('');
  const [picked, setPicked] = useState(null);
  const [appliedKey, setAppliedKey] = useState('');
  const pickedKey = picked ? JSON.stringify(picked) : '';
  const applied = Boolean(pickedKey && appliedKey === pickedKey);
  const plot = useRef(null);
  const x = axisName(scan.x_axis, system, ui), y = axisName(scan.y_axis, system, ui);
  const binary = metric === 'stable_both';
  const values = scan.maps[metric];
  const title = binary ? ui('双轴稳定性','Dual-axis stability') : (metric === 'tangential' ? ui('切向 T','Tangential T') : ui('弧矢 S','Sagittal S')) + ' · m=(A+D)/2';
  const invalid=rows.filter(r=>r.status==='invalid');
  return <section className="field-view" aria-label={ui('二维稳定性参数扫描','2D stability parameter scan')}>
    <div className="field-heading"><h3>{ui('二维稳定图','2D stability map')}{recordLabel && ' · ' + recordLabel}</h3></div>
    <SolverReceipt saved={scan.solver_receipt}/>
    {notes.map(note=><p key={note} role="note">{note}</p>)}
    <p className="field-caption">X：{x.name} · {x.parameter}<br />Y：{y.name} · {y.parameter}</p>
    <SampleFeedback rows={rows} grid xLabel={'X · '+x.parameter} yLabel={'Y · '+y.parameter}/>
    <div className="field-toolbar"><label>{ui('颜色表示','Color metric')}<select aria-label={ui('稳定图颜色指标','Stability map color metric')} value={metric} onChange={event => setMetric(event.target.value)}>
      <option value="stable_both">{ui('双轴稳定 / 非双轴稳定','Dual-axis stable / unstable')}</option><option value="tangential">{ui('切向 T 稳定参数 m','Tangential T m')}</option><option value="sagittal">{ui('弧矢 S 稳定参数 m','Sagittal S m')}</option>
    </select></label><div className="field-export"><button type="button" onClick={()=>exportSamples(scan,rows,recordLabel)}>CSV</button>{['svg', 'png'].map(format => <button type="button" key={format} onClick={() => plot.current?.exportImage(format).catch(e => setError(e.message))}>{format.toUpperCase()}</button>)}</div></div>
    {error && <p role="alert" className="wb-error">{error}</p>}
    {picked && onApplyPoint && (
      <div className="scan-apply-bar" role="status">
        <span>{ui('已选工况点','Selected point')}：X = <strong>{Number(picked.x).toPrecision(5)}</strong>，Y = <strong>{Number(picked.y).toPrecision(5)}</strong></span>
        <div className="scan-apply-actions" style={{display:'inline-flex',alignItems:'center',gap:'.5rem',flexWrap:'wrap'}}>
          {applied && <span className="scan-applied-feedback">{ui('已应用到画布','Applied to bench')}</span>}
          <button type="button" className="btn btn-primary btn-compact" onClick={() => {
            const updates = buildScanPointUpdates(scan, picked);
            if (!updates.length) return;
            const ok = onApplyPoint(updates);
            if (ok !== false) setAppliedKey(pickedKey);
          }}>
            {ui('✓ 一键应用到画布','✓ Apply point to bench')}
          </button>
        </div>
      </div>
    )}
    <ScientificPlot ref={plot} onPoint={onApplyPoint ? (xVal, _, yVal) => { if (Number.isFinite(xVal) && Number.isFinite(yVal)) setPicked({ x: xVal, y: yVal }); } : undefined} data={[{ type: 'heatmap', x: scan.x, y: scan.y, z: values, showscale:invalid.length!==rows.length,
      zmin: binary ? 0 : -1, zmax: 1,
      colorscale: binary ? [[0, '#3a222d'], [.499, '#3a222d'], [.5, '#1b8a7d'], [1, '#1b8a7d']] : [[0, '#4f3c7c'], [.5, '#5eead4'], [1, '#d8b98a']],
      colorbar: { title: { text: binary ? '' : 'm' }, tickvals: binary ? [0, 1] : [-1, 0, 1],
        ...(binary ? { ticktext: [ui('非双轴稳定','Unstable'), ui('双轴稳定','Stable')] } : {}), thickness: 12 },
      hoverongaps: false,
      hovertemplate: x.parameter + ' = %{x:.4f}<br>' + y.parameter + ' = %{y:.4f}<br>' + title + ' = %{z:.5g}<extra></extra>',
    }, ...(invalid.length ? [{type:'heatmap',name:ui('无效输入','Invalid input'),showscale:false,hoverongaps:false,
      x:scan.x,y:scan.y,z:scan.maps.stable_both.map(line=>line.map(s=>s==null?1:null)),zmin:0,zmax:1,
      xgap:scan.x.length<=40?1:0,ygap:scan.y.length<=40?1:0,
      text:scan.y.map((_,i)=>rows.slice(i*scan.x.length,(i+1)*scan.x.length).map(r=>r.reason)),
      colorscale:[[0,'#5e4f34'],[1,'#5e4f34']],hovertemplate:'X = %{x} · Y = %{y}<br>'+ui('无效输入','Invalid input')+' · %{text}<extra></extra>',
    }] : [])]} layout={{ title: { text: title + (recordLabel ? ' · ' + recordLabel : ''), x: .04, font: { size: 13 } },
      height: 390, autosize: true, margin: { l: 96, r: 96, t: 44, b: 78 },
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: '#080e14', font: { color: '#d7e6ec', size: 12 },
      xaxis: { title: { text: 'X · ' + x.name.slice(0, 24) + '<br>' + x.parameter, standoff: 14 }, zeroline: false },
      yaxis: { title: { text: 'Y · ' + y.name.slice(0, 24) + '<br>' + y.parameter, standoff: 14 }, zeroline: false }, hovermode: 'closest',
      uirevision: recordLabel + ':' + metric,
    }} filename={'stability-' + recordLabel} />
    <p className="field-caption">{invalid.length>0 && ui('棕色网格表示输入无效，悬停可查原因。','Brown cells indicate invalid inputs; hover for details. ')}{ui('|m|<1为稳定；m=±1为临界。连续色图超出±1的数值在端点颜色截断，悬停查看原值。','|m|<1 is stable; m=±1 is marginal. Values beyond ±1 clamp to endpoint colors; hover for exact values.')}</p>
    {!draft&&<p className="field-note">{ui('这是离散参数网格的几何稳定性。空气等效薄透镜焦距与介质内物理焦距需按模型换算；图中不包含输出功率、热负载或效率排名。','Geometric stability over a discrete grid. Air-equivalent thin-lens focal length differs from in-medium physical focal length; output power, thermal load, and efficiency are not modeled here.')}</p>}
  </section>;
}

export default function OpticalScanView({scan,system,recordLabel='',draft=false,defaultElementIndex,defaultParameter,onApplyPoint}) {
  const rows=useMemo(()=>scanSamples(scan),[scan]);
  const notes=[...new Set([...(scan.warnings || []),...(scan.scope_warnings || [])])];
  return scan.maps ? <GridScan {...{scan,system,recordLabel,rows,notes,draft,onApplyPoint}}/> : <LinearScan {...{scan,system,recordLabel,rows,notes,defaultElementIndex,defaultParameter,onApplyPoint}}/>;
}
