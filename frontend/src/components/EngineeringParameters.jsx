import React from 'react';
import {useUiText} from '../LanguageContext';
import {chineseInputTitle,englishInputTitle} from './studyEnglishLabels';
import {studySpecText} from './studyTerms';
import {opticalParameterTables} from './studyPresentation';

const display = (value,ui) => value == null ? '—' : typeof value==='boolean' ? (value?ui('是','Yes'):ui('否','No')) : Array.isArray(value)
  ? value.map(item=>display(item,ui)).join(ui('，',', ')) : typeof value==='number' ? String(Number(value.toPrecision(8))) : String(value);

function parameterLabel(row,ui) {
  const fields=row.field.split('.').filter(part=>!/^\d+$/u.test(part));
  const captions=row.label.split(' · ');
  return captions.map((label,i)=>{
    const suffix=/( \[\d+\])$/u.exec(label);
    const caption=suffix ? label.slice(0,-suffix[0].length) : label;
    // Localize generated field names without replacing explicit labels in the saved schema.
    const generated=caption.toLowerCase().replaceAll(' ','_')===fields[i]?.toLowerCase();
    return ui(generated?chineseInputTitle(fields[i],caption):caption,englishInputTitle(fields[i],caption))+(suffix?.[0] || '');
  }).join(' · ');
}

export function FrozenInputParameters({rows}) {
  const ui=useUiText();
  if (!rows?.length) return null;
  return <details className="study-frozen-parameters"><summary>{ui(`计算所用参数 · ${rows.length} 项`,`Parameters used · ${rows.length} entries`)}</summary>
    <p>{ui('数值取自本条计算的冻结输入。输入方式不代表实测来源，物理假设见计算说明。','Values come from this calculation’s frozen input. Input origin does not establish measurement provenance. See the calculation notes for physical assumptions.')}</p>
    <div className="study-scroll" role="region" tabIndex={0} aria-label={ui('计算所用参数','Parameters used')}><table><thead><tr><th scope="col">{ui('参数 / 单位','Parameter / unit')}</th><th scope="col">{ui('采用值','Value used')}</th><th scope="col">{ui('输入方式','Input origin')}</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.field}><th scope="row">{parameterLabel(row,ui)}</th><td>{display(row.value,ui)}</td><td>{studySpecText(ui,row.origin)}</td></tr>)}</tbody>
    </table></div>
  </details>;
}

export default function EngineeringParameters({calls, onRecord}) {
  const ui=useUiText();
  const tables = opticalParameterTables(calls);
  if (!tables.length) return null;
  return <section className="wb-engineering-parameters" aria-label={ui('已保存光路参数表','Saved optical path parameter table')}>
    <h4>{ui('光路参数','Optical path parameters')}</h4>{tables.map(table=><section key={table.revision}>
      <p><strong>{ui('工程版本 #','Project revision #')}{table.revision}</strong> · {display(table.wavelength,ui)} nm <button type="button" onClick={()=>onRecord(table.callId)}>{ui('计算记录 #','Calculation #')}{table.callId}</button></p>
      <div className="study-scroll"><table><thead><tr><th scope="col">{ui('元件 / 介质段','Component / medium section')}</th><th scope="col">{ui('长度 / mm','Length / mm')}</th><th scope="col">{ui('折射率','Refractive index')}</th>
        <th scope="col">{ui('镜面曲率半径 / mm','Mirror radius of curvature / mm')}</th><th scope="col">{ui('焦距 / mm','Focal length / mm')}</th><th scope="col">{ui('GRIN 梯度 / mm⁻¹','GRIN gradient / mm⁻¹')}</th><th scope="col">{ui('前 / 后面曲率半径 / mm','Front / rear surface radius of curvature / mm')}</th></tr></thead>
        <tbody>{table.elements.map((element,index)=><tr key={element.uid || index}><th scope="row">{element.name || ui('元件 ','Component ')+(index+1)}</th>
          <td>{display(element.length_mm,ui)}</td><td>{['space','thick_lens','grin'].includes(element.kind) ? display(element.n,ui) : '—'}</td>
          <td>{element.kind==='mirror' ? element.radius_mm==null ? ui('平面','Flat') : display(element.radius_mm,ui) : '—'}</td>
          <td>{display(element.focal_mm,ui)}</td><td>{element.kind==='grin' ? display(element.gradient_per_mm,ui) : '—'}</td><td>{display(element.front_radius_mm,ui)} / {display(element.back_radius_mm,ui)}</td></tr>)}</tbody>
      </table></div>
    </section>)}<small>{ui('镜面曲率使用腔内凹面为正的约定。空间段长度表示该段传播距离；器件功能以保存模型及计算范围为准。','A positive radius denotes a mirror concave toward the cavity. A medium section’s length is the propagation distance through it. Component behavior follows the saved model and calculation scope.')}</small>
  </section>;
}
