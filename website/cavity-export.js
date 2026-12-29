// BeamWeft v2.0.0 opens a ZIP containing a versioned manifest and verified history.
// Export the editable geometry. On opening it, the desktop computes a fresh preview.
const encoder = new TextEncoder();

function mirror(uid, radius) {
  if (radius !== Infinity && (!Number.isFinite(radius) || Math.abs(radius) < 1e-6)) {
    throw new RangeError('镜面曲率半径需要是非零毫米值，平面镜应选择平面。');
  }
  return {uid, name: uid, kind: 'mirror', radius_mm: radius === Infinity ? null : radius, aoi_deg: 0};
}

function projectRecord({wavelengthNm, lengthMm, r1Mm, r2Mm}) {
  if (!Number.isFinite(wavelengthNm) || wavelengthNm <= 0 || wavelengthNm > 1e6 ||
      !Number.isFinite(lengthMm) || lengthMm <= 0 || lengthMm > 1e6) {
    throw new RangeError('请输入大于零且不超过 1,000,000 的波长（nm）和腔长（mm）。');
  }
  return {
    title: `双镜谐振腔 · ${wavelengthNm} nm · ${lengthMm} mm`,
    system: {
      mode: 'standing_wave', wavelength_nm: wavelengthNm, beam_quality_m2: 1,
      elements: [
        mirror('M1', r1Mm),
        {uid: 'space', name: '腔内空气', kind: 'space', length_mm: lengthMm, n: 1, index_reference: {model: 'air'}},
        mirror('M2', r2Mm)
      ]
    },
    parts: [], assemblies: [], observation_planes: [], incident_paths: [], component_context: {},
    assumptions: ['理想双镜线形冷腔，近轴、正入射，空气折射率取 1。'],
    notes: '几何参数来自 BeamWeft 官网谐振腔实验，桌面工作台可继续编辑和复算。'
  };
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// These four small JSON records use the ZIP "stored" method. The fixed ZIP date
// is 1980-01-01; project creation time is recorded in the manifest in UTC.
function zipJson(entries) {
  const members = [], directory = [];
  let memberOffset = 0, directorySize = 0;
  for (const [name, json] of entries) {
    const filename = encoder.encode(name);
    const data = encoder.encode(json);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(12, 33, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, filename.length, true);
    members.push(local.buffer, filename, data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
    central.setUint32(42, memberOffset, true);
    directory.push(central.buffer, filename);
    memberOffset += local.byteLength + filename.length + data.length;
    directorySize += central.byteLength + filename.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, memberOffset, true);
  return new Blob([...members, ...directory, end.buffer], {type: 'application/zip'});
}

export async function createCavityPackage(settings) {
  const project = projectRecord(settings);
  if (!globalThis.crypto?.subtle) {
    throw new Error('生成工程文件需要校验数据完整性。请通过 HTTPS 官网或本机预览地址打开本页。');
  }
  const history = JSON.stringify({
    sessions: [], messages: [], tasks: [], steps: [], tool_calls: [], chunks: [],
    inventory_specs: [], coatings: [], component_models: [], unavailable_inventory_ids: []
  });
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(history));
  const hex = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
  const now = new Date().toISOString();
  const content = {project, parent_revision_id: null, change_note: '从官网谐振腔实验导出模型输入。', summary: project.title};
  const manifest = {
    package_format: {name: 'beamweft-case', version: 1, app_version: '2.0.0'},
    case: {
      id: 1, title: project.title, description: project.notes, cavity_type: 'linear', goal: '',
      created_at: now, updated_at: now,
      parameters: {current_optical_project_revision_id: 1, current_optical_system: project.system}
    },
    generated_contents: [{id: 1, content_type: 'optical_project', operation_key: 'optical_project:parent:0',
      content, generated_at: now}],
    attachments: [], case_modules: [], knowledge_sources: [], component_items: [],
    source_id_limits: {experiment_cases: 1, generated_contents: 1}, history_sha256: hex
  };
  return zipJson([
    ['manifest.json', JSON.stringify(manifest)],
    ['workbench-history.json', history],
    ['workbench-view.json', JSON.stringify({revision_id: 1})],
    ['generated/optical_project-1.json', JSON.stringify(content)]
  ]);
}

export async function downloadCavityProject(settings) {
  const blob = await createCavityPackage(settings);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `BeamWeft-Cavity-${settings.wavelengthNm}nm-${settings.lengthMm}mm.beamweft`;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
