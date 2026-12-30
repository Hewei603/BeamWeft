import {crystalMode, traceCrystal, reductionOffset} from './crystal-cavity.js';
import {getLang, t} from './i18n.js';
export {cavityMode, traceCavity} from './crystal-cavity.js';

const presets = {
  standard: {length:240, r1:150, r2:180},
  plano: {length:110, r1:Infinity, r2:220},
  confocal: {length:150 + reductionOffset(), r1:150, r2:150},
  unstable: {length:180, r1:100, r2:300},
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const limits = {length:[40,500], r1:[60,500], r2:[60,500]};
const stateLabel = s => ({
  stable: t('稳定腔', 'Stable Cavity', '安定共振器', 'Stabiler Resonator'),
  confocal: t('共焦简并', 'Confocal Degenerate', '共焦点縮退', 'Konfokale Entartung'),
  boundary: t('稳定边界', 'Stability Boundary', '安定限界', 'Stabilitätsgrenze'),
  unstable: t('非稳腔', 'Unstable Cavity', '不安定共振器', 'Instabiler Resonator', '不安定共振器', 'Instabil'),
})[s] || s;
const displayNumber = str => getLang() === 'de' ? String(str).replace('.', ',') : str;
const mono = n => Number.isFinite(n) ? displayNumber(n.toFixed(1)) : '—';
const poly = points => points.map(pair => pair.map(v => v.toFixed(2)).join(',')).join(' ');
function niceScale(value) {
  const decade = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 3, 5, 7.5, 10].find(n => n * decade >= value) * decade;
}

// Rationalized circular sag avoids cancellation for a shallow surface.
export function sphericalSag(radius, heightMm) {
  if (radius === Infinity) return 0;
  const r = Math.abs(radius);
  if (!(r > 0 && Math.abs(heightMm) <= r)) throw new RangeError(t(
    '镜面剖面超出球面范围。', 'Mirror section extends beyond the sphere.',
    'ミラーの断面が球面の範囲を超えています。', 'Der Spiegelquerschnitt reicht über die Kugelfläche hinaus.'));
  return Math.sign(radius) * heightMm ** 2 / (r + Math.sqrt((r - heightMm) * (r + heightMm)));
}

function mirrorPath({vertex, mid, halfHeight, halfApertureMm, axialPxPerMm, radius, towardsCavity}) {
  const points = Array.from({length:33}, (_, i) => {
    const f = (i - 16) / 16;
    const x = vertex + towardsCavity * axialPxPerMm * sphericalSag(radius, f * halfApertureMm);
    return [x.toFixed(5), (mid + f * halfHeight).toFixed(3)].join(',');
  });
  return 'M' + points.join('L');
}

export function plotEnvelope(svg, model, view, uid, width, rays) {
  const compact = width < 450, h = compact ? 257 : 273;
  const left = compact ? 36 : 48, right = width - 30, top = 83, bottom = h - 28;
  const mid = (top + bottom) / 2;
  const zMax = Math.ceil(model.length / 50) * 50;
  const x = z => left + (right - left) * z / zMax;
  const maximum = view === 'mode' ? niceScale(Math.max(model.radiusAt(0), model.radiusAt(model.length)) * 1150) : 400;
  const y = um => mid - um / maximum * (mid - top);
  const x2 = x(model.length);
  const crystal = model.geometry;
  const content = [`<defs><clipPath id="${uid}-glass"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}"/></clipPath>
    <linearGradient id="${uid}-fill" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#9af4b9" stop-opacity=".28"/><stop offset=".46" stop-color="#66c9a2" stop-opacity=".06"/><stop offset="1" stop-color="#9af4b9" stop-opacity=".28"/></linearGradient>
    <linearGradient id="${uid}-facet" x1="0%" y1="0%" x2="100%" y2="100%"><stop stop-color="#cbd6ff"/><stop offset=".19" stop-color="#8676a8"/><stop offset=".52" stop-color="#443c65"/><stop offset=".8" stop-color="#706698"/><stop offset="1" stop-color="#b3c8c1"/></linearGradient></defs>`];
  if (crystal) {
    content.push(`<rect class="cr-crystal-span" x="${x(crystal.front)}" y="${top}" width="${x(crystal.back)-x(crystal.front)}" height="${bottom-top}"/>`);
  }
  for (const tick of [-maximum, -maximum/2, 0, maximum/2, maximum]) {
    content.push(`<path class="cr-grid" d="M${left} ${y(tick)}H${right}"/>`);
    if (!compact || tick === 0 || Math.abs(tick) === maximum) content.push(`<text x="${left-6}" y="${y(tick)+3}" text-anchor="end">${displayNumber(tick)}</text>`);
  }
  const zStep = compact ? zMax/2 : zMax/4;
  for (let z = 0; z <= zMax; z += zStep) {
    content.push(`<path class="cr-grid" d="M${x(z)} ${top}V${bottom}"/><text x="${x(z)}" y="${h-6}" text-anchor="middle">${displayNumber(z)}</text>`);
  }
  content.push(`<path class="cr-axis" d="M${left} ${mid}H${right}"/><g clip-path="url(#${uid}-glass)">`);
  if (view === 'mode') {
    const samples = Array.from({length:97}, (_, i) => model.length * i / 96);
    if (crystal) samples.push(crystal.front, crystal.back);
    const profile = [...new Set(samples)].sort((a,b) => a-b).map(z => [x(z), model.radiusAt(z) * 1000]);
    const upper = profile.map(([px, um]) => [px, y(um)]);
    const lower = profile.map(([px, um]) => [px, y(-um)]);
    content.push(`<polygon points="${poly(upper.concat([...lower].reverse()))}" fill="url(#${uid}-fill)"/>`);
    const halfIntensity = Math.sqrt(Math.log(2)/2);
    for (const factor of [-1, -halfIntensity, halfIntensity, 1]) {
      const line = profile.map(([px, um]) => [px, y(um * factor)]);
      content.push(`<polyline points="${poly(line)}" class="${Math.abs(factor) === 1 ? 'cr-edge' : 'cr-inner'}"/>`);
    }
    if (model.waistZ >= 0 && model.waistZ <= model.length) content.push(`<path class="cr-waist" d="M${x(model.waistZ)} ${top+2}V${bottom-2}"/>`);
  } else {
    for (const [i, ray] of rays.entries()) {
      // An unstable ray can grow by orders of magnitude on every pass. Clip in
      // physical coordinates before converting to the SVG rasterizer's units.
      const strokes = [];
      for (const segment of ray.segments ?? [ray]) {
        const a = segment.y0*1000, b = segment.y1*1000;
        if (Math.min(a,b) > maximum || Math.max(a,b) < -maximum) continue;
        const zAt = v => segment.z0 + (v-a)/(b-a)*(segment.z1-segment.z0);
        const from = clamp(a,-maximum,maximum), to = clamp(b,-maximum,maximum);
        const z0 = from === a ? segment.z0 : zAt(from), z1 = to === b ? segment.z1 : zAt(to);
        strokes.push(`M${x(z0)} ${y(from)}L${x(z1)} ${y(to)}`);
      }
      if (strokes.length) content.push(`<path class="cr-ray" opacity="${(.94 - i * .045).toFixed(2)}" d="${strokes.join(' ')}"/>`);
    }
  }
  content.push('</g>');
  const sectionMid = 45, sectionHalfHeight = 21, referenceHalfAperture = 20;
  content.push(`<path class="cr-section-axis" d="M${left} ${sectionMid}H${x2}"/>`);
  if (crystal) {
    const start = x(crystal.front), end = x(crystal.back), span = end-start;
    const half = Math.min(12, span*.48), bevel = Math.min(5, span*.16);
    const outline = `M${start} ${-half*.55}l${bevel} ${-half*.45}H${end-bevel}L${end} ${-half*.55}V${half*.55}l${-bevel} ${half*.45}H${start+bevel}L${start} ${half*.55}Z`;
    content.push(`<g class="cr-crystal" transform="translate(0 ${sectionMid})" aria-hidden="true">
      <path class="cr-crystal-body" fill="url(#${uid}-facet)" d="${outline}"/>
      <path class="cr-crystal-face" d="M${start} ${-half*.55}H${end}L${end-bevel} ${-half}H${start+bevel}Z"/>
      <path class="cr-crystal-cut" d="M${end-bevel} ${-half}V${half}M${start+bevel} ${half}L${start} ${half*.55}H${end}"/>
      <path class="cr-crystal-light" d="M${start} 0H${end}"/><path class="cr-crystal-glint" pathLength="100" d="M${start} 0H${end}"/>
    </g>`);
  }
  for (const [vertex, towardsCavity, radius, name] of [[left,1,model.r1,'M1'],[x2,-1,model.r2,'M2']]) {
    const reference = mirrorPath({vertex, mid:sectionMid, halfHeight:sectionHalfHeight, halfApertureMm:referenceHalfAperture,
      axialPxPerMm:6 * sectionHalfHeight / referenceHalfAperture, radius, towardsCavity});
    const physical = mirrorPath({vertex, mid, halfHeight:mid-top, halfApertureMm:maximum/1000,
      axialPxPerMm:(right-left)/zMax, radius, towardsCavity});
    const anchor = towardsCavity > 0 ? 'start' : 'end';
    const label = Number.isFinite(radius) ? radius + ' mm' : '∞';
    content.push(`<path class="cr-mirror" data-mirror="${name}" d="${reference}"><title>${name} · R = ${label}</title></path>
      <path class="cr-mirror-plane" data-physical-mirror="${name}" d="${physical}"/>
      <text class="cr-mirror-label" x="${vertex}" y="15" text-anchor="${anchor}">${compact ? name : name+' · '+label}</text>`);
  }
  content.push(`<text class="cr-radial-unit" x="${left}" y="${top-3}">${t('径向位置 / µm', 'Radial position / µm', '半径方向の位置 / µm', 'Radialposition / µm')}</text>`);
  if (view === 'mode') content.push(`<g data-cursor><line class="cr-probe" y1="${top}" y2="${bottom}"/><circle r="3.6" class="cr-point"/></g>`);
  else content.push(`<g clip-path="url(#${uid}-glass)" aria-hidden="true">
    <g data-flight><line class="cr-flight-tail"/><circle class="cr-flight-glow" r="7"/><circle class="cr-flight-core" r="2.3"/></g>
    <g data-impact><circle class="cr-impact-ring"/><circle class="cr-impact-core" r="3"/></g></g>`);
  svg.setAttribute('viewBox', `0 0 ${width} ${h}`);
  svg.innerHTML = content.join('');
  return {x, y, left, right:x2, width, maximum};
}

const atlas = {w:318, h:191, x0:38, x1:306, y0:13, y1:156};
function atlasX(length) { return atlas.x0 + (length-40)/460*(atlas.x1-atlas.x0); }
function atlasY(radius) { return atlas.y1 - (radius-60)/440*(atlas.y1-atlas.y0); }
// Split the L × |R2| viewport at the exact g1*g2 = 0 and 1 boundaries.
// The sign of the stability condition is constant inside each remaining cell.
export function stableCells(r1, face, offset = 0) {
  const cuts = [], plane = face === 0;
  if (Number.isFinite(r1)) cuts.push(([l]) => l-offset-r1);
  if (!plane) {
    cuts.push(([l,r]) => face*r-(l-offset));
    if (Number.isFinite(r1)) cuts.push(([l,r]) => face*r+r1-(l-offset));
  }
  let cells = [[[40,60],[500,60],[500,500],[40,500]]];
  for (const distance of cuts) {
    const split = [];
    for (const cell of cells) {
      const signs = cell.map(distance);
      if (!signs.some(v => v > 0) || !signs.some(v => v < 0)) {
        split.push(cell);
        continue;
      }
      const positive = [], negative = [];
      cell.forEach((a,i) => {
        const j = (i+1)%cell.length, b = cell[j], da = signs[i], db = signs[j];
        if (da >= 0) positive.push(a);
        if (da <= 0) negative.push(a);
        if (da * db < 0) {
          const t = da/(da-db);
          const hit = [a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])];
          positive.push(hit); negative.push(hit);
        }
      });
      split.push(positive,negative);
    }
    cells = split;
  }
  return cells.filter(cell => {
    const l = cell.reduce((sum,p) => sum+p[0],0)/cell.length;
    const magnitude = cell.reduce((sum,p) => sum+p[1],0)/cell.length;
    const reduced = l-offset;
    const product = (1-reduced/r1) * (plane ? 1 : 1-reduced/(face*magnitude));
    return product > 0 && product < 1;
  });
}
function plotAtlas(svg, model, uid) {
  const {x0,x1,y0,y1} = atlas;
  const {r1,r2} = model, face = Number.isFinite(r2) ? Math.sign(r2) : 0;
  const shapes = [];
  const polygon = points => `<polygon points="${poly(points.map(([l,r])=>[atlasX(l), atlasY(r)]))}" class="cr-island"/>`;
  const offset = model.length - model.geometry.reducedLength;
  const regions = stableCells(r1, face, offset);
  shapes.push(...regions.map(polygon));
  const boundary = (l0,r0,l1,r1) => `<path class="cr-boundary" d="M${atlasX(l0)} ${atlasY(r0)}L${atlasX(l1)} ${atlasY(r1)}"/>`;
  if (face !== 0) shapes.push(boundary(40,(40-offset)*face,500,(500-offset)*face));
  if (Number.isFinite(r1)) {
    shapes.push(boundary(r1+offset,60,r1+offset,500));
    if (face !== 0) shapes.push(boundary(40,face*(40-offset-r1),500,face*(500-offset-r1)));
  }
  for (const l of [100,200,300,400,500]) shapes.push(`<path class="cr-map-grid" d="M${atlasX(l)} ${y0}V${y1}"/>`);
  if (face) for (const r of [100,200,300,400,500]) shapes.push(`<path class="cr-map-grid" d="M${x0} ${atlasY(r)}H${x1}"/>`);
  const lx = atlasX(model.length), ry = face ? atlasY(Math.abs(r2)) : (y0+y1)/2;
  const labels = face ? [60,250,500].map(r => `<text x="${x0-7}" y="${atlasY(r)+3}" text-anchor="end">${r*face}</text>`) : [];
  for (const l of [40,250,500]) labels.push(`<text x="${atlasX(l)}" y="${y1+15}" text-anchor="middle">${l}</text>`);
  svg.innerHTML = `<defs><clipPath id="${uid}-map"><rect x="${x0}" y="${y0}" width="${x1-x0}" height="${y1-y0}"/></clipPath></defs>
    <rect x="${x0}" y="${y0}" width="${x1-x0}" height="${y1-y0}" class="cr-map-back"/>
    <g clip-path="url(#${uid}-map)">${shapes.join('')}
      <path class="cr-crosshair" d="${face ? 'M'+x0+' '+ry+'H'+x1 : ''}M${lx} ${y0}V${y1}"/></g>
    ${labels.join('')}<text x="${(x1+x0)/2}" y="188" text-anchor="middle">L / mm</text>
    <circle cx="${lx}" cy="${ry}" r="6.5" class="cr-map-ring"/><circle cx="${lx}" cy="${ry}" r="2" class="cr-map-dot"/>`;
  return regions.length > 0;
}

let sequence = 0;
export function mountInstrument(root) {
  if (root.dataset.instrumentReady) return;
  root.dataset.instrumentReady = 'true';
  const uid = 'cavity-' + ++sequence;
  const slider = (key,label,symbol) => `<div class="cr-control">
    <div><label for="${uid}-${key}"><span data-cr-label="${key}">${label}</span> <b>${symbol}</b></label><output data-read="${key}" for="${uid}-${key}"></output></div>
    <input id="${uid}-${key}" data-param="${key}" type="range" min="${limits[key][0]}" max="${limits[key][1]}" step="1" value="${presets.standard[key]}"></div>`;
  root.innerHTML = `<div class="cr">
    <div class="cr-panels"><section class="cr-scope" aria-label="腔内传播">
      <div class="cr-panel-head"><div class="cr-status" role="status"></div><div class="cr-switch" role="group" aria-label="传播图显示">
        <button type="button" data-view-mode="mode">腔模</button><button type="button" data-view-mode="ray">往返光线</button></div></div>
      <div class="cr-plot-labels"><span data-cr-mirror-note>镜面剖面 · 参考直径 40 mm<br>轴向放大 6 倍</span><span data-curve-label></span></div>
      <svg class="cr-plot" role="slider" tabindex="0" aria-label="沿光轴移动测量探针" aria-orientation="horizontal" aria-valuemin="0"></svg>
      <div class="cr-plot-foot"><output data-probe aria-live="off"></output><span>z / mm</span></div>
      <div class="cr-transport" data-transport hidden><div class="cr-transport-line"><span data-flight-progress></span></div><div class="cr-transport-row">
        <button type="button" data-play>播放往返</button><button type="button" data-step>逐次反射</button><output data-flight-read aria-live="off"></output>
      </div></div>
      <dl class="cr-readings"><div><dt data-cr-dt="waist">束腰半径</dt><dd data-result="waist"></dd></div><div><dt data-cr-dt="waistZ">束腰 z（M1 = 0）</dt><dd data-result="waistZ"></dd></div><div><dt data-cr-dt="w1">M1 光斑半径</dt><dd data-result="w1"></dd></div><div><dt data-cr-dt="w2">M2 光斑半径</dt><dd data-result="w2"></dd></div></dl>
    </section><section class="cr-atlas" aria-label="腔长和曲率扫描">
      <div class="cr-panel-head"><h4 data-cr-atlas-title>腔稳定图</h4><span class="cr-island-key"><i></i><span data-cr-stable-key>稳定区</span></span></div>
      <div class="cr-map-unit">R₂ / mm</div><svg class="cr-map" viewBox="0 0 318 191" preserveAspectRatio="xMidYMid meet" tabindex="0" role="group" aria-label="二维稳定图，左右键调整腔长，上下键调整第二面镜曲率，按住 Shift 每次调整 10 毫米"></svg>
      <p class="cr-map-tip">拖动十字点，同时调整腔长和 M2 曲率。</p></section></div>
    <div class="cr-controls">${slider('length','腔长','L')}${slider('r1','M1 曲率','R₁')}${slider('r2','M2 曲率','R₂')}</div>
    <div class="cr-report"><label class="cr-preset"><select aria-label="选择谐振腔预设"><option value="standard">双凹基准腔</option><option value="plano">平凹腔</option><option value="confocal">对称共焦腔</option><option value="unstable">非稳腔</option><option value="custom" disabled>自定义</option></select></label>
      ${['r1','r2'].map((key,i) => `<label class="cr-face"><span data-cr-face="${key}">M${i+1} 镜面</span> <select data-face="${key}"><option value="1">凹面</option><option value="0">平面</option><option value="-1">凸面</option></select></label>`).join('')}<p data-diagnosis></p></div>
  </div>`;
  const get = sel => root.querySelector(sel);
  const sliders = Object.fromEntries(Array.from(root.querySelectorAll('[data-param]'), field => [field.dataset.param, field]));
  const plot = get('.cr-plot'), map = get('.cr-map'), preset = get('.cr-preset select');
  const faces = {r1:get('[data-face=r1]'), r2:get('[data-face=r2]')};
  function signedRadius(key) {
    const face = Number(faces[key].value);
    return face ? face * sliders[key].valueAsNumber : Infinity;
  }
  const probe = get('[data-probe]'), stateNode = get('.cr-status'), note = get('[data-diagnosis]');
  const modes = Array.from(root.querySelectorAll('[data-view-mode]'));
  let model, layout, preferred = 'mode', view, fraction = .5, lastWidth;
  const transport = get('[data-transport]'), play = get('[data-play]'), stepButton = get('[data-step]');
  const flightRead = get('[data-flight-read]'), flightProgress = get('[data-flight-progress]');
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let motionAllowed = document.documentElement.dataset.motion !== 'off';
  let visible = typeof IntersectionObserver === 'undefined', playing = true;
  let rays = [], marks, phase = 0, frame = 0, lastTime;
  const canAnimate = () => motionAllowed && !reduced?.matches;

  function showFlight() {
    if (!marks) return;
    const i = Math.min(Math.floor(phase), rays.length-1);
    const part = phase-i, ray = rays[i];
    const at = t => {
      const {z,y} = ray.at(t);
      return {z,um:y*1000};
    };
    const head = at(part), inFrame = Math.abs(head.um) <= layout.maximum;
    marks.packet.style.display = inFrame ? '' : 'none';
    if (inFrame) {
      const x=layout.x(head.z), y=layout.y(head.um);
      for (const circle of marks.head) { circle.setAttribute('cx',x); circle.setAttribute('cy',y); }
      const tail = at(Math.max(0,part-.065));
      marks.tail.setAttribute('x1',layout.x(tail.z)); marks.tail.setAttribute('y1',layout.y(clamp(tail.um,-layout.maximum,layout.maximum)));
      marks.tail.setAttribute('x2',x); marks.tail.setAttribute('y2',y);
    }
    const hit = Math.floor(phase), elapsed = phase-hit;
    const last = hit > 0 ? rays[hit-1] : null;
    const showImpact = last && elapsed < .21 && Math.abs(last.y1*1000) <= layout.maximum;
    marks.impact.style.display = showImpact ? '' : 'none';
    if (showImpact) {
      marks.impact.setAttribute('transform',`translate(${layout.x(last.z1)} ${layout.y(last.y1*1000)})`);
      marks.impact.setAttribute('opacity',String(1-elapsed/.21));
      marks.ring.setAttribute('r',String(5+elapsed*36));
    }
    marks.m1.classList.toggle('cr-hit',Boolean(showImpact && hit%2===0));
    marks.m2.classList.toggle('cr-hit',Boolean(showImpact && hit%2===1));
    flightProgress.style.transform = 'scaleX(' + phase/rays.length + ')';
    const atMirror = elapsed === 0;
    const next = i % 2 === 0 ? 'M2' : 'M1';
    const current = i % 2 === 0 ? 'M1' : 'M2';
    const leg = atMirror
      ? t(`到达 ${current}`, `at ${current}`, `${current} に到達`, `an ${current}`)
      : t(next === 'M2' ? '前往 M2' : '返回 M1', `to ${next}`, `${next} へ`, `zu ${next}`);
    const text = phase === 0 ? t('起点 M1', 'Start M1', '開始点 M1', 'Start an M1')
      : phase === rays.length ? t('第 6 次往返完成 · M1', '6 round trips complete · M1', '6 往復完了 · M1', '6 Umläufe beendet · M1')
      : `${t('往返', 'Pass', '往復', 'Umlauf')} ${Math.floor(i/2)+1} / 6 · ${leg}`;
    const reading = inFrame ? text : text + t(' · 视场外', ' · out of view', ' · 視野外', ' · außerhalb des Bilds');
    if (flightRead.textContent !== reading) flightRead.textContent = reading;
  }
  function syncFlight() {
    if (frame) window.cancelAnimationFrame(frame);
    frame=0; lastTime=undefined;
    if (view !== 'ray') return;
    play.disabled = !canAnimate();
    play.textContent = play.disabled ? t('已减少动效', 'Motion reduced', '動きを制限中', 'Animation aus')
      : playing ? t('暂停', 'Pause', '一時停止', 'Pause')
      : phase === rays.length ? t('重播往返', 'Replay', '再度再生', 'Wiederholen') : t('播放往返', 'Play', '再生', 'Abspielen');
    stepButton.textContent = phase === rays.length ? t('回到起点', 'Reset', '先頭に戻る', 'Zurücksetzen') : t('逐次反射', 'Step', '次の反射', 'Nächste Reflexion');
    showFlight();
    if (!playing || !canAnimate() || !visible || document.hidden || !window.requestAnimationFrame) return;
    const advance = time => {
      frame=0;
      if (lastTime !== undefined) phase = Math.min(rays.length,phase+Math.min(90,time-lastTime)/680);
      lastTime=time;
      if (phase >= rays.length) { playing=false; syncFlight(); return; }
      showFlight();
      frame=window.requestAnimationFrame(advance);
    };
    frame=window.requestAnimationFrame(advance);
  }
  play.addEventListener('click',() => {
    if (phase >= rays.length) phase=0;
    playing=!playing; syncFlight();
  });
  stepButton.addEventListener('click',() => { playing=false; phase=phase >= rays.length ? 0 : Math.floor(phase)+1; syncFlight(); });
  if (typeof IntersectionObserver !== 'undefined') new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting; syncFlight();
  }).observe(plot);
  document.addEventListener('visibilitychange',syncFlight);
  reduced?.addEventListener('change',syncFlight);
  window.addEventListener('beamweft:motion',e => { motionAllowed=e.detail?.enabled !== false; syncFlight(); });

  function syncStaticLabels() {
    get('.cr-scope').setAttribute('aria-label', t('腔内传播', 'Intracavity propagation', '共振器内の伝搬', 'Ausbreitung im Resonator'));
    get('.cr-switch').setAttribute('aria-label', t('传播图显示', 'Propagation view', '伝搬図の表示切替', 'Darstellung der Ausbreitung'));
    get('.cr-atlas').setAttribute('aria-label', t('腔长和曲率扫描', 'Cavity length and curvature scan', '共振器長と曲率の走査', 'Resonatorlänge und Krümmung variieren'));
    preset.setAttribute('aria-label', t('选择谐振腔预设', 'Choose a cavity preset', '共振器のプリセットを選択', 'Resonatorvorlage auswählen'));
    play.textContent = t('播放往返', 'Play', '再生', 'Abspielen');
    stepButton.textContent = t('逐次反射', 'Step', '次の反射', 'Nächste Reflexion');
    get('[data-view-mode=mode]').textContent = t('腔模', 'Cavity Mode', '共振器モード', 'Mode');
    get('[data-view-mode=ray]').textContent = t('往返光线', 'Ray Trace', '光線追跡', 'Strahlverlauf');
    get('[data-cr-mirror-note]').innerHTML = t('镜面剖面 · 参考直径 40 mm<br>轴向放大 6 倍', 'Mirror profile · 40 mm ref Ø<br>6× axial exaggeration', 'ミラー断面 · 基準径 40 mm<br>光軸方向を 6 倍に拡大', 'Spiegelprofil · Ø 40 mm<br>Axial 6-fach vergrößert');
    get('[data-cr-dt=waist]').textContent = t('束腰半径', 'Waist radius', 'ビームウエスト半径', 'Taillenradius');
    get('[data-cr-dt=waistZ]').textContent = t('束腰 z（M1 = 0）', 'Waist z (M1 = 0)', 'ウエスト位置 z（M1 = 0）', 'Taille z (M1 = 0)');
    get('[data-cr-dt=w1]').textContent = t('M1 光斑半径', 'M1 spot radius', 'M1 ビーム半径', 'Strahlradius M1');
    get('[data-cr-dt=w2]').textContent = t('M2 光斑半径', 'M2 spot radius', 'M2 ビーム半径', 'Strahlradius M2');
    get('[data-cr-atlas-title]').textContent = t('腔稳定图', 'Stability Map', '安定性マップ', 'Stabilitätskarte');
    get('[data-cr-stable-key]').textContent = t('稳定区', 'Stable zone', '安定領域', 'Stabil');
    get('[data-cr-label=length]').textContent = t('腔长', 'Length', '共振器長', 'Länge');
    get('[data-cr-label=r1]').textContent = t('M1 曲率', 'M1 ROC', 'M1 曲率半径', 'M1-Radius');
    get('[data-cr-label=r2]').textContent = t('M2 曲率', 'M2 ROC', 'M2 曲率半径', 'M2-Radius');
    get('[data-cr-face=r1]').textContent = t('M1 镜面', 'M1 mirror', 'ミラー M1', 'Spiegel M1');
    get('[data-cr-face=r2]').textContent = t('M2 镜面', 'M2 mirror', 'ミラー M2', 'Spiegel M2');
    const pNames = {
      standard: t('双凹基准腔', 'Biconcave', '両凹共振器', 'Konkav–konkav'),
      plano: t('平凹腔', 'Plano-Concave', '平凹共振器', 'Plan–konkav'),
      confocal: t('对称共焦腔', 'Confocal', '対称共焦点型', 'Konfokal'),
      unstable: t('非稳腔', 'Unstable', '不安定共振器', 'Instabil'),
      custom: t('自定义', 'Custom', 'カスタム', 'Eigene Werte'),
    };
    for (const opt of preset.options) if (pNames[opt.value]) opt.textContent = pNames[opt.value];
    for (const sel of Object.values(faces)) {
      sel.options[0].textContent = t('凹面', 'Concave', '凹面', 'Konkav');
      sel.options[1].textContent = t('平面', 'Flat', '平面', 'Plan');
      sel.options[2].textContent = t('凸面', 'Convex', '凸面', 'Konvex');
    }
  }

  function updateProbe() {
    if (view !== 'mode') {
      const time = displayNumber((1000/model.fsrMHz).toFixed(2));
      probe.textContent = t(`往返慢放 · ${time} ns / 往返`, `Slow-mo trace · ${time} ns / round trip`, `低速再生 · ${time} ns / 往復`, `Zeitlupe · ${time} ns / Umlauf`);
      return;
    }
    const z = model.length * fraction, w = model.radiusAt(z) * 1000;
    const cursor = plot.querySelector('[data-cursor]');
    const x = layout.x(z);
    cursor.querySelector('line').setAttribute('x1', x);
    cursor.querySelector('line').setAttribute('x2', x);
    cursor.querySelector('circle').setAttribute('cx', x);
    cursor.querySelector('circle').setAttribute('cy', layout.y(w));
    probe.textContent = `${t('探针', 'Probe', 'プローブ', 'Messpunkt')} z ${mono(z)} mm · w ${mono(w)} µm`;
    plot.setAttribute('aria-valuenow', z.toFixed(1));
    plot.setAttribute('aria-valuetext', t(
      `距 M1 ${mono(z)} 毫米，半径 ${mono(w)} 微米`, `${mono(z)} mm from M1, spot radius ${mono(w)} µm`,
      `M1 から ${mono(z)} mm、ビーム半径 ${mono(w)} µm`, `${mono(z)} mm von M1, Strahlradius ${mono(w)} µm`));
  }
  function draw() {
    lastWidth = Math.max(215, Math.round(plot.getBoundingClientRect().width || 580));
    layout = plotEnvelope(plot, model, view, uid, lastWidth, rays);
    transport.hidden = view !== 'ray';
    marks = view === 'ray' ? {
      packet:plot.querySelector('[data-flight]'), head:plot.querySelectorAll('[data-flight] circle'),
      tail:plot.querySelector('.cr-flight-tail'), impact:plot.querySelector('[data-impact]'),
      ring:plot.querySelector('.cr-impact-ring'), m1:plot.querySelector('[data-mirror=M1]'), m2:plot.querySelector('[data-mirror=M2]'),
    } : null;
    updateProbe();
    syncFlight();
  }
  function update() {
    const length = sliders.length.valueAsNumber, r1 = signedRadius('r1'), r2 = signedRadius('r2');
    model = crystalMode(length,r1,r2);
    const plane2 = r2 === Infinity;
    map.setAttribute('aria-label', plane2 ? t(
      `M2 平面镜的稳定图，腔长 ${length} 毫米，左右键调腔长。`, `Flat M2 stability map, cavity length ${length} mm. Adjust length with the left and right arrow keys.`,
      `M2 が平面鏡の安定性マップ。共振器長は ${length} mm です。左右の矢印キーで長さを調整します。`,
      `Stabilitätskarte mit planem M2. Resonatorlänge ${length} mm. Länge mit Pfeil links oder rechts einstellen.`) :
      t(`二维稳定图，腔长 ${length} 毫米，M2 曲率半径 ${r2} 毫米。左右键调腔长，上下键移动曲率工作点，配合 Shift 以十毫米步进。`,
        `2D stability map, cavity length ${length} mm, M2 radius ${r2} mm. Use left and right to change length, up and down to change radius. Hold Shift for 10 mm steps.`,
        `安定性マップ。共振器長 ${length} mm、M2 の曲率半径 ${r2} mm。左右キーで長さ、上下キーで半径を調整します。Shift キーを押しながら操作すると 10 mm 刻みになります。`,
        `Stabilitätskarte. Resonatorlänge ${length} mm, Krümmungsradius M2 ${r2} mm. Pfeile links und rechts ändern die Länge, oben und unten den Radius. Mit Umschalttaste in 10-mm-Schritten.`));
    get('.cr-map-unit').textContent = plane2 ? t('M2 平面 · R₂ = ∞', 'Flat M2 · R₂ = ∞', 'M2 平面鏡 · R₂ = ∞', 'M2 plan · R₂ = ∞') : 'R₂ / mm';
    get('.cr-map-tip').textContent = plane2 ? t('M2 为平面镜。左右移动工作点调整腔长。', 'M2 is flat. Drag horizontally to adjust cavity length.', 'M2 は平面鏡です。点を左右にドラッグして共振器長を調整します。', 'M2 ist plan. Punkt horizontal ziehen, um die Resonatorlänge zu ändern.') : t('拖动十字点，同时调整腔长和 M2 曲率半径。', 'Drag crosshair to tune cavity length L and M2 curvature.', '十字線の交点をドラッグして、共振器長と M2 の曲率半径を調整します。', 'Fadenkreuz ziehen, um Resonatorlänge und Krümmungsradius von M2 einzustellen.');
    const hasMode = Boolean(model.radiusAt);
    view = hasMode ? preferred : 'ray';
    rays = view === 'ray' ? traceCrystal(length,r1,r2) : [];
    root.querySelector('.cr').dataset.state = model.state;
    stateNode.textContent = stateLabel(model.state);
    sliders.r1.disabled = r1 === Infinity;
    sliders.r2.disabled = plane2;
    for (const [key, field] of Object.entries(sliders)) {
      const value = model[key];
      const label = Number.isFinite(value) ? value + ' mm' : '∞';
      get('[data-read="'+key+'"]').textContent = label;
      field.setAttribute('aria-valuetext', label);
      field.style.setProperty('--fill', (field.valueAsNumber - +field.min) / (+field.max - +field.min) * 100 + '%');
    }
    for (const button of modes) {
      button.disabled = !hasMode && button.dataset.viewMode === 'mode';
      button.setAttribute('aria-pressed', String(button.dataset.viewMode === view));
    }
    preset.value = Object.entries(presets).find(([,v]) => v.length === length && v.r1 === r1 && v.r2 === r2)?.[0] || 'custom';
    get('[data-curve-label]').textContent = view === 'mode' ? t('TEM₀₀ · 1/e² 包络', 'TEM₀₀ · 1/e² envelope', 'TEM₀₀ · 1/e² 包絡線', 'TEM₀₀ · 1/e²-Hüllkurve') : t('近轴示踪 · 固定视场', 'Paraxial rays · fixed view', '近軸光線 · 固定視野', 'Paraxial · festes Sichtfeld');
    plot.setAttribute('role',view === 'mode' ? 'slider' : 'img');
    plot.setAttribute('tabindex',view === 'mode' ? '0' : '-1');
    plot.setAttribute('aria-label',view === 'mode' ? t('沿光轴移动测量探针，使用左右方向键', 'Slide probe along optical axis with left/right arrow keys', '左右の矢印キーでプローブを光軸に沿って移動します。', 'Messpunkt mit der linken oder rechten Pfeiltaste entlang der optischen Achse verschieben.') : t('一条示踪光线在两面腔镜间往返六次的轨迹', 'Six round trips of a paraxial ray inside the cavity', '近軸光線が共振器のミラー間を 6 往復する軌跡', 'Sechs Umläufe eines paraxialen Strahls zwischen den Resonatorspiegeln'));
    for (const name of ['aria-valuemin','aria-valuemax','aria-valuenow','aria-valuetext','aria-orientation']) plot.removeAttribute(name);
    if (view === 'mode') {
      plot.setAttribute('aria-valuemin','0'); plot.setAttribute('aria-valuemax',length); plot.setAttribute('aria-orientation','horizontal');
    }
    const result = (name,value,unit) => {
      get('[data-result="'+name+'"]').innerHTML = value === undefined ? '—' : mono(value)+' <small>'+unit+'</small>';
    };
    result('waist',hasMode ? model.waist*1000 : undefined,'µm'); result('waistZ',model.waistZ,'mm');
    result('w1',hasMode ? model.radiusAt(0)*1000 : undefined,'µm'); result('w2',hasMode ? model.radiusAt(length)*1000 : undefined,'µm');
    const hasStableRegion = plotAtlas(map,model,uid);
    let message = '';
    if (!hasMode) message = t('拖回绿色区域可查看腔模。', 'Drag back into the green stability zone to inspect the cavity mode.', '点を緑の安定領域に戻すと共振器モードを表示できます。', 'Punkt zurück in den grünen Bereich ziehen, um die Resonatormode zu sehen.');
    if (!hasStableRegion) message = t('当前镜型没有稳定区，可将一面镜改为凹面。', 'No stable zone exists for these mirror types; switch one mirror to concave.', 'このミラーの組み合わせには安定領域がありません。片方を凹面鏡に変更してください。', 'Diese Spiegelkombination hat keinen stabilen Bereich. Wählen Sie für einen Spiegel eine konkave Fläche.');
    if (hasMode && (model.waistZ < 0 || model.waistZ > length)) message = t('束腰位于腔外延长线上。', 'Virtual beam waist lies outside the physical cavity.', 'ビームウエストは共振器外の延長線上にあります。', 'Die virtuelle Strahltaille liegt außerhalb des Resonators.');
    note.textContent = message;
    note.hidden = !message;
    draw();
  }
  Object.values(sliders).forEach(field => field.addEventListener('input',update));
  for (const face of Object.values(faces)) face.addEventListener('change',update);
  preset.addEventListener('change', () => {
    const values = presets[preset.value];
    if (!values) return;
    for (const key of Object.keys(faces)) faces[key].value = String(Number.isFinite(values[key]) ? Math.sign(values[key]) : 0);
    for (const key of Object.keys(sliders)) if (Number.isFinite(values[key])) sliders[key].value = Math.abs(values[key]);
    preferred = 'mode'; fraction = .5; update();
  });
  for (const button of modes) button.addEventListener('click', () => { preferred = button.dataset.viewMode; update(); });
  function moveMap(l,r) {
    sliders.length.value = clamp(Math.round(l),...limits.length);
    if (Number(faces.r2.value)) sliders.r2.value = clamp(Math.round(r),...limits.r2);
    update();
  }
  function place(event) {
    const box = map.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const scale = Math.min(box.width/atlas.w,box.height/atlas.h);
    const x = (event.clientX-box.left-(box.width-atlas.w*scale)/2)/scale;
    const y = (event.clientY-box.top-(box.height-atlas.h*scale)/2)/scale;
    moveMap(40 + 460*(x-atlas.x0)/(atlas.x1-atlas.x0),60 + 440*(atlas.y1-y)/(atlas.y1-atlas.y0));
  }
  let dragging = null;
  map.addEventListener('pointerdown', e => {
    if (e.button !== 0 || dragging !== null) return;
    dragging = e.pointerId; map.setPointerCapture?.(e.pointerId); place(e);
  });
  map.addEventListener('pointermove', e => { if (dragging === e.pointerId) place(e); });
  for (const event of ['pointerup','pointercancel','lostpointercapture']) map.addEventListener(event,e => { if (dragging===e.pointerId) dragging=null; });
  map.addEventListener('keydown', e => {
    const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key];
    if (!delta) return;
    e.preventDefault(); const step = e.shiftKey ? 10 : 1;
    moveMap(model.length + delta[0]*step, sliders.r2.valueAsNumber + delta[1]*step);
  });
  function follow(e) {
    if (view !== 'mode') return;
    const box = plot.getBoundingClientRect();
    if (!box.width) return;
    fraction = clamp(((e.clientX-box.left)/box.width*layout.width-layout.left)/(layout.right-layout.left),0,1);
    updateProbe();
  }
  plot.addEventListener('pointermove',follow); plot.addEventListener('pointerdown',follow);
  plot.addEventListener('keydown', e => {
    if (view !== 'mode') return;
    const step = e.shiftKey ? 10 : 1;
    const next = {ArrowRight:fraction+step/model.length,ArrowLeft:fraction-step/model.length,Home:0,End:1}[e.key];
    if (next === undefined) return;
    e.preventDefault(); fraction = clamp(next,0,1); updateProbe();
  });
  function refreshLanguage() {
    syncStaticLabels();
    flightRead.textContent = '';
    update();
  }
  window.addEventListener('beamweft:lang', refreshLanguage);
  refreshLanguage();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(([entry]) => {
    if (Math.max(215,Math.round(entry.contentRect.width)) !== lastWidth) draw();
  }).observe(plot);
  else window.addEventListener('resize',draw);
}
if (typeof document !== 'undefined') document.querySelectorAll('[data-instrument]').forEach(mountInstrument);
