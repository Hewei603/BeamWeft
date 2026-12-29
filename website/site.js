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
    ? t('已跟随系统减少动效', 'Reduced motion')
    : paused ? t('恢复动效', 'Resume') : t('暂停动效', 'Pause');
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
    zh: 'BeamWeft 2.0.0 仿真工作区实录：在 3D 光学面包板上旋转检视 940 nm 泵浦与 Yb:YAG 折叠腔，切入 2D 光路与接收面光斑。',
    en: 'Recorded live from BeamWeft 2.0.0: orbit the 3D 940 nm pump and Yb:YAG folded cavity, then switch to 2D beam envelopes and receiver spot maps.',
  },
  'weft-agent-demo': {
    kind: 'video',
    src: './assets/workbench-2/weft-agent-demo.mp4',
    poster: './assets/workbench-2/weft-agent-demo.webp',
    badge: 'WEFT AGENT · AUTONOMOUS RUN',
    zh: 'Weft Agent 自主优化 4f 中继实录（裁剪仿真工作区）：规划目标、运行基线、联动 3D/2D 修改透镜焦距、指标排名并通过独立物理与需求双审。',
    en: 'Cropped live workspace: Weft Agent plans constraints, runs baseline & 0.65× demagnifying relay candidates live on the 3D/2D bench, ranks metrics, and passes independent dual review.',
  },
  'system-3d': {
    kind: 'image',
    src: './assets/workbench-2/system-3d.png',
    badge: '3D OPTICAL TABLE',
    zh: '检查 940 nm 泵浦与 Yb:YAG 折叠腔。1030 nm 连续输出，顶部能量对应 1 ns 窗。',
    en: 'Inspect the 940 nm pump and 1030 nm Yb:YAG laser. CW energy is integrated over 1 ns.',
  },
  'system-2d': {
    kind: 'image',
    src: './assets/workbench-2/system-2d.png',
    badge: '2D BEAM ENVELOPE',
    zh: '对照近场和 4f 中继像面。连续输出约 3.58 W，顶部能量按 1 ns 时间窗积分。',
    en: 'Compare the near field with the 4f image. CW output is 3.58 W. Header energy covers a 1 ns window.',
  },
  cavity: {
    kind: 'image',
    src: './assets/workbench-2/cavity.png',
    badge: 'RESONATOR MODE',
    zh: '单独计算 800 nm 钛宝石四镜 Z 形腔的稳定性与束腰，无需搭建泵浦段。',
    en: 'Check stability and waist size in a four-mirror, 800 nm Ti:sapphire Z cavity without a pump model.',
  },
  'shared-mcp': {
    kind: 'image',
    src: './assets/workbench-2/shared-mcp.png',
    badge: 'LOCAL MCP · LIVE FOLLOW',
    zh: '外部助手通过随桌面版安装的 BeamWeft-MCP.exe 将第二片透镜焦距从 102 mm 改为 100 mm，画布实时跟拍高亮。',
    en: 'An external assistant uses the included BeamWeft-MCP.exe to change the second lens focal length from 102 mm to 100 mm with live 3D focus tracking.',
  },
  'demo-thermal': {
    kind: 'video',
    src: './assets/demo-thermal.mp4',
    poster: './assets/demo-thermal.webp',
    badge: 'SOLVER · THERMAL CAVITY',
    zh: '1030 nm Yb:YAG 折叠热腔随热焦距扫描的 T/S 像散光束包络与 2D 稳定区实时演化。',
    en: 'Real-time T/S astigmatic envelopes and 2D thermal stability scan of a 1030 nm Yb:YAG folded cavity.',
  },
  'demo-fresnel': {
    kind: 'video',
    src: './assets/demo-fresnel.mp4',
    poster: './assets/demo-fresnel.webp',
    badge: 'SOLVER · 2D FRESNEL FFT',
    zh: '二维标量菲涅耳衍射光场演化：硬边光阑近场波纹与远场艾里衍射环。',
    en: '2D scalar Fresnel FFT diffraction through a hard aperture from near-field ripples to far-field Airy rings.',
  },
  'demo-pulse-tmm': {
    kind: 'video',
    src: './assets/demo-pulse-tmm.mp4',
    poster: './assets/demo-pulse-tmm.webp',
    badge: 'SOLVER · Q-SWITCH & TMM',
    zh: '主被动调 Q 脉冲动力学与多层介质膜 TMM 偏振反射/群延迟色散联合求解演示。',
    en: 'Q-switched pulse kinetics paired with multilayer thin-film TMM reflectance and GDD dispersion.',
  },
  'demo-raman': {
    kind: 'video',
    src: './assets/demo-raman.mp4',
    poster: './assets/demo-raman.webp',
    badge: 'SOLVER · RAMAN CASCADE',
    zh: '1064 → 1176.8 nm KGW 受激拉曼转换与多级系统链全流程演示。',
    en: '1064 → 1176.8 nm KGW stimulated Raman scattering and multi-stage SystemChain cascade.',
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

function updateMedia(key) {
  const item = views[key] || views['bench-loop'];
  const text = t(item.zh, item.en);
  const originalLink = expanded.parentElement;
  if (item.kind === 'video' && expandedVideo) {
    originalLink.hidden = true;
    expandedVideo.hidden = false;
    if (expandedVideo.getAttribute('src') !== item.src) {
      expandedVideo.src = item.src;
      if (item.poster) expandedVideo.poster = item.poster;
    }
    expandedVideo.currentTime = 0;
    expandedVideo.play().catch(() => {});
  } else {
    if (expandedVideo) {
      expandedVideo.pause();
      expandedVideo.hidden = true;
    }
    originalLink.hidden = false;
    expanded.src = item.src;
    expanded.alt = text;
    originalLink.href = item.src;
    originalLink.title = t('打开原图', 'Open full resolution');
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
  const text = t(item.zh, item.en);
  buttons.forEach(btn => btn.setAttribute('aria-pressed', String(btn === selected)));
  if (workBadge && item.badge) {
    workBadge.innerHTML = '<i></i>' + item.badge;
  }
  if (item.kind === 'video' && workVideo) {
    image.hidden = true;
    workVideo.hidden = false;
    workVideo.muted = true;
    workVideo.defaultMuted = true;
    workVideo.playsInline = true;
    workVideo.loop = true;
    if (workVideo.getAttribute('src') !== item.src) {
      workVideo.src = item.src;
      if (item.poster) workVideo.poster = item.poster;
      workVideo.load();
    }
    if (!paused) workVideo.play().catch(() => {});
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
  full.setAttribute('aria-label', t('放大查看。', 'Expand. ') + text);
  caption.textContent = text;
  for (const preview of previews) {
    const pItem = views[preview.dataset.zoomView];
    if (!pItem) continue;
    const description = t(pItem.zh, pItem.en);
    const imgEl = preview.querySelector('img');
    if (imgEl) imgEl.alt = description;
    preview.setAttribute('aria-label', t('放大查看。', 'Expand. ') + description);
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
function primeVideo(vid) {
  vid.muted = true;
  vid.defaultMuted = true;
  vid.playsInline = true;
  vid.loop = true;
  const kick = () => {
    if (!paused && !vid.hidden && vid.paused) {
      vid.play().catch(() => {});
    }
  };
  vid.addEventListener('loadeddata', kick);
  vid.addEventListener('canplay', kick);
  kick();
}
const inlineVideos = [...document.querySelectorAll('.screen-link video')];
for (const vid of inlineVideos) primeVideo(vid);
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const vid = entry.target;
      if (entry.isIntersecting && !paused && !vid.hidden) {
        vid.muted = true;
        vid.play().catch(() => {});
      }
    }
  }, { threshold: 0.05 });
  for (const vid of inlineVideos) io.observe(vid);
}
window.addEventListener('beamweft:motion', () => {
  for (const vid of inlineVideos) {
    if (!paused && !vid.hidden) {
      vid.muted = true;
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }
});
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
  });
}
dialog.addEventListener('keydown', navigateView);
dialog.addEventListener('close', () => {
  if (expandedVideo) expandedVideo.pause();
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
      showToast(t('已复制官方邮箱：', 'Copied email: ') + email);
    } catch {
      window.prompt(t('请复制 BeamWeft 官方邮箱：', 'Copy BeamWeft email:'), email);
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
    menuToggle.setAttribute('aria-label', open ? t('关闭导航菜单', 'Close navigation menu') : t('展开导航菜单', 'Open navigation menu'));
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
