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

import { getLang, t, applyTranslations } from './i18n.js';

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

// The resonator is the public default. Keep the original lens scene available via ?scene=v2.
const HERO_SCENE = new URLSearchParams(location.search).get('scene') === 'v2' ? 'v2' : 'v3';

if (HERO_SCENE === 'v3') {
  const hint = document.querySelector('.beam-hint');
  if (hint) {
    const fresh = hint.cloneNode(false);
    fresh.setAttribute('data-i18n-html', 'home.hintV3');
    fresh.innerHTML = '<i></i>移动鼠标调节泵浦功率 · 点击触发调 Q 脉冲 · 向下滚动穿越 5 个物理域';
    hint.replaceWith(fresh);
    applyTranslations();
  }
}

const CHAPTER_LABELS = [
  HERO_SCENE === 'v3'
    ? { code: '00', zh: 'Q-SWITCHED RESONATOR · 调 Q 谐振腔', en: 'Q-SWITCHED RESONATOR · 1064 → 532 nm', ja: "Q スイッチ共振器 · 1064 → 532 nm", de: "Q-SWITCH · 1064 → 532 nm" }
    : { code: '00', zh: 'COHERENT IGNITION · 相干光束', en: 'COHERENT IGNITION · TEM₀₀ BEAM', ja: "コヒーレント光 · TEM₀₀", de: "KOHÄRENTES LICHT · TEM₀₀" },
  { code: '01', zh: 'PARAXIAL ABCD · 高斯包络', en: 'PARAXIAL ABCD · CAUSTIC ENVELOPE', ja: "近軸 ABCD · ビーム包絡線", de: "PARAXIALE OPTIK · ABCD" },
  { code: '02', zh: 'THERMAL CAVITY · 热腔本征模', en: 'THERMAL CAVITY · EIGENMODE', ja: "熱レンズ · 共振器固有モード", de: "THERMISCHE LINSE · EIGENMODE" },
  { code: '03', zh: 'NONLINEAR MIXING · 频率转换', en: 'NONLINEAR MIXING · PHASE MATCHING', ja: "非線形光学 · 位相整合", de: "FREQUENZMISCHUNG · PHASENANPASSUNG" },
  { code: '04', zh: 'ULTRAFAST CPA · 色散脉冲压缩', en: 'ULTRAFAST CPA · GRATING COMPRESSOR', ja: "超短パルス · 回折格子圧縮器", de: "CPA · GITTERKOMPRESSOR" },
  { code: '05', zh: 'WAVE DIFFRACTION · 二维艾里衍射', en: 'WAVE DIFFRACTION · 2D AIRY DISK', ja: "波動光学 · エアリーディスク", de: "BEUGUNG · AIRY-SCHEIBCHEN" },
];

function translateRail() {
  for (const button of railButtons) {
    const meta = CHAPTER_LABELS[Number(button.dataset.railChapter)];
    if (meta) button.setAttribute('aria-label', meta.code + ' · ' + t(meta.zh, meta.en, meta.ja, meta.de));
  }
}
translateRail();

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
  let bgmStartedAt = 0;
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
    bgmStartedAt = ctx.currentTime;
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
    /** Seconds into the bar-aligned loop body while the score is audible, else null. */
    musicTime() {
      if (!enabled || !ctx || !bgmSource || ctx.state !== 'running') return null;
      const elapsed = ctx.currentTime - bgmStartedAt;
      return elapsed >= 0 ? elapsed % BGM_LOOP_S : null;
    },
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
    if (label) label.textContent = active ? t('声景开', 'Sound On', '音声オン', 'Ton an') : t('声景', 'Sound', '音声', 'Ton');
    audioBtn.title = t('开启或关闭光学声景（默认开启）', 'Toggle optical soundscape (on by default)', '光学サウンドの切り替え（初期設定はオン）', 'Klang ein- oder ausschalten (standardmäßig aktiv)');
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
  const { chapter, lens, cavity, nonlinear, cpa, hero } = snapshot;
  if (chapter === 0 && hero) {
    const ok = hero.stable;
    return [
      { key: 'P_pump', val: `${hero.pumpW.toFixed(1)} W`, formula: t('808 nm 端面泵浦功率（横向移动鼠标调节）· 红外光以伪色显示', '808 nm end-pump power (move horizontally) · infrared shown in false color', '808 nm の端面励起パワー。マウスを左右に動かして調整します。赤外光は疑似カラー表示です。', '808-nm-Endpumpleistung mit horizontaler Mausbewegung einstellen. Infrarotlicht erscheint in Falschfarben.') },
      { key: 'f_th', val: `${hero.fThermalMm.toFixed(0)} mm`, formula: t('f_th = K / P_pump · Nd:YVO₄ 热透镜焦距（演示系数 K = 3000 W·mm）', 'f_th = K / P_pump · Nd:YVO₄ thermal lens (demo coefficient K = 3000 W·mm)', 'f_th = K / P_pump · Nd:YVO₄ の熱レンズ焦点距離（例示用の係数 K = 3000 W·mm）', 'f_th = K / P_pump · Thermische Brennweite in Nd:YVO₄ (Beispielwert K = 3000 W·mm)') },
      { key: 'g₁g₂', val: ok ? hero.g1g2.toFixed(3) : '—', formula: t(`0 < g₁g₂ < 1 · ${hero.lengthMm.toFixed(0)} mm 平–凹腔（R₂ = 500 mm）含热透镜稳定判据`, `0 < g₁g₂ < 1 · ${hero.lengthMm.toFixed(0)} mm flat–concave cavity (R₂ = 500 mm) with thermal lens`, `0 < g₁g₂ < 1 · 熱レンズを含む全長 ${hero.lengthMm.toFixed(0)} mm の平凹共振器の安定条件（R₂ = 500 mm）`, `0 < g₁g₂ < 1 · Stabilität des ${hero.lengthMm.toFixed(0)} mm langen plankonkaven Resonators mit thermischer Linse (R₂ = 500 mm)`) },
      { key: 'w_c', val: ok ? `${hero.wCrystalUm.toFixed(0)} µm` : '—', formula: t('晶体处 1064 nm TEM₀₀ 光斑半径（1/e²）· 画面束径与脉冲时序为示意', '1064 nm TEM₀₀ radius (1/e²) at crystal · beam size and pulse timing are illustrative', '結晶内の 1064 nm TEM₀₀ ビーム半径（1/e²）。ビーム径とパルスの時間軸は模式表示です。', '1064 nm · TEM₀₀-Radius (1/e²) im Kristall. Strahldurchmesser und Pulszeiten sind schematisch.') },
    ];
  }
  if (chapter <= 1) {
    return [
      { key: 'λ', val: '532.0 nm', formula: t('TEM₀₀ 基模相干光波长', 'TEM₀₀ fundamental coherent wavelength', 'TEM₀₀ 基本モードの波長', 'Wellenlänge der TEM₀₀-Grundmode') },
      { key: 'z_lens', val: `${lens.zLensMm.toFixed(0)} mm`, formula: t(`薄透镜轴向坐标（焦距 f = ${lens.focalMm.toFixed(0)} mm）`, `Thin-lens axial position (focal length f = ${lens.focalMm.toFixed(0)} mm)`, `薄レンズの光軸上の位置（焦点距離 f = ${lens.focalMm.toFixed(0)} mm）`, `Axiale Position der dünnen Linse (Brennweite f = ${lens.focalMm.toFixed(0)} mm)`) },
      { key: 'w₀′', val: `${(lens.w0OutMm * 1000).toFixed(1)} µm`, formula: t('1/q′ = 1/q − 1/f · 聚焦后精确束腰半径', '1/q′ = 1/q − 1/f · Focused beam waist radius', '1/q′ = 1/q − 1/f · 集光後のビームウエスト半径', '1/q′ = 1/q − 1/f · Taillenradius nach der Fokussierung') },
      { key: 'z_R′', val: `${lens.zROutMm.toFixed(1)} mm`, formula: t('z_R′ = π w₀′² / λ · 聚焦瑞利长度', 'z_R′ = π w₀′² / λ · Focused Rayleigh range', 'z_R′ = π w₀′² / λ · 集光後のレイリー長', 'z_R′ = π w₀′² / λ · Rayleigh-Länge nach der Fokussierung') },
    ];
  }
  if (chapter === 2) {
    return [
      { key: 'f_th', val: `${cavity.fThermalMm.toFixed(0)} mm`, formula: t('动态热透镜焦距（光热闭环固定点）', 'Dynamic thermal lens focal length (self-consistent fixed point)', '熱レンズの焦点距離（自己無撞着解）', 'Dynamische thermische Brennweite am selbstkonsistenten Fixpunkt') },
      { key: 'g₁g₂', val: cavity.g1g2.toFixed(3), formula: t('0 < g₁g₂ < 1 · 谐振腔几何稳定判据', '0 < g₁g₂ < 1 · Resonator stability criterion', '0 < g₁g₂ < 1 · 共振器の安定条件', '0 < g₁g₂ < 1 · Stabilitätsbedingung des Resonators') },
      { key: '|m|', val: Math.abs(cavity.m).toFixed(3), formula: t('m = (A + D) / 2 · 往返 ABCD 矩阵半迹', 'm = (A + D) / 2 · Round-trip ABCD half-trace', 'm = (A + D) / 2 · 往復 ABCD 行列のトレースの半分', 'm = (A + D) / 2 · Halbe Spur der ABCD-Matrix eines Umlaufs') },
      { key: 'w_c', val: `${cavity.wCrystalUm.toFixed(0)} µm`, formula: t('激光晶体处自洽基模光斑半径', 'Self-consistent TEM₀₀ spot radius inside gain crystal', '利得結晶内の TEM₀₀ 固有モード半径', 'Selbstkonsistenter TEM₀₀-Strahlradius im Laserkristall') },
    ];
  }
  if (chapter === 3) {
    return [
      { key: 'λ_out', val: `${nonlinear.lambdaOutNm.toFixed(1)} nm`, formula: t('1/λ₃ = 1/λ₁ + 1/λ₂ · 非线性混频输出波长', '1/λ₃ = 1/λ₁ + 1/λ₂ · Sum-frequency / THG output wavelength', '1/λ₃ = 1/λ₁ + 1/λ₂ · 和周波・第 3 高調波の出力波長', '1/λ₃ = 1/λ₁ + 1/λ₂ · Wellenlänge der Summenfrequenz bzw. dritten Harmonischen') },
      { key: 'η', val: `${(nonlinear.efficiency * 100).toFixed(1)} %`, formula: t('η ∝ sinc²(Δk·L / 2) · 相位匹配转换效率', 'η ∝ sinc²(Δk·L / 2) · Phase-matched conversion efficiency', 'η ∝ sinc²(Δk·L / 2) · 位相整合時の変換効率', 'η ∝ sinc²(Δk·L / 2) · Konversionseffizienz bei Phasenanpassung') },
      { key: 'ρ', val: `${nonlinear.walkoffMrad.toFixed(1)} mrad`, formula: t('双折射晶体坡印亭矢量走离角', 'Birefringent Poynting-vector spatial walk-off angle', '複屈折結晶中のポインティングベクトルのウォークオフ角', 'Walk-off-Winkel des Poynting-Vektors im doppelbrechenden Kristall') },
      { key: 'Δx', val: `${nonlinear.walkoffShiftUm.toFixed(0)} µm`, formula: t('Δx = ρ·L · 晶体出射端空间走离偏移', 'Δx = ρ·L · Transverse walk-off shift at crystal exit', 'Δx = ρ·L · 結晶出射面での横方向のずれ', 'Δx = ρ·L · Seitlicher Versatz am Kristallaustritt') },
    ];
  }
  if (chapter === 4) {
    return [
      { key: 'λ₀', val: '800.0 nm', formula: t('宽带超快飞秒脉冲中心波长', 'Broadband ultrafast center wavelength', '超短パルスの中心波長', 'Zentralwellenlänge des ultrakurzen Pulses') },
      { key: 'τ', val: `${cpa.tauFs.toFixed(0)} fs`, formula: 'τ = τ₀ √(1 + [4 ln 2 · GDD / τ₀²]²)' },
      { key: 'GDD', val: `${cpa.netGddFs2 >= 0 ? '+' : ''}${(cpa.netGddFs2 / 1000).toFixed(1)}k fs²`, formula: t('平行光栅对净群延迟色散', 'Net group-delay dispersion across Treacy grating pair', '平行回折格子対の合計群遅延分散', 'Gesamte Gruppenlaufzeitdispersion des parallelen Gitterpaars') },
      { key: 'P_pk', val: `${cpa.peakPowerMw.toFixed(1)} MW`, formula: t('P_peak ≈ 0.94 · E_p / τ · 压缩峰值功率', 'P_peak ≈ 0.94 · E_p / τ · Compressed peak power', 'P_peak ≈ 0.94 · E_p / τ · 圧縮後のピークパワー', 'P_peak ≈ 0,94 · E_p / τ · Spitzenleistung nach der Kompression') },
    ];
  }
  return [
    { key: 'Airy', val: '1.22 λ/D', formula: t('θ₁ = 1.22 λ / D · 圆孔夫琅禾费第一暗环', 'θ₁ = 1.22 λ / D · Circular-aperture first Airy dark ring', 'θ₁ = 1.22 λ / D · 円形開口の第 1 暗環', 'θ₁ = 1,22 λ / D · Erster dunkler Ring der Kreisblendenbeugung') },
    { key: 'I(r)', val: '[2J₁(x)/x]²', formula: t('圆孔二维衍射光强精确贝塞尔解析分布', 'Exact Bessel 2D Fraunhofer diffraction intensity', '円形開口の 2D 回折強度分布のベッセル関数による解析解', 'Exakte 2D-Intensitätsverteilung der Fraunhofer-Beugung mit Bessel-Funktionen') },
    { key: 'x₁', val: '3.8317', formula: t('一阶贝塞尔函数 J₁(x) = 0 首个非零根', 'First positive root of Bessel function J₁(x) = 0', 'ベッセル関数 J₁(x) の最初の正の零点', 'Erste positive Nullstelle der Bessel-Funktion J₁(x)') },
    { key: 'FFT', val: t('2D 标量衍射', '2D Scalar FFT', '2D スカラー回折', '2D-FFT'), formula: t('角谱 / 菲涅耳传递函数自由空间演化', 'Angular-spectrum / Fresnel scalar wave propagation', '角スペクトル法・フレネル法による自由空間伝搬', 'Freiraumpropagation mit Winkelspektrum oder Fresnel-Übertragungsfunktion') },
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
  if (getLang() === 'de') {
    for (const cell of cells) cell.val = cell.val.replace(/(\d)\.(?=\d)/g, '$1,');
  }

  if (ch !== lastRenderedChapter || forceChapterRefresh) {
    const changed = ch !== lastRenderedChapter;
    lastRenderedChapter = ch;
    const meta = CHAPTER_LABELS[ch] || CHAPTER_LABELS[0];
    if (hudChapterNode) hudChapterNode.textContent = `${meta.code} · ${t(meta.zh, meta.en, meta.ja, meta.de)}`;
    for (let i = 0; i < hudItemNodes.length; i++) {
      const cell = cells[i];
      if (!cell) continue;
      if (hudKeyNodes[i]) hudKeyNodes[i].textContent = cell.key;
    }
    syncChapterUI(ch);
    if (changed && audio.enabled) audio.ping(440 + ch * 72, 0.2);
  }

  for (let i = 0; i < hudValNodes.length; i++) {
    const cell = cells[i];
    if (!cell || !hudValNodes[i]) continue;
    const item = hudItemNodes[i];
    if (hudValNodes[i].textContent !== cell.val) hudValNodes[i].textContent = cell.val;
    if (item.dataset.formula !== cell.formula) item.dataset.formula = cell.formula;
    const label = `${cell.key}: ${cell.val} (${cell.formula})`;
    if (item.getAttribute('aria-label') !== label) item.setAttribute('aria-label', label);
  }
  if (activeFormulaIdx >= 0 && hudFormulaNode && cells[activeFormulaIdx]) {
    const formula = cells[activeFormulaIdx].formula;
    if (hudFormulaNode.textContent !== formula) hudFormulaNode.textContent = formula;
  }
}

window.addEventListener('beamweft:lang', () => {
  translateRail();
  syncAudioBtn?.();
  if (lastHudSnapshot) renderHud(lastHudSnapshot, true);
  else if (hudChapterNode) {
    const meta = CHAPTER_LABELS[0];
    hudChapterNode.textContent = `${meta.code} · ${t(meta.zh, meta.en, meta.ja, meta.de)}`;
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
  let destroyed = false;
  let inView = true;
  let lastProgress = 0;
  let lastPtrX = 0.12;
  let scrollRaf = 0;
  const heroActions = root.querySelector('.beam-hero-copy .hero-actions');

  const applyScroll = () => {
    scrollRaf = 0;
    const p = computeScrollProgress();
    // On short screens wrapped download links can extend behind the sticky HUD.
    // Restore the readouts as soon as the controls have scrolled clear.
    if (heroActions && hudEl) {
      const overlap = isCompact() && p < 0.5 &&
        heroActions.getBoundingClientRect().bottom + 4 > hudEl.getBoundingClientRect().top;
      const visibility = overlap ? 'hidden' : '';
      if (hudEl.style.visibility !== visibility) hudEl.style.visibility = visibility;
    }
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
      if (!inView || event.pointerType === 'touch' || !shouldRun()) return;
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
  const visObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(
    entries => {
      inView = entries.some(e => e.isIntersecting);
      stage?.setVisible(inView);
      if (audio.enabled) audio.setEnabled(audio.enabled);
    },
    { rootMargin: '120px 0px 120px 0px', threshold: 0.01 }
  );
  visObserver?.observe(root);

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
      !destroyed && mountOneBeamStage(stageHost, {
        shouldRun,
        isCompact,
        heroScene: HERO_SCENE,
        getMusicTime: () => audio.musicTime(),
        onHudUpdate: renderHud,
        onReady() {
          stageHost.dataset.live = 'true';
        },
      })
    )
    .then(mounted => {
      if (destroyed) {
        mounted?.dispose?.();
        return;
      }
      stage = mounted;
      stage.setVisible(inView);
      applyScroll();
    })
    .catch(error => {
      console.warn('BeamWeft WebGL stage unavailable', error);
      stageHost.querySelector('canvas')?.remove();
      stageHost.dataset.fallback = 'true';
      if (hudEl) hudEl.hidden = true;
      const hint = root.querySelector('.beam-hint');
      if (hint) hint.hidden = true;
    });

  window.addEventListener('pagehide', event => {
    if (event.persisted) {
      stage?.setVisible(false);
      return;
    }
    destroyed = true;
    visObserver?.disconnect();
    stage?.dispose();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    stage?.setVisible(inView);
    onScroll();
  });
}
