/**
 * BeamWeft "lasing threshold" logo intro (~2.18 s, once per session).
 *
 * 808 nm diode pump rises → the unlit faceted BeamWeft glass N-prism emerges
 * with spontaneous emission flickering strictly inside its internal gain channel →
 * at lasing threshold noise collapses into one coherent chartreuse→cyan beam that
 * ignites the real transparent-cutout 3D crystal prism → coherent output couples
 * out to the hero axis while the crystal docks pixel-for-pixel into the navbar.
 *
 * Single RAF-locked timeline so telemetry, fluorescence, ignition, and docking
 * stay tightly synchronized even during initial WebGL shader compilation.
 *
 * Skippable by any click, key, wheel or touch. Never runs with reduced motion,
 * paused motion, deep links or repeat visits within the same session (unless
 * ?intro=1 is explicitly requested).
 */

const root = document.documentElement;
if (root.dataset.intro === 'pending') {
  try { runIntro(); } catch { endIntro(); }
}

function endIntro() {
  if (root.dataset.intro === 'reveal') return;
  root.dataset.intro = 'reveal';
  setTimeout(() => { delete root.dataset.intro; }, 1400);
}

function runIntro() {
  try { sessionStorage.setItem('bw-intro', '1'); } catch {}

  // Exact internal gain-channel & chamfer vertices registered to assets/brand-logo-crystal.webp (200×200 space)
  const BEAM_PATH = 'M68.4 129.0 L68.4 70.6 L130.6 129.8 L130.6 70.2';
  const CHAMFER_PATH = 'M50.8 148.8 L149.2 51.0';
  const SEGS = [
    [68.4, 129.0, 68.4, 70.6],
    [68.4, 70.6, 130.6, 129.8],
    [130.6, 129.8, 130.6, 70.2],
  ];

  const SVG = 'http://www.w3.org/2000/svg';
  const overlay = document.createElement('div');
  overlay.className = 'lase-intro';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div class="lase-bg"></div>
    <div class="lase-reticle">
      <div class="lase-axis"></div>
      <span class="lase-corner lase-c-tl"></span>
      <span class="lase-corner lase-c-tr"></span>
    </div>
    <div class="lase-pump"></div>
    <canvas></canvas>
    <div class="lase-stage">
      <div class="lase-halo"></div>
      <img class="lase-crystal-img" src="./assets/brand-logo-crystal.webp" alt="" width="512" height="512" decoding="sync" fetchpriority="high">
      <svg class="lase-mark" viewBox="0 0 200 200" xmlns="${SVG}">
        <defs>
          <linearGradient id="lase-grad" gradientUnits="userSpaceOnUse" x1="68.4" y1="129" x2="130.6" y2="70.2">
            <stop offset="0" stop-color="#c7fc63"/>
            <stop offset=".52" stop-color="#7ef7b8"/>
            <stop offset="1" stop-color="#5ff3ff"/>
          </linearGradient>
          <linearGradient id="lase-chamfer-grad" gradientUnits="userSpaceOnUse" x1="50.8" y1="148.8" x2="149.2" y2="51.0">
            <stop offset="0" stop-color="rgba(255,232,196,0)"/>
            <stop offset=".45" stop-color="rgba(255,236,204,.86)"/>
            <stop offset=".65" stop-color="rgba(220,255,248,.94)"/>
            <stop offset="1" stop-color="rgba(180,248,255,0)"/>
          </linearGradient>
          <filter id="lase-glow" x="-45%" y="-45%" width="190%" height="190%">
            <feGaussianBlur stdDeviation="3.4" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
        <path class="lase-chamfer" d="${CHAMFER_PATH}"/>
        <g filter="url(#lase-glow)">
          <path class="lase-beam" d="${BEAM_PATH}"/>
        </g>
        <path class="lase-core" d="${BEAM_PATH}"/>
      </svg>
    </div>
    <div class="lase-out"></div>
    <p class="lase-tele" lang="en"><span data-k>PUMP 808 nm ·</span> <b data-v>0.0 W</b></p>
    <button type="button" class="lase-skip" tabindex="-1" lang="en">SKIP ›</button>`;
  document.body.appendChild(overlay);
  root.dataset.intro = 'playing';

  const bg = overlay.querySelector('.lase-bg');
  const reticle = overlay.querySelector('.lase-reticle');
  const pump = overlay.querySelector('.lase-pump');
  const canvas = overlay.querySelector('canvas');
  const stage = overlay.querySelector('.lase-stage');
  const halo = overlay.querySelector('.lase-halo');
  const crystalImg = overlay.querySelector('.lase-crystal-img');
  const mark = overlay.querySelector('.lase-mark');
  const chamfer = overlay.querySelector('.lase-chamfer');
  const beam = overlay.querySelector('.lase-beam');
  const core = overlay.querySelector('.lase-core');
  const out = overlay.querySelector('.lase-out');
  const tele = overlay.querySelector('.lase-tele');
  const teleK = tele.querySelector('[data-k]');
  const teleV = tele.querySelector('[data-v]');
  const skipBtn = overlay.querySelector('.lase-skip');

  const anims = [];
  let raf = 0;
  let done = false;
  let started = false;
  let tStart = 0;
  let noiseLevel = 0;
  const fired = new Set();

  const animate = (el, frames, opts) => {
    const a = el.animate(frames, { fill: 'forwards', ...opts });
    anims.push(a);
    return a;
  };

  // Prepare SVG draw-on states
  const beamLen = beam.getTotalLength();
  for (const p of [beam, core]) {
    p.style.strokeDasharray = `${beamLen}`;
    p.style.strokeDashoffset = `${beamLen}`;
  }
  const chamferLen = chamfer.getTotalLength();
  chamfer.style.strokeDasharray = `${chamferLen * 0.42} ${chamferLen}`;
  chamfer.style.strokeDashoffset = `${chamferLen * 0.48}`;

  // Canvas: spontaneous emission micro-photons sampled strictly along the internal N-channel
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const ctx2d = canvas.getContext('2d');
  function sizeCanvas() {
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
  }
  sizeCanvas();

  function svgToScreen(x, y) {
    const r = stage.getBoundingClientRect();
    return [r.left + (x / 200) * r.width, r.top + (y / 200) * r.height, r.width / 200];
  }

  function renderParticles() {
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    if (noiseLevel <= 0.001) return;
    const count = Math.round(24 + noiseLevel * 136);
    for (let i = 0; i < count; i++) {
      const sIdx = (Math.random() * 3) | 0;
      const s = SEGS[sIdx];
      const u = Math.random();
      const spread = (1 - noiseLevel * 0.38) * 11.5;
      const jx = (Math.random() - 0.5) * spread;
      const jy = (Math.random() - 0.5) * spread * 0.55;
      const [x, y, k] = svgToScreen(
        s[0] + (s[2] - s[0]) * u + jx,
        s[1] + (s[3] - s[1]) * u + jy
      );
      const a = Math.min(1, (0.25 + Math.random() * 0.75) * noiseLevel);
      const cyanBias = sIdx === 2 ? 0.85 : sIdx === 1 ? u : 0.12;
      ctx2d.fillStyle = Math.random() < cyanBias ? `rgba(110,246,255,${a})` : `rgba(204,254,112,${a})`;
      const r = (0.65 + Math.random() * 1.25) * k * dpr;
      ctx2d.beginPath();
      ctx2d.arc(x * dpr, y * dpr, r, 0, Math.PI * 2);
      ctx2d.fill();
    }
  }

  const once = (key, fn) => {
    if (fired.has(key)) return;
    fired.add(key);
    fn();
  };

  function tick(now) {
    if (done) return;
    if (!started) {
      started = true;
      tStart = now;
    }
    const dt = now - tStart;

    // Continuous 808 nm pump wattage ramp & spontaneous emission buildup
    if (dt < 960) {
      const p = Math.max(0, Math.min(1, (dt - 120) / 840));
      teleV.textContent = (18.6 * p * p).toFixed(1) + ' W';
    }
    if (dt >= 340 && dt < 960) {
      const u = Math.min(1, (dt - 340) / 620);
      noiseLevel = u * u;
    } else if (dt >= 960) {
      noiseLevel = 0;
    }
    renderParticles();

    // 0.08 s  precision darkroom reticle fades in
    if (dt >= 80) once('reticle', () => {
      animate(reticle, [{ opacity: 0 }, { opacity: 1 }], { duration: 460, easing: 'ease-out' });
    });

    // 0.16 s  808 nm crimson diode pump glow rises
    if (dt >= 160) once('pump', () => {
      animate(pump, [
        { opacity: 0, transform: 'translate(-50%,-50%) scale(.88)' },
        { opacity: 1, transform: 'translate(-50%,-50%) scale(1)' },
      ], { duration: 740, easing: 'ease-out' });
    });

    // 0.34 s  cold unlit obsidian crystal emerges; spontaneous emission builds inside channel
    if (dt >= 340) once('cold', () => {
      animate(crystalImg, [
        { opacity: 0, filter: 'saturate(0.03) brightness(0.32) contrast(1.26)', transform: 'scale(.975)' },
        { opacity: 0.42, filter: 'saturate(0.04) brightness(0.46) contrast(1.22)', transform: 'scale(1)' },
      ], { duration: 580, easing: 'cubic-bezier(.22,1,.36,1)' });
      teleK.textContent = 'PUMP 808 nm · GAIN ·';
    });

    // 0.50 s  razor-sharp specular sheen sweeps down the crystal's diagonal chamfer
    if (dt >= 500) once('chamfer', () => {
      animate(chamfer, [
        { opacity: 0, strokeDashoffset: chamferLen * 0.48 },
        { opacity: 0.94, offset: 0.38 },
        { opacity: 0, strokeDashoffset: -chamferLen * 0.95 },
      ], { duration: 520, easing: 'cubic-bezier(.4,0,.2,1)' });
    });

    // 0.96 s  LASING THRESHOLD: fluorescence collapses → coherent beam ignites real 3D crystal
    if (dt >= 960) once('lase', () => {
      animate(beam, [{ strokeDashoffset: beamLen }, { strokeDashoffset: 0 }], { duration: 240, easing: 'cubic-bezier(.52,0,.3,1)' });
      animate(core, [{ strokeDashoffset: beamLen }, { strokeDashoffset: 0 }], { duration: 240, easing: 'cubic-bezier(.52,0,.3,1)' });
      animate(crystalImg, [
        { opacity: 0.42, filter: 'saturate(0.04) brightness(0.46) contrast(1.22)', transform: 'scale(1)' },
        { opacity: 1, filter: 'saturate(1.24) brightness(1.16) contrast(1.06)', transform: 'scale(1.016)', offset: 0.58 },
        { opacity: 1, filter: 'saturate(1.06) brightness(1.04) contrast(1.04)', transform: 'scale(1)' },
      ], { duration: 380, easing: 'cubic-bezier(.22,1,.36,1)' });
      animate(halo, [
        { opacity: 0, transform: 'scale(.88)' },
        { opacity: 0.95, transform: 'scale(1.02)', offset: 0.45 },
        { opacity: 0.62, transform: 'scale(1)' },
      ], { duration: 480, easing: 'ease-out' });
      animate(pump, [{ opacity: 1 }, { opacity: 0.16 }], { duration: 440, easing: 'ease-out' });
      tele.dataset.state = 'lasing';
      teleK.textContent = 'LASING · 1064 → 532 nm ·';
      teleV.textContent = 'TEM₀₀';
    });

    // 1.22 s  output coupling beam launches horizontally right; SVG beam yields smoothly to real crystal
    if (dt >= 1220) once('out', () => {
      const [x, y] = svgToScreen(130.6, 70.2);
      out.style.left = `${x}px`;
      out.style.top = `${y - 1}px`;
      out.style.width = `${Math.max(0, innerWidth - x)}px`;
      animate(out, [
        { transform: 'scaleX(0)', opacity: 1 },
        { transform: 'scaleX(1)', opacity: 1 },
      ], { duration: 220, easing: 'cubic-bezier(.28,0,.18,1)' });
      animate(mark, [{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-out' });
    });

    // 1.40 s  clear intro telemetry & skip pill BEFORE the live HUD / hero reveal (zero text overlap)
    if (dt >= 1400) once('clear-tele', () => {
      for (const el of [tele, skipBtn]) {
        animate(el, [{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], { duration: 170, easing: 'ease-out' });
      }
    });

    // 1.56 s  transparent-cutout crystal glides cleanly & docks pixel-for-pixel into .nav-shell .wordmark-icon
    if (dt >= 1560) once('dock', () => {
      const target = document.querySelector('.nav-shell .wordmark-icon');
      const from = stage.getBoundingClientRect();
      let frames;
      if (target && target.getBoundingClientRect().width) {
        const to = target.getBoundingClientRect();
        const dx = to.left + to.width / 2 - (from.left + from.width / 2);
        const dy = to.top + to.height / 2 - (from.top + from.height / 2);
        const s = to.width / from.width;
        frames = [
          { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 },
          { transform: `translate(calc(-50% + ${dx * 0.94}px), calc(-50% + ${dy * 0.94}px)) scale(${s * 1.08})`, opacity: 0.96, offset: 0.78 },
          { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(${s})`, opacity: 0 },
        ];
      } else {
        frames = [
          { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 },
          { transform: 'translate(-50%,-50%) scale(.72)', opacity: 0 },
        ];
      }
      animate(stage, frames, { duration: 540, easing: 'cubic-bezier(.72,0,.2,1)' });
      animate(halo, [{ opacity: getComputedStyle(halo).opacity }, { opacity: 0 }], { duration: 220, easing: 'ease-out' });
      for (const el of [pump, reticle, canvas, out]) {
        animate(el, [{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], { duration: 280, easing: 'ease-out' });
      }
      animate(bg, [{ opacity: 1 }, { opacity: 0 }], { duration: 560, easing: 'ease-in-out' });
    });

    // 1.82 s  reveal hero typography, navbar crystal & live engineering HUD
    if (dt >= 1820) once('reveal', () => endIntro());

    // 2.20 s  clean teardown
    if (dt >= 2200) {
      teardown();
      return;
    }

    raf = requestAnimationFrame(tick);
  }

  // Hard failsafe in case a background tab throttles requestAnimationFrame
  const failsafe = setTimeout(() => {
    endIntro();
    teardown();
  }, 3800);

  // Start the RAF timeline as soon as the compact WebP cutout is decoded (max 120 ms wait)
  const startTimeline = () => {
    if (!done && !raf) raf = requestAnimationFrame(tick);
  };
  if (typeof crystalImg.decode === 'function') {
    Promise.race([
      crystalImg.decode().catch(() => {}),
      new Promise(r => setTimeout(r, 120)),
    ]).then(startTimeline);
  } else {
    startTimeline();
  }

  function teardown() {
    if (done && !overlay.isConnected) return;
    done = true;
    clearTimeout(failsafe);
    cancelAnimationFrame(raf);
    removeEventListener('resize', sizeCanvas);
    for (const type of SKIP_EVENTS) removeEventListener(type, skip, true);
    overlay.remove();
  }

  // Skip: clean 220 ms fade, instant reveal
  const SKIP_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
  function skip() {
    if (done) return;
    done = true;
    clearTimeout(failsafe);
    cancelAnimationFrame(raf);
    anims.forEach(a => a.cancel());
    overlay.style.transition = 'opacity .22s ease';
    overlay.style.opacity = '0';
    endIntro();
    setTimeout(() => {
      removeEventListener('resize', sizeCanvas);
      for (const type of SKIP_EVENTS) removeEventListener(type, skip, true);
      overlay.remove();
    }, 240);
  }
  for (const type of SKIP_EVENTS) addEventListener(type, skip, { capture: true, passive: true });
  addEventListener('resize', sizeCanvas);
}
