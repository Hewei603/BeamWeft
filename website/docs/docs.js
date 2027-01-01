/**
 * BeamWeft Documentation Center Runtime
 * - Consistent header, left navigation tree, right On-This-Page TOC with scroll spy
 * - Synced ZH/EN toggle (localStorage "beamweft-lang" + ?lang=) & Dark/Light reading mode
 * - Ctrl+K command-palette search across search-index.json + 65 solvers in solvers-data.json
 * - Interactive tab groups, one-click code copy, and Wolfram-style Solver Reference renderer
 */
(function () {
  const LANG_KEY = 'beamweft-lang';
  const THEME_KEY = 'beamweft-kb-theme';

  const NAV_GROUPS = [
    {
      zh: '入门 · Get Started', en: 'Get Started',
      items: [
        { href: '/docs/', zh: '文档中心总览', en: 'Documentation Home' },
        { href: '/docs/quickstart/', zh: '快速开始（安装与首次建模）', en: 'Quickstart' },
        { href: '/docs/physics-conventions/', zh: '物理约定与符号体系', en: 'Conventions & Boundaries' },
      ],
    },
    {
      zh: '操作手册 · User Guide', en: 'User Guide',
      items: [
        { href: '/docs/bench-guide/', zh: '自由实验台手册', en: 'Free Optical Bench' },
        { href: '/docs/multistage-chain/', zh: '多级整机系统链', en: 'Multi-Stage SystemChain' },
        { href: '/docs/tutorials/', zh: '分步实战教程', en: 'Step-by-Step Tutorials' },
      ],
    },
    {
      zh: '参考与接口 · Reference', en: 'Reference',
      items: [
        { href: '/docs/solvers/', zh: '确定性物理求解器目录', en: 'Physics Solvers Reference', count: '65' },
        { href: '/docs/agent-toolkit/', zh: 'Weft Agent 与外部 MCP', en: 'Weft Agent and MCP' },
        { href: '/docs/troubleshooting/', zh: '常见报错与排障指南', en: 'Troubleshooting & FAQ' },
      ],
    },
    {
      zh: '架构与版本 · Platform', en: 'Platform',
      items: [
        { href: '/docs/architecture/', zh: '系统架构与源码结构', en: 'Architecture & Source Map' },
        { href: '/docs/changelog/', zh: '版本更新日志', en: 'Release Notes (v{{release.version}})' },
      ],
    },
  ];

  const FLAT_NAV = NAV_GROUPS.flatMap((g) => g.items);

  function detectLang() {
    try {
      const q = new URLSearchParams(window.location.search).get('lang');
      if (q === 'en' || q === 'zh') return q;
    } catch {}
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
      if (saved === 'ja' || saved === 'de') return 'en';
    } catch {}
    const nav = ((navigator && (navigator.language || (navigator.languages && navigator.languages[0]))) || 'zh-CN').toLowerCase();
    return nav.startsWith('zh') ? 'zh' : 'en';
  }

  let lang = detectLang();
  function t(zh, en) { return lang === 'en' ? en : zh; }

  function applyLang(next, persist) {
    lang = next === 'en' ? 'en' : 'zh';
    document.documentElement.setAttribute('data-doc-lang', lang);
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    if (persist) {
      try { localStorage.setItem(LANG_KEY, lang); } catch {}
    }
    renderChromeText();
    window.dispatchEvent(new CustomEvent('beamweft:lang', { detail: { lang } }));
  }

  function applyTheme(next, persist) {
    const isLight = next === 'light';
    if (isLight) document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    if (persist) {
      try { localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark'); } catch {}
    }
    const btn = document.getElementById('docs-theme-toggle');
    if (btn) {
      btn.setAttribute('aria-pressed', String(isLight));
      btn.textContent = isLight ? t('暗色', 'Dark') : t('纸白', 'Light');
    }
  }

  function currentPath() {
    let p = window.location.pathname;
    if (!p.endsWith('/')) p = p.replace(/index\.html$/, '');
    if (!p.endsWith('/')) p += '/';
    return p;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function mountShell() {
    const path = currentPath();
    const header = document.getElementById('docs-header-slot');
    if (header) {
      header.innerHTML = `
        <header class="docs-header">
          <div class="docs-header-in">
            <button type="button" class="docs-ctrl-btn docs-menu-btn" id="docs-menu-btn" aria-label="Toggle navigation">☰</button>
            <a class="docs-brand" href="/"><img src="/assets/icon-192.png" alt="BeamWeft" width="26" height="26"><span>BeamWeft</span></a>
            <a class="docs-ver-badge" href="/docs/changelog/">v{{release.version}}</a>
            <nav class="docs-topnav" aria-label="Site navigation">
              <a href="/" data-t="navHome"></a>
              <a href="/docs/" aria-current="page" data-t="navDocs"></a>
              <a href="/kb/" data-t="navKb"></a>
              <a href="/tools/" data-t="navTools"></a>
              <a href="/benchmarks/" data-t="navBench"></a>
              <a href="/docs/agent-toolkit/" data-t="navMcp"></a>
              <a href="https://github.com/Tundracally/BeamWeft" target="_blank" rel="noreferrer">GitHub</a>
            </nav>
            <div class="docs-header-right">
              <button type="button" class="docs-search-btn" id="docs-search-open">
                <span class="search-placeholder" data-t="searchPh"></span>
                <kbd>Ctrl K</kbd>
              </button>
              <button type="button" class="docs-ctrl-btn" id="docs-lang-toggle"></button>
              <button type="button" class="docs-ctrl-btn" id="docs-theme-toggle" aria-pressed="false"></button>
            </div>
          </div>
        </header>`;
    }

    const sidebar = document.getElementById('docs-sidebar-slot');
    if (sidebar) {
      sidebar.className = 'docs-sidebar';
      sidebar.setAttribute('aria-label', 'Documentation navigation');
      sidebar.innerHTML = NAV_GROUPS.map((g) => `
        <div class="docs-nav-group">
          <div class="docs-nav-heading" data-zh="${esc(g.zh)}" data-en="${esc(g.en)}"></div>
          <ul class="docs-nav-list">
            ${g.items.map((item) => `
              <li>
                <a href="${item.href}" class="${path === item.href ? 'is-active' : ''}" ${path === item.href ? 'aria-current="page"' : ''}>
                  <span data-zh="${esc(item.zh)}" data-en="${esc(item.en)}"></span>
                  ${item.count ? `<span class="docs-nav-count">${item.count}</span>` : ''}
                </a>
              </li>`).join('')}
          </ul>
        </div>`).join('');
    }

    // Build pager at bottom of article
    const article = document.querySelector('.docs-article');
    if (article && !article.querySelector('.docs-pager')) {
      const idx = FLAT_NAV.findIndex((i) => i.href === path);
      if (idx >= 0) {
        const prev = idx > 0 ? FLAT_NAV[idx - 1] : null;
        const next = idx < FLAT_NAV.length - 1 ? FLAT_NAV[idx + 1] : null;
        const pager = document.createElement('nav');
        pager.className = 'docs-pager';
        pager.setAttribute('aria-label', 'Pagination');
        pager.innerHTML = `
          ${prev ? `<a href="${prev.href}"><span class="pager-dir" data-zh="上一篇" data-en="Previous"></span><span class="pager-title" data-zh="${esc(prev.zh)}" data-en="${esc(prev.en)}"></span></a>` : '<span></span>'}
          ${next ? `<a class="pager-next" href="${next.href}"><span class="pager-dir" data-zh="下一篇" data-en="Next"></span><span class="pager-title" data-zh="${esc(next.zh)}" data-en="${esc(next.en)}"></span></a>` : '<span></span>'}
        `;
        article.appendChild(pager);
      }
    }

    buildToc();
    wireTabs();
    wireCopyButtons();
    mountSearchModal();
    document.getElementById('docs-print')?.addEventListener('click', () => window.print());

    document.getElementById('docs-lang-toggle')?.addEventListener('click', () => applyLang(lang === 'en' ? 'zh' : 'en', true));
    document.getElementById('docs-theme-toggle')?.addEventListener('click', () => {
      const curLight = document.documentElement.getAttribute('data-theme') === 'light';
      applyTheme(curLight ? 'dark' : 'light', true);
    });
    document.getElementById('docs-menu-btn')?.addEventListener('click', () => {
      sidebar?.classList.toggle('is-open');
    });
    document.addEventListener('click', (e) => {
      if (sidebar?.classList.contains('is-open') && !sidebar.contains(e.target) && e.target.id !== 'docs-menu-btn') {
        sidebar.classList.remove('is-open');
      }
    });
  }

  function renderChromeText() {
    const map = {
      navHome: t('首页', 'Home'),
      navDocs: t('技术文档', 'Docs'),
      navKb: t('知识库', 'Knowledge Base'),
      navTools: t('在线计算器', 'Calculators'),
      navBench: t('基准验证', 'Benchmarks'),
      navMcp: t('MCP 接入', 'MCP setup'),
      searchPh: t('搜索文档与 65 项求解器…', 'Search docs & 65 solvers…'),
    };
    document.querySelectorAll('[data-t]').forEach((el) => {
      const k = el.getAttribute('data-t');
      if (map[k] != null) el.textContent = map[k];
    });
    document.querySelectorAll('[data-zh][data-en]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-zh'), el.getAttribute('data-en'));
    });
    document.querySelectorAll('.code-copy-btn').forEach((btn) => { btn.textContent = t('复制', 'Copy'); });
    const page = FLAT_NAV.find((item) => item.href === currentPath());
    if (page) document.title = t(page.zh, page.en) + ' · BeamWeft';
    const langBtn = document.getElementById('docs-lang-toggle');
    if (langBtn) langBtn.textContent = lang === 'en' ? '中文' : 'EN';
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const themeBtn = document.getElementById('docs-theme-toggle');
    if (themeBtn) themeBtn.textContent = isLight ? t('暗色', 'Dark') : t('纸白', 'Light');
    document.querySelectorAll('.see-also h3').forEach((el) => {
      el.textContent = t('相关文档', 'See Also');
    });
    buildToc();
  }

  function buildToc() {
    const slot = document.getElementById('docs-toc-slot');
    const article = document.querySelector('.docs-article');
    if (!slot || !article) return;
    slot.className = 'docs-toc';
    const headings = Array.from(article.querySelectorAll('h2[id], h3[id]')).filter((h) => {
      // Skip headings hidden by inactive language
      const style = window.getComputedStyle(h);
      return style.display !== 'none';
    });
    if (!headings.length) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `
      <div class="docs-toc-title">${esc(t('本页目录', 'On This Page'))}</div>
      <ul class="docs-toc-list">
        ${headings.map((h) => {
          const visibleText = getVisibleText(h);
          return `<li><a href="#${esc(h.id)}" class="${h.tagName === 'H3' ? 'is-h3' : ''}">${esc(visibleText)}</a></li>`;
        }).join('')}
      </ul>`;
    const links = Array.from(slot.querySelectorAll('a'));
    if (window._docsTocObs) window._docsTocObs.disconnect();
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) {
          links.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === '#' + en.target.id));
        }
      });
    }, { rootMargin: '-70px 0px -70% 0px', threshold: 0 });
    headings.forEach((h) => obs.observe(h));
    window._docsTocObs = obs;
  }

  function getVisibleText(node) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll(lang === 'en' ? '[data-lang="zh"]' : '[data-lang="en"]').forEach((n) => n.remove());
    return clone.textContent.trim();
  }

  function wireTabs() {
    document.querySelectorAll('.doc-tabs').forEach((group) => {
      const buttons = Array.from(group.querySelectorAll('.doc-tablist button'));
      const panels = Array.from(group.querySelectorAll('.doc-tabpanel'));
      buttons.forEach((btn, idx) => {
        btn.addEventListener('click', () => {
          buttons.forEach((b, i) => b.setAttribute('aria-selected', String(i === idx)));
          panels.forEach((p, i) => { p.hidden = i !== idx; });
        });
      });
    });
  }

  function wireCopyButtons() {
    document.querySelectorAll('.docs-article pre').forEach((pre) => {
      if (pre.querySelector('.code-copy-btn')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy-btn';
      btn.textContent = t('复制', 'Copy');
      btn.addEventListener('click', async () => {
        const code = pre.querySelector('code');
        const text = (code ? code.textContent : pre.textContent).trim();
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = t('已复制', 'Copied');
          setTimeout(() => { btn.textContent = t('复制', 'Copy'); }, 1400);
        } catch {
          btn.textContent = t('复制失败', 'Failed');
          setTimeout(() => { btn.textContent = t('复制', 'Copy'); }, 1400);
        }
      });
      pre.appendChild(btn);
    });
  }

  // ── Command-Palette Search (Ctrl+K) ──────────────────────────────────────────
  let searchCache = null;
  async function loadSearchData() {
    if (searchCache) return searchCache;
    const [pagesRes, solversRes] = await Promise.allSettled([
      fetch('/docs/search-index.json').then((r) => (r.ok ? r.json() : [])),
      fetch('/docs/solvers-data.json').then((r) => (r.ok ? r.json() : { solvers: [] })),
    ]);
    const pages = pagesRes.status === 'fulfilled' && Array.isArray(pagesRes.value) ? pagesRes.value : [];
    const solvers = solversRes.status === 'fulfilled' && Array.isArray(solversRes.value.solvers) ? solversRes.value.solvers : [];
    searchCache = { pages, solvers };
    return searchCache;
  }

  function mountSearchModal() {
    const dlg = document.createElement('dialog');
    dlg.className = 'docs-search-modal';
    dlg.innerHTML = `
      <div class="docs-search-head">
        <input type="search" id="docs-search-input" autocomplete="off" placeholder="Search documentation, errors, or solver names (e.g. coupled_laser_scan, 失稳, CSV)…">
        <button type="button" class="docs-ctrl-btn" id="docs-search-close">Esc</button>
      </div>
      <div class="docs-search-results" id="docs-search-results"></div>`;
    document.body.appendChild(dlg);

    const input = dlg.querySelector('#docs-search-input');
    const resultsEl = dlg.querySelector('#docs-search-results');

    async function renderResults(query) {
      const data = await loadSearchData();
      const q = (query || '').trim().toLowerCase();
      const hits = [];
      if (!q) {
        FLAT_NAV.slice(0, 8).forEach((item) => {
          hits.push({ url: item.href, title: t(item.zh, item.en), tag: 'DOC', snip: item.href });
        });
      } else {
        data.solvers.forEach((s) => {
          const hay = `${s.name} ${s.title} ${s.scope} ${(s.keywords || []).join(' ')}`.toLowerCase();
          if (hay.includes(q)) {
            hits.push({
              url: `/docs/solvers/#solver-${encodeURIComponent(s.name)}`,
              title: `${s.name} — ${s.title}`,
              tag: 'SOLVER',
              snip: s.scope.slice(0, 140),
            });
          }
        });
        data.pages.forEach((p) => {
          const hay = [p.page, p.heading, p.text || p.snippet].join(" ").toLowerCase();
          if (hay.includes(q)) {
            const title = (lang === 'en' ? (p.heading_en || p.heading) : (p.heading_zh || p.heading)) || p.heading;
            const snip = (lang === 'en' ? (p.snippet_en || p.snippet) : (p.snippet_zh || p.snippet)) || p.snippet;
            const page = FLAT_NAV.find((item) => item.href === p.url.split('#')[0]);
            hits.push({ url: p.url, title, tag: page ? t(page.zh, page.en) : p.page, snip: snip.slice(0, 140) });
          }
        });
      }
      if (!hits.length) {
        resultsEl.innerHTML = `<div class="docs-search-empty">${esc(t('未找到匹配内容。尝试输入方法名（如 coupled_laser_scan）、关键词（如 失稳、热透镜、CSV）。', 'No matches found. Try a solver name (e.g. coupled_laser_scan) or term (e.g. thermal, CSV, THG).'))}</div>`;
        return;
      }
      resultsEl.innerHTML = hits.slice(0, 18).map((h, i) => `
        <a class="docs-search-item ${i === 0 ? 'is-selected' : ''}" href="${h.url}">
          <div class="docs-search-item-head"><span>${esc(h.title)}</span><span class="docs-search-item-tag">${esc(h.tag)}</span></div>
          <div class="docs-search-item-snip">${esc(h.snip)}</div>
        </a>`).join('');
      resultsEl.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => dlg.close()));
    }

    function openSearch() {
      input.placeholder = t('搜索文档、报错或 65 项求解器（如 coupled_laser_scan、失稳、CSV）…', 'Search docs, errors, or 65 solvers (e.g. coupled_laser_scan, thermal, CSV)…');
      dlg.showModal();
      input.focus();
      renderResults(input.value);
    }

    document.getElementById('docs-search-open')?.addEventListener('click', openSearch);
    dlg.querySelector('#docs-search-close')?.addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    input.addEventListener('input', () => renderResults(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dlg.close();
      }
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (dlg.open) dlg.close(); else openSearch();
      }
    });
  }

  // ── Wolfram-Style Interactive Solver Reference Renderer (/docs/solvers/) ─────
  async function mountSolverCatalog() {
    const root = document.getElementById('solver-catalog-root');
    if (!root) return;
    const res = await fetch('/docs/solvers-data.json');
    if (!res.ok) {
      root.innerHTML = '<p>Failed to load solver catalog data.</p>';
      return;
    }
    const data = await res.json();
    let activeCat = 'all';
    let query = '';
    const cats = Object.entries(data.categories);

    function render() {
      const q = query.trim().toLowerCase();
      const filtered = data.solvers.filter((s) => {
        if (activeCat !== 'all' && s.category !== activeCat) return false;
        if (!q) return true;
        const hay = `${s.name} ${s.title} ${s.scope} ${(s.keywords || []).join(' ')} ${(s.fields || []).map((f) => f.name + ' ' + f.title).join(' ')}`.toLowerCase();
        return hay.includes(q);
      });
      const targetHash = decodeURIComponent((window.location.hash || '').replace(/^#solver-/, ''));

      root.innerHTML = `
        <div class="solver-controls">
          <input type="search" class="solver-search-input" id="solver-filter-input" value="${esc(query)}"
            placeholder="${esc(t('按方法名、中文标题、参数名或物理量筛选（如 thermal, shg, caustic, TMM）…', 'Filter by method name, field, or quantity (e.g. thermal, shg, caustic, TMM)…'))}">
        </div>
        <div class="solver-cat-bar" role="group" aria-label="Solver categories">
          <button type="button" class="solver-cat-btn" data-cat="all" aria-pressed="${activeCat === 'all'}">${esc(t('全部', 'All'))} (${data.count})</button>
          ${cats.map(([id, meta]) => {
            const cnt = data.solvers.filter((s) => s.category === id).length;
            return `<button type="button" class="solver-cat-btn" data-cat="${id}" aria-pressed="${activeCat === id}">${esc(t(meta.zh, meta.en))} (${cnt})</button>`;
          }).join('')}
        </div>
        <div class="solver-summary-line">${esc(t(`显示 ${filtered.length} / ${data.count} 项确定性物理求解器 · 数据源：BeamWeft v${data.version}`, `Showing ${filtered.length} of ${data.count} deterministic physics solvers · Source: BeamWeft v${data.version}`))}</div>
        <div class="solver-list">
          ${filtered.map((s) => {
            const meta = data.categories[s.category] || { zh: s.category, en: s.category };
            const isOpen = targetHash && targetHash === s.name;
            const exJson = s.example ? JSON.stringify(s.example, null, 2) : '{}';
            const discover = JSON.stringify({ workspace_id: '<workspace_id>', name: s.name }, null, 2);
            return `
              <details class="solver-card" id="solver-${esc(s.name)}" ${isOpen ? 'open' : ''}>
                <summary>
                  <span class="solver-name">${esc(s.name)}</span>
                  <span class="solver-title">${esc(s.title)}</span>
                  <span class="solver-cat-pill">${esc(t(meta.zh, meta.en))} · v${esc(s.version)}</span>
                  <span class="solver-scope-brief">${esc(s.scope)}</span>
                </summary>
                <div class="solver-body">
                  <div class="solver-meta-row">
                    ${Object.entries(s.metrics || {}).slice(0, 6).map(([k, v]) => `<span class="solver-chip">${esc(t('输出', 'Metric'))}: ${esc(k)} (${esc(v)})</span>`).join('')}
                    ${s.uses_original_files ? `<span class="solver-chip">${esc(t('接受原件文件', 'Accepts Original Files'))}</span>` : ''}
                  </div>
                  ${s.fields && s.fields.length ? `
                    <h4>${esc(t(`关键输入参数（显示 ${s.fields.length} / ${s.total_fields} 项）`, `Key Input Parameters (${s.fields.length} of ${s.total_fields})`))}</h4>
                    <div class="doc-table-wrap"><table class="doc-table">
                      <thead><tr><th>${esc(t('参数名', 'Field'))}</th><th>${esc(t('类型', 'Type'))}</th><th>${esc(t('默认 / 必填', 'Default / Req'))}</th><th>${esc(t('物理含义与单位', 'Description & Unit'))}</th></tr></thead>
                      <tbody>
                        ${s.fields.map((f) => `<tr>
                          <td><code>${esc(f.name)}</code></td>
                          <td><code>${esc(f.type)}</code></td>
                          <td>${f.required ? `<strong>${esc(t('必填', 'Required'))}</strong>` : `<code>${esc(f.default === null ? 'null' : String(f.default))}</code>`}</td>
                          <td>${esc(f.title || '—')}</td>
                        </tr>`).join('')}
                      </tbody>
                    </table></div>` : ''}
                  <h4>${esc(t('查询参数 · beamweft_tools', 'Inspect inputs · beamweft_tools'))}</h4>
                  <pre><code>${esc(discover)}</code></pre>
                  ${s.example
                    ? `<h4>${esc(t('示例参数 · arguments', 'Example arguments'))}</h4><pre><code>${esc(exJson)}</code></pre>`
                    : `<p>${esc(t('请在工作台中选择图像原件或载入图像示例。', 'Select a source image or load the image example in the workbench.'))}</p>`}
                </div>
              </details>`;
          }).join('')}
        </div>`;

      const inp = root.querySelector('#solver-filter-input');
      if (inp) {
        inp.addEventListener('input', (e) => {
          query = e.target.value;
          const pos = e.target.selectionStart;
          render();
          const nextInp = root.querySelector('#solver-filter-input');
          if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(pos, pos); }
        });
      }
      root.querySelectorAll('.solver-cat-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeCat = btn.getAttribute('data-cat');
          render();
        });
      });
      wireCopyButtons();
      if (targetHash) {
        const el = document.getElementById('solver-' + targetHash);
        if (el) el.scrollIntoView({ block: 'start' });
      }
    }

    render();
    window.addEventListener('beamweft:lang', render);
    window.addEventListener('hashchange', render);
  }

  // Initialize theme immediately to avoid flash
  try {
    const savedTheme = localStorage.getItem(THEME_KEY);
    if (savedTheme === 'light') document.documentElement.setAttribute('data-theme', 'light');
  } catch {}
  document.documentElement.setAttribute('data-doc-lang', lang);

  document.addEventListener('DOMContentLoaded', () => {
    mountShell();
    applyLang(lang, false);
    applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark', false);
    mountSolverCatalog();
  });
})();
