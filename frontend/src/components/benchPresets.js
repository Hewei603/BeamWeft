import { localId } from '../api/localId.js';
import { adjustableGap, freeSpace, hasEndMirrors, objectRange } from './benchGeometry.js';
import { emittingSource, setMainSource } from './mainBeamSource.js';

const SAVED_GROUPS_KEY = 'beamweft:custom-optic-groups:v1';
const BYPASS_STORE_KEY = 'beamweft:bypassed-optics:v1';
const BYPASS_ASSUMPTION_PREFIX = '[旁路记录 ';
const BYPASS_ASSUMPTION_MARKER = ' · 原始参数：';

// Persistent bypass snapshot store (never attaches extra keys onto StrictInput OpticalElement objects).
const bypassMemory = new Map();
let bypassHydrated = false;

function normalizeBypassRecord(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.element && typeof entry.element === 'object') {
    return {
      element: entry.element,
      sharedInteractions: entry.sharedInteractions && typeof entry.sharedInteractions === 'object'
        ? entry.sharedInteractions
        : {},
    };
  }
  if (entry.kind) {
    return { element: entry, sharedInteractions: {} };
  }
  return null;
}

function readBypassStore() {
  if (!bypassHydrated) {
    bypassHydrated = true;
    for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
      try {
        const raw = storage?.getItem(BYPASS_STORE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object') {
          for (const [uid, snap] of Object.entries(parsed)) {
            const normalized = normalizeBypassRecord(snap);
            if (uid && normalized && !bypassMemory.has(uid)) bypassMemory.set(uid, normalized);
          }
        }
      } catch { /* ignore storage restrictions */ }
    }
  }
  return bypassMemory;
}

function persistBypassStore() {
  const entries = [...bypassMemory.entries()].slice(-120);
  if (entries.length < bypassMemory.size) {
    bypassMemory.clear();
    for (const [k, v] of entries) bypassMemory.set(k, v);
  }
  const serialized = JSON.stringify(Object.fromEntries(bypassMemory.entries()));
  for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      storage?.setItem(BYPASS_STORE_KEY, serialized);
    } catch { /* ignore storage restrictions */ }
  }
}

function bypassAssumptionPrefixFor(uid) {
  return `${BYPASS_ASSUMPTION_PREFIX}${uid}] `;
}

function readBypassFromProject(uid, project) {
  if (!uid || !Array.isArray(project?.assumptions)) return null;
  const prefix = bypassAssumptionPrefixFor(uid);
  const line = project.assumptions.find(item => typeof item === 'string' && item.startsWith(prefix));
  if (!line) return null;
  const markerIdx = line.indexOf(BYPASS_ASSUMPTION_MARKER);
  if (markerIdx < 0) return null;
  try {
    return normalizeBypassRecord(JSON.parse(line.slice(markerIdx + BYPASS_ASSUMPTION_MARKER.length)));
  } catch {
    return null;
  }
}

function resolveBypassRecord(uid, project) {
  if (!uid) return null;
  const store = readBypassStore();
  if (store.has(uid)) return store.get(uid);
  const fromProject = readBypassFromProject(uid, project);
  if (fromProject) {
    store.set(uid, fromProject);
    persistBypassStore();
  }
  return fromProject;
}

export const PALETTE_CATEGORIES = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'sources', zh: '光源与探测', en: 'Sources & Probes' },
  { id: 'mirrors', zh: '反射镜与腔镜', en: 'Mirrors' },
  { id: 'lenses', zh: '透镜与整形', en: 'Lenses' },
  { id: 'crystals', zh: '晶体与介质', en: 'Crystals & Media' },
  { id: 'modulators', zh: '偏振与调制', en: 'Polarization & Q-Sw' },
  { id: 'combos', zh: '组合与自定义', en: 'Combos & Custom' },
];

export const PALETTE_ITEMS = [
  // 1. Sources & Probes
  {
    id: 'laser_source', category: 'sources', icon: 'source', action: 'activate_source',
    zh: '激光光源 (默认发光)', en: 'Laser Source (ON)',
    descZh: '1064 nm · w₀=0.5 mm · 点亮单程光束', descEn: '1064 nm · w₀=0.5 mm · emitting beam',
    keywords: '光源 激光器 入射光 source laser beam emitter',
    chainCompatible: false,
  },
  {
    id: 'pump_coupler', category: 'sources', icon: 'pump', action: 'attach_pump',
    zh: '前端泵浦 + 耦合组', en: 'Front Pump + Coupler',
    descZh: '808 nm 泵浦源 + 聚焦镜注入晶体', descEn: '808 nm pump + coupling lens into cavity',
    keywords: '泵浦 半导体激光 LD 耦合透镜 pump diode coupler lens',
    chainCompatible: false,
  },
  {
    id: 'detector_plane', category: 'sources', icon: 'detector', action: 'add_probe',
    zh: '观察 / 探测面', en: 'Detector Plane',
    descZh: '读取该截面光斑半径与模重叠', descEn: 'Inspect beam radii & mode overlap',
    keywords: '探测面 观察面 相机 光斑计 probe detector sensor plane',
    chainCompatible: false,
  },
  {
    id: 'stop', category: 'sources', icon: 'aperture', presetKey: 'stop',
    zh: '光阑 / 孔径', en: 'Aperture / Stop',
    descZh: '限制通光口径与截断损耗', descEn: 'Circular/rectangular clear aperture',
    keywords: '光阑 小孔 孔径 aperture stop pinhole iris',
    chainCompatible: true,
    build: () => ({ name: '光阑', kind: 'space', length_mm: 0, n: 1, clear_aperture: { shape: 'ellipse', width_mm: 4 } }),
  },

  // 2. Mirrors
  {
    id: 'mirror_flat', category: 'mirrors', icon: 'mirror_flat', presetKey: 'mirror',
    zh: '平面 / 折转镜', en: 'Flat / Fold Mirror',
    descZh: '平面高反镜，支持任意折角像散', descEn: 'Flat mirror with oblique folding angle',
    keywords: '反射镜 腔镜 镜片 平面镜 高反镜 折转镜 折叠镜 mirror flat fold hr reflector',
    chainCompatible: true,
    build: () => ({ name: '平面折转镜', kind: 'mirror', radius_mm: null, aoi_deg: 0 }),
  },
  {
    id: 'mirror_concave', category: 'mirrors', icon: 'mirror_concave', presetKey: 'concave',
    zh: '凹面腔镜', en: 'Concave Mirror',
    descZh: 'R = 200 mm 会聚球面腔镜', descEn: 'R = 200 mm focusing cavity mirror',
    keywords: '反射镜 腔镜 镜片 凹面镜 球面镜 高反镜 mirror concave curved cavity reflector',
    chainCompatible: true,
    build: () => ({ name: '凹面腔镜', kind: 'mirror', radius_mm: 200, aoi_deg: 0 }),
  },
  {
    id: 'mirror_convex', category: 'mirrors', icon: 'mirror_convex', presetKey: 'concave',
    zh: '凸面补偿镜', en: 'Convex Mirror',
    descZh: 'R = −200 mm 热补偿 / 非稳腔镜', descEn: 'R = −200 mm thermal-comp / unstable mirror',
    keywords: '反射镜 腔镜 镜片 凸面镜 发散镜 mirror convex cavity reflector',
    chainCompatible: true,
    build: () => ({ name: '凸面镜', kind: 'mirror', radius_mm: -200, aoi_deg: 0 }),
  },
  {
    id: 'mirror_oc', category: 'mirrors', icon: 'mirror_oc', presetKey: 'concave',
    zh: '输出耦合镜 (OC)', en: 'Output Coupler (OC)',
    descZh: 'R = 250 mm 输出镜（腔端）', descEn: 'R = 250 mm cavity output coupler',
    keywords: '反射镜 腔镜 镜片 输出镜 耦合镜 半透镜 mirror oc output coupler reflector',
    chainCompatible: true,
    build: () => ({ name: '输出镜 OC', kind: 'mirror', radius_mm: 250, aoi_deg: 0 }),
  },

  // 3. Lenses & Shaping
  {
    id: 'lens_thin', category: 'lenses', icon: 'lens', presetKey: 'lens',
    zh: '薄透镜', en: 'Thin Lens',
    descZh: 'f = 100 mm 标准会聚/发散透镜', descEn: 'f = 100 mm focusing/diverging thin lens',
    keywords: '透镜 镜片 聚焦镜 准直镜 凸透镜 凹透镜 lens thin focusing collimating',
    chainCompatible: true,
    build: () => ({ name: '薄透镜', kind: 'lens', focal_mm: 100 }),
  },
  {
    id: 'thermal_lens', category: 'lenses', icon: 'thermal', presetKey: 'lens',
    zh: '等效热透镜', en: 'Thermal Lens',
    descZh: 'f_th = 180 mm 端泵热效应快捷模型', descEn: 'f_th = 180 mm end-pumped thermal lens',
    keywords: '透镜 热透镜 热焦距 lens thermal',
    chainCompatible: true,
    build: () => ({ name: '热透镜 f_th', kind: 'lens', focal_mm: 180 }),
  },
  {
    id: 'cylindrical_lens', category: 'lenses', icon: 'cylinder', presetKey: 'study:aligned_lens_power',
    zh: '柱面 / 双轴像散镜', en: 'Cylindrical / Astigmatic Lens',
    descZh: 'T/S 独立屈光力（FAC/SAC 整形）', descEn: 'Independent T/S optical power',
    keywords: '透镜 镜片 柱面镜 整形镜 快轴准直 慢轴准直 lens cylindrical astigmatic fac sac',
    chainCompatible: true,
    build: () => ({
      name: '柱面镜',
      kind: 'registered',
      length_mm: 0,
      prescription: {
        study: 'aligned_lens_power',
        version: '1',
        provider: 'BeamWeft',
        parameters: { tangential_dpt: 10, sagittal_dpt: 0 },
      },
    }),
  },
  {
    id: 'lens_thick', category: 'lenses', icon: 'thick_lens', presetKey: 'thick_lens',
    zh: '厚透镜', en: 'Thick Lens',
    descZh: '双曲率 R₁/R₂ + 中心厚度 + 折射率', descEn: 'R₁/R₂ surfaces + thickness + index',
    keywords: '透镜 镜片 厚透镜 双凸 平凸 lens thick singlet',
    chainCompatible: true,
    build: () => ({ name: '厚透镜', kind: 'thick_lens', length_mm: 5, n: 1.51, front_radius_mm: 100, back_radius_mm: -100 }),
  },
  {
    id: 'grin', category: 'lenses', icon: 'grin', presetKey: 'grin',
    zh: 'GRIN 梯度透镜', en: 'GRIN Lens',
    descZh: '径向折射率梯度准直/耦合棒', descEn: 'Gradient-index rod lens',
    keywords: '透镜 镜片 自聚焦透镜 梯度折射率 lens grin rod',
    chainCompatible: true,
    build: () => ({ name: 'GRIN 透镜', kind: 'grin', length_mm: 5, n: 1.59, gradient_per_mm: 0.05 }),
  },

  // 4. Crystals & Media
  {
    id: 'gain_crystal', category: 'crystals', icon: 'crystal', presetKey: 'gain',
    zh: '激光增益晶体', en: 'Gain Crystal',
    descZh: '8 mm 增益介质 (n=1.82 Nd:YAG/YVO₄)', descEn: '8 mm gain crystal (n=1.82)',
    keywords: '晶体 增益介质 激光棒 Nd:YAG Nd:YVO4 Yb:YAG crystal gain rod laser medium',
    chainCompatible: true,
    build: () => ({ name: '激光晶体', kind: 'space', length_mm: 8, n: 1.82, medium_role: 'gain' }),
  },
  {
    id: 'nonlinear_crystal', category: 'crystals', icon: 'nonlinear', presetKey: 'nonlinear',
    zh: '非线性 / 拉曼晶体', en: 'Nonlinear / Raman Crystal',
    descZh: '12 mm LBO / BBO / KTP / KGW', descEn: '12 mm LBO / BBO / KTP / KGW',
    keywords: '晶体 非线性 倍频 和频 拉曼 SHG THG SFG OPO crystal nonlinear raman lbo bbo ktp kgw',
    chainCompatible: true,
    build: () => ({ name: 'LBO 非线性晶体', kind: 'space', length_mm: 12, n: 1.605, medium_role: 'nonlinear' }),
  },
  {
    id: 'plate', category: 'crystals', icon: 'plate', presetKey: 'space',
    zh: '平行介质 / 窗口片', en: 'Window / Flat Plate',
    descZh: '熔石英/玻璃平行介质段', descEn: 'Plane-parallel glass/fused silica plate',
    keywords: '镜片 窗口片 玻璃 平板 基底 window plate substrate silica glass',
    chainCompatible: true,
    build: () => ({ name: '平行窗口片', kind: 'space', length_mm: 5, n: 1.45, medium_role: 'medium' }),
  },
  {
    id: 'brewster', category: 'crystals', icon: 'brewster', presetKey: 'brewster',
    zh: '布儒斯特片', en: 'Brewster Plate',
    descZh: '起偏与折叠像散补偿片', descEn: 'Brewster-angle polarizing / comp plate',
    keywords: '镜片 布儒斯特 起偏片 像散补偿 brewster plate window polarizer',
    chainCompatible: true,
    build: () => ({ name: '布儒斯特片', kind: 'space', length_mm: 2, n: 1.45, brewster: true }),
  },
  {
    id: 'air_gap', category: 'crystals', icon: 'gap', presetKey: 'gap',
    zh: '自由空间 (空气段)', en: 'Free Space (Air Gap)',
    descZh: '50 mm 空气传播间距', descEn: '50 mm free-space propagation gap',
    keywords: '自由空间 空气 间距 距离 free space air gap distance',
    chainCompatible: true,
    build: () => freeSpace('空气间距', 50),
  },

  // 5. Polarization & Modulators
  {
    id: 'q_switch', category: 'modulators', icon: 'qswitch', presetKey: 'space',
    zh: '电光 / 声光调 Q', en: 'EO / AO Q-Switch',
    descZh: '20 mm KD*P / 石英调 Q 开关介质', descEn: '20 mm Q-switch crystal block',
    keywords: '晶体 调Q 开关 电光 声光 普克尔盒 crystal q-switch qswitch aom eom pockels',
    chainCompatible: true,
    build: () => ({ name: '调 Q 开关', kind: 'space', length_mm: 20, n: 1.51, medium_role: 'medium' }),
  },
  {
    id: 'cryag', category: 'modulators', icon: 'saturable', presetKey: 'space',
    zh: '被动调 Q (Cr:YAG)', en: 'Passive Q-Sw (Cr:YAG)',
    descZh: '2 mm Cr:YAG 饱和吸收体', descEn: '2 mm Cr:YAG saturable absorber',
    keywords: '晶体 被动调Q 饱和吸收体 Cr:YAG crystal saturable absorber q-switch',
    chainCompatible: true,
    build: () => ({ name: 'Cr:YAG 吸收体', kind: 'space', length_mm: 2, n: 1.82, medium_role: 'medium' }),
  },
  {
    id: 'pbs_waveplate', category: 'modulators', icon: 'waveplate', presetKey: 'space',
    zh: '波片 / 偏振片 (PBS)', en: 'Waveplate / PBS',
    descZh: '10 mm 偏振分光棱镜 / 波片', descEn: '10 mm PBS cube / waveplate',
    keywords: '镜片 波片 偏振片 分光镜 半波片 四分之一波片 waveplate pbs polarizer beam splitter',
    chainCompatible: true,
    build: () => ({ name: '偏振分光片 PBS', kind: 'space', length_mm: 10, n: 1.52, medium_role: 'medium' }),
  },
  {
    id: 'isolator', category: 'modulators', icon: 'isolator', presetKey: 'space',
    zh: '法拉第隔离器', en: 'Faraday Isolator',
    descZh: '15 mm TGG 磁光隔离器', descEn: '15 mm Faraday optical isolator',
    keywords: '晶体 隔离器 法拉第 TGG crystal isolator faraday',
    chainCompatible: true,
    build: () => ({ name: '法拉第隔离器', kind: 'space', length_mm: 15, n: 1.95, medium_role: 'medium' }),
  },

  // 6. Combos & Custom (Commercial Generic Extensions)
  {
    id: 'combo_telescope', category: 'combos', icon: 'combo', action: 'insert_combo',
    zh: '2f–2f 望远镜扩束组', en: '2f–2f Beam Expander',
    descZh: 'f=50 mm + 150 mm + f=100 mm (2×)', descEn: 'f=50 mm + 150 mm + f=100 mm (2×)',
    keywords: '透镜 扩束镜 望远镜 镜组 lens telescope beam expander',
    chainCompatible: false,
    buildElements: () => [
      { uid: localId(), name: '望远镜前镜 L1', kind: 'lens', focal_mm: 50 },
      freeSpace('望远镜间距', 150),
      { uid: localId(), name: '望远镜后镜 L2', kind: 'lens', focal_mm: 100 },
    ],
  },
  {
    id: 'combo_thg_lbo', category: 'combos', icon: 'combo', action: 'insert_combo',
    zh: 'LBO-I + LBO-II 三倍频晶体组', en: 'LBO-I + LBO-II THG Pair',
    descZh: '12 mm SHG + 15 mm 间距 + 12 mm THG', descEn: '12 mm SHG + 15 mm gap + 12 mm THG',
    keywords: '晶体 倍频 三倍频 非线性 LBO crystal shg thg nonlinear',
    chainCompatible: false,
    buildElements: () => [
      { uid: localId(), name: 'LBO-I 倍频晶体', kind: 'space', length_mm: 12, n: 1.605, medium_role: 'nonlinear' },
      freeSpace('晶体间距', 15),
      { uid: localId(), name: 'LBO-II 三倍频晶体', kind: 'space', length_mm: 12, n: 1.613, medium_role: 'nonlinear' },
    ],
  },
  {
    id: 'custom_medium', category: 'combos', icon: 'custom', presetKey: 'space',
    zh: '自定义介质 / 晶体', en: 'Custom Material / Crystal',
    descZh: '自由填写长度与任意折射率 n', descEn: 'Arbitrary length & custom index n',
    keywords: '晶体 介质 玻璃 自定义 crystal medium material custom',
    chainCompatible: true,
    build: () => ({ name: '自定义介质', kind: 'space', length_mm: 10, n: 1.75, medium_role: 'medium' }),
  },
  {
    id: 'custom_dichroic', category: 'combos', icon: 'mirror_oc', presetKey: 'mirror',
    zh: '二向色折转镜（几何）', en: 'Dichroic Fold Mirror (Geom.)',
    descZh: '双波长折转/合束几何面，透反损耗在功率收支设置', descEn: 'Fold mirror geometry; set R/T in power budget',
    keywords: '反射镜 腔镜 镜片 二向色镜 双色镜 合束镜 分色镜 mirror dichroic dm combiner',
    chainCompatible: true,
    build: () => ({ name: '二向色镜 DM', kind: 'mirror', radius_mm: null, aoi_deg: 0 }),
  },
  {
    id: 'custom_abcd', category: 'combos', icon: 'matrix', presetKey: 'matrix',
    zh: '自定义 ABCD 黑盒器件', en: 'Custom ABCD Black-Box',
    descZh: '直接输入 A/B/C/D 传输矩阵', descEn: 'Direct A/B/C/D ray transfer matrix',
    keywords: '矩阵 黑盒 自定义 abcd matrix custom',
    chainCompatible: true,
    build: () => ({ name: '自定义 ABCD', kind: 'matrix', length_mm: 0, matrix_t: [1, 0, 0, 1] }),
  },
];

export const SYSTEM_TEMPLATES = [
  {
    id: 'plano_concave',
    badge: 'CAVITY · 1064 NM',
    zh: '平–凹基础谐振腔',
    en: 'Plano-Concave Cavity',
    descZh: '平面高反镜 + 100 mm 腔长 + R=200 mm 输出镜，秒看本征模与稳区。',
    descEn: 'Flat HR + 100 mm gap + R=200 mm OC with instant eigenmode & stability.',
    build: () => ({
      title: '平凹基础谐振腔',
      system: {
        mode: 'standing_wave', wavelength_nm: 1064, beam_quality_m2: 1, samples_per_segment: 100,
        elements: [
          { uid: localId(), name: '后腔镜 HR', kind: 'mirror', radius_mm: null },
          freeSpace('腔内空气', 100),
          { uid: localId(), name: '输出镜 OC', kind: 'mirror', radius_mm: 200 },
        ],
      },
      parts: [], assemblies: [], assumptions: [], notes: '',
    }),
  },
  {
    id: 'folded_thermal',
    badge: 'THERMAL · 1030 NM',
    zh: '14° Yb:YAG 折叠热透镜腔',
    en: '14° Yb:YAG Folded Thermal Cavity',
    descZh: '含 8 mm 晶体、f_th=180 mm 等效热透镜与 14° 像散折叠镜，适合直接跑 2D 稳区扫参。',
    descEn: '8 mm crystal, f_th=180 mm thermal lens & 14° astigmatic folding mirror.',
    build: () => ({
      title: '1030 nm Yb:YAG 折叠热腔',
      system: {
        mode: 'standing_wave', wavelength_nm: 1030, beam_quality_m2: 1, samples_per_segment: 100,
        elements: [
          { uid: localId(), name: '端镜 M1 (HR)', kind: 'mirror', radius_mm: null },
          freeSpace('前臂 L1', 12),
          { uid: localId(), name: 'Yb:YAG 晶体', kind: 'space', length_mm: 8, n: 1.82, medium_role: 'gain' },
          { uid: localId(), name: '热透镜 f_th', kind: 'lens', focal_mm: 180 },
          freeSpace('中臂 L2', 110),
          { uid: localId(), name: '14° 折叠镜 M2', kind: 'mirror', radius_mm: 200, aoi_deg: 7 },
          freeSpace('输出臂 L3', 130),
          { uid: localId(), name: '输出镜 OC', kind: 'mirror', radius_mm: null },
        ],
      },
      parts: [], assemblies: [], assumptions: [], notes: '',
    }),
  },
  {
    id: 'end_pumped_cavity',
    badge: 'PUMP + CAVITY · 808/1064',
    zh: '端泵热腔 + 808 nm 前端泵浦耦合组',
    en: 'End-Pumped Cavity + 808 nm Pump Arm',
    descZh: '腔前直接集成 808 nm 泵浦源与聚焦耦合透镜，穿过 HR 镜进晶体并监测模匹配。',
    descEn: '808 nm pump source + coupling lens injected through HR mirror into crystal.',
    build: () => {
      const m1Uid = localId();
      const crystalUid = localId();
      const gap1Uid = localId();
      const planeUid = localId();
      return {
        title: '808 nm 端泵 1064 nm 谐振腔',
        system: {
          mode: 'standing_wave', wavelength_nm: 1064, beam_quality_m2: 1, samples_per_segment: 100,
          elements: [
            { uid: m1Uid, name: '双色后腔镜 M1 (HT808/HR1064)', kind: 'mirror', radius_mm: null },
            freeSpace('前间距', 8, gap1Uid),
            { uid: crystalUid, name: 'Nd:YVO4 晶体', kind: 'space', length_mm: 8, n: 2.16, medium_role: 'gain' },
            { uid: localId(), name: '热透镜 f_th', kind: 'lens', focal_mm: 160 },
            freeSpace('谐振腔臂', 105),
            { uid: localId(), name: '输出镜 OC', kind: 'mirror', radius_mm: 250 },
          ],
        },
        incident_paths: [{
          uid: localId(),
          name: '808 nm 端泵光路',
          wavelength_nm: 808,
          shared_index_wavelength_nm: 808,
          target_uid: m1Uid,
          through_uid: crystalUid,
          shared_interactions: { [m1Uid]: 'transmit_thin' },
          downstream: [{ target_uid: crystalUid, n: 2.17 }],
          tangential: { radius_mm: 0.2, wavefront: 'waist', curvature_mm: null, m2: 20 },
          elements: [
            freeSpace('准直前距', 30),
            { uid: localId(), name: '耦合聚焦镜', kind: 'lens', focal_mm: 25 },
            freeSpace('耦合后距', 22),
          ],
        }],
        observation_planes: [{
          uid: planeUid, name: '晶体中心模匹配面', position_reference: 'element_depth', target_uid: crystalUid, depth_mm: 4,
        }],
        parts: [], assemblies: [], assumptions: [], notes: '',
      };
    },
  },
  {
    id: 'single_focus',
    badge: 'SINGLE PASS · 1064 NM',
    zh: '单程高斯透镜聚焦演示',
    en: 'Single-Pass Gaussian Focusing',
    descZh: '默认开启 1064 nm 发光光源，经 f=50 mm 透镜直观呈现高斯束腰聚焦与发散。',
    descEn: 'Emitting 1064 nm beam focused by an f=50 mm thin lens.',
    build: () => ({
      title: '单程高斯聚焦光路',
      system: setMainSource({
        mode: 'single_pass', wavelength_nm: 1064, samples_per_segment: 100,
        elements: [
          freeSpace('入射自由空间', 50),
          { uid: localId(), name: '聚焦薄透镜', kind: 'lens', focal_mm: 50 },
          freeSpace('聚焦与发散段', 120),
        ],
      }, emittingSource({ radius_mm: 0.5, m2: 1 })),
      parts: [], assemblies: [], assumptions: [], notes: '',
    }),
  },
  {
    id: 'beam_expander',
    badge: 'BEAM SHAPING · 2×',
    zh: '2f–2f 望远镜 2× 扩束光路',
    en: '2× Keplerian Beam Expander',
    descZh: '1064 nm 高斯光经 f=50 mm + f=100 mm 双透镜望远镜实现无焦 2 倍准直扩束。',
    descEn: 'f=50 mm + f=100 mm afocal 2× Gaussian beam expander.',
    build: () => ({
      title: '2× 望远镜扩束光路',
      system: setMainSource({
        mode: 'single_pass', wavelength_nm: 1064, samples_per_segment: 100,
        elements: [
          freeSpace('入射段', 40),
          { uid: localId(), name: '物镜 L1', kind: 'lens', focal_mm: 50 },
          freeSpace('望远镜间距', 150),
          { uid: localId(), name: '目镜 L2', kind: 'lens', focal_mm: 100 },
          freeSpace('准直出射段', 80),
        ],
      }, emittingSource({ radius_mm: 0.4, m2: 1 })),
      parts: [], assemblies: [], assumptions: [], notes: '',
    }),
  },
];

/* ---- One-click attach 808 nm Front Pump + Coupler onto ANY existing bench or empty bench ---- */
export function attachFrontPumpArm(project, preferredTargetUid = null) {
  const elements = project?.system?.elements || [];
  if (!elements.length) {
    const tpl = SYSTEM_TEMPLATES.find(t => t.id === 'end_pumped_cavity');
    return { project: tpl.build(), pathUid: null };
  }
  const existingPaths = project.incident_paths || [];
  if (existingPaths.length >= 12) return { project, pathUid: existingPaths[0]?.uid || null };

  const entryIndex = preferredTargetUid
    ? Math.max(0, elements.findIndex(el => el.uid === preferredTargetUid))
    : 0;
  const entryEl = elements[entryIndex];
  const gainAfter = elements.slice(entryIndex).find(el => el.kind === 'space' && el.medium_role === 'gain');
  const spaceAfter = elements.slice(entryIndex).find(el => el.kind === 'space' && (el.length_mm || 0) > 0);
  const exitEl = gainAfter || spaceAfter || entryEl;
  const exitIndex = Math.max(entryIndex, elements.findIndex(el => el.uid === exitEl.uid));

  const shared_interactions = {};
  const downstream = [];
  for (let i = entryIndex; i <= exitIndex; i++) {
    const el = elements[i];
    if (el.kind === 'mirror') shared_interactions[el.uid] = 'transmit_thin';
    if (i > entryIndex && el.kind === 'space' && el.n != null && el.n !== 1) {
      downstream.push({ target_uid: el.uid, n: el.n });
    }
  }
  const pathUid = localId();
  const pumpPath = {
    uid: pathUid,
    name: `808 nm 端泵耦合组 ${existingPaths.length + 1}`,
    wavelength_nm: 808,
    shared_index_wavelength_nm: 808,
    target_uid: entryEl.uid,
    through_uid: exitEl.uid,
    target_n: entryEl.kind === 'space' && entryEl.n != null && entryEl.n !== 1 ? entryEl.n : null,
    shared_interactions,
    downstream,
    tangential: { radius_mm: 0.2, wavefront: 'waist', curvature_mm: null, m2: 20 },
    elements: [
      freeSpace('泵浦准直前距', 30),
      { uid: localId(), name: '耦合聚焦镜', kind: 'lens', focal_mm: 25 },
      freeSpace('耦合聚焦后距', 22),
    ],
  };
  return {
    project: { ...project, incident_paths: [...existingPaths, pumpPath] },
    pathUid,
  };
}

/* ---- First-element (M1) shift helper — unlocks left cavity mirror without breaking benchGeometry invariants ---- */
export function firstElementShiftControl(project, positions) {
  if (!positions?.length || positions.length < 2) return null;
  const first = positions[0];
  const second = positions[1];
  if (!first || !second) return null;
  if (adjustableGap(project, 1)) {
    return {
      kind: 'first_gap',
      gapIndex: 1,
      value: Number(second.element.length_mm) || 0,
      min: 0,
      max: 1e5,
    };
  }
  return {
    kind: 'insert_gap',
    gapIndex: 1,
    value: 0,
    min: 0,
    max: 1e5,
  };
}

export function shiftFirstElementGap(project, control, newGapLengthMm) {
  if (!control || !Number.isFinite(newGapLengthMm) || newGapLengthMm < 0) return project;
  const elements = [...project.system.elements];
  if (control.kind === 'first_gap' && elements[control.gapIndex]?.kind === 'space') {
    elements[control.gapIndex] = { ...elements[control.gapIndex], length_mm: newGapLengthMm };
    return { ...project, system: { ...project.system, elements } };
  }
  if (control.kind === 'insert_gap' && newGapLengthMm > 0) {
    elements.splice(1, 0, freeSpace('前臂间距', newGapLengthMm));
    const parts = (project.parts || []).map(p => (p.element_index >= 1 ? { ...p, element_index: p.element_index + 1 } : p));
    return { ...project, system: { ...project.system, elements }, parts };
  }
  return project;
}

/* ---- One-click Optical Element Bypass (disable/re-enable without extra StrictInput keys) ---- */
export function isElementBypassed(element, project = null) {
  if (!element?.uid) return false;
  return Boolean(resolveBypassRecord(element.uid, project));
}

export function canBypassElement(project, index, unlock = false) {
  const el = project?.system?.elements?.[index];
  if (!el) return false;
  if (isElementBypassed(el, project)) return true;
  if (el.component_origin) return false;
  const part = project?.parts?.find(p => p.element_index === index);
  if (!unlock && part?.locked_parameters?.length > 0) return false;
  if (el.kind === 'mirror') {
    if (project.system.mode === 'ring') return false;
    if ((index === 0 || index === project.system.elements.length - 1) && project.system.mode === 'standing_wave') {
      return false; // Cannot bypass cavity end mirrors directly
    }
  }
  if (adjustableGap(project, index)) return false;
  return true;
}

export function toggleElementBypass(project, index, unlock = false) {
  const elements = project?.system?.elements;
  if (!elements?.[index] || !canBypassElement(project, index, unlock)) return project;
  const el = elements[index];
  const store = readBypassStore();
  const existingRecord = el.uid ? resolveBypassRecord(el.uid, project) : null;
  let nextEl;
  let nextIncidentPaths = project.incident_paths;
  let nextAssumptions = Array.isArray(project.assumptions) ? [...project.assumptions] : undefined;

  if (el.uid && existingRecord) {
    store.delete(el.uid);
    persistBypassStore();
    nextEl = { ...structuredClone(existingRecord.element), uid: el.uid };
    const savedInteractions = existingRecord.sharedInteractions || {};
    if (Array.isArray(project.incident_paths) && Object.keys(savedInteractions).length > 0) {
      nextIncidentPaths = project.incident_paths.map(path => {
        if (!Object.hasOwn(savedInteractions, path.uid)) return path;
        return {
          ...path,
          shared_interactions: {
            ...(path.shared_interactions || {}),
            [el.uid]: savedInteractions[path.uid],
          },
        };
      });
    }
    if (nextAssumptions) {
      const prefix = bypassAssumptionPrefixFor(el.uid);
      nextAssumptions = nextAssumptions.filter(item => !(typeof item === 'string' && item.startsWith(prefix)));
    }
  } else {
    const uid = el.uid || localId();
    const length_mm = Number(el.length_mm || 0);
    const snapshot = structuredClone({ ...el, uid });
    const sharedInteractions = {};
    for (const path of project.incident_paths || []) {
      if (path?.uid && path.shared_interactions && Object.hasOwn(path.shared_interactions, uid)) {
        sharedInteractions[path.uid] = path.shared_interactions[uid];
      }
    }
    const record = { element: snapshot, sharedInteractions };
    store.set(uid, record);
    persistBypassStore();
    const cleanName = String(el.name || '元件').replace(/\s*\[已旁路\]$/, '');
    nextEl = {
      uid,
      name: `${cleanName} [已旁路]`,
      kind: 'space',
      length_mm,
      n: 1,
      index_reference: { model: 'air' },
    };
    const prefix = bypassAssumptionPrefixFor(uid);
    const assumptionLine = `${prefix}元件「${cleanName}」(${el.kind}) 当前按 ${length_mm} mm 空气段旁路计算${BYPASS_ASSUMPTION_MARKER}${JSON.stringify(record)}`;
    const baseAssumptions = nextAssumptions || [];
    nextAssumptions = [
      ...baseAssumptions.filter(item => !(typeof item === 'string' && item.startsWith(prefix))),
      assumptionLine,
    ];
  }
  const nextElements = elements.map((item, i) => (i === index ? nextEl : item));
  return {
    ...project,
    system: { ...project.system, elements: nextElements },
    ...(nextIncidentPaths !== project.incident_paths ? { incident_paths: nextIncidentPaths } : {}),
    ...(nextAssumptions !== undefined ? { assumptions: nextAssumptions } : {}),
  };
}

/* ---- Quick Duplicate Element (Ctrl+D) ---- */
export function duplicateOptic(project, index) {
  const elements = project?.system?.elements;
  if (!elements?.[index] || elements.length >= 78) return project;
  const target = elements[index];
  const clone = { ...structuredClone(target), uid: localId(), name: `${target.name} 副本` };
  let insertAt = index + 1;
  if (hasEndMirrors(project.system) && insertAt >= elements.length) {
    insertAt = objectRange(project, elements.length - 1).first;
  }
  const nextElements = [...elements];
  nextElements.splice(insertAt, 0, clone);
  const parts = (project.parts || []).map(p => (p.element_index >= insertAt ? { ...p, element_index: p.element_index + 1 } : p));
  return { ...project, system: { ...project.system, elements: nextElements }, parts };
}

/* ---- Insert multi-element combo group ---- */
export function appendElementGroup(project, groupElements) {
  if (!Array.isArray(groupElements) || !groupElements.length) return project;
  const existing = project.system.elements;
  if (existing.length + groupElements.length > 80) return project;
  const fresh = groupElements.map(el => ({ ...structuredClone(el), uid: localId() }));
  let insertAt = existing.length;
  if (hasEndMirrors(project.system)) {
    insertAt = objectRange(project, existing.length - 1).first;
  }
  const nextElements = [...existing];
  nextElements.splice(insertAt, 0, ...fresh);
  const parts = (project.parts || []).map(p => (p.element_index >= insertAt ? { ...p, element_index: p.element_index + fresh.length } : p));
  return { ...project, system: { ...project.system, elements: nextElements }, parts };
}

/* ---- User-saved lightweight reusable module library (localStorage) ---- */
export function loadSavedGroups() {
  try {
    const raw = globalThis.localStorage?.getItem(SAVED_GROUPS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomGroup(name, elements) {
  const cleanName = String(name || '').trim();
  if (!cleanName || !Array.isArray(elements) || !elements.length) return loadSavedGroups();
  const stripped = elements.map(el => {
    const copy = structuredClone(el);
    delete copy.uid;
    delete copy.component_origin;
    return copy;
  });
  const list = [{ id: localId(), name: cleanName, count: stripped.length, elements: stripped }, ...loadSavedGroups()].slice(0, 24);
  try {
    globalThis.localStorage?.setItem(SAVED_GROUPS_KEY, JSON.stringify(list));
  } catch { /* ignore quota */ }
  return list;
}

const CATEGORY_SEARCH_TEXT = new Map(
  PALETTE_CATEGORIES.filter(cat => cat.id !== 'all').map(cat => [cat.id, `${cat.zh} ${cat.en}`])
);

export function filterPaletteItems(items = PALETTE_ITEMS, { category = 'all', query = '', mode = 'bench' } = {}) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(item => {
    if (mode === 'chain' && !item.chainCompatible) return false;
    if (category !== 'all' && item.category !== category) return false;
    if (!tokens.length) return true;
    const catText = CATEGORY_SEARCH_TEXT.get(item.category) || '';
    const haystack = `${item.zh} ${item.en} ${item.descZh} ${item.descEn} ${item.keywords || ''} ${catText}`.toLowerCase();
    return tokens.every(token => haystack.includes(token));
  });
}

export function deleteCustomGroup(groupId) {
  const list = loadSavedGroups().filter(g => g.id !== groupId);
  try {
    globalThis.localStorage?.setItem(SAVED_GROUPS_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
  return list;
}
