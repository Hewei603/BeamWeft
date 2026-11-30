const diagnostics = [
  ['保留旧泵浦坐标', 'Retained pump positions'],
  ['请先上传光谱数据文件(CSV/TXT),再运行分析。', 'Upload a spectrum data file (CSV or TXT) before running the analysis.'],
  ['光谱文件的数据行数不足,请检查文件内容。', 'The spectrum file has too few data rows. Check its contents.'],
  ['没有找到数值型的(波长, 强度)数据行,请检查文件格式。', 'No numeric wavelength and intensity rows were found. Check the file format.'],
  ['请先上传 BeamGage 导出的 JPG/BMP/PNG 光斑图,再运行分析。', 'Upload a BeamGage spot image (JPG, BMP or PNG) before running the analysis.'],
  ['上传两列数据文件(泵浦功率, 输出功率)或在 config.data 中内联 pump/output 数组。', 'Upload two columns for pump and output power, or supply pump and output arrays in config.data.'],
  ['数据文件无法解析出至少 3 行两列数值。', 'The file must contain at least three rows of two numeric values.'],
  ['请选择镀膜CSV的R/T单位：percent（百分数）或 fraction（0–1）。', 'Select the coating CSV R/T units: percent or fraction (0–1).'],
  ['请先选择镀膜CSV的R/T单位：percent（99.5表示99.5%）或 fraction（0.995表示99.5%）。', 'Select the coating CSV R/T units first. Use percent (99.5 = 99.5%) or fraction (0.995 = 99.5%).'],
  ['请先上传功率计照片的 ZIP 压缩包,再运行稳定性分析。', 'Upload a ZIP archive of power-meter photos before running the stability analysis.'],
  ['请提供 ROI(格式 x,y,w,h,即读数区域在照片中的位置)。本次运行需要手动指定 ROI。', 'Set the reading region in the photos as an ROI (x,y,w,h). This run needs an explicit ROI.'],
  ['未找到 PowerMeterReader_App/PowerMeterReader.py(稳定性分析依赖该脚本)。', 'PowerMeterReader_App/PowerMeterReader.py was not found. The stability analysis requires this script.'],
  ['PowerMeterReader 运行超时(300 秒),请检查压缩包内容与 ROI 设置。', 'PowerMeterReader timed out after 300 seconds. Check the archive contents and ROI.'],
  ['PowerMeterReader 运行失败,详见 stderr 输出。', 'PowerMeterReader failed. See its stderr output.'],
  ['请先提供腔镜曲率:在案例的物理参数里填写 R1_mm / R2_mm(单位 mm,平镜填 flat),腔长留空时会自动扫描 30–800 mm。', 'Enter the mirror radii R1_mm and R2_mm in mm. Use flat for a plane mirror. An empty cavity length triggers a 30–800 mm scan.'],
  ['腔镜曲率无法解析:R1_mm / R2_mm 请填数字(单位 mm)或 flat(平镜)。', 'Enter a number in mm or flat for R1_mm and R2_mm.'],
  ['crystal 参数需为字典 {"n": 折射率, "thickness_mm": 厚度, "position_mm": 距M1位置}。如果你填的是倍频晶体名(如 lbo),请改用相位匹配模块的 crystal 字段。', 'Enter crystal as an object with n (index), thickness_mm and position_mm from M1. Enter crystal names such as lbo in the phase-matching module.'],
  ["crystal 字典缺少 'n'(折射率)或 'thickness_mm'(厚度 mm)。", "The crystal object needs n (refractive index) and thickness_mm."],
  ['请核对晶体折射率、厚度与位置。折射率须为正，长度须为非负有限值（mm）。', 'Check the crystal index, thickness and position. The index must be positive and lengths must be finite and nonnegative (mm).'],
  ['L_scan_mm 需满足 stop > start 且 step > 0。', 'For L_scan_mm, stop must exceed start and step must be positive.'],
  ['请提供倍频晶体名 crystal(可选:bbo、lbo、ktp、bibo),或在案例物理参数里填写「倍频晶体」。', 'Choose a nonlinear crystal (BBO, LBO, KTP or BiBO) or set it in the project physics parameters.'],
  ['请提供基频波长 lambda1_nm(单位 nm,如 1064),或在案例物理参数里填写「激光波长」。', 'Enter the fundamental wavelength lambda1_nm in nm (for example, 1064) or set the laser wavelength in the project physics parameters.'],
  ['请提供膜系结构、供应商 R/T 曲线，或包含功能与设计波长的标称参数。', 'Provide a stack, a vendor R/T curve, or a nominal {function, design_wavelength_nm}.'],
  ['请输入待查询波长 query_wavelengths_nm。', 'query_wavelengths_nm is required.'],
  ['查询波长需要以 nm 为单位的数值列表。', 'Query wavelengths must be a list of numeric values in nm.'],
  ['查询波长需要以 nm 表示的正有限数值。', 'Query wavelengths must be positive finite values in nm.'],
  ['入射角应在 0 至 90 度之间。', 'Incidence angle must be between 0 and 90 degrees.'],
  ['膜系 stack 需要包含边界介质与有序膜层。', 'The coating stack requires boundary media and ordered layers.'],
  ['layers 需要按入射顺序列出各膜层。', 'List coating layers in incident order.'],
  ['此膜系的功率归一化要求无吸收入射介质。', 'Power normalization for this coating stack requires a nonabsorbing incident medium.'],
  ['膜系输入不完整或超出材料模型范围。本次结果来自所提供的测量曲线。', 'The stack is incomplete or outside the material model range. These results use the supplied measured curve.'],
  ['测量波长必须包含至少两个不同的正有限数值。', 'Measured wavelengths must contain at least two distinct positive finite values.'],
  ['测量曲线需要 R 或 T。', 'A measured curve requires R or T.'],
  ['被动镀膜的 R + T 大于 1，请核对测量归一化和单位。', 'Passive coating R + T exceeds 1; check measurement normalization and units.'],
  ["该版设计没有唯一可复核的泵浦波长折射率。请补充该波长的折射率并另存设计后复算。","This revision has no uniquely verifiable refractive index at the pump wavelength. Supply that index and save a new revision before recalculating."],
  ["M2 间隙须为 0.001–2000 mm，热透镜焦距须为 1–10000000 mm。","M2 gap must be between 0.001 and 2000 mm. Thermal lens focal length must be between 1 and 10000000 mm."],
  ["此版本尚无完整泵浦几何，请先更新设计。","Update the design to supply the missing pump geometry."],
  ["计算泵浦包络需要出射尺寸和角分布。可补充测量，或另存明确的源填充假设后试算。","The pump envelope requires emitter size and angular distribution. Supply measurements or save a revision with an explicit source fill assumption."],
  ["给定的束腰半径和发散半角对应 M² 小于 1，请核对口径和单位。","The waist radius and divergence half-angle imply M² below 1. Check the measurement convention and units."],
  ["游标位置不在当前光路范围内。","The cursor is outside the current optical path."],
  ["T=S：当前正入射、轴对称标量模型；未模拟双折射走离或像散分离。","T = S in this axisymmetric scalar model at normal incidence. Effects outside the model include birefringent walk-off and astigmatism."],
  ["腔内传播方向 M1 → M2；q 和 R 使用当前介质的物理长度。热透镜焦距为晶体内集总模型参数。","Propagation inside the cavity runs from M1 to M2. q and R use physical length in the current medium. The thermal lens focal length is a lumped parameter inside the crystal."],
  ["泵浦出射面为束腰，采用实测二阶矩半径及发散半角。传播采用等效 M² 的轴对称近轴模型，热透镜选择只作用于腔模分析。","The pump emitter plane is the waist. Its second-moment radius and divergence half-angle come from measurements. The axisymmetric paraxial model uses an equivalent M². The chosen thermal lens applies to the cavity mode."],
  ["此场景采用名义芯径与 NA 填满的近似。传播采用等效 M² 的轴对称近轴模型，热透镜选择只作用于腔模分析。","This scenario assumes a fully filled nominal fiber core and NA. The axisymmetric paraxial model uses an equivalent M². The chosen thermal lens applies to the cavity mode."],
  ["此求解器仅处理两镜直线腔；可在通用工程中描述实际拓扑。","This solver covers two-mirror linear cavities. Use a general optical project to describe other topologies."],
  ["工程条件及明确绑定的库存；扫描点仅为输入区间内的数值试算。","Uses project conditions and explicitly linked inventory. Scan points are trial calculations within the input range."],
  ["轴对称近轴冷腔，空气间隙与均匀有效折射率、平行平面端面的晶体。观察面为晶体几何中点。未计孔径截断、增益和热透镜。","Axisymmetric paraxial cold cavity with air gaps and a parallel-faced crystal of uniform effective refractive index. The observation plane is the crystal midpoint. The model excludes aperture clipping, gain and thermal lensing."],
  ["工程指定坐标","Position specified in project"],
  ["按准直镜前焦面布置","At the collimator front focal plane"],
  ["薄透镜共轭初始布置","Initial thin-lens conjugate layout"],
  ["坐标原点；HT 泵浦 / HR 激光；曲面反射面朝腔内","Origin. HT for pump and HR for laser. Curved reflective surface faces the cavity."],
  ["腔扫描设计值","Cavity scan result"],
  ["按标签端帽/掺杂段尺寸","End-cap and doped-section dimensions from the label"],
  ["用户指定焦点深度","Focus depth specified by user"],
  ["掺杂段中心为起始方案，尚未优化吸收分布","Initial focus at the doped-section midpoint. Absorption remains to be optimized."],
  ["暂留 100 mm 布置空间（可调整），非光学最优距离","Initial 100 mm allowance for mounting. The distance can be adjusted."],
  ["用户指定终端间距","Terminal separation specified by user"],
  ["未提供吸收率、实际耦合效率与腔内损耗，不能预测输出功率或断言起振。","Predicting output power or the onset of lasing requires absorption, actual coupling efficiency and intracavity losses."],
  ["读取需求与晶体标签","Read requirements and crystal labels"],
  ["计算光路","Calculate optical path"],
  ["核对库存并整理设计版本","Check inventory and prepare design revision"],
  ["保留原话、单位、图片出处；不把模型猜测记为事实。","Keep the original wording, units and image sources. Record model assumptions separately."],
  ["按本次取值方式评估可计算的物理量。","Calculate the physical quantities supported by the selected input policy."],
  ["匹配镀膜/曲率/口径、排除损坏与借出，生成采购规格与缺失参数清单。","Match coatings, curvature and aperture, exclude damaged or loaned parts, and list purchasing specifications and missing inputs."],
  ["本轮设计已由用户结束。","The user stopped this design run."],
  ["附件已移除或不属于当前工程，请重新选择。","Reselect the attachment. The previous one was removed or belongs to another project."],
  ["理想对准的线性腔,近轴基模","Perfectly aligned linear cavity, paraxial fundamental mode"],
  ["腔镜正入射(不含像散)","Normal incidence on the cavity mirrors, astigmatism excluded"],
  ["晶体按平行平板建模(未配置热透镜时不含热透镜)","Plane-parallel crystal slab. A thermal lens applies only when configured."],
  ["确定性 ABCD/高斯光束计算。高功率运行前需实验验证。","Deterministic ABCD/Gaussian beam calculation. Verify experimentally before operating at high power."],
  ["冷腔基模包络(未包含热透镜);z 为距 M1 的物理距离,w 为光斑半径。","Cold-cavity mode envelope. z is the physical distance from M1 and w is the beam radius. Thermal lensing is excluded."],
  ["往返矩阵在数值退化附近，本次未能确定自洽基模包络。","The round-trip matrix is near a numerical degeneracy. A self-consistent mode envelope could not be resolved."],
  ["该腔长不稳定或处于临界条件，无法确定受限基模包络。","This cavity length is unstable or at the stability boundary. A confined fundamental mode envelope could not be resolved."],
  ['当前参数下没有稳定自洽腔模。', 'The current inputs do not yield a stable self-consistent cavity mode.'],
  ['ABCD 精确传播；非绘图采样点插值。', 'Exact ABCD propagation without chart interpolation.'],
  ['介质边界取下游侧；终点取腔内侧。', 'At dielectric interfaces, use the downstream side. At the endpoint, use the cavity side.'],
  ['切角由内置 Sellmeier 色散数据计算;双轴晶体采用主平面近似(置信度「中」)。订购晶体前务必与厂商核实切角。', 'Cut angles use the built-in Sellmeier dispersion data. Biaxial crystals use a principal-plane approximation (medium confidence). Verify the cut angle with the supplier before ordering.'],
];

const diagnosticLabels = new Map(diagnostics.flatMap(pair => pair.map(text => [text, pair])));

export function legacyDiagnostic(message, q) {
  const label = diagnosticLabels.get(message);
  if (label) return q(...label);
  if (typeof message !== 'string') return message;
  const coatingPrefix = 'Coating evaluation failed: ';
  if (message.startsWith(coatingPrefix)) {
    return q('镀膜评估失败：', coatingPrefix) + legacyDiagnostic(message.slice(coatingPrefix.length), q);
  }
  const unsupported = message.match(/^不支持的模块类型 (.+)$/);
  if (unsupported) return q(`不支持的模块类型 ${unsupported[1]}`, `Unsupported module type: ${unsupported[1]}`);
  const unsupportedCrystal = message.match(/^不支持的晶体或配置:(.+)。当前支持 bbo、lbo、ktp、bibo。$/);
  if (unsupportedCrystal) return q(message, `Unsupported crystal or configuration: ${unsupportedCrystal[1]}. Supported crystals: BBO, LBO, KTP and BiBO.`);
  const phaseFailure = message.match(/^相位匹配求解失败:(.+)。请检查波长与匹配类型\(I\/II\)。$/);
  if (phaseFailure) return q(message, `Phase-matching calculation failed: ${phaseFailure[1]}. Check the wavelengths and matching type (I or II).`);
  const historyUnits = message.match(/^模块 #(\d+) 的历史单位不能换算，已排除；请核对并重新运行。$/);
  if (historyUnits) return q(message, `Module #${historyUnits[1]} was excluded because its stored units could not be converted. Check the units and rerun it.`);
  const phaseSolutions = message.match(/^(.+?) (?:倍频|和频)\((SHG|SFG)\) @ (\S+) nm:共 (\d+) 个相位匹配解。$/);
  if (phaseSolutions) return q(message, `${phaseSolutions[1]} ${phaseSolutions[2]} at ${phaseSolutions[3]} nm · ${phaseSolutions[4]} phase-matching solutions.`);
  const noSolution = message.match(/^(.+?) 在所检索主平面内没有角度相位匹配解——请尝试另一匹配类型或更换晶体。$/);
  if (noSolution) return q(message, `${noSolution[1]} has no angle-matching solution in the principal planes searched. Try another phase-matching type or crystal.`);


  const stableMode = message.match(/^L=(\S+) mm 稳定\(m=(\S+)\):w0=(\S+) mm,镜面光斑 w\(M1\)=(\S+) mm、w\(M2\)=(\S+) mm\(@(\S+) nm\)。$/);
  if (stableMode) {
    const [, length, m, waist, w1, w2, wavelength] = stableMode;
    return q(message, `Stable at L = ${length} mm (m = ${m}). At ${wavelength} nm, w₀ = ${waist} mm, w(M1) = ${w1} mm and w(M2) = ${w2} mm.`);
  }
  const unstableMode = message.match(/^该腔在 L=(\S+) mm 不稳定\(m=(\S+)\),当前近轴冷腔模型没有稳定受限基模。可扫描腔长或腔镜曲率，再用相应的增益与损耗模型评估起振条件。$/);
  if (unstableMode) {
    const [, length, m] = unstableMode;
    return q(message, `Unstable at L = ${length} mm (m = ${m}). The paraxial cold-cavity model yields no confined fundamental mode. Scan cavity length or mirror curvature, then evaluate the lasing threshold using the gain and loss model.`);
  }
  return message;
}

const enumLabels = {
  completed:['已完成','Completed'], failed:['失败','Failed'], running:['运行中','Running'],
  needs_input:['待补参数','Inputs required'], pending:['待运行','Pending'], draft:['草稿','Draft'],
  ready:['就绪','Ready'], partial:['部分结果','Partial'], cancelled:['已停止','Stopped'],
  unsupported:['不支持','Unsupported'], needed:['待配备','Needed'], owned:['已拥有','Owned'],
  approved:['已审核','Approved'], rejected:['未通过','Rejected'], input:['输入','Input'], output:['输出','Output'],
  approval_required:['需审核','Approval required'], verified:['已核验','Verified'], queued:['排队中','Queued'],
  succeeded:['成功','Succeeded'], skipped:['已跳过','Skipped'], archived:['已归档','Archived'],
  upstream:['上游侧','Upstream'], downstream:['下游侧','Downstream'], inside_cavity:['腔内侧','Inside cavity'],
  high:['高','High'], medium:['中','Medium'], low:['低','Low'],
  inside:['带内','In band'], outside:['带外','Out of band'], edge:['带边','Band edge'],
};

export function legacyState(value, q) {
  return Object.hasOwn(enumLabels, value) ? q(...enumLabels[value]) : value;
}

const chartMarkers = {
  '增益段起点':'Start of gain section',
  '增益段终点':'End of gain section',
  '热透镜':'Thermal lens',
  '光纤端面':'Fiber facet',
  '泵浦出射面':'Pump emitter plane',
  '晶体前表面':'Crystal entrance face',
  '掺杂段':'Doped section',
  '泵浦名义焦点（晶体内部）':'Nominal pump focus (within crystal)',
  '受控测量与吸收终端':'Measurement and absorption terminal',
  '准直镜':'Collimator',
  '聚焦镜':'Focusing lens',
  '名义焦点':'Nominal focus',
};

export function legacyChartMarker(label, q) {
  return Object.hasOwn(chartMarkers, label) ? q(label, chartMarkers[label]) : label;
}

const moduleTitles = {
  stability: 'Stability measurement',
  beam_profile: 'Beam profile analysis',
  spectrum: 'Spectrum analysis',
  components: 'Case component list',
  cavity_design: 'Cavity design (ABCD)',
  phase_match: 'Phase matching',
  coating_tmm: 'Coating TMM analysis',
  component_match: 'Component matching (inventory)',
  power_curve: 'Power transfer curve (threshold & slope)',
  literature_search: 'Literature search',
};

export function legacyModuleTitle(module, localizedTitle) {
  return Object.hasOwn(moduleTitles, module.module_type) && module.title === moduleTitles[module.module_type]
    ? localizedTitle
    : module.title;
}

const readModeLabels = {
  text: ['文本预览', 'Text preview'],
  workbook: ['工作表预览', 'Workbook preview'],
  image: ['图像预览', 'Image preview'],
  archive: ['归档原件', 'Archived original'],
};

export function legacyReadMode(mode, q) {
  return Object.hasOwn(readModeLabels, mode) ? q(...readModeLabels[mode]) : undefined;
}
