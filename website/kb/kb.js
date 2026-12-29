(() => {
  const KEY = 'beamweft-kb-theme';
  const root = document.documentElement;
  const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
  const initial = saved === 'light' || saved === 'dark' ? saved : 'dark';
  const isEn = () => root.dataset.lang === 'en' || root.lang === 'en';

  function syncThemeLabel(mode) {
    const en = isEn();
    document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
      btn.textContent = mode === 'dark'
        ? (en ? '☀ Paper White' : '☀ 纸白阅读')
        : (en ? '☾ Dark Mode' : '☾ 暗色阅读');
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
          copyBtn.textContent = isEn() ? 'Copied ✓' : '已复制 ✓';
          setTimeout(() => { copyBtn.textContent = orig; }, 1600);
        }).catch(() => {});
      }
    }
  });
})();
