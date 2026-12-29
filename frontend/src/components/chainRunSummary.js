// Presentation summary of an archived system run. It only selects values that a
// solver already published; it never derives or extrapolates a quantity.

const ENERGY = 'optics.time-window-energy';
const AVERAGE = 'laser.time-averaged-output-power';
const PEAK = 'laser.peak-power';
const OPTICAL_POWER = 'optics.power';
const OPTICAL_POWER_ALT = 'optics.optical-power';
const WIDTH = 'laser.pulse-duration';
const WAVELENGTH_KEYS = ['optics.vacuum-wavelength.nm', 'optics.vacuum-wavelength'];

// Repeated solves can resolve to the same immutable result. Keep its values
// and links, but show how the *current invocation* obtained them.
export function executionView(saved,reply){
  if(!saved?.id||saved.id!==reply?.id||saved.chain_id!==reply.chain_id||!reply.solve_mode)return saved;
  const methods=new Map(reply.nodes.map(row=>[row.uid,row.execution]));
  return {...saved,solve_mode:reply.solve_mode,section_grids:reply.section_grids,
    nodes:saved.nodes.map(row=>({...row,execution:methods.get(row.uid)}))};
}

export function sectionReuse(run,ui){
  if(run?.solve_mode==='full')return ui('全量复算','Full solve');
  const grids=Object.values(run?.section_grids||{});
  if(!grids.length)return '';
  const full=grids.filter(row=>row.reused>0&&!row.computed).length;
  if(full)return ui(`光场复用 ${full}/${grids.length} 段`,`Fields reused · ${full}/${grids.length} sections`);
  return grids.some(row=>row.reused)?ui('部分网格复用','Some grids reused'):'';
}

export function nodeExecution(run,step,ui){
  const label=step.execution==='reused'?ui('复用记录','Reused record'):
    step.execution==='computed'?ui('重新计算','Computed'):'';
  const grids=run.section_grids?.[step.uid];
  if(!grids)return label;
  return [label,ui(`光场网格 · 计算 ${grids.computed} · 复用 ${grids.reused}`,
    `Field grids · ${grids.computed} computed · ${grids.reused} reused`)].filter(Boolean).join('　');
}

// The time axis and every power channel can report the same validation
// limit. Group identical counts, leaving the archived diagnostic intact.
export function waveformSamplingLimits(message) {
  const counts=new Map();
  const pattern=/(?:^|\s)waveform\.(?:time_ns|channels\.\d+\.power_w)\s*·\s*List should have at most (\d+) items? after validation, not (\d+)\b/gi;
  for(const match of String(message??'').matchAll(pattern)){
    const limit=Number(match[1]),actual=Number(match[2]);
    if(Number.isSafeInteger(limit)&&Number.isSafeInteger(actual)&&actual>limit)
      counts.set(limit+'-'+actual,{limit,actual});
  }
  return [...counts.values()];
}

export function missingWaveform(message){
  return /(?:^|\n)waveform\s*·\s*Field required\s*(?:\n|$)/i.test(message||'')&&!waveformSamplingLimits(message).length;
}

function wavelengthOf(item) {
  const values = item?.port?.condition_values || {};
  for (const key of WAVELENGTH_KEYS) if (Number.isFinite(values[key])) return values[key];
  return null;
}

function scalar(item) {
  return item && typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : null;
}

function canonicalScalar(item, unit) {
  const v = scalar(item);
  if (v === null) return null;
  // Port.scale converts the published unit to the quantity's canonical
  // unit. Older records may omit it and supply just an SI unit label.
  const label = item.port?.unit ?? unit;
  if (typeof label !== 'string' || !label.endsWith(unit)) return null;
  const prefixes = {f:1e-15,p:1e-12,n:1e-9,u:1e-6,µ:1e-6,μ:1e-6,m:1e-3,'':1,k:1e3,M:1e6,G:1e9};
  const scale = item.port?.scale ?? prefixes[label.slice(0,-unit.length)];
  return Number.isFinite(scale) && scale > 0 && Number.isFinite(v * scale) ? v * scale : null;
}

// A quoted exception name alone does not identify a stage or a physical
// cause. Require an absent declared output or a matching blocked connection
// in this section of the same archived run before explaining it.
export function spatialDiagnostic(item,run,graph) {
  const nodes=graph?.nodes||[],steps=run?.nodes||[];
  const section=nodes.find(n=>n.uid===item.uid);
  const issue={uid:item.uid,label:section?.label||section?.uid||null,message:item.message};
  const key=/^(['"])([a-zA-Z_]\w*)\1$/.exec(String(item.message).trim())?.[2];
  if(!key||!section||!steps.length)return issue;
  const declared=section.stage_output;
  const local=new Set([section.uid,...nodes.filter(n=>n.section===section.uid).map(n=>n.uid)]);
  const ports=new Map();
  function check(source,blocked){
    if(!source?.node||typeof source.port!=='string'||source.port.split('.').at(-1)!==key)return;
    const step=steps.find(n=>n.uid===source.node);
    if(!step||Object.hasOwn(step.outputs||{},source.port)||(!blocked&&!step.outputs))return;
    ports.set(JSON.stringify([source.node,source.port]),{port:source.port,
      label:nodes.find(n=>n.uid===source.node)?.label||source.node,
      studyRunId:Number.isSafeInteger(step.study_run_id)&&step.study_run_id>0?step.study_run_id:null});
  }
  check(declared,false);
  for(const step of steps)for(const ref of step.blocked_by||[]){
    if(local.has(step.uid)||local.has(ref.node))check(ref,true);
  }
  if(ports.size===1)issue.missing={key,...ports.values().next().value};
  return issue;
}

// The solver runs a transverse-field snapshot separately, after all stage
// receipts. It can leave a run partial even if every scalar stage completed.
// Zero energy alone says nothing about whether that calculation succeeded.
export function spatialLimitation(run,graph) {
  const spatial=run?.spatial;
  if(!spatial||!['blocked','partial','failed','needs_input'].includes(spatial.status))return null;
  const issues=(spatial.issues||[]).filter(item=>typeof item?.message==='string'&&item.message.trim())
    .map(item=>spatialDiagnostic(item,run,graph));
  return {status:spatial.status,issues,gridFailed:spatial.grid_convergence?.passed===false,
    empty:Array.isArray(spatial.receivers)&&spatial.receivers.length===0};
}

// Completed describes execution, not the validity of every reported number.
// Older archives predate per-port qualifications. Follow saved references, never
// the current editor wiring, shared wavelengths or display labels.
function stageWarnings(run, graph, ui) {
  const stages = new Map((graph?.nodes || []).map(node => [node.uid, node]));
  const records = new Map();
  for (const node of run.nodes) {
    const id = node.study_run_id;
    if (Number.isSafeInteger(id) && id > 0) records.set(id, node);
  }
  const notes = new Map();
  const clean = list => Array.isArray(list) ? list.filter(x => typeof x === 'string' && x.trim()) : [];
  for (const node of run.nodes) {
    const found = new Set(clean(node.warnings));
    const seen = new Set();
    function collect(current, port) {
      if (!current) return;
      const key = JSON.stringify([current.uid, port]);
      if (seen.has(key)) return;
      seen.add(key);
      const offered = current.outputs || {};
      const outputs = port ? [offered[port]] : Object.values(offered);
      for (const out of outputs) {
        for (const warning of clean(out?.port?.scope_warnings)) found.add(warning);
      }
      if (outputs.length && outputs.every(out => Array.isArray(out?.port?.scope_warnings))) return;
      const stage = stages.get(current.uid);
      if (stage?.method === 'ultrafast_dispersion_compressor' && offered.power_waveform) {
        const local = clean(current.warnings);
        local.forEach(text => found.add(text));
        if (Array.isArray(stage.inputs?.elements) && stage.inputs.elements.some(el => ['material', 'prism_pair'].includes(el?.kind))
            && !local.some(text => text.includes('温区'))) {
          found.add(ui('旧记录未注明温区标定，请复算后再使用。',
            'Temperature calibration is missing from this old record. Recompute before use.'));
        }
      }
      for (const ref of Object.values(current.connections || {})) {
        const source = records.get(ref?.run_id);
        if (source && typeof ref.port === 'string' && Object.hasOwn(source.outputs || {}, ref.port))
          collect(source, ref.port);
      }
    }
    collect(node);
    notes.set(node.uid, [...found].map(text => text.includes('未核实该温区的标定，仅供试算')
      ? ui(text, 'Unverified temperature range. Trial only. ' + text) : text));
  }
  return notes;
}

// Receivers are stages that publish a time-window energy. Their average power,
// peak and width ports are reported alongside when present.
export function runHighlights(run, graph, ui = zh => zh) {
  if (!run?.nodes?.length) return {receivers: [], issues: [], warnings: new Map(), status: run?.status || null};
  const labels = new Map((graph?.nodes || []).map(node => [node.uid, node.label]));
  const inputs = new Map((graph?.nodes || []).map(node => [node.uid, node.inputs || {}]));
  const warnings = stageWarnings(run, graph, ui);
  const receivers = [];
  for (const node of run.nodes) {
    const outputs = Object.values(node.outputs || {});
    const energy = outputs.find(item => item?.port?.quantity === ENERGY && canonicalScalar(item, 'J') !== null);
    if (!energy) continue;
    const wavelength = wavelengthOf(energy) ?? (Number.isFinite(inputs.get(node.uid)?.wavelength_nm) ? inputs.get(node.uid).wavelength_nm : null);
    const sameChannel = item => wavelength == null || wavelengthOf(item) == null || wavelengthOf(item) === wavelength;
    const pick = quantity => outputs.find(item => item?.port?.quantity === quantity && scalar(item) !== null && sameChannel(item));
    // The built-in receiver publishes a generic power port under this
    // explicit key. No other generic optical power implies a peak.
    const receiverPeak = node.outputs?.peak_power_w;
    const peak = canonicalScalar(pick(PEAK), 'W') ??
      ([OPTICAL_POWER,OPTICAL_POWER_ALT].includes(receiverPeak?.port?.quantity) && sameChannel(receiverPeak)
        ? canonicalScalar(receiverPeak, 'W') : null);
    receivers.push({
      key: node.uid,
      nodeUid: node.uid,
      label: labels.get(node.uid) || node.uid,
      channel: inputs.get(node.uid)?.channel_uid || null,
      wavelengthNm: wavelength,
      energyJ: canonicalScalar(energy, 'J'),
      averagePowerW: canonicalScalar(pick(AVERAGE), 'W'),
      peakPowerW: peak,
      pulseWidthS: canonicalScalar(pick(WIDTH), 's'),
      studyRunId: node.study_run_id || null,
      waveformId: Number.isSafeInteger(node.connections?.waveform?.run_id) && node.connections.waveform.run_id>0
        ? node.connections.waveform.run_id : null,
      status: node.status,
      warnings: warnings.get(node.uid),
    });
  }
  receivers.sort((a, b) => (b.wavelengthNm ?? 0) - (a.wavelengthNm ?? 0));
  const issues = run.nodes.filter(node => ['partial', 'failed', 'blocked', 'needs_input'].includes(node.status))
    .map(node => ({key: node.uid, nodeUid: node.uid, label: labels.get(node.uid) || node.uid, status: node.status,
      message:typeof node.message==='string'?node.message:null,
      studyRunId: node.study_run_id || null}));
  return {receivers, issues, warnings, status: run.status};
}

// Scalar ports become a compact reading table; structured ports stay in the raw list.
export function scalarPorts(ports) {
  return Object.entries(ports || {}).filter(([, item]) => scalar(item) !== null)
    .map(([key, item]) => ({key, label: item.location || item.port?.label || key, quantityLabel: item.port?.label || '',
      unit: item.port?.unit || '', value: item.value, wavelengthNm: wavelengthOf(item)}));
}

export function chainRunNotice(confirmed, receipt = confirmed) {
  // Identical calculations can share a stored ID. Only the current POST
  // records which studies executed during this request.
  const reused = receipt?.nodes?.filter(n => n.execution === 'reused').length || 0;
  const id = confirmed?.id ?? '';
  const failedNodes = (confirmed?.nodes || []).filter(
    n => n.status === 'failed' || n.status === 'blocked'
  );
  const zhCount = failedNodes.length ? `（${failedNodes.length} 个节点失败/受阻）` : '';
  const enCount = failedNodes.length ? ` (${failedNodes.length} failed/blocked)` : '';
  if (confirmed?.status === 'completed') {
    return {
      notice: ['全链路计算完成 #' + id + (reused ? '（复用 ' + reused + ' 项）' : ''),
               'System simulation complete #' + id + (reused ? ' (' + reused + ' reused)' : '')],
      tone: 'completed',
      role: 'status',
    };
  }
  if (confirmed?.status === 'failed') {
    return {
      notice: ['全链路计算失败 #' + id + zhCount, 'System simulation failed #' + id + enCount],
      tone: 'failed',
      role: 'alert',
    };
  }
  if(confirmed?.status==='blocked'){
    return {notice:['全链路计算受阻 #'+id+zhCount,'System simulation blocked #'+id+enCount],tone:'failed',role:'alert'};
  }
  const field=spatialLimitation(confirmed);
  const fieldStatus={partial:['部分完成','partial'],blocked:['受阻','blocked'],
    failed:['失败','failed'],needs_input:['需补参数','needs input']}[field?.status];
  return {
    notice: ['全链路部分完成 #' + id + zhCount+(field?' · 横向场复算'+fieldStatus[0]:''),
      'System simulation partially completed #' + id + enCount+(field?' · Transverse-field calculation '+fieldStatus[1]:'')],
    tone: 'partial',
    role: 'status',
  };
}
