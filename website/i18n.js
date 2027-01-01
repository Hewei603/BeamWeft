/** Shared locale selection for the homepage, tools, benchmarks and knowledge base. */
const STORAGE_KEY = 'beamweft-lang';
const languages = {
  zh: { tag: 'zh-CN', label: '中文', short: '中文', menu: '选择语言' },
  en: { tag: 'en', label: 'English', short: 'EN', menu: 'Select language' },
  ja: { tag: 'ja', label: '日本語', short: '日本語', menu: '言語を選択', load: () => import('./i18n-ja.js') },
  de: { tag: 'de', label: 'Deutsch', short: 'DE', menu: 'Sprache wählen', load: () => import('./i18n-de.js') },
};

function normalize(value) {
  const code = value?.toLowerCase().split(/[-_]/)[0];
  return Object.hasOwn(languages, code) ? code : null;
}

function detectInitialLang() {
  if (typeof window === 'undefined') return 'zh';
  const requested = normalize(new URLSearchParams(location.search).get('lang'));
  let saved;
  try {
    localStorage.removeItem('beamweft-home-copy');
    saved = normalize(localStorage.getItem(STORAGE_KEY));
  } catch {}
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
  return requested ?? saved ?? preferred.map(normalize).find(Boolean) ?? 'en';
}

let currentLang = detectInitialLang();
let revision = 0;
const originals = new WeakMap();

export function getLang() {
  return currentLang;
}

export function isEn() {
  return currentLang === 'en';
}

export function t(zh, en, ja, de) {
  if (currentLang === 'zh') return zh;
  if (currentLang === 'ja') return ja ?? en;
  if (currentLang === 'de') return de ?? en;
  return en;
}

/** Dictionaries keyed by data-i18n / data-i18n-html attribute values (English strings). */
export const DICT = {
  // ── Shared Navigation & Footer ──────────────────────────────────────────────
  'nav.home': 'Home',
  'nav.workbench': 'Workbench',
  'nav.docs': 'Docs',
  'nav.kb': 'Knowledge Base',
  'nav.tools': 'Calculators',
  'nav.benchmarks': 'Benchmarks',
  'nav.downloads': 'Download',
  'nav.agents': "Agent & MCP",
  'nav.mcp': "Connect via MCP",

  'nav.github': 'GitHub',
  'nav.community': 'Community',
  'nav.top': 'Back to Top',
  'nav.skip': 'Skip to main content',
  'nav.menu': 'Menu',

  // ── Homepage: Hero & 6-Chapter One Beam Narrative ───────────────────────────
  'home.eyebrow': '<span class="pulse-mark" aria-hidden="true"></span>BEAMWEFT {{release.version}} · APACHE-2.0 · 65 DETERMINISTIC STUDIES',
  'home.lede': 'The optical bench, rebuilt for lasers.',
  'home.desc': 'Light, computed. Place optics in 3D, measure beam profiles in 2D, and work alongside Weft Agent or any external MCP client on the exact same saved project.',
  'home.ctaDesktop': '<svg class="icon" aria-hidden="true"><use href="#download-icon"/></svg>Download for Windows',
  'home.ctaMCP': "<svg class=\"icon\" aria-hidden=\"true\"><use href=\"#code-icon\"/></svg>Connect an agent",
  'home.ctaDocs': '<svg class="icon" aria-hidden="true"><use href="#book-icon"/></svg>Documentation',
  'home.ctaSource': 'GitHub Source ↗',
  'home.hint': '<i></i>Move cursor to slide lens · Click to fire optical pulse · Scroll through 5 physics domains',
  'home.hintV3': '<i></i>Move cursor to tune pump power · Click to fire a Q-switched pulse · Scroll through 5 physics domains',

  'ch1.title': "Paraxial propagation",
  'ch1.desc': "Lenses, interfaces and free space change the complex <code>q</code> parameter. ABCD matrices give the <code>1/e²</code> waist radius, Rayleigh range and beam envelope.",
  'ch1.t1': 'ABCD Matrices',
  'ch1.t2': 'Complex q-Parameter',
  'ch1.t3': 'Oblique Astigmatism',
  'ch1.t4': 'M² Caustic Fit',

  'ch2.title': "Thermal lensing and stability",
  'ch2.desc': "Mirror separation, curvature and thermal lensing shape the cavity mode. Scan geometric stability, iterate thermal focus and mode size, then add gain data to study Q-switching.",
  'ch2.t1': 'Standing & Ring',
  'ch2.t2': 'Thermal Fixed Point',
  'ch2.t3': '2D Stability Map',
  'ch2.t4': 'Q-Switch Rate Eqs',

  'ch3.title': "Phase matching and conversion",
  'ch3.desc': "Find matching angles with a crystal dispersion model. Explore how temperature, spatial walk-off, diffraction and pump depletion affect conversion.",
  'ch3.t1': 'SHG / SFG / DFG',
  'ch3.t2': 'OPA / OPO',
  'ch3.t3': 'Stimulated Raman',
  'ch3.t4': 'Manley–Rowe Exact',

  'ch4.title': "Ultrafast pulses and coating dispersion",
  'ch4.desc': "Stretch and compress pulses with a grating pair. Spectral phase, coating dispersion and amplified pulse energy all contribute to the final peak power.",
  'ch4.t1': 'Grating CPA',
  'ch4.t2': 'GNLSE Evolution',
  'ch4.t3': 'TMM Coatings',
  'ch4.t4': 'MOPA Amplification',

  'ch5.title': "Diffraction in two dimensions",
  'ch5.desc': "A circular aperture produces an Airy disk with sidelobes in the far field. Inspect the field after a stop or phase mask with scalar propagation and compare second-moment widths with camera data.",
  'ch5.t1': '2D Fresnel FFT',
  'ch5.t2': 'Angular Spectrum',
  'ch5.t3': 'Airy Rings',
  'ch5.t4': 'D4σ Spot Analysis',
  'ch5.cta': '↓ Tune the interactive resonator below',

  // ── Homepage: Telemetry Strip ───────────────────────────────────────────────

  // ── Homepage: Interactive Cavity Lab ────────────────────────────────────────
  'lab.title': "Tune a resonator <span>in your browser</span>",
  'lab.desc': "Adjust mirror curvature, cavity length and crystal position. Watch the round-trip eigenmode and stability region change as your browser runs the calculation.",

  // ── Homepage: Workbench Section ─────────────────────────────────────────────
  'bench.title': "A single cavity <br><span>or a full system</span>",
  'bench.desc': "Switch seamlessly between 3D layout, 2D beam readouts, and receiver spot maps in one project. Every clip is recorded directly from BeamWeft 2.0.1's live workspace.",
  'bench.viewReel': 'Live workflow<span lang="en">01 / LIVE REEL</span>',
  'bench.view3D': '3D table<span lang="en">02 / 3D TABLE</span>',
  'bench.view2D': '2D beam path<span lang="en">03 / 2D BEAM</span>',
  'bench.viewCavity': 'Resonator<span lang="en">04 / CAVITY</span>',
  'bench.zoom': '<svg class="icon" aria-hidden="true"><use href="#expand-icon"/></svg>Expand',
  'bench.guide': 'Start your first project ↗',
  'sample.cavity': "Ti:sapphire Z cavity",
  'sample.cavityNote': "800 nm · Stability and mode waists",
  'sample.chain': "Yb:YAG cavity and 4f relay",
  'sample.chainNote': "940 → 1030 nm · Pump, oscillator and imaging",
  'sample.download': "Project<svg class=\"icon\" aria-hidden=\"true\"><use href=\"#download-icon\"/></svg>",

  'bench.videos': 'Solver reels',
  'bench.thermal': 'Thermal stability',
  'bench.fresnel': 'Fresnel diffraction',
  'bench.pulse': 'Pulses & coatings',
  'bench.raman': 'Raman conversion',

  'agent.title': "The agent proposes. <span>The physics decides.</span>",
  'agent.desc': "Every conclusion traces back to a real solver receipt. Unverified figures are flagged, never marked complete. Weft Agent and external MCP clients share the exact same bench.",
  'agent.weft': "Autonomous Weft Agent: design, rank & audit",
  'agent.weftDesc': "Cropped live from the simulation workspace: Weft Agent plans constraints, runs the baseline, re-optimizes the 4f relay lens live on the 3D/2D bench, ranks variants deterministically, and passes independent physics & requirements review.",
  'agent.weftLink': "Weft Agent permissions & workspace ↗",
  'agent.mcp': "Connect external assistants via built-in MCP",
  'agent.mcpDesc': "Use the bundled <code>BeamWeft-MCP.exe</code> on Windows, or run <code>pip install beamweft</code> and <code>beamweft mcp install --viewer</code> on any OS to connect Claude Code, Antigravity, or Cursor. Recorded live from the frameless dark-field Live Viewer: an external AI agent assembles a 355 nm composite-crystal Q-switched THG laser, ignites the 3D four-wavelength cascade, optimizes pump &amp; OC curvature (UV output 0.746 → 1.71 W), and streams 2D stability maps and publication exports.",
  'agent.mcpLink': "Connect an external assistant ↗",

  'physics.title': "Every number <span>has a source.</span>",
  'physics.desc': "Inspect exact input conventions, validity limits, and reproducible verification scripts across paraxial, thermal, and nonlinear domains.",
  'pillar.buildTitle': 'Build',
  'pillar.buildDesc': 'Start from an empty optical table and place sources, crystals, and mirrors like physical hardware.',
  'pillar.solveTitle': 'Solve',
  'pillar.solveDesc': 'Run resonators, thermal lenses, Q-switching, nonlinear cascades, and full multi-stage chains in one project.',
  'pillar.verifyTitle': 'Verify',
  'pillar.verifyDesc': 'Cross-check models against lab data; every run records reproducible receipts and explicit model boundaries.',
  'physics.solvers': "Deterministic laser & optics studies ↗",
  'physics.cavity': 'Max normalized ABCD deviation ↗',
  'physics.matrix': 'Recomputed benchmark categories ↗',
  'physics.hene': 'HeNe holdout RMS radius error, camera X ↗',

  'dl.title': "Download <span>BeamWeft {{release.version}}</span>",
  'dl.desc': "Windows 10 / 11 x64 includes the offline desktop installer with Weft Agent and local MCP; macOS, Linux, and Windows users can also run <code>pip install beamweft</code> for the Headless CLI, 15-tool MCP, and Live 3D/2D Viewer.",
  'dl.pypi': "PyPI · <code>pip install beamweft</code> ↗",
  'dl.desktopDocs': "Installation and quickstart",
  'dl.desktopFoot': "Release notes and SHA-256 checksums ↗",

  // ── Homepage: Open Source & Community ───────────────────────────────────────
  'comm.title': "Open source <span>and research</span>",
  'comm.desc': "The physics engine, desktop and MCP bridge live in one repository. Share a minimal project with steps to reproduce an issue, or contribute measured data for verification.",
  'comm.r1Title': "BeamWeft source code",
  'comm.r1Desc': "Explore the optical bench, Weft Agent, 65 physics studies and their tests.",
  'comm.r2Title': "Issues and requests",
  'comm.r2Desc': "Check existing reports and discuss models, user interactions and external assistants.",
  'comm.r3Title': 'Independent Benchmarks',
  'comm.r3Desc': "Reproduce the cold-cavity, three-wave mixing, Q-switch energy balance and HeNe fitting tests.",
  'comm.cardTitle': 'Feedback &amp; Research Collaboration',
  'comm.cardLead': "Contact us to discuss optical models, experimental checks or research collaborations.",
  'comm.qrZoom': '<svg class="icon" aria-hidden="true"><use href="#expand-icon"/></svg>Zoom',
  'comm.badge': 'BeamWeft Open-Source Author',
  'comm.wecomTitle': 'WeChat / WeCom QR',
  'comm.wecomSub': 'Technical discussion, bug reports, experimental beam cross-checks, and academic or open-source collaboration.',
  'comm.emailLabel': 'Technical & Research Contact',
  'comm.copyEmail': '<svg class="icon" aria-hidden="true"><use href="#copy-icon"/></svg>Copy Email',

  'dialog.close': '<svg class="icon" aria-hidden="true"><use href="#close-icon"/></svg>Close',
  'dialog.reel': 'Live Reel',
  'dialog.cavity': 'Cavity',
  'dialog.qrTitle': 'BeamWeft Open-Source Community',
  'dialog.qrDesc': 'Scan via WeChat / WeCom for laser modeling discussion, bug feedback, or research collaboration—or open a <a href="https://github.com/Tundracally/BeamWeft/issues" target="_blank" rel="noreferrer">GitHub Issue</a> / email <a href="mailto:contact@beamweft.com">contact@beamweft.com</a>.',

  // ── Online Calculators (/tools/) ────────────────────────────────────────────
  'tools.crumb': 'Online Calculators',
  'tools.h1': 'Free Online Laser &amp; Optical Calculators',
  'tools.sub': "Calculate Gaussian focusing, two-mirror cavity stability, Treacy grating dispersion and nonlinear or Raman wavelengths in your browser. Explore multi-mirror thermal cavities, Q-switching, walk-off and multi-stage systems in BeamWeft.",
  'tools.tab1': '1. Gaussian Beam & Thin Lens',
  'tools.tab2': '2. Two-Mirror g₁g₂ Stability',
  'tools.tab3': '3. Treacy Grating GDD / TOD',
  'tools.tab4': '4. Nonlinear & Raman Wavelengths',
  'tools.gTitle': 'Gaussian Beam &amp; Thin-Lens Inputs',
  'tools.gWl': 'Wavelength λ (nm)',
  'tools.gM2': 'Beam Quality M²',
  'tools.gW0': 'Input Waist w₀ (mm)',
  'tools.gD1': 'Object Distance d₁ (waist to lens, mm)',
  'tools.gF': 'Thin-Lens Focal Length f (mm, negative = diverging)',
  'tools.gEqNote': 'Exact complex q-parameter ABCD propagation (with M² effective wavelength scaling).',
  'tools.gOutTitle': 'Live Propagation &amp; Focused Waist Profile',
  'tools.gOutFoot': 'Need thick lenses, Brewster crystals, thermal lensing, or multi-element folded trains? Drag and tune them live in <a href="/#downloads">BeamWeft Desktop</a> with full T/S caustic sweeps.',
  'tools.cTitle': 'Two-Mirror Standing-Wave Cavity',
  'tools.cWl': 'Laser Wavelength λ (nm)',
  'tools.cL': 'Total Cavity Length L (mm)',
  'tools.cR1': 'Mirror M1 ROC R₁ (mm, 0 = flat)',
  'tools.cR2': 'Mirror M2 ROC R₂ (mm, 0 = flat)',
  'tools.cEqNote': 'Convention: R &gt; 0 concave (towards cavity), R = 0 or ∞ flat, R &lt; 0 convex.',
  'tools.cOutTitle': 'Stability Criterion &amp; Fundamental Mode Radii',
  'tools.cOutFoot': 'For real high-power end-pumped resonators with thermal lensing and astigmatic folding, see our <a href="/kb/thermal-lensing-resonator/">38 W Thermal-Lensing Resonator Guide</a> or BeamWeft’s live 2D stability scanner.',
  'tools.tTitle': 'Treacy Parallel Grating Pair (Double-Pass)',
  'tools.tWl': 'Center Wavelength λ₀ (nm)',
  'tools.tN': 'Groove Density N (lines/mm)',
  'tools.tAoi': 'Incidence Angle θ_i (deg)',
  'tools.tSep': 'Perpendicular Separation G (mm)',
  'tools.tTau': 'Transform-Limited Pulse τ₀ (FWHM, fs)',
  'tools.tPass': 'Passes (standard compressor = 2)',
  'tools.tPass2': 'Double-pass (standard compressor)',
  'tools.tPass1': 'Single-pass',
  'tools.tEqNote': 'Exact Treacy (1969) analytical group-delay dispersion (GDD) and third-order dispersion (TOD).',
  'tools.tOutTitle': 'Diffraction Angle, Dispersion &amp; Stretched Duration',
  'tools.tOutFoot': 'For a full 120 fs stretcher → Ti:Sapphire amplifier → compressor CPA chain with residual higher-order dispersion, see our <a href="/kb/femtosecond-grating-cpa/">800 nm Grating CPA Guide</a>.',
  'tools.nTitle': 'Nonlinear Frequency Conversion / Raman Parameters',
  'tools.nProc': 'Nonlinear Optical Process',
  'tools.nShg': 'SHG (ω + ω → 2ω)',
  'tools.nSfg': 'SFG / THG (ω₁ + ω₂ → ω₃)',
  'tools.nDfg': 'DFG / OPA (ω_p − ω_s → ω_i)',
  'tools.nRaman': 'Stimulated Raman SRS (1/λ_s = 1/λ_p − Δν)',
  'tools.nWl1': 'Primary / Pump Wavelength λ₁ (nm)',
  'tools.nWl2': 'Second Wavelength λ₂ (nm)',
  'tools.nShift': 'Raman Shift Δν (cm⁻¹, KGW Nm=901 / Ng=767 / Diamond=1332 / YVO₄=890)',
  'tools.nEqNote': 'Based on photon energy conservation and the Manley–Rowe single-photon quantum limit.',
  'tools.nOutTitle': 'Output Wavelength, Photon Energy &amp; Quantum Limit',
  'tools.nOutFoot': 'For full crystal phase-matching cuts, d_eff, spatial walk-off, and 2D+1D conversion in LBO/BBO/BiBO/KTP/MgO:PPLN, see our <a href="/kb/355nm-lbo-thg/">355 nm LBO THG Guide</a> and <a href="/kb/kgw-raman-yellow-laser/">KGW Raman Guide</a>.',
  'tools.ctaTitle': 'Online calculators are just the start—simulate full laser systems in BeamWeft',
  'tools.ctaDesc': "Run 65 optics studies locally, including thermal-lens iteration, Q-switching, diffraction, coatings and ultrafast propagation. Use Weft Agent or connect an external assistant via MCP to adjust and review the same model.",
  'tools.ctaBtn1': "Download BeamWeft",
  'tools.ctaBtn2': 'View Verification Benchmarks',
  'tools.ctaBtn3': 'Copy Email contact@beamweft.com',
  'tools.qrCaption': 'WeChat / WeCom<br>Feedback &amp; Issues',

  // ── Verification Benchmarks (/benchmarks/) ──────────────────────────────────
  'bench.crumb': 'Verification Benchmarks',
  'bench.h1': 'Independent Physics Verification &amp; Accuracy Benchmarks',
  'bench.sub': 'The 12 BeamWeft 2.0.2 benchmarks cover independent comparisons, conservation laws, numerical convergence and held-out measurements. Results describe specific cases and do not measure instrument accuracy.',
  'bench.k1': 'Max normalized ABCD deviation',
  'bench.k2': 'DFG/OPA Manley–Rowe residual',
  'bench.k3': 'Passive Q-switch cycle energy residual',
  'bench.k4': '1st-order soliton 1 L_D shape error',
  'bench.k5val': '12',
  'bench.k5': 'Recomputed benchmarks',
  'bench.s1': '1. Benchmark results',
  'bench.s1p': 'Rounded values from the 2.0.2 source run on Windows x64 with CPython 3.14.3. The 2.0.1 file records a local audit with uncommitted fixes and does not describe the published package.',
  'bench.th1': 'Physics Domain / Benchmark',
  'bench.th2': 'Independent Reference / Conservation Law',
  'bench.th3': 'Result',
  'bench.th4': 'Metric and scope',
  'bench.r1c1': 'Paraxial ABCD cavities (standing, ring, thick lens, GRIN, Brewster)',
  'bench.r1c2': 'Open-source reZonator2 reference + analytical formulas',
  'bench.r1c4': 'Max normalized deviation across round-trip matrix, half-trace, mode radius and per-axis q',
  'bench.r2c1': 'Three-wave mixing DFG / OPA coupled equations',
  'bench.r2c2': 'Manley–Rowe photon-flux conservation',
  'bench.r2c4': 'Max relative residual of both photon-flux invariants with pump depletion',
  'bench.r3c1': 'Cr:YAG passively Q-switched laser dynamics',
  'bench.r3c2': 'Single-cycle energy balance & limit-cycle closure',
  'bench.r3c4': 'Relative energy residual per cycle',
  'bench.r4c1': 'GNLSE ultrashort 1st-order optical soliton propagation',
  'bench.r4c2': 'Analytical intensity sech²(t/T₀) after one dispersion length',
  'bench.r4c4': 'Maximum pulse-shape error normalized by peak power',
  'bench.r5c1': '38 W thermal cavities (plano-concave / concave-plano / V-folded)',
  'bench.r5c2': 'Thermal fixed-point iteration + LG basis refinement',
  'bench.r5c4': 'Relative M² change after basis refinement, in cavity order',
  'bench.r6c1': 'Multilayer coating transfer matrix (TMM)',
  'bench.r6c2': 'Independent <code>tmm</code> implementation',
  'bench.r6c4': 'Max absolute R/T deviation. Dispersion is checked separately.',
  'bench.r7c1': 'Experimental HeNe caustic holdout (12 train / 4 unseen stations)',
  'bench.r7c2': 'Lab-measured 2D camera second-moment radii (D4σ/2)',
  'bench.r7c4': 'RMS radius error on held-out planes, camera axes X and Y',
  'bench.r8c1': 'Cambridge Fourier-plane diffraction holdout',
  'bench.r8c2': 'Held-out camera image',
  'bench.r8c4': 'Pearson correlation of intensity patterns',
  'bench.r9c1': 'Parallel grating pair GDD',
  'bench.r9c2': 'Treacy formula',
  'bench.r9c4': 'Relative error in single-pass group delay dispersion',
  'bench.r10c1': 'Intracavity CW frequency doubling',
  'bench.r10c2': 'Saturated gain and loss balance',
  'bench.r10c4': 'Power balance residual at optimum coupling',
  'bench.r11c1': 'Singly resonant OPO',
  'bench.r11c2': 'Pump, signal and idler energy balance',
  'bench.r11c4': 'Relative external energy residual with subthreshold pumping',
  'bench.r12c1': 'Gires–Tournois etalon GDD',
  'bench.r12c2': 'Analytical second derivative of reflection phase',
  'bench.r12c4': 'Relative error in reflected group delay dispersion',
  'bench.s2': '2. Honest Physics Boundaries &amp; Refusal to Fabricate Unconverged Numbers',
  'bench.s2p': 'For these calculations, check model assumptions, sampling limits and convergence alongside numerical values.',
  'bench.l1': '<strong>No fake M² on hard-aperture truncation</strong>: An ideal hard aperture truncating nonzero amplitude mathematically diverges in angular second moment. The solver explicitly flags unconverged status with full basis-refinement diagnostics (<code>basis_edge_fraction</code>) and recommends soft-edge apodization or direct 2D diffraction.',
  'bench.l2': '<strong>Nonlinear spatial-frequency guardrails</strong>: During 2D+1D walk-off and strong pump depletion, if energy hits the grid boundary or spatial bandwidth exceeds paraxial sampling limits, the engine marks <code>partial</code> with exact stage-level expansion advice.',
  'bench.l3': '<strong>True crystal symmetry tensors</strong>: Monoclinic point-group-2 crystals such as BiBO project effective nonlinear tensors using exact crystallographic-to-dielectric frame rotations rather than orthorhombic shortcuts.',
  'bench.s3': '3. Objective Comparison with Mainstream Laser &amp; Optical Software',
  'bench.s3p': 'Different optical tools target different physics regimes—no single package solves everything. Below is an honest boundary comparison:',
  'bench.cth1': 'Software',
  'bench.cth2': 'Core Strengths',
  'bench.cth3': 'Typical Limitations',
  'bench.cth4': 'Best-Fit Use Cases',
  'bench.c1s': "65 optical studies, multi-stage <code>SystemChain</code>, 3D layout, 2D analysis, local calculations and shared projects for Weft Agent and external MCP clients",
  'bench.c1l': 'Focused on unfolded paraxial chains, radial/quasi-2D thermal physics, and 2D+1D scalar diffraction; does not include 3D CAD mechanical FEA stress',
  'bench.c1u': 'Solid-state, nonlinear & ultrafast laser system design, research labs, AI-assisted cavity & conversion optimization',
  'bench.c2s': 'Lightweight, open-source, intuitive cold-cavity ABCD matrix & 2D stability plots',
  'bench.c2l': 'No self-consistent thermal lensing fixed points, Q-switching, multi-stage nonlinear conversion, or ultrafast dispersion',
  'bench.c2u': 'Introductory cold-cavity ABCD modeling and quick resonator teaching checks',
  'bench.c3s': 'Mature 3D finite-element (FEA) thermal deformation and end-face bulging analysis',
  'bench.c3l': 'Expensive commercial license, dated UI, lacks multi-stage nonlinear/ultrafast chains and modern AI Agent interfaces',
  'bench.c3u': 'Ultra-high-power rod/slab 3D thermomechanical stress verification',
  'bench.c4s': 'Classic gold-standard tool for single-stage crystal phase-matching angles, walk-off, and acceptance bandwidths',
  'bench.c4l': 'Single-crystal stage only; does not couple upstream laser resonators, thermal lensing, or multi-stage chains',
  'bench.c4u': 'Rapid single-crystal phase-matching cut angle lookup',
  'bench.c5s': 'Expressive scripting language with rigorous photonics models',
  'bench.c5l': 'Steep script-first learning curve; no interactive visual freeform bench or native MCP protocol',
  'bench.c5u': 'Experienced fiber and solid-state laser specialists comfortable with pure scripting',
  'bench.c6s': 'Industry standard for imaging lens optimization, tolerancing, and non-sequential stray light',
  'bench.c6l': 'Not designed for closed laser resonators, Q-switch rate equations, or nonlinear pulse conversion chains',
  'bench.c6u': 'Imaging optics, beam expanders, scan lenses, and non-sequential illumination',
  'bench.s4': '4. Archived system examples',
  'bench.s4p': 'These historical system runs are separate from the 12 benchmarks above.',
  'bench.bth1': 'Multi-Stage Laser System',
  'bench.bth2': 'Nodes',
  'bench.bth3': 'Coupled Physics Chain &amp; Key Output',
  'bench.bth4': 'Status',
  'bench.b1n': '1064→532→355 nm UV THG System',
  'bench.b1k': '8 nodes',
  'bench.b1d': 'Folded active Q-switch 1064 nm (13.27 W) → LBO-I 12 mm → LBO-II 12 mm → <strong>354.67 nm: 709.7 µJ / 105.8 kW peak</strong>',
  'bench.b2n': '800 nm Femtosecond Grating CPA Chain',
  'bench.b2k': '10 nodes',
  'bench.b2d': '120 fs seed → chirped-mirror stretcher → Ti:Sapphire amp → 1200 line/mm grating compressor → <strong>3.000 nJ / 23.39 kW peak</strong>',
  'bench.b3n': '1064→1176.8 nm KGW Raman Chain',
  'bench.b3k': '7 nodes',
  'bench.b3d': 'Active Q-switch hot cavity → 20 mm KGW (901 cm⁻¹, E∥Nm) SRS conversion & 2D receiver spot',
  'bench.b4n': '1064 + 1550 → 3393 nm MgO:PPLN DFG',
  'bench.b4k': '8 nodes',
  'bench.b4d': '65 °C quasi-phase-matched (QPM) 15 mm MgO:PPLN difference-frequency generation at 3393.42 nm',
  'bench.b5n': '1064→355→266 nm Deep-UV 4HG Cascade',
  'bench.b5k': '10 nodes',
  'bench.b5d': '4-wavelength unified canvas with dual-stage BBO SFG cascade (including walk-off & spectator dispersion)',
  'bench.b6n': '1064 nm Passively Q-Switched Microchip MOPA',
  'bench.b6k': '6 nodes',
  'bench.b6d': 'Cr:YAG passive Q-switch microchip oscillator + single-pass stored-energy amp → <strong>1.965 µJ / 671.1 W peak</strong>',
  'bench.toc1': '1. Benchmark results',
  'bench.toc2': '2. Honest Physics Refusal Policy',
  'bench.toc3': '3. Software Comparison Matrix',
  'bench.toc4': '4. Archived system examples',
  'bench.rel1': '355 nm UV LBO THG Guide',
  'bench.rel2': '38 W Thermal-Lensing Cavity Guide',
  'bench.rel3': 'KGW Raman Yellow Laser Cascade',
  'bench.rel4': 'Free Online Optical Calculators',
  'bench.ctaTitle': 'Verify BeamWeft directly on your own laser data',
  'bench.ctaDesc': 'BeamWeft is 100% open source under Apache-2.0 with zero license gates. Download the Windows installer, audit the benchmarks repository on GitHub, or email <code>contact@beamweft.com</code> for experimental cross-checks and academic collaboration.',
  'bench.ctaBtn1': 'Download Desktop Free',
  'bench.ctaBtn2': 'Benchmarks and scripts ↗',
  'bench.ctaBtn3': 'Browse Knowledge Base',
  'bench.ctaBtn4': 'Open Online Calculators',
  'bench.qrCaption': 'WeChat / WeCom<br>Discussion &amp; Research',

  // ── Knowledge Base Hub (/kb/) ───────────────────────────────────────────────
  'kb.crumb': 'Knowledge Base',
  'kb.h1': 'Laser Physics &amp; Optical Simulation Knowledge Base',
  'kb.sub': 'Every worked engineering note and physics guide is computed directly by BeamWeft’s 65 double-precision deterministic solvers—complete with equations, validity limits, dark/light publication figures, and conservation checks.',
  'kb.p1': '100% Deterministic Solver Figures',
  'kb.p2': 'Bilingual Photonics Terminology',
  'kb.p3': 'Dark / Paper-White Reading Mode',
  'kb.sec1': 'Representative Worked Examples',
  'kb.sec1p': 'BeamWeft supports arbitrary wavelengths and topologies; these 4 end-to-end engineering notes span distinct physics regimes to illustrate workflows and numerical error bounds.',
  'kb.c1t': 'High-Power End-Pumped Thermal Lensing, Astigmatic Folded Stability Zones &amp; M² Convergence',
  'kb.c1p': 'Quantitative study of a 1030 nm Yb:YAG 14° folded cavity across f_th = 80–500 mm: T/S stability zones, crystal mode drift, and 38 W thermal spherical-aberration M² convergence (&lt; 0.5%).',
  'kb.c1f': 'Read guide & stability curves →',
  'kb.c2t': '800 nm Femtosecond Grating CPA: Treacy GDD/TOD Dispersion Matching Guide',
  'kb.c2p': 'From a 120 fs seed through 100-pass chirped-mirror stretching (+100,000 fs²), Ti:Sapphire Frantz–Nodvik amplification, and 1200 line/mm grating compression back to 121 fs / 23.39 kW peak.',
  'kb.c2f': 'Read guide & dispersion formulas →',
  'kb.c3t': '1064→1176.8 nm KGW Stimulated Raman Conversion &amp; 588.4 nm Yellow SHG Cascade',
  'kb.c3p': 'Covers KGW 901 cm⁻¹ (E∥Nm) SRS gain, pump depletion, 20 mm crystal mode matching, and downstream LBO-I yellow doubling with spectator dispersion and high-frequency grid diagnostics.',
  'kb.c3f': 'Read guide & cascade plots →',
  'kb.c4t': '1064→532→355 nm LBO UV THG Phase Matching, Spatial Walk-Off &amp; 2D Spot Chain',
  'kb.c4p': 'Worked nonlinear cascade example walking through an active Q-switched 1064 nm hot cavity → LBO-I SHG (532 nm) → LBO-II SFG (355 nm) with walk-off spot asymmetry and energy budget.',
  'kb.c4f': 'Read guide & computed figures →',
  'kb.sec2': 'Online Calculators &amp; Independent Verification',
  'kb.h1t': 'Free Online Optical &amp; Laser Calculators (Gaussian / g₁g₂ / Grating / Nonlinear)',
  'kb.h1p': 'Zero login, instant browser physics: live SVG thin-lens Gaussian envelope, two-mirror cavity stability diagram, Treacy grating GDD/TOD stretcher, and nonlinear/Raman quantum limits.',
  'kb.h1f': 'Launch free calculators →',
  'kb.h2t': 'Independent Verification &amp; Accuracy Benchmarks (reZonator / Manley–Rowe / HeNe Lab Fit)',
  'kb.h2p': 'Inspect 12 recomputed benchmarks and scripts, including reZonator2 comparisons, Manley–Rowe residuals, HeNe beam radii and held-out Cambridge diffraction data.',
  'kb.h2f': 'Inspect benchmarks & comparison →',
  'kb.h3t': "Connect Codex or Claude Code to BeamWeft via MCP",
  'kb.h3p': "Register the local bridge included with BeamWeft. Select the workspace and project, check the saved design and review results on the same bench.",
  'kb.h3f': "MCP setup and verification →",
  'kb.ctaTitle': 'Reproduce these chains or model your own laser system locally',
  'kb.ctaDesc': "BeamWeft is an open-source optical workbench for offline modeling and simulation. Use Weft Agent or connect an external assistant through the included MCP bridge.",
  'kb.ctaBtn1': "Download BeamWeft",
  'kb.ctaBtn2': 'Open Online Calculators',
  'kb.ctaBtn3': 'Copy Email contact@beamweft.com',
  'kb.qrCaption': 'WeChat / WeCom<br>Feedback &amp; Issues',
  'kb.footerBrand': '© 2026 Tundrak · BeamWeft Deterministic Laser &amp; Optical Physics Engine',
};

const PAGE_TITLES = {
  home: {
    zh: 'BeamWeft {{release.version}} · 开源激光与光学仿真工作台',
    en: 'BeamWeft {{release.version}} · Open-source laser and optical simulation',
    ja: 'BeamWeft {{release.version}} · オープンソースのレーザー・光学シミュレーション',
    de: 'BeamWeft {{release.version}} · Open-Source-Simulation für Laser und Optik',
  },
  tools: {
    zh: '免费在线光学与激光计算器（高斯光束 / 谐振腔稳区 / 光栅色散 / 非线性波长）· BeamWeft Tools',
    en: 'Free Online Laser & Optical Calculators (Gaussian / Cavity g₁g₂ / Grating GDD / Nonlinear) · BeamWeft',
    ja: '無料オンライン光学計算ツール · BeamWeft',
    de: 'Kostenlose Online-Rechner für Laser und Optik · BeamWeft',
  },
  benchmarks: {
    zh: '独立物理验证与精度基准白皮书 · BeamWeft Verification Benchmarks',
    en: 'Independent Physics Verification & Accuracy Benchmarks · BeamWeft',
    ja: '独立検証と数値精度のベンチマーク · BeamWeft',
    de: 'Unabhängige Prüfung und Genauigkeitsvergleiche · BeamWeft',
  },
  kb: {
    zh: '激光物理与光学仿真知识库 · BeamWeft Photonics Knowledge Base',
    en: 'Laser Physics & Optical Simulation Knowledge Base · BeamWeft',
    ja: 'レーザー物理・光学シミュレーションの技術解説 · BeamWeft',
    de: 'Wissensdatenbank für Laserphysik und optische Simulation · BeamWeft',
  },
};

// The Chinese source lives in each page. Only load a second dictionary on demand.
let dictionary = DICT;

async function loadDictionary(lang) {
  const loader = languages[lang].load;
  return loader ? (await loader()).default : DICT;
}

function syncSelector(picker) {
  const summary = picker.querySelector('summary');
  const locale = languages[currentLang];
  summary.lang = locale.tag;
  summary.textContent = locale.short;
  summary.setAttribute('aria-label', locale.menu + ' · ' + locale.label);
  for (const option of picker.querySelectorAll('[data-choice]')) {
    option.setAttribute('aria-pressed', String(option.dataset.choice === currentLang));
  }
}

function bindSelector(picker) {
  if (picker.dataset.bound) return;
  picker.dataset.bound = 'true';
  const summary = picker.querySelector('summary');
  const options = picker.querySelector('.lang-options');
  for (const [code, locale] of Object.entries(languages)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.choice = code;
    button.lang = locale.tag;
    button.textContent = locale.label;
    button.addEventListener('click', () => {
      picker.open = false;
      summary.focus();
      setLang(code);
    });
    options.append(button);
  }
  summary.addEventListener('click', () => document.querySelector('[data-menu-toggle][aria-expanded="true"]')?.click());
  document.addEventListener('click', event => {
    if (!picker.contains(event.target)) picker.open = false;
  });
  picker.addEventListener('keydown', event => {
    if (event.key === 'Escape' && picker.open) {
      picker.open = false;
      summary.focus();
    }
  });
  picker.addEventListener('focusout', event => {
    if (event.relatedTarget && !picker.contains(event.relatedTarget)) picker.open = false;
  });
  picker.hidden = false;
}

// Carry the language in ordinary links, including when browser storage is disabled.
// The documentation has separate English and Chinese editions.
function syncLinks() {
  for (const a of document.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || a.hasAttribute('download')) continue;
    const url = new URL(href, document.baseURI);
    if (url.origin !== location.origin) continue;
    const docs = url.pathname.startsWith('/docs/');
    if (!docs && !['/', '/kb/', '/benchmarks/', '/tools/'].includes(url.pathname)) continue;
    if (currentLang === 'zh' && !url.searchParams.has('lang')) continue;
    url.searchParams.set('lang', docs && currentLang !== 'zh' ? 'en' : currentLang);
    a.href = url.href;
  }
}

export function applyTranslations() {
  document.documentElement.lang = languages[currentLang].tag;
  document.documentElement.dataset.lang = currentLang;
  const page = document.body?.dataset.page;
  const title = PAGE_TITLES[page];
  if (title) document.title = title[currentLang];
  for (const el of document.querySelectorAll('[data-i18n], [data-i18n-html]')) {
    const html = el.hasAttribute('data-i18n-html');
    const prop = html ? 'innerHTML' : 'textContent';
    if (!originals.has(el)) originals.set(el, el[prop]);
    const key = el.dataset.i18nHtml ?? el.dataset.i18n;
    const original = originals.get(el);
    const value = currentLang === 'zh' ? original : dictionary[key] ?? DICT[key] ?? original;
    if (el[prop] !== value) el[prop] = value;
  }
  const descKey = {home: 'home.desc', kb: 'kb.sub', tools: 'tools.sub', benchmarks: 'bench.sub'}[page];
  const desc = document.querySelector(`[data-i18n="${descKey}"], [data-i18n-html="${descKey}"]`);
  const meta = document.querySelector('meta[name="description"]');
  if (meta && desc) {
    if (!originals.has(meta)) originals.set(meta, meta.content);
    meta.content = currentLang === 'zh' ? originals.get(meta) : desc.textContent.trim();
  }
  const labels = {
    '#primary-nav, .kb-nav': t('主导航', 'Main navigation', 'メインナビゲーション', 'Hauptnavigation'),
    '.beam-rail': t('光学章节', 'Optical chapters', '光学の章', 'Optikkapitel'),
    '[data-beam-hud]': t('实时光学参数', 'Optical readouts', '光学パラメーター', 'Optische Messwerte'),
    '.calc-tabs': t('选择计算器', 'Select calculator', '計算ツールを選択', 'Rechner auswählen'),
    '.views': t('工作台视图', 'Workbench views', '表示を選択', 'Ansichten'),
    '.kb-toc': t('本页目录', 'On this page', 'このページの目次', 'Auf dieser Seite'),
    '[data-enlarge-qr]': t('放大微信二维码', 'Enlarge WeChat QR code', 'WeChat QR コードを拡大', 'WeChat-QR-Code vergrößern'),
    '#hero-title': document.title,
  };
  for (const [selector, label] of Object.entries(labels)) {
    document.querySelector(selector)?.setAttribute('aria-label', label);
  }
  for (const picker of document.querySelectorAll('[data-language-picker]')) syncSelector(picker);
  syncLinks();
}

function replaceLang(lang) {
  const url = new URL(location.href);
  url.searchParams.set('lang', lang);
  try { history.replaceState(history.state, '', url); } catch {}
}

export async function setLang(next, { persist = true, updateUrl = true } = {}) {
  const lang = normalize(next);
  if (!lang) return;
  const request = ++revision;
  let loaded;
  try {
    loaded = await loadDictionary(lang);
  } catch (error) {
    console.warn('Language pack unavailable', lang, error);
    if (request === revision) return setLang('en', { persist: false, updateUrl });
    return;
  }
  if (request !== revision) return;
  currentLang = lang;
  dictionary = loaded;
  if (persist) {
    try { localStorage.setItem(STORAGE_KEY, lang); } catch {}
  }
  if (updateUrl) replaceLang(lang);
  applyTranslations();
  window.dispatchEvent(new CustomEvent('beamweft:lang', { detail: { lang } }));
}

export function initI18n() {
  for (const picker of document.querySelectorAll('[data-language-picker]')) bindSelector(picker);
  applyTranslations();
  window.dispatchEvent(new CustomEvent('beamweft:lang', { detail: { lang: currentLang } }));
}

if (typeof document !== 'undefined') {
  if (languages[currentLang].load) {
    try { dictionary = await loadDictionary(currentLang); }
    catch (error) {
      console.warn('Language pack unavailable', currentLang, error);
      currentLang = 'en';
    }
  }
  const requested = new URLSearchParams(location.search).get('lang');
  if (requested !== null && requested !== currentLang) replaceLang(currentLang);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initI18n, { once: true });
  else initI18n();
}
