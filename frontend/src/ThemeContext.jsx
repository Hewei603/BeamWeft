import React, {createContext, useContext, useEffect, useState} from 'react';

const STORAGE_KEY = 'beamweft-theme';
const ThemeContext = createContext({theme: 'dark', setTheme: () => {}, toggleTheme: () => {}});

function initialTheme() {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access restrictions
  }
  return 'dark';
}

export function ThemeProvider({children}) {
  const [theme, setThemeState] = useState(initialTheme);

  const setTheme = next => {
    const valid = next === 'light' ? 'light' : 'dark';
    setThemeState(valid);
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, valid);
    } catch {
      // Ignore storage access restrictions
    }
  };

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');

  useEffect(() => {
    const root = globalThis.document?.documentElement;
    if (!root) return;
    root.classList.add('theme-switching');
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    const raf = globalThis.requestAnimationFrame?.(() => {
      globalThis.requestAnimationFrame?.(() => root.classList.remove('theme-switching'));
    });
    return () => {
      if (raf) globalThis.cancelAnimationFrame?.(raf);
      root.classList.remove('theme-switching');
    };
  }, [theme]);

  return (
    <ThemeContext.Provider value={{theme, setTheme, toggleTheme}}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function plotlyTheme(theme = 'dark') {
  if (theme === 'light') {
    return {
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: '#ffffff',
      fontColor: '#16202a',
      gridColor: 'rgba(15, 23, 42, 0.09)',
      zeroColor: 'rgba(15, 23, 42, 0.24)',
      accentPrimary: '#0f766e',
      accentSecondary: '#b45309',
      tracePalette: ['#0f766e', '#b45309', '#be185d', '#0369a1', '#6d28d9', '#c2410c'],
    };
  }
  return {
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: '#080e14',
    fontColor: '#d7e6ec',
    gridColor: 'rgba(186, 214, 224, 0.08)',
    zeroColor: 'rgba(186, 214, 224, 0.18)',
    accentPrimary: '#5eead4',
    accentSecondary: '#d8b98a',
    tracePalette: ['#5eead4', '#d8b98a', '#f472b6', '#7dd3fc', '#a78bfa', '#fb923c'],
  };
}
