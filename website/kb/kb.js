(() => {
  const KEY = 'beamweft-kb-theme';
  const root = document.documentElement;
  const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
  const initial = saved === 'light' || saved === 'dark' ? saved : 'dark';
  const label = (zh, en, ja, de) => ({ zh, en, ja, de })[root.dataset.lang] ?? zh;

  function syncThemeLabel(mode) {
    document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
      btn.textContent = mode === 'dark'
        ? label('☀ 纸白阅读', '☀ Paper White', '☀ ライト', '☀ Hell')
        : label('☾ 暗色阅读', '☾ Dark Mode', '☾ ダーク', '☾ Dunkel');
      btn.setAttribute('aria-pressed', String(mode === 'light'));
    });
  }

  function applyTheme(mode) {
    root.dataset.theme = mode;
    try { localStorage.setItem(KEY, mode); } catch {}
    syncThemeLabel(mode);
    document.querySelectorAll('img[data-dark][data-light]').forEach(img => {
      const next = mode === 'light' ? img.dataset.light : img.dataset.dark;
      if (next && img.getAttribute('src') !== next) img.setAttribute('src', next);
    });
  }

  applyTheme(initial);
  window.addEventListener('beamweft:lang', () => syncThemeLabel(root.dataset.theme || 'dark'));

  document.addEventListener('click', e => {
    const toggle = e.target.closest('[data-theme-toggle]');
    if (toggle) {
      applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark');
      return;
    }
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      const val = copyBtn.getAttribute('data-copy');
      if (val && navigator.clipboard) {
        navigator.clipboard.writeText(val).then(() => {
          const orig = copyBtn.textContent;
          copyBtn.textContent = label('已复制 ✓', 'Copied ✓', 'コピー済み ✓', 'Kopiert ✓');
          const copied = copyBtn.textContent;
          setTimeout(() => { if (copyBtn.textContent === copied) copyBtn.textContent = orig; }, 1600);
        }).catch(() => {});
      }
    }
  });
})();
