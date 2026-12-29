/**
 * BeamWeft — "One Beam" Interactive Controller
 *
 * Orchestrates:
 *   1. Lazy mount of the single WebGL optical stage (./assets/hero/one-beam-renderer.js)
 *   2. Continuous scroll scrubbing across Chapters 0..5 (Hero -> 2D Airy Diffraction)
 *   3. Pointer = Lens interaction + Click = Q-switched optical pulse
 *   4. Truthful real-time Engineering HUD with formula hover tooltips
 *   5. Default-on ambient optical soundscape + interactive Web Audio harmonic synth
 *      (attempts immediate autoplay; cleanly unlocks on first gesture if browser suspends)
 *   6. Respects prefers-reduced-motion, header pause toggle, and off-screen GPU sleep
 */

import { t } from './i18n.js';

const root = document.querySelector('[data-beam-universe]');
const stageHost = document.querySelector('[data-one-beam-stage]');
const hudEl = document.querySelector('[data-beam-hud]');
const railButtons = [...document.querySelectorAll('[data-rail-chapter]')];
const chapterEls = [...document.querySelectorAll('[data-beam-chapter]')];
const audioBtn = document.querySelector('[data-audio]');

const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const compactQuery = window.matchMedia('(max-width: 820px)');

const shouldRun = () => !reduceQuery.matches && document.documentElement.dataset.motion !== 'off';
const isCompact = () => compactQuery.matches;

const CHAPTER_LABELS = [
  { code: '00', zh: 'COHERENT IGNITION · 相干光束', en: 'COHERENT IGNITION · TEM₀₀ BEAM' },
  { code: '01', zh: 'PARAXIAL ABCD · 高斯包络', en: 'PARAXIAL ABCD · CAUSTIC ENVELOPE' },
  { code: '02', zh: 'THERMAL CAVITY · 热腔本征模', en: 'THERMAL CAVITY · EIGENMODE' },
  { code: '03', zh: 'NONLINEAR MIXING · 频率转换', en: 'NONLINEAR MIXING · PHASE MATCHING' },
  { code: '04', zh: 'ULTRAFAST CPA · 色散脉冲压缩', en: 'ULTRAFAST CPA · GRATING COMPRESSOR' },
  { code: '05', zh: 'WAVE DIFFRACTION · 二维艾里衍射', en: 'WAVE DIFFRACTION · 2D AIRY DISK' },
];

/**
 * Restrained optical soundscape (default ON unless muted in localStorage):
 *   - Background score: a 48-bar, 106 BPM loop played gapless through Web Audio.
 *     The file carries 1 s of wrapped audio on each side, so MP3 decoder priming
 *     never falls inside the loop region.
 *   - Original interactive Web Audio resonance and pulse pings are kept as-is.
 *   - Attempts immediate autoplay on load; if the browser's autoplay policy
 *     suspends the AudioContext, the buffer stays pre-decoded and fades in
 *     instantaneously on the first user gesture.
 */
const BGM_URL = './assets/bgm-ambient.mp3';
const BGM_PAD_S = 1.0;
const BGM_LOOP_S = 108.67925;
const BGM_GAIN = 0.6;
const AUDIO_PREF_KEY = 'beamweft-audio';

function createOpticalAudio(onStateChange) {
  let ctx = null;
  let master = null;
  let oscA = null;
  let oscB = null;
  let filter = null;
  let enabled = false;

  // Background score state
  let bgmGain = null;
  let bgmSource = null;
  let bgmBuffer = null;
  let bgmLoading = null;
  let bgmFallback = null;
  let fallbackPlaying = false;
  let fallbackFade = 0;
  let suspendTimer = 0;

  const notify = () => {
    if (onStateChange) onStateChange();
  };

  function decode(data) {
    return new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(data, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
  }

  function loadBgm() {
    if (bgmLoading) return bgmLoading;
    bgmLoading = fetch(BGM_URL)
      .then((r) => {
        if (!r.ok) throw new Error('bgm ' + r.status);
        return r.arrayBuffer();
      })
      .then(decode)
      .then((buf) => {
        bgmBuffer = buf;
        return buf;
      });
    return bgmLoading;
  }

  function startBgmSource() {
    if (bgmSource || !bgmBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = bgmBuffer;
    src.loop = true;
    src.loopStart = BGM_PAD_S;
    src.loopEnd = Math.min(bgmBuffer.duration, BGM_PAD_S + BGM_LOOP_S);
    src.connect(bgmGain);
    src.start(0, BGM_PAD_S);
    bgmSource = src;
  }

  // HTMLAudio fallback (only if Web Audio is unavailable or decoding fails)
  function fadeFallback(target, ms, pauseAfter) {
    if (!bgmFallback) return;
    cancelAnimationFrame(fallbackFade);
    const from = bgmFallback.volume;
    const t0 = performance.now();
    const step = (now) => {
      const u = Math.min(1, (now - t0) / Math.max(1, ms));
      bgmFallback.volume = Math.max(0, Math.min(1, from + (target - from) * u * (2 - u)));
      if (u < 1) fallbackFade = requestAnimationFrame(step);
      else if (pauseAfter && target <= 0.001) {
        bgmFallback.pause();
        fallbackPlaying = false;
        notify();
      }
    };
    fallbackFade = requestAnimationFrame(step);
  }

  function useFallback(on) {
    if (!bgmFallback) {
      bgmFallback = new Audio(BGM_URL);
      bgmFallback.loop = true;
      bgmFallback.volume = 0;
    }
    if (on) {
      bgmFallback.play()
        .then(() => {
          fallbackPlaying = true;
          fadeFallback(BGM_GAIN, 1200, false);
          notify();
        })
        .catch(() => {
          fallbackPlaying = false;
          notify();
        });
    } else {
      fadeFallback(0, 320, true);
    }
  }

  function rampBgmIn() {
    if (!ctx || !bgmGain || !bgmBuffer || !enabled || document.hidden) return;
    startBgmSource();
    const t = ctx.currentTime;
    bgmGain.gain.cancelScheduledValues(t);
    bgmGain.gain.setValueAtTime(Math.max(bgmGain.gain.value, 0.0001), t);
    bgmGain.gain.setTargetAtTime(BGM_GAIN, t, 0.55);
  }

  function applyBgm(on) {
    if (!ctx || !bgmGain) {
      useFallback(on);
      return;
    }
    const now = ctx.currentTime;
    clearTimeout(suspendTimer);
    if (on) {
      ctx.resume().then(() => {
        if (enabled && !document.hidden && bgmBuffer) rampBgmIn();
        notify();
      }).catch(() => {});
      loadBgm()
        .then(() => {
          if (!enabled || document.hidden) return;
          rampBgmIn();
          notify();
        })
        .catch(() => useFallback(enabled && !document.hidden));
    } else {
      bgmGain.gain.cancelScheduledValues(now);
      bgmGain.gain.setTargetAtTime(0, now, 0.12);
      // Once both layers are silent, suspend the context to stop CPU work.
      suspendTimer = setTimeout(() => {
        if ((!enabled || document.hidden) && ctx.state === 'running') ctx.suspend().catch(() => {});
      }, 700);
      if (bgmFallback) useFallback(false);
    }
  }

  function ensureContext() {
    if (ctx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    ctx = new AudioCtx();
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'running' && enabled && !document.hidden && bgmBuffer) {
        rampBgmIn();
      }
      notify();
    });
    master = ctx.createGain();
    master.gain.value = 0.0001;
    master.connect(ctx.destination);

    filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.2;
    filter.connect(master);

    oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.value = 110;
    const gA = ctx.createGain();
    gA.gain.value = 0.55;
    oscA.connect(gA).connect(filter);

    oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.value = 164.81; // Pure fifth
    const gB = ctx.createGain();
    gB.gain.value = 0.18;
    oscB.connect(gB).connect(filter);

    oscA.start();
    oscB.start();

    bgmGain = ctx.createGain();
    bgmGain.gain.value = 0;
    bgmGain.connect(ctx.destination);
    return true;
  }

  function syncResonance() {
    if (!ctx) return;
    const now = ctx.currentTime;
    if (enabled && shouldRun() && !document.hidden) {
      master.gain.cancelScheduledValues(now);
      master.gain.setTargetAtTime(0.014, now, 0.25);
    } else {
      master.gain.cancelScheduledValues(now);
      master.gain.setTargetAtTime(0.0001, now, 0.14);
    }
  }

  function setEnabled(next) {
    if (next) ensureContext();
    enabled = Boolean(next);

    // 1. Background score: plays across the whole page while the tab is visible
    applyBgm(enabled && !document.hidden);

    // 2. Original interactive optical resonance (hero chapters, motion-aware)
    if (ctx && enabled && shouldRun() && !document.hidden) {
      ctx.resume().catch(() => {});
    }
    syncResonance();
    notify();
    return enabled;
  }

  function unlock() {
    if (!enabled || document.hidden) return;
    ensureContext();
    if (ctx) {
      ctx.resume().then(() => {
        if (enabled && !document.hidden) {
          syncResonance();
          if (bgmBuffer) rampBgmIn();
          else loadBgm().then(() => { if (enabled && !document.hidden) rampBgmIn(); }).catch(() => {});
        }
        notify();
      }).catch(() => {});
    } else {
      useFallback(true);
    }
  }

  function ping(freq = 660, duration = 0.24) {
    if (!enabled || !ctx || ctx.state !== 'running' || !shouldRun()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.48, now + duration);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.036, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(env).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function tune(progress, ptrX) {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const baseHz = 98 + progress * 14 + ptrX * 6;
    oscA.frequency.setTargetAtTime(baseHz, now, 0.18);
    oscB.frequency.setTargetAtTime(baseHz * 1.498, now, 0.18);
    filter.frequency.setTargetAtTime(280 + progress * 48 + Math.abs(ptrX) * 90, now, 0.18);
  }

  return {
    get enabled() {
      return enabled;
    },
    get isAudible() {
      if (!enabled) return false;
      if (ctx) return ctx.state === 'running';
      return fallbackPlaying;
    },
    setEnabled,
    unlock,
    ping,
    tune,
  };
}

let syncAudioBtn = null;
const audio = createOpticalAudio(() => syncAudioBtn?.());

const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchstart'];
let unlockArmed = false;

function disarmAutoplayUnlock() {
  if (!unlockArmed) return;
  unlockArmed = false;
  for (const ev of UNLOCK_EVENTS) window.removeEventListener(ev, onFirstGesture, true);
}

function onFirstGesture(event) {
  if (audioBtn && event.target instanceof Element && audioBtn.contains(event.target)) return;
  if (!audio.enabled) {
    disarmAutoplayUnlock();
    return;
  }
  audio.unlock();
  if (audio.isAudible) disarmAutoplayUnlock();
}

function armAutoplayUnlock() {
  if (unlockArmed) return;
  unlockArmed = true;
  for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, onFirstGesture, { capture: true, passive: true });
}

if (audioBtn) {
  audioBtn.hidden = false;
  syncAudioBtn = () => {
    const active = audio.isAudible;
    if (active) disarmAutoplayUnlock();
    audioBtn.setAttribute('aria-pressed', String(active));
    const label = audioBtn.querySelector('span');
    if (label) label.textContent = active ? t('声景开', 'Sound On') : t('声景', 'Sound');
    audioBtn.title = t('开启或关闭光学声景（默认开启）', 'Toggle optical soundscape (on by default)');
    const useEl = audioBtn.querySelector('use');
    if (useEl) useEl.setAttribute('href', active ? '#sound-on-icon' : '#sound-off-icon');
  };
  audioBtn.addEventListener('click', () => {
    if (audio.enabled && !audio.isAudible) {
      // Autoplay was armed but suspended by browser policy: single click unlocks immediately
      try { localStorage.setItem(AUDIO_PREF_KEY, 'on'); } catch {}
      audio.unlock();
      syncAudioBtn();
      audio.ping(528, 0.28);
      return;
    }
    const next = !audio.enabled;
    try { localStorage.setItem(AUDIO_PREF_KEY, next ? 'on' : 'off'); } catch {}
    if (!next) disarmAutoplayUnlock();
    const on = audio.setEnabled(next);
    syncAudioBtn();
    if (on) audio.ping(528, 0.28);
  });
  syncAudioBtn();
}

// Default ON unless the visitor explicitly muted previously
let savedAudioPref = null;
try { savedAudioPref = localStorage.getItem(AUDIO_PREF_KEY); } catch {}
if (savedAudioPref !== 'off') {
  audio.setEnabled(true);
  if (!audio.isAudible) armAutoplayUnlock();
  syncAudioBtn?.();
}

/** Build the 4 truthful HUD readouts for the active optical domain. */
function buildHudCells(snapshot) {
  const { chapter, lens, cavity, nonlinear, cpa } = snapshot;
  if (chapter <= 1) {
    return [
      { key: 'λ', val: '532.0 nm', formula: t('TEM₀₀ 基模相干光波长', 'TEM₀₀ fundamental coherent wavelength') },
      { key: 'z_lens', val: `${lens.zLensMm.toFixed(0)} mm`, formula: t(`薄透镜轴向坐标（焦距 f = ${lens.focalMm.toFixed(0)} mm）`, `Thin-lens axial position (focal length f = ${lens.focalMm.toFixed(0)} mm)`) },
      { key: 'w₀′', val: `${(lens.w0OutMm * 1000).toFixed(1)} µm`, formula: t('1/q′ = 1/q − 1/f · 聚焦后精确束腰半径', '1/q′ = 1/q − 1/f · Focused beam waist radius') },
      { key: 'z_R′', val: `${lens.zROutMm.toFixed(1)} mm`, formula: t('z_R′ = π w₀′² / λ · 聚焦瑞利长度', 'z_R′ = π w₀′² / λ · Focused Rayleigh range') },
    ];
  }
  if (chapter === 2) {
    return [
      { key: 'f_th', val: `${cavity.fThermalMm.toFixed(0)} mm`, formula: t('动态热透镜焦距（光热闭环固定点）', 'Dynamic thermal lens focal length (self-consistent fixed point)') },
      { key: 'g₁g₂', val: cavity.g1g2.toFixed(3), formula: t('0 < g₁g₂ < 1 · 谐振腔几何稳定判据', '0 < g₁g₂ < 1 · Resonator stability criterion') },
      { key: '|m|', val: Math.abs(cavity.m).toFixed(3), formula: t('m = (A + D) / 2 · 往返 ABCD 矩阵半迹', 'm = (A + D) / 2 · Round-trip ABCD half-trace') },
      { key: 'w_c', val: `${cavity.wCrystalUm.toFixed(0)} µm`, formula: t('激光晶体处自洽基模光斑半径', 'Self-consistent TEM₀₀ spot radius inside gain crystal') },
    ];
  }
  if (chapter === 3) {
    return [
      { key: 'λ_out', val: `${nonlinear.lambdaOutNm.toFixed(1)} nm`, formula: t('1/λ₃ = 1/λ₁ + 1/λ₂ · 非线性混频输出波长', '1/λ₃ = 1/λ₁ + 1/λ₂ · Sum-frequency / THG output wavelength') },
      { key: 'η', val: `${(nonlinear.efficiency * 100).toFixed(1)} %`, formula: t('η ∝ sinc²(Δk·L / 2) · 相位匹配转换效率', 'η ∝ sinc²(Δk·L / 2) · Phase-matched conversion efficiency') },
      { key: 'ρ', val: `${nonlinear.walkoffMrad.toFixed(1)} mrad`, formula: t('双折射晶体坡印亭矢量走离角', 'Birefringent Poynting-vector spatial walk-off angle') },
      { key: 'Δx', val: `${nonlinear.walkoffShiftUm.toFixed(0)} µm`, formula: t('Δx = ρ·L · 晶体出射端空间走离偏移', 'Δx = ρ·L · Transverse walk-off shift at crystal exit') },
    ];
  }
  if (chapter === 4) {
    return [
      { key: 'λ₀', val: '800.0 nm', formula: t('宽带超快飞秒脉冲中心波长', 'Broadband ultrafast center wavelength') },
      { key: 'τ', val: `${cpa.tauFs.toFixed(0)} fs`, formula: 'τ = τ₀ √(1 + [4 ln 2 · GDD / τ₀²]²)' },
      { key: 'GDD', val: `${cpa.netGddFs2 >= 0 ? '+' : ''}${(cpa.netGddFs2 / 1000).toFixed(1)}k fs²`, formula: t('平行光栅对净群延迟色散', 'Net group-delay dispersion across Treacy grating pair') },
      { key: 'P_pk', val: `${cpa.peakPowerMw.toFixed(1)} MW`, formula: t('P_peak ≈ 0.94 · E_p / τ · 压缩峰值功率', 'P_peak ≈ 0.94 · E_p / τ · Compressed peak power') },
    ];
  }
  return [
    { key: 'Airy', val: '1.22 λ/D', formula: t('θ₁ = 1.22 λ / D · 圆孔夫琅禾费第一暗环', 'θ₁ = 1.22 λ / D · Circular-aperture first Airy dark ring') },
    { key: 'I(r)', val: '[2J₁(x)/x]²', formula: t('圆孔二维衍射光强精确贝塞尔解析分布', 'Exact Bessel 2D Fraunhofer diffraction intensity') },
    { key: 'x₁', val: '3.8317', formula: t('一阶贝塞尔函数 J₁(x) = 0 首个非零根', 'First positive root of Bessel function J₁(x) = 0') },
    { key: 'FFT', val: t('2D 标量衍射', '2D Scalar FFT'), formula: t('角谱 / 菲涅耳传递函数自由空间演化', 'Angular-spectrum / Fresnel scalar wave propagation') },
  ];
}

let lastRenderedChapter = -1;
let lastHudSnapshot = null;
let hudValNodes = [];
let hudKeyNodes = [];
let hudItemNodes = [];
let hudChapterNode = null;
let hudFormulaNode = null;
let activeFormulaIdx = -1;

function ensureHudDom() {
  if (!hudEl || hudValNodes.length) return;
  hudChapterNode = hudEl.querySelector('[data-hud-chapter]');
  hudFormulaNode = hudEl.querySelector('[data-hud-formula]');
  hudItemNodes = [...hudEl.querySelectorAll('[data-hud-metric]')];
  hudKeyNodes = hudItemNodes.map(el => el.querySelector('.hud-k'));
  hudValNodes = hudItemNodes.map(el => el.querySelector('.hud-v'));

  const showFormula = idx => {
    activeFormulaIdx = idx;
    const node = hudItemNodes[idx];
    if (!hudFormulaNode || !node) return;
    hudFormulaNode.textContent = node.dataset.formula || '';
    hudFormulaNode.dataset.open = 'true';
  };
  const hideFormula = () => {
    activeFormulaIdx = -1;
    if (!hudFormulaNode) return;
    delete hudFormulaNode.dataset.open;
  };
  hudItemNodes.forEach((btn, idx) => {
    btn.addEventListener('pointerenter', () => showFormula(idx));
    btn.addEventListener('mouseenter', () => showFormula(idx));
    btn.addEventListener('focus', () => showFormula(idx));
    btn.addEventListener('pointerleave', hideFormula);
    btn.addEventListener('mouseleave', hideFormula);
    btn.addEventListener('blur', hideFormula);
  });
}

function renderHud(snapshot, forceChapterRefresh = false) {
  if (!hudEl || !snapshot) return;
  lastHudSnapshot = snapshot;
  ensureHudDom();
  const ch = snapshot.chapter;
  const cells = buildHudCells(snapshot);

  if (ch !== lastRenderedChapter || forceChapterRefresh) {
    const changed = ch !== lastRenderedChapter;
    lastRenderedChapter = ch;
    const meta = CHAPTER_LABELS[ch] || CHAPTER_LABELS[0];
    if (hudChapterNode) hudChapterNode.textContent = `${meta.code} · ${t(meta.zh, meta.en)}`;
    for (let i = 0; i < hudItemNodes.length; i++) {
      const cell = cells[i];
      if (!cell) continue;
      if (hudKeyNodes[i]) hudKeyNodes[i].textContent = cell.key;
      hudItemNodes[i].dataset.formula = cell.formula;
      hudItemNodes[i].setAttribute('aria-label', `${cell.key}: ${cell.val} (${cell.formula})`);
    }
    syncChapterUI(ch);
    if (changed && audio.enabled) audio.ping(440 + ch * 72, 0.2);
  }

  for (let i = 0; i < hudValNodes.length; i++) {
    const cell = cells[i];
    if (!cell || !hudValNodes[i]) continue;
    hudValNodes[i].textContent = cell.val;
    hudItemNodes[i].dataset.formula = cell.formula;
  }
  if (activeFormulaIdx >= 0 && hudFormulaNode && cells[activeFormulaIdx]) {
    hudFormulaNode.textContent = cells[activeFormulaIdx].formula;
  }
}

window.addEventListener('beamweft:lang', () => {
  syncAudioBtn?.();
  if (lastHudSnapshot) renderHud(lastHudSnapshot, true);
  else if (hudChapterNode) {
    const meta = CHAPTER_LABELS[0];
    hudChapterNode.textContent = `${meta.code} · ${t(meta.zh, meta.en)}`;
  }
});

function syncChapterUI(activeIdx) {
  for (const btn of railButtons) {
    const idx = Number(btn.dataset.railChapter);
    const active = idx === activeIdx;
    btn.setAttribute('aria-current', active ? 'step' : 'false');
    btn.classList.toggle('is-active', active);
  }
  for (const sec of chapterEls) {
    const idx = Number(sec.dataset.beamChapter);
    sec.classList.toggle('is-active', idx === activeIdx);
  }
  if (root) root.dataset.activeChapter = String(activeIdx);
}

/** Map scroll position smoothly into continuous chapter progress p in [0, 5]. */
function computeScrollProgress() {
  if (chapterEls.length < 2) return 0;
  const viewMid = window.scrollY + window.innerHeight * 0.5;
  const centers = chapterEls.map(el => {
    const r = el.getBoundingClientRect();
    return window.scrollY + r.top + r.height * 0.5;
  });

  if (viewMid <= centers[0]) return 0;
  const last = centers.length - 1;
  if (viewMid >= centers[last]) return last;

  for (let i = 0; i < last; i++) {
    if (viewMid >= centers[i] && viewMid <= centers[i + 1]) {
      const span = Math.max(1, centers[i + 1] - centers[i]);
      return i + (viewMid - centers[i]) / span;
    }
  }
  return 0;
}

if (root && stageHost) {
  let stage = null;
  let inView = true;
  let lastProgress = 0;
  let lastPtrX = 0.12;
  let scrollRaf = 0;

  const applyScroll = () => {
    scrollRaf = 0;
    const p = computeScrollProgress();
    lastProgress = p;
    stage?.setProgress(p);
    if (audio.enabled) audio.tune(p, lastPtrX);
    if (!stage) {
      syncChapterUI(Math.round(p));
    }
  };

  const onScroll = () => {
    if (!scrollRaf) scrollRaf = requestAnimationFrame(applyScroll);
  };

  // Click chapter rail to smoothly scroll to the chosen chapter
  for (const btn of railButtons) {
    btn.addEventListener('click', event => {
      event.stopPropagation();
      const idx = Number(btn.dataset.railChapter);
      const target = chapterEls[idx];
      if (!target) return;
      const rect = target.getBoundingClientRect();
      const targetTop = Math.max(0, window.scrollY + rect.top - (window.innerHeight - rect.height) * 0.5);
      window.scrollTo({ top: targetTop, behavior: shouldRun() ? 'smooth' : 'auto' });
    });
  }

  // Pointer = Lens interaction
  window.addEventListener(
    'pointermove',
    event => {
      if (!inView || event.pointerType === 'touch') return;
      const nx = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (event.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      lastPtrX = nx;
      stage?.setPointer(nx, ny);
      if (audio.enabled) audio.tune(lastProgress, nx);
    },
    { passive: true }
  );

  // Click anywhere on open stage area -> fire Q-switched optical pulse
  root.addEventListener('click', event => {
    if (!stage || !shouldRun()) return;
    if (event.target.closest('a, button, input, dialog, [data-hud-metric]')) return;
    stage.firePulse();
    if (hudEl) {
      hudEl.dataset.pulsing = 'true';
      setTimeout(() => delete hudEl.dataset.pulsing, 380);
    }
    if (audio.enabled) audio.ping(680 + lastProgress * 55, 0.26);
  });

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });

  // Sleep GPU cleanly when user scrolls past Chapter 05 into #laboratory / #workbench / #downloads
  const visObserver = new IntersectionObserver(
    entries => {
      inView = entries.some(e => e.isIntersecting);
      stage?.setVisible(inView);
      if (audio.enabled) audio.setEnabled(audio.enabled);
    },
    { rootMargin: '120px 0px 120px 0px', threshold: 0.01 }
  );
  visObserver.observe(root);

  const syncPlayback = () => {
    stage?.update();
    if (audio.enabled) audio.setEnabled(true);
  };
  window.addEventListener('beamweft:motion', syncPlayback);
  document.addEventListener('visibilitychange', syncPlayback);
  reduceQuery.addEventListener('change', syncPlayback);
  compactQuery.addEventListener('change', syncPlayback);

  // Set initial chapter state immediately before WebGL resolves
  syncChapterUI(0);

  // Mount the unified One Beam WebGL stage
  import('./assets/hero/one-beam-renderer.js')
    .then(({ mountOneBeamStage }) =>
      mountOneBeamStage(stageHost, {
        shouldRun,
        isCompact,
        onHudUpdate: renderHud,
        onReady() {
          stageHost.dataset.live = 'true';
        },
      })
    )
    .then(mounted => {
      stage = mounted;
      stage.setVisible(inView);
      applyScroll();
    })
    .catch(() => {
      stageHost.dataset.fallback = 'true';
    });

  window.addEventListener('pagehide', () => {
    visObserver.disconnect();
    stage?.dispose();
  });
}
