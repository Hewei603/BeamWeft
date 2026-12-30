(() => {
  const $ = id => document.getElementById(id);
  // Loaded as a classic deferred script. Follow the locale that i18n.js sets on <html>.
  const lang = () => (document.documentElement.dataset.lang || document.documentElement.lang || 'zh').split('-')[0];
  const tr = (zh, en, ja, de) => ({zh, en, ja, de})[lang()] ?? zh;
  const display = value => lang() === 'de' ? String(value).replace('.', ',') : String(value);
  const fmt = (v, d = 4) => (Number.isFinite(v) ? display(Number(v.toPrecision(d))) : '—');
  const kpi = (val, lbl) => `<div class="kpi-box"><strong>${val}</strong><span>${lbl}</span></div>`;

  // Tab switching
  const tabs = [...document.querySelectorAll('.calc-tab')];
  const panels = [...document.querySelectorAll('.calc-panel')];
  function selectTab(id) {
    tabs.forEach(t => {
      const on = t.id === id;
      t.setAttribute('aria-selected', String(on));
    });
    panels.forEach(p => {
      p.hidden = p.getAttribute('aria-labelledby') !== id;
    });
  }
  tabs.forEach(t => t.addEventListener('click', () => selectTab(t.id)));

  // 1. Gaussian Beam Propagation & Thin Lens Focusing
  function updateGaussian() {
    const wl_nm = parseFloat($('g-wl').value);
    const m2 = Math.max(1, parseFloat($('g-m2').value) || 1);
    const w0 = parseFloat($('g-w0').value);
    const d1 = Math.max(0, parseFloat($('g-d1').value) || 0);
    const f = parseFloat($('g-f').value);
    if (!(wl_nm > 0 && w0 > 0 && Number.isFinite(f) && Math.abs(f) > 1e-6)) return;

    const wl_mm = wl_nm * 1e-6;
    const zR1 = Math.PI * w0 * w0 / (m2 * wl_mm);
    const theta1_mrad = (m2 * wl_mm / (Math.PI * w0)) * 1000;
    const w_lens = w0 * Math.sqrt(1 + (d1 / zR1) ** 2);

    // Exact thin-lens q transformation: q1 = d1 + i*zR1, 1/q2 = 1/q1 - 1/f
    const invRe = d1 / (d1 * d1 + zR1 * zR1) - 1 / f;
    const invIm = -zR1 / (d1 * d1 + zR1 * zR1);
    const den = invRe * invRe + invIm * invIm;
    const q2Re = invRe / den;
    const q2Im = -invIm / den; // > 0
    const d2 = -q2Re; // distance from lens to output waist
    const zR2 = q2Im;
    const w02 = Math.sqrt(zR2 * m2 * wl_mm / Math.PI);
    const theta2_mrad = (m2 * wl_mm / (Math.PI * w02)) * 1000;

    $('g-kpis').innerHTML = [
      kpi(`${fmt(zR1, 4)} mm`, tr('入射瑞利长度 z_R', 'Input Rayleigh range z_R', '入射側レイリー長 z_R', 'Rayleigh-Länge am Eingang z_R')),
      kpi(`${fmt(w_lens, 4)} mm`, tr('透镜处光斑半径 w(d₁)', 'Spot radius at lens w(d₁)', 'レンズ上のビーム半径 w(d₁)', 'Strahlradius an der Linse w(d₁)')),
      kpi(`${w02 < 0.5 ? fmt(w02 * 1000, 4) + ' µm' : fmt(w02, 4) + ' mm'}`, tr('像方束腰半径 w₀\'', 'Output waist radius w₀\'', '出射側ウエスト半径 w₀′', 'Taillenradius am Ausgang w₀′')),
      kpi(`${fmt(d2, 4)} mm`, d2 >= 0 ? tr('像方束腰距透镜 d₂', 'Waist distance from lens d₂', 'レンズから出射側ウエストまでの距離 d₂', 'Abstand Linse–Strahltaille d₂') : tr('虚束腰位置 d₂ (发散)', 'Virtual waist position d₂ (diverging)', '仮想ウエスト位置 d₂（発散）', 'Virtuelle Taillenlage d₂ (divergent)')),
      kpi(`${fmt(zR2, 4)} mm`, tr('像方瑞利长度 z_R\'', 'Output Rayleigh range z_R\'', '出射側レイリー長 z_R′', 'Rayleigh-Länge am Ausgang z_R′')),
      kpi(`${fmt(theta2_mrad, 4)} mrad`, `${tr("像方远场半发散角 θ' (入", "Output half-divergence θ' (in", '出射側の発散半角 θ′ (入射', 'Halber Divergenzwinkel θ′ (Eingang')} ${fmt(theta1_mrad, 3)})`),
    ].join('');

    // Render crisp live SVG beam envelope
    const postLen = Math.max(Math.abs(d2) * 1.6, zR2 * 2.5, Math.abs(f) * 1.4, 40);
    const totalZ = Math.max(d1, 20) + postLen;
    const N = 120;
    const pts = [];
    let wMax = w_lens;
    for (let i = 0; i <= N; i++) {
      const z = (totalZ * i) / N;
      let w;
      if (z <= d1) {
        w = w0 * Math.sqrt(1 + (z / zR1) ** 2);
      } else {
        const dz = z - d1;
        w = w02 * Math.sqrt(1 + ((dz - d2) / zR2) ** 2);
      }
      if (w > wMax) wMax = w;
      pts.push([z, w]);
    }
    const W = 680, H = 220, padL = 44, padR = 20, cy = 110, halfH = 74;
    const sx = z => padL + (z / totalZ) * (W - padL - padR);
    const sy = r => cy - (r / (wMax * 1.15)) * halfH;
    const up = pts.map(([z, w], i) => `${i ? 'L' : 'M'}${sx(z).toFixed(1)},${sy(w).toFixed(1)}`).join(' ');
    const lo = pts.slice().reverse().map(([z, w]) => `L${sx(z).toFixed(1)},${sy(-w).toFixed(1)}`).join(' ');
    const loLine = pts.map(([z, w], i) => `${i ? 'L' : 'M'}${sx(z).toFixed(1)},${sy(-w).toFixed(1)}`).join(' ');
    const xLens = sx(d1);
    const xWaist2 = sx(d1 + d2);
    const showW2 = d2 > 0 && d1 + d2 <= totalZ;
    const envelopeLabel = tr('高斯光束单透镜传播包络示意图', 'Gaussian beam envelope through a single lens',
      '単レンズを通過するガウシアンビームの包絡線', 'Einhüllende eines Gaußstrahls beim Durchgang durch eine Linse');
    $('g-svg').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${envelopeLabel}">
      <line x1="${padL}" y1="${cy}" x2="${W - padR}" y2="${cy}" stroke="var(--hair-strong)" stroke-dasharray="5 4"/>
      <path d="${up} ${lo} Z" fill="var(--teal)" fill-opacity="0.16"/>
      <path d="${up}" fill="none" stroke="var(--teal)" stroke-width="2.1"/>
      <path d="${loLine}" fill="none" stroke="var(--teal)" stroke-width="2.1"/>
      <line x1="${xLens.toFixed(1)}" y1="22" x2="${xLens.toFixed(1)}" y2="${H - 24}" stroke="var(--gold)" stroke-width="2.5"/>
      <text x="${Math.max(65, Math.min(W - 65, xLens)).toFixed(1)}" y="16" text-anchor="middle" fill="var(--gold)" font-size="11" font-family="var(--mono)">${tr('透镜', 'Lens', 'レンズ', 'Linse')} f=${display(f)} mm</text>
      <circle cx="${sx(0).toFixed(1)}" cy="${cy}" r="3.5" fill="var(--accent)"/>
      <text x="${sx(0).toFixed(1)}" y="${H - 8}" text-anchor="start" fill="var(--muted)" font-size="10.5" font-family="var(--mono)">w₀=${fmt(w0, 3)} mm</text>
      ${showW2 ? `<line x1="${xWaist2.toFixed(1)}" y1="36" x2="${xWaist2.toFixed(1)}" y2="${H - 34}" stroke="var(--accent)" stroke-dasharray="3 3"/><circle cx="${xWaist2.toFixed(1)}" cy="${cy}" r="3.5" fill="var(--accent)"/><text x="${Math.min(W - 75, Math.max(padL + 40, xWaist2)).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--accent)" font-size="10.5" font-family="var(--mono)">w₀'=${w02 < 0.5 ? fmt(w02 * 1000, 3) + ' µm' : fmt(w02, 3) + ' mm'} @ ${fmt(d2, 3)} mm</text>` : ''}
      <text x="${padL - 6}" y="30" text-anchor="end" fill="var(--muted)" font-size="10" font-family="var(--mono)">${fmt(wMax, 3)}</text>
      <text x="${padL - 6}" y="${cy + 3}" text-anchor="end" fill="var(--muted)" font-size="10" font-family="var(--mono)">0</text>
    </svg>`;
  }

  // 2. Two-Mirror Cavity Stability
  function updateCavity() {
    const wl_nm = parseFloat($('c-wl').value);
    const L = parseFloat($('c-L').value);
    const R1 = parseFloat($('c-R1').value);
    const R2 = parseFloat($('c-R2').value);
    if (!(wl_nm > 0 && L > 0)) return;

    const g1 = Math.abs(R1) < 1e-9 ? 1.0 : 1.0 - L / R1;
    const g2 = Math.abs(R2) < 1e-9 ? 1.0 : 1.0 - L / R2;
    const prod = g1 * g2;
    const stable = prod > 0 && prod < 1;
    const marginal = Math.abs(prod) < 1e-12 || Math.abs(prod - 1) < 1e-12;
    const wl_mm = wl_nm * 1e-6;

    const product = `g₁g₂ = ${fmt(prod, 4)}`;
    const status = stable
      ? `● ${tr('稳定腔', 'Stable Cavity', '安定共振器', 'Stabiler Resonator')} (0 &lt; ${product} &lt; 1)`
      : marginal
        ? `▲ ${tr('临界稳定边界', 'Marginal Stability Boundary', '安定限界', 'Stabilitätsgrenze')} (${product})`
        : `✕ ${tr('非稳腔', 'Unstable Cavity', '不安定共振器', 'Instabiler Resonator')} (${product} ${tr('超出 (0, 1)', 'outside (0, 1)', 'は安定域 (0, 1) の外', 'außerhalb von (0, 1)')})`;
    $('c-status').innerHTML = `<span class="calc-status ${stable ? 'ok' : 'warn'}">${status}</span>`;

    let w1 = NaN, w2 = NaN, w0 = NaN, z1 = NaN;
    if (stable) {
      w1 = Math.sqrt((L * wl_mm / Math.PI) * Math.sqrt(g2 / (g1 * (1 - prod))));
      w2 = Math.sqrt((L * wl_mm / Math.PI) * Math.sqrt(g1 / (g2 * (1 - prod))));
      const denom = g1 + g2 - 2 * prod;
      w0 = Math.sqrt((L * wl_mm / Math.PI) * Math.sqrt((prod * (1 - prod)) / (denom * denom)));
      z1 = (L * g2 * (1 - g1)) / denom;
    }
    const fmtR = v => !Number.isFinite(v) ? tr('失稳', 'Unstable', '不安定', 'Instabil') : (v < 0.8 ? fmt(v * 1000, 4) + ' µm' : fmt(v, 4) + ' mm');
    const distance = `${fmt(z1, 3)} mm`;
    const location = Number.isFinite(z1) ? tr(`距 M1 ${distance}`, `${distance} from M1`, `M1 から ${distance}`, `${distance} von M1`) : '—';
    $('c-kpis').innerHTML = [
      kpi(fmt(g1, 4), 'g₁ = 1 − L/R₁'),
      kpi(fmt(g2, 4), 'g₂ = 1 − L/R₂'),
      kpi(fmt(prod, 4), tr('稳区乘积 g₁g₂', 'Stability product g₁g₂', '安定性パラメータの積 g₁g₂', 'Stabilitätsprodukt g₁g₂')),
      kpi(fmtR(w1), tr('M1 镜面基模半径 w₁', 'TEM₀₀ spot radius at M1 w₁', 'M1 上の TEM₀₀ ビーム半径 w₁', 'TEM₀₀-Strahlradius an M1 w₁')),
      kpi(fmtR(w2), tr('M2 镜面基模半径 w₂', 'TEM₀₀ spot radius at M2 w₂', 'M2 上の TEM₀₀ ビーム半径 w₂', 'TEM₀₀-Strahlradius an M2 w₂')),
      kpi(fmtR(w0), `${tr('腔内束腰', 'Intracavity waist', '共振器内のウエスト半径', 'Taillenradius im Resonator')} w₀ (${location})`),
    ].join('');

    // Draw g1-g2 stability diagram
    const W = 520, H = 240, pad = 34;
    const lim = Math.max(2.0, Math.abs(g1) * 1.25, Math.abs(g2) * 1.25);
    const gx = v => pad + ((v + lim) / (2 * lim)) * (W - 2 * pad);
    const gy = v => H - pad - ((v + lim) / (2 * lim)) * (H - 2 * pad);
    // Hyperbola branches g1*g2 = 1 in Q1 and Q3
    const q1 = [], q3 = [];
    for (let i = 0; i <= 80; i++) {
      const x = 1 / lim + ((lim - 1 / lim) * i) / 80;
      const y = 1 / x;
      if (y <= lim) q1.push(`${gx(x).toFixed(1)},${gy(y).toFixed(1)}`);
      if (y <= lim) q3.push(`${gx(-x).toFixed(1)},${gy(-y).toFixed(1)}`);
    }
    const poly1 = `M${gx(0).toFixed(1)},${gy(0).toFixed(1)} L${gx(0).toFixed(1)},${gy(lim).toFixed(1)} ` + q1.map(p => 'L' + p).join(' ') + ` L${gx(lim).toFixed(1)},${gy(0).toFixed(1)} Z`;
    const poly3 = `M${gx(0).toFixed(1)},${gy(0).toFixed(1)} L${gx(0).toFixed(1)},${gy(-lim).toFixed(1)} ` + q3.map(p => 'L' + p).join(' ') + ` L${gx(-lim).toFixed(1)},${gy(0).toFixed(1)} Z`;

    const dotX = gx(g1), dotY = gy(g2);
    const labelLeft = g1 > lim * 0.35;
    const labelBelow = g2 > lim * 0.55;
    const lblX = (dotX + (labelLeft ? -10 : 10)).toFixed(1);
    const lblY = (dotY + (labelBelow ? 16 : -10)).toFixed(1);

    const diagramLabel = tr('g1-g2 谐振腔稳定性图', 'Cavity stability diagram in the g₁–g₂ plane',
      '共振器の g₁–g₂ 安定性マップ', 'Stabilitätsdiagramm des Resonators in der g₁-g₂-Ebene');
    $('c-svg').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${diagramLabel}">
      <path d="${poly1}" fill="var(--teal)" fill-opacity="0.16" stroke="var(--teal)" stroke-opacity="0.55" stroke-width="1.2"/>
      <path d="${poly3}" fill="var(--teal)" fill-opacity="0.16" stroke="var(--teal)" stroke-opacity="0.55" stroke-width="1.2"/>
      <line x1="${pad}" y1="${gy(0).toFixed(1)}" x2="${W - pad}" y2="${gy(0).toFixed(1)}" stroke="var(--hair-strong)"/>
      <line x1="${gx(0).toFixed(1)}" y1="${pad}" x2="${gx(0).toFixed(1)}" y2="${H - pad}" stroke="var(--hair-strong)"/>
      <circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="6" fill="${stable ? 'var(--accent)' : '#f87171'}" stroke="var(--bg)" stroke-width="2"/>
      <text x="${lblX}" y="${lblY}" text-anchor="${labelLeft ? 'end' : 'start'}" fill="var(--text)" font-size="11" font-family="var(--mono)">(${fmt(g1, 3)}${lang() === 'de' ? ' | ' : ', '}${fmt(g2, 3)})</text>
      <text x="${W - pad}" y="${(gy(0) - 6).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="11" font-family="var(--mono)">g₁</text>
      <text x="${(gx(0) + 8).toFixed(1)}" y="${pad + 10}" fill="var(--muted)" font-size="11" font-family="var(--mono)">g₂</text>
      <text x="${W - pad}" y="${pad + 10}" text-anchor="end" fill="var(--teal)" font-size="10.5" font-family="var(--mono)">${tr('稳定区', 'STABLE REGION', '安定領域', 'STABILER BEREICH')} · 0 &lt; g₁g₂ &lt; 1</text>
    </svg>`;
  }

  // 3. Treacy Grating Pair GDD / TOD
  function updateGrating() {
    const wl_nm = parseFloat($('t-wl').value);
    const N = parseFloat($('t-N').value);
    const aoi_deg = parseFloat($('t-aoi').value);
    const sep_mm = parseFloat($('t-sep').value);
    const tau0_fs = parseFloat($('t-tau').value);
    const passes = parseInt($('t-pass').value, 10) || 2;
    if (!(wl_nm > 0 && N > 0 && sep_mm > 0 && tau0_fs > 0)) return;

    const c = 299792458.0;
    const wl = wl_nm * 1e-9;
    const d = 1e-3 / N;
    const G = sep_mm * 1e-3;
    const sin_i = Math.sin(aoi_deg * Math.PI / 180);
    const sin_d = wl / d - sin_i;
    if (Math.abs(sin_d) >= 1) {
      const condition = `|λ/d − sin θ_i| = ${fmt(Math.abs(sin_d), 3)} ≥ 1`;
      $('t-status').innerHTML = `<span class="calc-status warn">✕ ${tr(
        `m=1 衍射级不存在（${condition}），请增大入射角或减小刻线密度。`,
        `No m=1 diffraction order (${condition}). Increase the incidence angle or reduce the groove density.`,
        `1 次回折光が得られません（${condition}）。入射角を大きくするか、溝密度を下げてください。`,
        `Keine Beugung 1. Ordnung (${condition}). Erhöhen Sie den Einfallswinkel oder verringern Sie die Liniendichte.`)}</span>`;
      $('t-kpis').innerHTML = '';
      return;
    }
    const cos_d = Math.sqrt(1 - sin_d * sin_d);
    const diff_deg = Math.asin(sin_d) * 180 / Math.PI;
    const littrow_deg = Math.asin(Math.min(1, wl / (2 * d))) * 180 / Math.PI;

    // Exact Treacy formulas (per single pass * passes)
    const gdd_s2 = -(wl ** 3 * G / (Math.PI * c * c * d * d * (cos_d ** 3))) * passes;
    const tod_s3 = -gdd_s2 * (3 * wl / (2 * Math.PI * c)) * (1 + (wl / d) * sin_d / (cos_d * cos_d));
    const gdd_fs2 = gdd_s2 * 1e30;
    const tod_fs3 = tod_s3 * 1e45;
    const tau_out_fs = tau0_fs * Math.sqrt(1 + (4 * Math.LN2 * Math.abs(gdd_fs2) / (tau0_fs * tau0_fs)) ** 2);

    const active = tr('m = +1 级衍射有效 · Littrow 角', 'm = +1 diffraction order active · Littrow angle',
      'm = +1 の回折光あり · リトロー角', 'Beugungsordnung m = +1 möglich · Littrow-Winkel');
    $('t-status').innerHTML = `<span class="calc-status ok">● ${active} ${fmt(littrow_deg, 4)}°</span>`;
    $('t-kpis').innerHTML = [
      kpi(`${fmt(diff_deg, 4)}°`, tr('一级衍射角 θ_d', '1st-order diffraction angle θ_d', '1 次回折角 θ_d', 'Beugungswinkel 1. Ordnung θ_d')),
      kpi(`${Math.round(gdd_fs2).toLocaleString(lang())} fs²`, tr('总二阶色散 GDD', 'Total GDD', '群遅延分散の合計 GDD', 'Gesamte GDD (2. Ordnung)')),
      kpi(`${Math.round(tod_fs3).toLocaleString(lang())} fs³`, tr('总三阶色散 TOD', 'Total TOD', '3 次分散の合計 TOD', 'Gesamte TOD (3. Ordnung)')),
      kpi(`${fmt(tod_fs3 / gdd_fs2, 4)} fs`, tr('TOD / GDD 比值', 'TOD / GDD ratio', 'TOD / GDD 比', 'Verhältnis TOD / GDD')),
      kpi(tau_out_fs >= 1000 ? `${fmt(tau_out_fs / 1000, 4)} ps` : `${fmt(tau_out_fs, 4)} fs`,
        `${tr('输出脉冲宽度', 'Output pulse width', '出力パルス幅', 'Pulsdauer am Ausgang')} (${fmt(tau_out_fs / tau0_fs, 3)}×)`),
    ].join('');
  }

  // 4. Nonlinear & Raman Converter
  function updateNonlinear() {
    const proc = $('n-proc').value;
    $('n-wl2-wrap').hidden = proc === 'shg' || proc === 'raman';
    $('n-shift-wrap').hidden = proc !== 'raman';
    const wl1 = parseFloat($('n-wl1').value);
    const wl2 = parseFloat($('n-wl2').value);
    const shift = parseFloat($('n-shift').value);
    if (!(wl1 > 0)) return;

    const hc_eV_nm = 1239.841984;
    let out_nm = NaN, qLimit = NaN, desc = '';
    if (proc === 'shg') {
      out_nm = wl1 / 2;
      qLimit = 100;
      desc = `${tr('倍频 SHG', 'SHG', '第 2 高調波発生（SHG）', 'Frequenzverdopplung (SHG)')} · ${fmt(wl1, 5)} nm → ${fmt(out_nm, 5)} nm`;
    } else if (proc === 'sfg') {
      if (!(wl2 > 0)) return;
      out_nm = 1 / (1 / wl1 + 1 / wl2);
      qLimit = 100;
      desc = `${tr('和频 SFG', 'SFG', '和周波発生（SFG）', 'Summenfrequenzerzeugung (SFG)')} · ${fmt(wl1, 5)} nm + ${fmt(wl2, 5)} nm → ${fmt(out_nm, 5)} nm`;
    } else if (proc === 'dfg') {
      if (!(wl2 > wl1)) {
        $('n-status').innerHTML = `<span class="calc-status warn">${tr('✕ 差频/参量放大要求信号波长 λ₂ 严格大于泵浦波长 λ₁。', '✕ DFG/OPA requires signal wavelength λ₂ > pump wavelength λ₁.', '✕ DFG/OPA では信号波長 λ₂ をポンプ波長 λ₁ より長くしてください。', '✕ Bei DFG/OPA muss die Signalwellenlänge λ₂ größer als die Pumpwellenlänge λ₁ sein.')}</span>`;
        $('n-kpis').innerHTML = '';
        return;
      }
      out_nm = 1 / (1 / wl1 - 1 / wl2);
      qLimit = (wl1 / out_nm) * 100;
      desc = `${tr('差频 DFG/OPA', 'DFG/OPA', '差周波発生・光パラメトリック増幅（DFG/OPA）', 'DFG/OPA')} · ` +
        `${tr('泵浦', 'Pump', 'ポンプ光', 'Pumplicht')} ${fmt(wl1, 5)} nm − ${tr('信号', 'Signal', '信号光', 'Signal')} ${fmt(wl2, 5)} nm → ` +
        `${tr('闲频', 'Idler', 'アイドラー光', 'Idler')} ${fmt(out_nm, 5)} nm`;
    } else {
      const wn_out = 1e7 / wl1 - shift;
      if (!(wn_out > 0)) {
        $('n-status').innerHTML = `<span class="calc-status warn">${tr('✕ 拉曼频移超过泵浦光子波数。', '✕ Raman shift exceeds pump wavenumber.', '✕ ラマンシフトがポンプ光の波数以上です。', '✕ Die Raman-Verschiebung muss kleiner als die Wellenzahl des Pumplichts sein.')}</span>`;
        $('n-kpis').innerHTML = '';
        return;
      }
      out_nm = 1e7 / wn_out;
      qLimit = (wl1 / out_nm) * 100;
      desc = `${tr('受激拉曼 SRS', 'SRS', '誘導ラマン散乱（SRS）', 'Stimulierte Raman-Streuung (SRS)')} · ` +
        `${fmt(wl1, 5)} nm − ${display(shift)} cm⁻¹ → ${tr('一阶 Stokes', '1st Stokes', '1 次ストークス光', 'Stokes-Linie 1. Ordnung')} ${fmt(out_nm, 5)} nm`;
    }
    const freq_THz = 299792.458 / out_nm;
    const eV = hc_eV_nm / out_nm;
    $('n-status').innerHTML = `<span class="calc-status ok">● ${desc}</span>`;
    $('n-kpis').innerHTML = [
      kpi(`${fmt(out_nm, 6)} nm`, tr('输出中心波长 λ_out', 'Output wavelength λ_out', '出力中心波長 λ_out', 'Zentralwellenlänge am Ausgang λ_out')),
      kpi(`${fmt(freq_THz, 5)} THz`, tr('输出光频率 ν', 'Optical frequency ν', '出力光周波数 ν', 'Optische Frequenz am Ausgang ν')),
      kpi(`${fmt(eV, 4)} eV`, tr('单光子能量 hν', 'Photon energy hν', '光子エネルギー hν', 'Photonenenergie hν')),
      kpi(`${fmt(qLimit, 4)} %`, tr('Manley–Rowe 单光子量子效率上限', 'Manley–Rowe quantum efficiency limit', 'Manley–Rowe の量子効率上限', 'Manley–Rowe-Grenze der Quanteneffizienz')),
    ].join('');
  }

  function updateAll() {
    updateGaussian();
    updateCavity();
    updateGrating();
    updateNonlinear();
  }
  window.addEventListener('beamweft:lang', updateAll);

  ['g-wl', 'g-m2', 'g-w0', 'g-d1', 'g-f'].forEach(id => $(id).addEventListener('input', updateGaussian));
  ['c-wl', 'c-L', 'c-R1', 'c-R2'].forEach(id => $(id).addEventListener('input', updateCavity));
  ['t-wl', 't-N', 't-aoi', 't-sep', 't-tau', 't-pass'].forEach(id => $(id).addEventListener('input', updateGrating));
  ['n-proc', 'n-wl1', 'n-wl2', 'n-shift'].forEach(id => $(id).addEventListener('input', updateNonlinear));
  $('n-proc').addEventListener('change', updateNonlinear);

  updateGaussian();
  updateCavity();
  updateGrating();
  updateNonlinear();
})();
