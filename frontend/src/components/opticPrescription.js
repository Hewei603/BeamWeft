// Names are authored text. Never infer a live setting from a label.
export function opticReadings(model, ui) {
  return [
    Number.isFinite(model.focal_mm) && 'f = '+model.focal_mm+' mm',
    Number.isFinite(model.focal_t_mm) && 'fₜ = '+model.focal_t_mm+' mm',
    Number.isFinite(model.focal_s_mm) && 'fₛ = '+model.focal_s_mm+' mm',
    model.kind === 'mirror' && (model.radius_mm == null ? ui('平面','Flat') : 'R = '+model.radius_mm+' mm'),
    model.kind === 'thick_lens' && 'R₁ / R₂ = '+(model.front_radius_mm ?? '∞')+' / '+(model.back_radius_mm ?? '∞')+' mm',
    model.length_mm > 0 && 'L = '+model.length_mm+' mm',
    model.n > 1 && 'n = '+model.n,
    model.aoi_deg > 0 && model.aoi_deg+'°',
    model.clear_aperture?.width_mm != null && 'Ø '+model.clear_aperture.width_mm+' mm',
  ].filter(Boolean);
}

export function opticCaption(model, ui) {
  const current=opticReadings(model,ui)[0];
  const name=model.name||model.uid||model.kind;
  return current ? ui('当前 ','Current ')+current+' · '+name : name;
}

function isDielectricPlateOrMedium(element) {
  if (element?.kind !== 'space') return false;
  if (element.brewster || (Number.isFinite(element.aoi_deg) && element.aoi_deg > 0)) return true;
  if (element.medium_role) return true;
  if (element.index_reference && element.index_reference.model !== 'air') return true;
  return Number.isFinite(element.n) && element.n > 1;
}

// Placement and subsequent element editing use the installed model's parameter list.
// Offline callers can also derive scalar keys from a standalone prescription.
export function elementParameters(element, models) {
  if (element.kind==='registered') return []; // DeviceParameters handles the installed recipe.
  const keys = models?.[element.kind]?.parameters ??
    Object.keys(element).filter(k=>typeof element[k]==='number'||k==='radius_mm');
  if ((isDielectricPlateOrMedium(element) || element.kind==='mirror') && !keys.includes('aoi_deg'))
    return [...keys,'aoi_deg'];
  return keys;
}

export const isAirGap = spec => spec.kind==='space' && spec.index_reference?.model==='air' &&
  !spec.medium_role && !spec.clear_aperture;
const isStop = spec => spec.kind==='space' && spec.length_mm===0 && Boolean(spec.clear_aperture);
export const allowsFlat = (item,key) => key.includes('radius') && !item.radiusSign;

function prescription(item, spec, presets) {
  const installed = presets?.[item.presetKey]?.prescription;
  return installed && installed.study===spec.prescription?.study ? installed : spec.prescription;
}

export function opticFields(item, models, presets) {
  if (!item?.build || item.action) return null;
  const spec = item.build();
  if (isAirGap(spec)) return ['length_mm'];
  if (isStop(spec)) return ['width_mm'];
  const keys = spec.kind==='matrix' ? ['length_mm','A','B','C','D'] :
    spec.kind==='registered' ? Object.entries(prescription(item,spec,presets)?.parameters??{})
      .filter(([,value])=>typeof value==='number').map(([key])=>key) :
    elementParameters(spec, models);
  return [...keys,'width_mm'];
}

// The placement menu must retain distinct prescriptions sharing a model key.
export function placementCards(items, presets) {
  const built = items.filter(item=>item.build && !item.action);
  const known = new Set(built.map(item=>item.presetKey));
  const others = Object.entries(presets).filter(([key])=>!known.has(key)).map(([key,spec])=>({
    id:'preset:'+key, presetKey:key, zh:spec.name, en:spec.name, build:()=>spec,
  }));
  return [...built,...others].filter(item=>!isAirGap(item.build()));
}

export function opticDraft(item, presets, models) {
  const spec = item.build();
  const device = prescription(item,spec,presets);
  const source = {...spec, ...device?.parameters, width_mm:spec.clear_aperture?.width_mm,
    aoi_deg:spec.aoi_deg ?? 0, ...Object.fromEntries((spec.matrix_t || []).map((v,i) => ['ABCD'[i],v]))};
  return {name:spec.name,...Object.fromEntries(opticFields(item,models,presets).map(field => [field,String(source[field] ?? '')]))};
}

const numberPattern = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const invalid = (field, zh, en) => ({field, problem:[zh,en]});

export function customPrescription(item, draft, wavelengthNm, presets, models) {
  const fields = opticFields(item,models,presets);
  if (!fields) return invalid('name','未知的元件类型。','Unknown optic type.');
  const template = item.build();
  const defaults = opticDraft(item,presets,models);
  const model = {...structuredClone(template), name:draft.name?.trim() || defaults.name};
  delete model.uid;
  if (model.name.length > 100) return invalid('name','名称最多 100 个字符。','Name limited to 100 characters.');
  const values = {};
  for (const field of fields) {
    if (draft[field] === null && allowsFlat(item,field)) {
      values[field] = null;
      continue;
    }
    const text = (String(draft[field] ?? '').trim() || defaults[field] || '').replace('−','-');
    if (!text && field === 'width_mm' && !isStop(template)) continue;
    if (!text && allowsFlat(item,field)) {
      values[field] = null; continue;
    }
    const x = Number(text);
    if (!numberPattern.test(text) || !Number.isFinite(x) || (x === 0 && /[1-9]/.test(text.split(/e/i)[0])))
      return invalid(field,'请填写有效数值。','Enter a finite number.');
    if (field === 'width_mm' && x <= 0) return invalid(field,'通光直径必须为正。','Enter a positive clear diameter.');
    if (field === 'length_mm' && (x < 0 || x > 1e6 || (x === 0 && template.kind !== 'matrix')))
      return invalid(field,'长度应大于零且不超过 10⁶ mm，矩阵允许零长度。','Length must be positive and at most 10⁶ mm. Matrices allow zero.');
    if (field === 'n' && (x < 1 || x > 5)) return invalid(field,'折射率范围为 1 至 5。','Index must be between 1 and 5.');
    if (field === 'aoi_deg' && (x < 0 || x >= 85)) return invalid(field,'入射角需满足 0° ≤ θ < 85°。','Incidence needs 0° ≤ θ < 85°.');
    if (field === 'gradient_per_mm' && (x < 0 || x > 10)) return invalid(field,'梯度范围为 0 至 10 mm⁻¹。','Gradient range is 0 to 10 mm⁻¹.');
    if (['focal_mm','radius_mm'].includes(field) && Math.abs(x) < 1e-6)
      return invalid(field,'绝对值至少 0.000001 mm。','Magnitude must be at least 0.000001 mm.');
    if (field === 'radius_mm' && item.radiusSign === 1 && x < 0)
      return invalid(field,'凹面镜取正曲率半径。','Use a positive radius for a concave mirror.');
    if (field === 'radius_mm' && item.radiusSign === -1 && x > 0)
      return invalid(field,'凸面镜取负曲率半径。','Use a negative radius for a convex mirror.');
    if (field.includes('radius') && x === 0) return invalid(field,'平面留空，曲率半径不可为零。','Leave a plane blank, radius cannot be zero.');
    values[field] = x;
  }
  const {width_mm, ...parameters} = values;
  if (width_mm != null) model.clear_aperture = {shape:'ellipse',width_mm};
  if (template.kind === 'registered') {
    const recipe = prescription(item,template,presets);
    model.prescription = {...structuredClone(recipe), parameters:{...recipe.parameters,...parameters}};
    model.length_mm = template.length_mm ?? 0;
  } else if (template.kind === 'matrix') {
    const {A,B,C,D,length_mm} = parameters;
    const det = A * D - B * C;
    if (!Number.isFinite(det) || Math.abs(det-1) > 1e-8)
      return invalid('D','应满足 AD − BC = 1。','The matrix must satisfy AD − BC = 1.');
    Object.assign(model,{length_mm,matrix_t:[A,B,C,D]});
  } else {
    Object.assign(model,parameters);
    if (parameters.n && Number.isFinite(wavelengthNm)) model.index_reference = {model:null,wavelength_nm:wavelengthNm};
  }
  return {model};
}
