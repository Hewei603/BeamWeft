import { t } from './i18n.js';

const motion = document.querySelector('[data-motion]');
const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
let paused = false;
try { paused = localStorage.getItem('beamweft-motion') === 'off'; } catch {}
function applyMotion() {
  const off = paused || preference.matches;
  document.documentElement.dataset.motion = off ? 'off' : 'on';
  motion.setAttribute('aria-pressed', String(off));
  motion.querySelector('span').textContent = preference.matches
    ? t('已跟随系统减少动效', 'Reduced motion', '動きを抑制', 'Bewegung reduziert')
    : paused ? t('恢复动效', 'Resume', '再開', 'Fortsetzen') : t('暂停动效', 'Pause', '一時停止', 'Pause');
  motion.querySelector('use').setAttribute('href', off ? '#play-icon' : '#pause-icon');
  motion.disabled = preference.matches;
  motion.title = motion.querySelector('span').textContent;
  window.dispatchEvent(new CustomEvent('beamweft:motion', {detail:{enabled:!off}}));
}
motion.addEventListener('click', () => {
  paused = !paused;
  try { localStorage.setItem('beamweft-motion', paused ? 'off' : 'on'); } catch {}
  applyMotion();
});
preference.addEventListener('change', applyMotion);
motion.hidden = false;
applyMotion();
// Some browsers execute the scene's DOMContentLoaded hook after deferred modules.
if (document.readyState !== 'complete') window.addEventListener('load', applyMotion, {once:true});

const views = {
  'bench-loop': {
    kind: 'video',
    src: './assets/workbench-2/bench-loop.mp4',
    poster: './assets/workbench-2/bench-loop.webp',
    badge: 'REAL WORKSPACE · 3D / 2D',
    zh: 'BeamWeft 2.0.1 仿真工作区实录：在 3D 光学面包板上旋转检视 940 nm 泵浦与 Yb:YAG 折叠腔，切入 2D 光路与接收面光斑。',
    en: 'Recorded live from BeamWeft 2.0.1: orbit the 3D 940 nm pump and Yb:YAG folded cavity, then switch to 2D beam envelopes and receiver spot maps.',
    ja: "BeamWeft 2.0.1 の操作動画。940 nm 励起光源と Yb:YAG 折り返し共振器を 3D で確認し、2D のビーム包絡線と受光面のスポット分布に切り替えます。",
    de: "In BeamWeft 2.0.1 den 940-nm-Pumplaser und den gefalteten Yb:YAG-Resonator in 3D drehen, dann in 2D die Strahlenhüllkurve und das Strahlprofil am Detektor prüfen.",
  },
  'weft-agent-demo': {
    kind: 'video',
    src: './assets/workbench-2/weft-agent-demo.mp4',
    poster: './assets/workbench-2/weft-agent-demo.webp',
    badge: 'WEFT AGENT · AUTONOMOUS RUN',
    zh: 'Weft Agent 自主优化 4f 中继实录（裁剪仿真工作区）：规划目标、运行基线、联动 3D/2D 修改透镜焦距、指标排名并通过独立物理与需求双审。',
    en: 'Cropped live workspace: Weft Agent plans constraints, runs baseline & 0.65× demagnifying relay candidates live on the 3D/2D bench, ranks metrics, and passes independent dual review.',
    ja: "Weft Agent が 4f リレーの設計条件を整理し、基準系と倍率 0.65 倍の候補を 3D・2D で評価します。指標で順位を付け、物理と要件の両面から検証します。",
    de: "Weft Agent prüft die Ausgangskonfiguration und Varianten einer 4f-Abbildung mit 0,65-facher Verkleinerung in 3D und 2D. Anschließend bewertet er die Varianten und lässt Physik und Anforderungen getrennt prüfen.",
  },
  'system-3d': {
    kind: 'image',
    src: './assets/workbench-2/system-3d.png',
    badge: '3D OPTICAL TABLE',
    zh: '检查 940 nm 泵浦与 Yb:YAG 折叠腔。1030 nm 连续输出，顶部能量对应 1 ns 窗。',
    en: 'Inspect the 940 nm pump and 1030 nm Yb:YAG laser. CW energy is integrated over 1 ns.',
    ja: "940 nm 励起光源と 1030 nm の Yb:YAG レーザーを確認します。連続発振時のエネルギーは 1 ns 間の積分値です。",
    de: "940-nm-Pumpquelle und Yb:YAG-Laser bei 1030 nm. Die Energie im Dauerstrichbetrieb ist über 1 ns integriert.",
  },
  'system-2d': {
    kind: 'image',
    src: './assets/workbench-2/system-2d.png',
    badge: '2D BEAM ENVELOPE',
    zh: '对照近场和 4f 中继像面。连续输出约 3.58 W，顶部能量按 1 ns 时间窗积分。',
    en: 'Compare the near field with the 4f image. CW output is 3.58 W. Header energy covers a 1 ns window.',
    ja: "近視野像と 4f リレーの像面を比較します。連続出力は約 3.58 W。上部のエネルギー表示は 1 ns 間の積分値です。",
    de: "Nahfeld und Bildebene des 4f-Systems vergleichen. Die Dauerstrichleistung beträgt etwa 3,58 W. Die Energieanzeige bezieht sich auf 1 ns.",
  },
  cavity: {
    kind: 'image',
    src: './assets/workbench-2/cavity.png',
    badge: 'RESONATOR MODE',
    zh: '单独计算 800 nm 钛宝石四镜 Z 形腔的稳定性与束腰，无需搭建泵浦段。',
    en: 'Check stability and waist size in a four-mirror, 800 nm Ti:sapphire Z cavity without a pump model.',
    ja: "励起部をモデル化せずに、800 nm のチタンサファイアレーザー用 Z 型 4 ミラー共振器の安定性とビームウエストを計算します。",
    de: "Stabilität und Strahltaille eines Z-Resonators mit vier Spiegeln für einen Ti:Saphir-Laser bei 800 nm ohne Pumpmodell berechnen.",
  },
  'shared-mcp': {
    kind: 'video',
    src: './assets/workbench-2/headless-mcp-demo.mp4',
    poster: './assets/workbench-2/headless-mcp-demo.webp',
    badge: 'HEADLESS MCP · LIVE VIEWER',
    zh: '外部 AI 助手通过 BeamWeft Headless MCP 实时驱动深空暗房 Live Viewer：自主装配 355 nm 复合晶体三倍频激光器、3D 级联点火、25→34 W 寻优（354.7 nm 0.746 → 1.71 W）、2D 光斑-z 与 2D 稳定区图实时呈现。',
    en: 'An external AI assistant drives BeamWeft Headless Live Viewer over MCP: assembling a 355 nm composite-crystal THG laser, igniting the 3D four-wavelength cascade, optimizing 25→34 W (354.7 nm 0.746 → 1.71 W), and streaming 2D w(z) profiles & 2D stability maps.',
    ja: "外部 AI アシスタントが BeamWeft Headless MCP で Live Viewer をリアルタイム制御し、355 nm 複合結晶レーザーの自動構築・3D 点火・25→34 W 最適化（354.7 nm 0.746 → 1.71 W）・2D 安定領域マップ表示までを一貫実行します。",
    de: "Ein externer KI-Assistent steuert den BeamWeft Headless Live Viewer per MCP: Aufbau eines 355-nm-Verbundkristall-Lasers, 3D-Kaskadenzündung, Optimierung von 25 auf 34 W (354,7 nm: 0,746 → 1,71 W) sowie 2D-Strahlprofile und 2D-Stabilitätskarten.",
  },
  'demo-thermal': {
    kind: 'video',
    src: './assets/demo-thermal.mp4',
    poster: './assets/demo-thermal.webp',
    badge: 'SOLVER · THERMAL CAVITY',
    zh: '1030 nm Yb:YAG 折叠热腔随热焦距扫描的 T/S 像散光束包络与 2D 稳定区实时演化。',
    en: 'Real-time T/S astigmatic envelopes and 2D thermal stability scan of a 1030 nm Yb:YAG folded cavity.',
    ja: "1030 nm の Yb:YAG 折り返し共振器で熱レンズの焦点距離を掃引し、T/S 面のビーム包絡線と 2D 安定領域を表示します。",
    de: "T/S-Strahlenhüllkurven und zweidimensionaler Stabilitätsbereich eines gefalteten Yb:YAG-Resonators bei 1030 nm mit variabler thermischer Brennweite.",
  },
  'demo-fresnel': {
    kind: 'video',
    src: './assets/demo-fresnel.mp4',
    poster: './assets/demo-fresnel.webp',
    badge: 'SOLVER · 2D FRESNEL FFT',
    zh: '二维标量菲涅耳衍射光场演化：硬边光阑近场波纹与远场艾里衍射环。',
    en: '2D scalar Fresnel FFT diffraction through a hard aperture from near-field ripples to far-field Airy rings.',
    ja: "開口端による 2D フレネル回折を FFT で計算し、近視野の縞から遠視野のエアリーリングまでを表示します。",
    de: "Zweidimensionale Fresnel-Beugung an einer scharf begrenzten Blende mittels FFT, von den Nahfeldstreifen bis zu den Airy-Ringen im Fernfeld.",
  },
  'demo-pulse-tmm': {
    kind: 'video',
    src: './assets/demo-pulse-tmm.mp4',
    poster: './assets/demo-pulse-tmm.webp',
    badge: 'SOLVER · Q-SWITCH & TMM',
    zh: '主被动调 Q 脉冲动力学与多层介质膜 TMM 偏振反射/群延迟色散联合求解演示。',
    en: 'Q-switched pulse kinetics paired with multilayer thin-film TMM reflectance and GDD dispersion.',
    ja: "Q スイッチパルスの時間変化と、誘電体多層膜の反射率・群遅延分散を伝達行列法で解析した例です。",
    de: "Dynamik gütegeschalteter Pulse sowie Reflexionsgrad und Gruppenlaufzeitdispersion dielektrischer Mehrschichten nach der Transfermatrixmethode.",
  },
  'demo-raman': {
    kind: 'video',
    src: './assets/demo-raman.mp4',
    poster: './assets/demo-raman.webp',
    badge: 'SOLVER · RAMAN CASCADE',
    zh: '1064 → 1176.8 nm KGW 受激拉曼转换与多级系统链全流程演示。',
    en: '1064 → 1176.8 nm KGW stimulated Raman scattering and multi-stage SystemChain cascade.',
    ja: "KGW の誘導ラマン散乱による 1064 → 1176.8 nm の波長変換と多段の光学系を表示します。",
    de: "Stimulierte Raman-Streuung in KGW von 1064 auf 1176,8 nm und die nachfolgenden Stufen der Systemkette.",
  },
};
const buttons = [...document.querySelectorAll('[data-view]')];
const previews = [...document.querySelectorAll('[data-zoom-view]')];
const image = document.querySelector('[data-work-image]');
const workVideo = document.querySelector('[data-work-video]');
const workBadge = document.querySelector('[data-work-badge]');
const caption = document.querySelector('[data-caption]');
const full = document.querySelector('[data-enlarge]');
const dialog = document.querySelector('.lightbox');
const expanded = dialog.querySelector('[data-light-image]');
const expandedVideo = dialog.querySelector('[data-light-video]');
const lightViews = [...dialog.querySelectorAll('[data-light-view]')];
let selected = buttons[0];
let enlargedView;
let resumeExpanded = false;
const canAutoplay = () => !paused && !preference.matches && !document.hidden;

function updateMedia(key) {
  const item = views[key] || views['bench-loop'];
  const text = t(item.zh, item.en, item.ja, item.de);
  const originalLink = expanded.parentElement;
  if (item.kind === 'video' && expandedVideo) {
    originalLink.hidden = true;
    expandedVideo.hidden = false;
    expandedVideo.setAttribute('aria-label', text);
    if (!dialog.open || enlargedView !== key) {
      resumeExpanded = false;
      if (expandedVideo.getAttribute('src') !== item.src) {
        expandedVideo.src = item.src;
        if (item.poster) expandedVideo.poster = item.poster;
      } else if (expandedVideo.currentTime) {
        expandedVideo.currentTime = 0;
      }
      if (canAutoplay()) expandedVideo.play().catch(() => {});
    }
  } else {
    if (expandedVideo) {
      expandedVideo.pause();
      expandedVideo.hidden = true;
    }
    originalLink.hidden = false;
    expanded.src = item.src;
    expanded.alt = text;
    originalLink.href = item.src;
    originalLink.title = t('打开原图', 'Open full resolution', '原寸で開く', 'In Originalgröße öffnen');
  }
  dialog.querySelector('[data-light-caption]').textContent = text;
  for (const button of lightViews) {
    button.setAttribute('aria-pressed', String(button.dataset.lightView === key));
  }
  enlargedView = key;
}

function syncView() {
  const key = selected.dataset.view;
  const item = views[key] || views['bench-loop'];
  const text = t(item.zh, item.en, item.ja, item.de);
  buttons.forEach(btn => btn.setAttribute('aria-pressed', String(btn === selected)));
  if (workBadge && item.badge) {
    workBadge.innerHTML = '<i></i>' + item.badge;
  }
  if (item.kind === 'video' && workVideo) {
    image.hidden = true;
    workVideo.hidden = false;
    workVideo.setAttribute('aria-label', text);
    if (item.poster) workVideo.poster = item.poster;
  } else {
    if (workVideo) {
      workVideo.pause();
      workVideo.hidden = true;
    }
    image.hidden = false;
    if (image.getAttribute('src') !== item.src) image.src = item.src;
    image.alt = text;
  }
  full.href = item.src;
  syncInlineVideos();
  full.setAttribute('aria-label', t('放大查看。', 'Expand. ', '拡大表示。', 'Vergrößern. ') + text);
  caption.textContent = text;
  for (const preview of previews) {
    const pItem = views[preview.dataset.zoomView];
    if (!pItem) continue;
    const description = t(pItem.zh, pItem.en, pItem.ja, pItem.de);
    preview.querySelector('video')?.setAttribute('aria-label', description);
    const imgEl = preview.querySelector('img');
    if (imgEl) imgEl.alt = description;
    preview.setAttribute('aria-label', t('放大查看。', 'Expand. ', '拡大表示。', 'Vergrößern. ') + description);
  }
  if (dialog.open) updateMedia(enlargedView);
}

function navigateView(event) {
  if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const step = ['ArrowRight','ArrowDown'].includes(event.key) ? 1 : -1;
  if (dialog.open) {
    const index = lightViews.findIndex(button => button.dataset.lightView === enlargedView);
    const next = lightViews[((index < 0 ? 0 : index) + step + lightViews.length) % lightViews.length];
    updateMedia(next.dataset.lightView);
    if (event.target.hasAttribute('data-light-view')) next.focus();
    return;
  }
  selected = buttons[(buttons.indexOf(selected) + step + buttons.length) % buttons.length];
  syncView();
  selected.focus();
}

document.querySelector('.views').hidden = false;
window.addEventListener('beamweft:lang', () => {
  applyMotion();
  syncView();
});
// Observe the links so switching between an image and a video keeps the same viewport state.
const inlineVideos = [...document.querySelectorAll('.screen-link video')];
const nearby = new Set();
const onscreen = new Set();
function syncInlineVideos() {
  const enabled = canAutoplay() && !dialog.open;
  for (const vid of inlineVideos) {
    const link = vid.parentElement;
    const active = enabled && !vid.hidden;
    const visible = onscreen.has(link);
    if (active && (nearby.has(link) || visible) && vid.src !== link.href) {
      vid.preload = 'metadata';
      vid.src = link.href;
    }
    if (!active || !visible) {
      if (!vid.paused) vid.pause();
    } else if (vid.paused) {
      vid.muted = true;
      vid.play().catch(() => {});
    }
  }
}
if ('IntersectionObserver' in window) {
  for (const [targets, margin] of [[nearby, 320], [onscreen, 0]]) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) targets.add(entry.target);
        else targets.delete(entry.target);
      }
      syncInlineVideos();
    }, { rootMargin: `${margin}px 0px` });
    for (const vid of inlineVideos) observer.observe(vid.parentElement);
  }
}
function syncVideoPlayback() {
  syncInlineVideos();
  if (!dialog.open || expandedVideo.hidden) return;
  if (!canAutoplay() && !expandedVideo.paused) {
    resumeExpanded = true;
    expandedVideo.pause();
  } else if (canAutoplay() && resumeExpanded) {
    resumeExpanded = false;
    expandedVideo.play().catch(() => {});
  }
}
window.addEventListener('beamweft:motion', syncVideoPlayback);
document.addEventListener('visibilitychange', syncVideoPlayback);
syncView();
for (const button of buttons) {
  button.addEventListener('click', () => {
    selected = button;
    syncView();
  });
  button.addEventListener('keydown', navigateView);
}
for (const trigger of [full, ...previews]) {
  trigger.addEventListener('click', event => {
    if (!dialog.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    updateMedia(trigger.dataset.zoomView || selected.dataset.view);
    dialog.showModal();
    syncInlineVideos();
  });
}
dialog.addEventListener('keydown', navigateView);
dialog.addEventListener('close', () => {
  if (expandedVideo) expandedVideo.pause();
  syncInlineVideos();
});
for (const button of lightViews) {
  button.addEventListener('click', () => updateMedia(button.dataset.lightView));
}
dialog.querySelector('.dialog-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});

const toast = document.querySelector('[data-copy-toast]');
let toastTimer;
function showToast(msg) {
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = msg;
  toastTimer = setTimeout(() => { toast.textContent = ''; }, 2600);
}
for (const btn of document.querySelectorAll('[data-copy-email]')) {
  btn.addEventListener('click', async () => {
    const email = btn.dataset.copyEmail || 'contact@beamweft.com';
    try {
      await navigator.clipboard.writeText(email);
      showToast(t('已复制官方邮箱：', 'Copied email: ', 'メールアドレスをコピーしました。', 'E-Mail-Adresse kopiert. ') + email);
    } catch {
      window.prompt(t('请复制 BeamWeft 官方邮箱：', 'Copy BeamWeft email:', 'アドレスをコピーしてください', 'E-Mail-Adresse kopieren'), email);
    }
  });
}
const qrDialog = document.querySelector('.qr-dialog');
const qrTrigger = document.querySelector('[data-enlarge-qr]');
if (qrDialog && qrTrigger) {
  qrTrigger.addEventListener('click', () => {
    if (typeof qrDialog.showModal === 'function') qrDialog.showModal();
    else qrDialog.setAttribute('open', '');
  });
  qrDialog.querySelector('button')?.addEventListener('click', () => qrDialog.close());
  qrDialog.addEventListener('click', event => {
    if (event.target !== qrDialog) return;
    const bounds = qrDialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) qrDialog.close();
  });
}

const topHeader = document.querySelector('.top');
const menuToggle = document.querySelector('[data-menu-toggle]');
const primaryNav = document.getElementById('primary-nav');
if (topHeader && menuToggle && primaryNav) {
  const setMenuOpen = open => {
    topHeader.toggleAttribute('data-nav-open', open);
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.setAttribute('aria-label', open ? t('关闭导航菜单', 'Close navigation menu', 'メニューを閉じる', 'Menü schließen') : t('展开导航菜单', 'Open navigation menu', 'メニューを開く', 'Menü öffnen'));
    const useEl = menuToggle.querySelector('use');
    if (useEl) useEl.setAttribute('href', open ? '#close-icon' : '#menu-icon');
  };
  menuToggle.addEventListener('click', () => setMenuOpen(!topHeader.hasAttribute('data-nav-open')));
  setMenuOpen(false);
  window.addEventListener('beamweft:lang', () => setMenuOpen(false));
  primaryNav.addEventListener('click', event => {
    if (event.target.closest('a')) setMenuOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && topHeader.hasAttribute('data-nav-open')) {
      setMenuOpen(false);
      menuToggle.focus();
    }
  });
  document.addEventListener('click', event => {
    if (topHeader.hasAttribute('data-nav-open') && !topHeader.contains(event.target)) setMenuOpen(false);
  });
  window.matchMedia('(min-width: 961px)').addEventListener('change', event => {
    if (event.matches) setMenuOpen(false);
  });
}
