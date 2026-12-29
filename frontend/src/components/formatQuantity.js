// Display formatting only. Archived values keep full precision; these helpers
// choose a readable prefix and significant figures for labels and summaries.

const prefixes = [
  [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f'], [1e-18, 'a'],
];
const prefixable = new Set(['J', 'W', 'Hz', 'V', 'A', 's']);

export function significant(value, digits = 4) {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  return String(Number(value.toPrecision(digits)));
}

// 2.4898784987e-5 J → "24.90 µJ"; 0.2489878 W → "249.0 mW"; 6.2348 W → "6.235 W".
export function formatQuantity(value, unit = '', digits = 4) {
  if (!Number.isFinite(value)) return '—';
  const displayUnit = unit === '1' || unit === 'dimensionless' ? '' : unit;
  if (!displayUnit || !prefixable.has(displayUnit) || value === 0) return significant(value, digits) + (displayUnit ? ' ' + displayUnit : '');
  const magnitude = Math.abs(value);
  if (magnitude < prefixes.at(-1)[0]) return value.toExponential(digits - 1) + ' ' + displayUnit;
  const [scale, prefix] = prefixes.find(([factor]) => magnitude >= factor * 0.9995) || prefixes.at(-1);
  const scaled = value / scale;
  const text = Math.abs(scaled) >= 100 ? scaled.toFixed(Math.max(0, digits - 3))
    : Math.abs(scaled) >= 10 ? scaled.toFixed(Math.max(0, digits - 2)) : scaled.toFixed(Math.max(0, digits - 1));
  return text + ' ' + prefix + displayUnit;
}

// Long binary-float tails in server-composed text (354.6666666666667) become 354.6667.
export function tidyNumbers(text, digits = 7) {
  if (typeof text !== 'string') return text;
  return text.replace(/-?\d+\.\d{6,}(?:e[+-]?\d+)?/gi, match => {
    const value = Number(match);
    return Number.isFinite(value) ? String(Number(value.toPrecision(digits))) : match;
  });
}
