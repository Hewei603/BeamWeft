import React, {useState} from 'react';
import {inventoryApi} from '../api/inventory';
import {useUiText} from '../LanguageContext';

const names = {category:'类别', name:'名称', diameter_mm:'直径 / mm', roc_mm:'曲率半径 / mm', roc_is_flat:'平面',
  focal_length_mm:'焦距 / mm', thickness_mm:'厚度 / mm', dimensions:'尺寸', material:'材料', quantity:'数量',
  location:'存放地', keeper:'保管人', vendor:'厂商', raw_spec:'原始规格', parse_confidence:'解析状态',
  parse_notes:'待核对说明', condition:'清单中的完好状态', condition_manual:'人工完好状态', condition_note:'人工备注',
  condition_marked_by:'标记人', source_file:'批次', coatings:'镀膜', crystal_spec:'晶体分段规格',
  cut_angle_theta_deg:'切向 θ / °', cut_angle_phi_deg:'切向 φ / °', cut_axis:'切轴', doping_pct:'掺杂 / %'};
const englishNames = {category:'Category',name:'Name',diameter_mm:'Diameter / mm',roc_mm:'Radius of curvature / mm',roc_is_flat:'Plane surface',
  focal_length_mm:'Focal length / mm',thickness_mm:'Thickness / mm',dimensions:'Dimensions',material:'Material',quantity:'Quantity',location:'Location',keeper:'Custodian',vendor:'Vendor',
  raw_spec:'Original specification',parse_confidence:'Parsing status',parse_notes:'Review notes',condition:'Listed condition',condition_manual:'Manual condition',condition_note:'Manual note',condition_marked_by:'Marked by',
  source_file:'Batch',coatings:'Coatings',crystal_spec:'Crystal sections',cut_angle_theta_deg:'Cut θ / °',cut_angle_phi_deg:'Cut φ / °',cut_axis:'Cut axis',doping_pct:'Doping / %'};
function valueText(value,q) {
  if (value==null) return q('未填写','Not specified');
  if (typeof value==='boolean') return value?q('是','Yes'):q('否','No');
  if (Array.isArray(value)) return value.map(item=>typeof item==='string'?item:JSON.stringify(item)).join('; ') || q('无','None');
  return typeof value==='object'?JSON.stringify(value):String(value);
}

export default function InventoryImportReview({sources, onImported}) {
  const q=useUiText();
  const kinds={added:q('新增','Added'),changed:q('更新','Updated'),removed:q('移除','Removed'),unchanged:q('保持','Unchanged')};
  const [file,setFile]=useState(null), [mode,setMode]=useState('new'), [source,setSource]=useState('');
  const [preview,setPreview]=useState(null), [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(''), [error,setError]=useState(''), [notice,setNotice]=useState('');
  const invalidate=()=>{setPreview(null);setConfirmed(false);setError('');setNotice('');};
  async function inspect() {
    setBusy('preview');setError('');setPreview(null);setConfirmed(false);
    try {setPreview(await inventoryApi.previewImport(file,source.trim(),mode));}
    catch(cause){setError(cause.message+q(' 尚未写入库存，可更正后重新预览。',' Inventory has not been changed. Correct the file or options and preview again.'));}
    finally{setBusy('');}
  }
  async function apply() {
    if(!confirmed || !preview || busy)return;
    setBusy('commit');setError('');
    try {
      const report=await inventoryApi.confirmImport(preview.preview_id);
      setPreview(null);setConfirmed(false);setFile(null);
      setNotice([`已导入批次「${report.source_file}」，共 ${report.imported} 条清单记录。`,`Imported batch “${report.source_file}”: ${report.imported} records.`]);
      await onImported(report);
    } catch(cause){setError(cause.message+(cause.status && cause.status<500?q(' 本次未导入，请重新预览。',' Not imported. Preview again.'):q(' 尚未确认写入状态；保留这份预览再次确认可核对同一次导入，不会重复导入。',' Import status is unconfirmed. Confirm this same preview again to check the original import without duplicating it.')));setConfirmed(false);}
    finally{setBusy('');}
  }
  return <section aria-label={q('库存清单导入审阅','Review inventory import')}>
    <label>{q('选择 XLSX 原件','Choose an XLSX file')}<input type="file" accept=".xlsx" disabled={Boolean(busy)} onChange={event=>{
      const next=event.target.files[0];event.target.value='';invalidate();setFile(next || null);
      if(next){setSource(next.name);setMode(sources.some(item=>item.source_file===next.name)?'replace':'new');}
    }}/></label>
    <p className="muted">{q('选择文件后先解析和预览，不会立即修改共享库存。现有元件编号、人工标记与借用历史会保留；有未归还借用的批次须先归还。','Selecting a file starts a review, not an immediate inventory update. Existing IDs, manual notes and loan history are preserved. Outstanding loans must be returned before updating their batch.')}</p>
    {file && <><p>{q('待导入原件：','Selected file: ')}<strong>{file.name}</strong></p><fieldset disabled={Boolean(busy)}>
      <label>{q('导入方式','Import mode')}<select value={mode} onChange={event=>{invalidate();setMode(event.target.value);if(event.target.value==='replace'&&!sources.some(item=>item.source_file===source))setSource(sources[0]?.source_file || '');}}>
        <option value="new">{q('建立新批次','Create a new batch')}</option><option value="replace" disabled={!sources.length}>{q('更新现有批次','Update an existing batch')}</option></select></label>
      <label>{mode==='new'?q('新批次名称','New batch name'):q('将更新的批次','Batch to update')}{mode==='new'
        ? <input value={source} onChange={event=>{invalidate();setSource(event.target.value);}}/>
        : <select value={source} onChange={event=>{invalidate();setSource(event.target.value);}}>{sources.map(item=><option key={item.source_file} value={item.source_file}>{item.source_file} · {item.items} {q('条','items')}</option>)}</select>}</label>
    </fieldset><button className="btn btn-secondary" disabled={Boolean(busy)||!source.trim()} onClick={inspect}>
      {busy==='preview'?q('正在解析差异…','Preparing differences…'):preview?q('重新预览差异','Refresh preview'):q('解析并预览差异','Parse and preview changes')}</button></>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{q(...notice)}</p>}
    {preview && <div className="inventory-import-preview"><h3>{preview.mode==='replace'?q('更新批次：','Update batch: '):q('新增批次：','New batch: ')}{preview.source_file}</h3>
      <p>{Object.entries(preview.counts).map(([key,count])=>`${kinds[key]} ${count}`).join(' · ')} ·
        {preview.report.needs_review+preview.report.partial} {q('条解析需要人工核对。','records need manual review.')}</p>
      <p>{q('请检查下列完整差异。移除的是本批次记录；有关联历史的缺失元件会保留编号、库存置零，具体在差异中列出。','Review all changes below. Removal affects this batch. Missing items with linked history keep their IDs with quantity set to zero, as shown in the differences.')}</p>
      {!preview.changes.length && <p>{q('没有元件字段变化。','No item fields have changed.')}</p>}
      {preview.changes.map((row,index)=><details key={index}><summary>{kinds[row.kind]} · {row.name}{row.item_id!=null && ` · ${q('库存','Item')} #${row.item_id}`} · {row.fields.length} {q('项','fields')}</summary>
        <div className="table-scroll"><table className="mini-table"><thead><tr><th>{q('字段','Field')}</th><th>{q('当前库存','Current inventory')}</th><th>{q('确认后','After confirmation')}</th></tr></thead>
          <tbody>{row.fields.map(field=><tr key={field.field}><th>{q(names[field.field] || field.field,englishNames[field.field] || field.field)}</th><td>{valueText(field.before,q)}</td><td>{valueText(field.after,q)}</td></tr>)}</tbody></table></div></details>)}
      <label className="checkbox-row"><input type="checkbox" disabled={Boolean(busy)} checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>
        {q(`已审阅批次「${preview.source_file}」及以上差异，确认${preview.mode==='replace'?'更新该批次':'建立该批次'}`,`I reviewed batch “${preview.source_file}” and these changes, and confirm ${preview.mode==='replace'?'updating':'creating'} this batch.`)}</label>
      <div className="action-row"><button className="btn btn-primary" disabled={!confirmed || Boolean(busy)} onClick={apply}>{busy==='commit'?q('正在写入库存…','Importing…'):q('确认导入','Confirm import')}</button>
        <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={()=>{invalidate();setFile(null);}}>{q('取消本次导入','Cancel this import')}</button></div>
    </div>}
  </section>;
}
