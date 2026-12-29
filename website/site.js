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
  'system-3d': [
    '检查 940 nm 泵浦与 Yb:YAG 折叠腔。1030 nm 连续输出，顶部能量对应 1 ns 窗。',
    'Inspect the 940 nm pump and 1030 nm Yb:YAG laser. CW energy is integrated over 1 ns.',
  ],
  'system-2d': [
    '对照近场和 4f 中继像面。连续输出约 3.58 W，顶部能量按 1 ns 时间窗积分。',
    'Compare the near field with the 4f image. CW output is 3.58 W. Header energy covers a 1 ns window.',
  ],
  cavity: [
    '单独计算 800 nm 钛宝石四镜 Z 形腔的稳定性与束腰，无需搭建泵浦段。',
    'Check stability and waist size in a four-mirror, 800 nm Ti:sapphire Z cavity without a pump model.',
  ],
  'weft-agent': [
    '在右侧 Weft Agent 对话里引用工作区文件，讨论当前工程。',
    'Reference project files in the Weft Agent panel on the right.',
  ],
  'shared-mcp': [
    '外部助手通过 MCP 将第二片透镜的焦距从 102 mm 改为 100 mm。',
    'The external assistant used MCP to change the focal length of the second lens from 102 mm to 100 mm.',
  ],
};
const buttons = [...document.querySelectorAll('[data-view]')];
const previews = [...document.querySelectorAll('[data-zoom-view]')];
const image = document.querySelector('[data-work-image]');
const caption = document.querySelector('[data-caption]');
const full = document.querySelector('[data-enlarge]');
const dialog = document.querySelector('.lightbox');
const expanded = dialog.querySelector('[data-light-image]');
const lightViews = [...dialog.querySelectorAll('[data-light-view]')];
let selected = buttons[0];
let enlargedView;

function updateImage(key) {
  const text = t(...views[key]);
  const source = './assets/workbench-2/' + key + '.png';
  expanded.src = source;
  expanded.alt = text;
  expanded.parentElement.href = source;
  expanded.parentElement.title = t('打开原图', 'Open full resolution');
  dialog.querySelector('[data-light-caption]').textContent = text;
  for (const button of lightViews) {
    button.setAttribute('aria-pressed', String(button.dataset.lightView === key));
  }
  enlargedView = key;
}

function syncView() {
  const key = selected.dataset.view;
  const text = t(...views[key]);
  const source = './assets/workbench-2/' + key + '.png';
  buttons.forEach(btn => btn.setAttribute('aria-pressed', String(btn === selected)));
  if (image.getAttribute('src') !== source) image.src = source;
  image.alt = text;
  full.href = source;
  full.setAttribute('aria-label', t('放大查看。', 'Expand. ') + text);
  caption.textContent = text;
  for (const preview of previews) {
    const description = t(...views[preview.dataset.zoomView]);
    preview.querySelector('img').alt = description;
    preview.setAttribute('aria-label', t('放大查看。', 'Expand. ') + description);
  }
  if (dialog.open) updateImage(enlargedView);
}

function navigateView(event) {
  if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const step = ['ArrowRight','ArrowDown'].includes(event.key) ? 1 : -1;
  if (dialog.open) {
    const index = lightViews.findIndex(button => button.dataset.lightView === enlargedView);
    const next = lightViews[(index + step + lightViews.length) % lightViews.length];
    updateImage(next.dataset.lightView);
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
    updateImage(trigger.dataset.zoomView || selected.dataset.view);
    dialog.showModal();
  });
}
dialog.addEventListener('keydown', navigateView);
for (const button of lightViews) {
  button.addEventListener('click', () => updateImage(button.dataset.lightView));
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
