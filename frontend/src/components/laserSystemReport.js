// Self-contained, script-free report from one immutable calculation receipt.
import {hasDistinctAssessmentReason,resultValueAssessment} from './studyResultValidity.js';
import {chineseStudyText,studySpecText,studyStatus} from './studyTerms.js';
import {englishInputTitle} from './studyEnglishLabels.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = value => Number.isFinite(value) ? String(Number(value.toPrecision(8))) : '—';
const show = (value,ui) => typeof value==='number' ? number(value) : value==null ? '—' : typeof value==='boolean' ? (value?ui('是','Yes'):ui('否','No')) : typeof value==='object' ? JSON.stringify(value) : String(value);
const get = (object,path) => String(path || '').split('.').reduce((v,k)=>v!=null && Object.hasOwn(v,k) ? v[k] : undefined,object);
const note = value => '<p class="note">'+esc(value)+'</p>';
const missing = (ui,label) => '<p class="missing">'+esc(label)+ui('：记录未提供可用数据，不生成替代图或估算值。',' · The record contains no usable data for this section.')+'</p>';
function table(ui,headers,rows) {
  if (!rows.length) return missing(ui,ui('表格','Table'));
  return '<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(show(v,ui))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function curve(ui,x,y,xLabel,yLabel,title) {
  if (!Array.isArray(x) || !Array.isArray(y)) return missing(ui,title);
  const pairs=x.map((v,i)=>[v,y[i]]).filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b));
  if(pairs.length<2)return missing(ui,title);
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  for(const [a,b] of pairs){x0=Math.min(x0,a);x1=Math.max(x1,a);y0=Math.min(y0,b);y1=Math.max(y1,b);}
  if(x0===x1){x0-=.5;x1+=.5;} if(y0===y1){const pad=Math.abs(y0)*.05 || 1;y0-=pad;y1+=pad;}
  const px=v=>75+(v-x0)*605/(x1-x0),py=v=>250-(v-y0)*220/(y1-y0);
  let path='',drawing=false;
  x.forEach((v,i)=>{if(Number.isFinite(v)&&Number.isFinite(y[i])){path+=(drawing?' L':' M')+px(v).toFixed(3)+' '+py(y[i]).toFixed(3);drawing=true;}else drawing=false;});
  let axes='';
  for(let i=0;i<=4;i++){
    const a=x0+(x1-x0)*i/4,b=y0+(y1-y0)*i/4;
    axes+='<path d="M75 '+py(b)+'H680" class="grid"/><text x="66" y="'+(py(b)+4)+'" text-anchor="end">'+esc(number(b))+'</text><text x="'+px(a)+'" y="272" text-anchor="middle">'+esc(number(a))+'</text>';
  }
  return '<figure><figcaption>'+esc(title)+'</figcaption><svg role="img" aria-label="'+esc(title)+'" viewBox="0 0 720 318" xmlns="http://www.w3.org/2000/svg">'+axes+'<path d="M75 30V250H680" class="axis"/><path d="'+path+'" class="curve"/><text x="378" y="307" text-anchor="middle">'+esc(xLabel)+'</text><text transform="translate(16 140) rotate(-90)" text-anchor="middle">'+esc(yLabel)+'</text></svg></figure>';
}
function pulse(ui,row) {
  const w=row?.waveform;
  if(!Array.isArray(w?.time_ns)||!Array.isArray(w?.power_w))return missing(ui,ui('代表工况脉冲波形','Representative pulse waveform'));
  const xLabel=ui('原记录时间 / ns','Recorded time / ns'), yLabel=ui('输出功率 / W','Output power / W');
  if(row.operating_state!=='single_pulse')return '<p class="missing">'+
    esc(ui('记录未确认单脉冲，运转状态：','The record does not establish a single pulse. Operating state: ')+show(studyStatus(ui,row.operating_state),ui)+ui('。保留整周期功率，不裁剪成普通单脉冲图。','. The plot shows the full cycle.'))+
    '</p>'+curve(ui,w.time_ns,w.power_w,xLabel,yLabel,ui('完整周期功率 · 单脉冲未确认','Full-cycle power · Single pulse unconfirmed'));
  let peak=-Infinity,index=-1;
  w.power_w.forEach((v,i)=>{if(Number.isFinite(v)&&v>peak&&Number.isFinite(w.time_ns[i])){peak=v;index=i;}});
  if(index<0||peak<=0)return missing(ui,ui('代表工况可解析脉冲','Representative resolved pulse'));
  let left=index,right=index;
  while(left>0 && w.power_w[left-1]>peak*.001)left--;
  while(right<w.power_w.length-1 && w.power_w[right+1]>peak*.001)right++;
  const half=Math.max(Number.isFinite(row.pulse_fwhm_ns)?row.pulse_fwhm_ns*5:0,(w.time_ns[right]-w.time_ns[left])*1.5,1);
  const selected=w.time_ns.map((t,i)=>[t,i]).filter(([t])=>Number.isFinite(t)&&Math.abs(t-w.time_ns[index])<=half);
  return curve(ui,selected.map(([t])=>t),selected.map(([,i])=>w.power_w[i]),xLabel,yLabel,ui('代表工况脉冲 · 峰值附近原始采样','Representative pulse · Original samples near peak'))+
    note(ui('只裁剪展示窗口，不重采样；完整周期与能量以冻结记录为准。','The view crops the original samples. The frozen record retains the full cycle and energy.'));
}
function heatmap(ui,map) {
  const axis=map?.axis_mm,z=map?.temperature_k;
  if(!Array.isArray(axis)||axis.length<2||!Array.isArray(z)||z.length!==axis.length||!axis.every(Number.isFinite)||!z.every(row=>Array.isArray(row)&&row.length===axis.length))return missing(ui,ui('温度分布','Temperature distribution'));
  const lo=axis[0],hi=axis.at(-1);if(!(hi>lo)||axis.some((v,i)=>i>0&&v<=axis[i-1]))return missing(ui,ui('温度分布坐标','Temperature grid coordinates'));
  let min=Infinity,max=-Infinity;
  for(const row of z)for(const v of row)if(Number.isFinite(v)){min=Math.min(min,v);max=Math.max(max,v);}
  if(!Number.isFinite(min))return missing(ui,ui('温度分布','Temperature distribution'));
  const edge=i=>i===0?lo:i===axis.length?hi:(axis[i-1]+axis[i])/2;
  const pos=v=>(v-lo)*320/(hi-lo);
  const color=v=>{const t=max===min?0:(v-min)/(max-min);return 'rgb('+Math.round(32+217*t)+','+Math.round(106+70*t)+','+Math.round(166-126*t)+')';};
  let cells='';
  z.forEach((row,j)=>row.forEach((v,i)=>{if(Number.isFinite(v))cells+='<rect x="'+(110+pos(edge(i)))+'" y="'+(25+320-pos(edge(j+1)))+'" width="'+(pos(edge(i+1))-pos(edge(i)))+'" height="'+(pos(edge(j+1))-pos(edge(j)))+'" fill="'+color(v)+'"/>';}));
  for(let i=0;i<80;i++)cells+='<rect x="465" y="'+(25+i*4)+'" width="20" height="4" fill="'+color(max-(max-min)*i/79)+'"/>';
  return '<figure><figcaption>'+ui('晶体横截面温度 · ','Crystal cross-section temperature · ')+esc(number(map.pump_w))+ui(' W 泵浦',' W pump')+'</figcaption><svg role="img" aria-label="'+ui('实际温度网格','Recorded temperature grid')+'" viewBox="0 0 610 400" xmlns="http://www.w3.org/2000/svg">'+cells+'<rect x="110" y="25" width="320" height="320" fill="none" class="axis"/><text x="110" y="365" text-anchor="middle">'+esc(number(lo))+'</text><text x="430" y="365" text-anchor="middle">'+esc(number(hi))+'</text><text x="270" y="391" text-anchor="middle">x / mm</text><text x="100" y="32" text-anchor="end">'+esc(number(hi))+'</text><text x="100" y="345" text-anchor="end">'+esc(number(lo))+'</text><text transform="translate(38 185) rotate(-90)" text-anchor="middle">y / mm</text><text x="493" y="35">'+esc(number(max))+' K</text><text x="493" y="345">'+esc(number(min))+' K</text></svg></figure>'+
    note(ui('采用记录的二维温度网格；空白处无计算值。此模型为沿晶体长度平均的轴对称温度场。','The plot uses the recorded two-dimensional temperature grid. Blank cells have no calculated value. The model is axisymmetric and averaged along the crystal length.'));
}
function leaves(value,prefix='',result=[]) {
  if(value && typeof value==='object' && !Array.isArray(value))for(const [k,v] of Object.entries(value))leaves(v,prefix?prefix+'.'+k:k,result);
  else result.push([prefix,value]);
  return result;
}
function convergence(ui,rows) {
  return rows.map((row,i)=>'<section><h3>'+ui('工况 ','Point ')+(i+1)+' · '+esc(number(row.pump_w))+ui(' W · 光热迭代与数值证据',' W · Thermal iterations and numerical evidence')+'</h3>'+table(ui,
    [ui('迭代','Iteration'),ui('阶段','Stage'),ui('动力学方法','Rate method'),ui('光焦度 / m⁻¹','Optical power / m⁻¹'),ui('目标光焦度 / m⁻¹','Target optical power / m⁻¹'),ui('相对残差','Relative residual'),ui('输出 / W','Output / W'),ui('沉积热 / W','Heat deposition / W'),ui('周期数','Cycle count'),ui('最终精度','Final precision')],
    (row.iteration_log || []).map(r=>[r.iteration,r.stage,r.rate_method,r.power_dioptres,r.target_dioptres,r.relative_residual,r.output_w,r.heat_w,r.rate_periods,r.final_rate_precision]))+
    (row.rate_warnings?.length?'<p class="missing">'+ui('动力学提示：','Rate-equation notes: ')+row.rate_warnings.map(esc).join(' · ')+'</p>':'')+
    note(ui('crystal_energy_balance 为整根晶体的平均功率账本；energy_balance 为参与激射的匹配模体积账本。其 unmodeled_absorbed_power_w 是该局部账本的模外吸收，在整棒账本中另行结算，不能重复加热。','crystal_energy_balance accounts for mean power across the whole crystal. energy_balance accounts for the lasing mode volume. Its unmodeled_absorbed_power_w is absorption outside that mode. The whole-crystal ledger already accounts for that heat.'))+
    '<pre>'+esc(JSON.stringify({rate_numerical_convergence:row.rate_numerical_convergence,rate_convergence_log:row.rate_convergence_log,transverse_mode:{status:row.transverse_mode?.status,relative_basis_change:row.transverse_mode?.relative_basis_change,history:row.transverse_mode?.history},crystal_energy_balance:row.crystal_energy_balance,energy_balance:row.energy_balance},null,2))+'</pre></section>').join('');
}

export function supportsLaserSystemReport(record) {return record?.definition?.report?.kind==='laser_system';}
export function laserSystemReportHTML(record,{caseId,lang='zh'}={}) {
  const ui=lang==='en'?(_zh,en)=>en:chineseStudyText;
  if(!supportsLaserSystemReport(record))throw new Error(ui('此计算未声明整机报告契约。','This calculation has no laser-system report definition.'));
  const spec=record.definition.report,layout=get(record,spec.layout),conditions=get(record,spec.conditions),raw=get(record,spec.rows);
  const rows=Array.isArray(raw)?raw:[],representative=rows.at(-1),output=record.output || {},system=layout?.system;
  const connection=record.connections?.[String(spec.layout).split('.').at(-1)];
  const revision=connection?.revision_id;
  let z=0;
  const elements=(system?.elements || []).map((e,i)=>{const start=z,length=Number.isFinite(e.length_mm)?e.length_mm:0;if(['space','thick_lens','grin'].includes(e.kind))z+=length;
    return [i+1,e.name,e.uid,e.kind,start,['space','thick_lens','grin'].includes(e.kind)?length:null,e.kind==='space'&&e.n===1?length:null,
      ['space','thick_lens','grin'].includes(e.kind)?e.n:null,e.kind==='mirror'?(e.radius_mm==null?ui('平面','Flat'):e.radius_mm):null,e.front_radius_mm,e.back_radius_mm,e.focal_mm];});
  const prefix=String(spec.conditions).replace(/^inputs\./,'')+'.';
  const labels=new Map((record.input_summary || []).map(r=>[r.field,r.label]));
  const params=conditions&&typeof conditions==='object'?leaves(conditions).map(([k,v])=>{
    const label=labels.get(prefix+k)||k;
    return [ui(label,englishInputTitle(k.split('.').at(-1),label)),v,ui('冻结工况输入（不等于实测）','Frozen operating input')];
  }):[];
  const cautions=[...(output.warnings || []),...(output.assumptions || [])];
  const title=ui('BeamWeft 整机计算报告 · #','BeamWeft laser-system calculation report · #')+show(record.id,ui);
  const scanColumns=[['pump_w','泵浦 / W'],['output_w','平均输出 / W'],['pulse_fwhm_ns','脉宽 / ns'],['pulse_energy_mj','能量 / mJ'],['thermal_focal_mm','热焦距 / mm'],['output_m2','输出主横模 M²'],['stability_half_trace','往返半迹'],['iterations','迭代数'],['residual','自洽残差'],['converged','光热收敛'],['publishable','动力学可发布'],['status','状态'],['operating_state','运转状态']];
  const assessedCell=(row,key)=>{
    const item=resultValueAssessment(row[key],key,row,conditions || {},ui);
    if (item.state==='available') return ['status','operating_state'].includes(key)?studyStatus(ui,item.value):item.value;
    const detail=hasDistinctAssessmentReason(item) ? ' · '+item.reason : '';
    return item.label+detail+(item.original==null?'':ui(' · 原始试算值 ',' · Unverified trial value ')+show(item.original,ui));
  };
  const representativeState=resultValueAssessment(representative?.output_w,'output_w',representative || {},conditions || {}).state;
  const withheld=['unconverged','unavailable'].includes(representativeState);
  const modeWithheld=resultValueAssessment(representative?.output_m2,'output_m2',representative || {},conditions || {}).state==='unconverged';
  return '<!doctype html><html lang="'+ui('zh-CN','en')+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'"><title>'+esc(title)+'</title><style>body{margin:0 auto;padding:36px;max-width:1120px;color:#173344;background:#fff;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif}h1{font-size:28px;line-height:1.3}h2{margin-top:32px;border-top:2px solid #d7e2e8;padding-top:18px;font-size:20px}h3{font-size:17px}p{margin:9px 0}.meta,.note{color:#526673}.missing{background:#fff4df;border-left:4px solid #b87016;padding:12px}.table-wrap{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px;line-height:1.4;margin:12px 0}td,th{padding:7px;border:1px solid #cbd6df;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#eaf0f4}tr:nth-child(even){background:#f8fafb}figure{margin:18px 0;padding:15px;border:1px solid #d7e2e8;break-inside:avoid}figcaption{font-weight:650;margin-bottom:9px}svg{display:block;max-width:100%;max-height:470px;margin:auto}svg text{font:12px system-ui,"Microsoft YaHei",sans-serif;fill:#284858}.grid{stroke:#e3eaf0;stroke-width:1}.axis{stroke:#6b8795;stroke-width:1;fill:none}.curve{stroke:#086b8b;stroke-width:2;fill:none}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px;background:#f4f7f9;padding:12px}summary{cursor:pointer;font-weight:600;margin:12px 0}.status{font-size:19px;font-weight:650}li{margin:6px 0}@page{size:A4 landscape;margin:12mm}@media print{body{padding:0;max-width:none;font-size:11px}table{font-size:9px}thead{display:table-header-group}h2,h3{break-after:avoid}details>summary{display:none}details> :not(summary){display:block}svg{max-height:370px}.screen-only{display:none}}</style></head><body>'+
    '<h1>'+esc(title)+'</h1><p class="status">'+ui('记录状态：','Record status: ')+esc(output.status ? studyStatus(ui,output.status) : ui('未记录','Missing'))+' · '+ui(rows.length+' 个工况',rows.length+' operating points')+'</p><p class="meta">'+ui('工程 #','Project #')+esc(show(caseId,ui))+' · '+esc(studySpecText(ui,record.definition.title))+ui(' · 方法 v',' · Method v')+esc(record.definition.version)+' · '+esc(record.definition.provider)+' · '+esc(record.created_at || ui('时间未记录','Time not recorded'))+'</p>'+
    note(ui('报告仅取本条已冻结计算；当前画布变更不影响本文。参数、图形和账本是模型计算，不代表硬件验收。','This report uses the frozen calculation. Its inputs, plots and ledgers describe model results. Hardware acceptance requires separate evidence.'))+
    '<p class="screen-only">'+ui('可直接使用浏览器“打印”保存 PDF。本文不加载外部资源；完整原始记录附于文末。','Use your browser’s print command to save a PDF. The original record is at the end of this self-contained report.')+'</p>'+
    '<h2>'+ui('1. 主腔与参考版本','1. Main cavity and reference revision')+'</h2>'+note(revision?ui('布局关联工程修订 #','Layout from revision #')+revision+ui('；端口 ',' · Port ')+show(connection.port,ui)+ui('；配准说明：',' · Registration: ')+show(connection.registration,ui):ui('本记录直接提供冻结布局，未声明可追溯的工程修订编号。','The record contains a frozen layout without a project revision reference.'))+
    note(ui('波长 ','Wavelength ')+show(system?.wavelength_nm,ui)+' nm · '+ui('腔型 ','Cavity type ')+show(system?.mode,ui)+' · '+ui('采用的增益元件 UID：','Gain element UID: ')+show(record.inputs?.gain_uid,ui)+
      ui('。曲率采用腔内凹面为正；空气段明确表示间距，晶体段表示实体厚度。零厚度参考面不代表有实体器件。','. An inward concave mirror has positive curvature radius. Air segments give spacing. Crystal segments give thickness. A plane of zero thickness is a reference.'))+
    table(ui,[ui('序号','No.'),ui('元件','Element'),'UID',ui('类型','Type'),ui('入口位置 / mm','Entrance position / mm'),ui('段长或厚度 / mm','Segment length or thickness / mm'),ui('空气间距 / mm','Air spacing / mm'),ui('相折射率','Phase refractive index'),ui('镜曲率 / mm','Mirror radius / mm'),ui('前表面曲率 / mm','Front surface radius / mm'),ui('后表面曲率 / mm','Back surface radius / mm'),ui('焦距 / mm','Focal length / mm')],elements)+
    '<h2>'+ui('2. 泵浦、开关、材料与冷却条件','2. Pump, switch, materials and cooling')+'</h2>'+
    note(ui('以下量来自冻结工况输入。泵浦吸收、开关损耗与时序、输出镜透过率等不由几何画布自动推定；来源与假设须结合输入依据核对。','These are frozen input values. Check the supplied input basis for pump absorption, switch loss and timing, output-coupler transmission and assumptions.'))+
    table(ui,[ui('参数 / 单位','Parameter / unit'),ui('采用值','Value used'),ui('来源','Source')],params)+
    '<h2>'+ui('3. 全工况稳定性、结果与收敛','3. Stability, results and convergence for every point')+'</h2>'+
    note(ui('严格近轴稳定区为 −1 < 往返半迹 < 1；往返半迹不是 g₁g₂。空值保留为缺失，不插值为通过。输出 M² 为指定模型的主本征场二阶矩。','The strict paraxial stability interval is −1 < round-trip half trace < 1. Missing values remain unavailable. Output M² is the modeled principal eigenfield second moment.'))+
    table(ui,scanColumns.map(([,label])=>studySpecText(ui,label)),rows.map(row=>scanColumns.map(([key])=>assessedCell(row,key))))+
    (rows.some(r=>r.message)?table(ui,[ui('泵浦 / W','Pump / W'),ui('工况说明','Operating-point notes')],rows.filter(r=>r.message).map(r=>[r.pump_w,r.message])):'')+convergence(ui,rows)+
    '<h2>'+ui('4. 代表工况图','4. Representative operating-point plots')+'</h2>'+
    note(representative?ui('默认选用最后一个输入工况：','Representative point, last supplied: ')+show(representative.pump_w,ui)+ui(' W。图中不替换失败工况。',' W. Failed points remain in the record.'):ui('没有可选工况。','No operating points available.'))+
    (conditions?.operation==='cw'?note(ui('当前为连续运转，不存在调 Q 脉冲波形。','CW operation has no Q-switch pulse waveform.')):withheld?note(ui('代表工况未通过检查，试算波形不作为已确认结果绘图；原值保留在冻结记录。','The representative point failed verification. The original trial waveform remains in the frozen record.')):pulse(ui,representative))+
    (withheld || modeWithheld?note(ui('输出主横模未通过有效性检查，不作为已确认模场绘图。','The principal output mode failed validity checks.')):curve(ui,representative?.transverse_mode?.profile?.radius_mm,representative?.transverse_mode?.profile?.intensity_per_mm2,ui('半径 / mm','Radius / mm'),ui('归一化强度 / mm⁻²','Normalized intensity / mm⁻²'),ui('输出主横模径向强度','Principal output mode radial intensity')))+
    (output.thermal_map && output.thermal_map.pump_w!==representative?.pump_w?note(ui('所存温度图对应 ','The archived temperature map comes from ')+show(output.thermal_map.pump_w,ui)+ui(' W，与默认代表工况不同；保留其原工况标签。',' W. Its label gives that operating point.')):'')+heatmap(ui,output.thermal_map)+
    '<h2>'+ui('5. 模型范围与待验证条件','5. Model scope and conditions to verify')+'</h2><p>'+esc(record.definition.scope)+'</p><ul>'+cautions.map(v=>'<li>'+esc(v)+'</li>').join('')+'</ul>'+
    note(ui('独立晶体资料或其他计算没有自动绑定到本主腔。只有本记录明确连接的输入才属于本报告计算依据。','Only inputs explicitly connected in this record form the basis of this calculation.'))+
    '<h2>'+ui('6. 冻结记录与复算依据','6. Frozen record and reproducibility')+'</h2>'+
    note(ui('完整 JSON 包含在本 HTML 文末；为避免打印数万行波形数据，打印版省略此附件。','The full JSON is included below. The print layout omits the raw waveform data.'))+
    '<details class="screen-only"><summary>'+ui('展开完整 JSON（输入、输出、来源及求解器版本）','Show full JSON (inputs, outputs, provenance and solver revision)')+'</summary><pre>'+esc(JSON.stringify(record,null,2))+'</pre></details></body></html>';
}
