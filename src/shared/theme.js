'use strict';
/*
 * Turns the few colours someone picks into everything the screen needs. Text is never picked:
 * it is worked out from what lies behind it, so no choice can make the orders unreadable.
 */
const DEFAULT_COLORS = {
  background: '#0a1a20', panels: '#20343a', accent: '#ffc24a', table: '#dbe9ea', waiting: '#ffc24a', late: '#c42c4a', flash: '#f2b632',
};
const DARK_INK = '#14201f';
const WHITE = '#ffffff';

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function contrast(a, b) {
  const light = (hex) => {
    const [r, g, blue] = channels(hex).map((n) => { const c = n / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [x, y] = [light(a), light(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

const inkOn = (hex) => (contrast(WHITE, hex) > contrast(DARK_INK, hex) ? WHITE : DARK_INK);

function mix(a, b, part) {
  const other = channels(b);
  return `#${channels(a).map((n, i) => Math.round(n + (other[i] - n) * part).toString(16).padStart(2, '0')).join('')}`;
}

// The accent also colours small text and icons: move it towards the text colour until it can be read.
function readable(color, behind) {
  const ink = inkOn(behind);
  for (let part = 0; part < 1; part += 0.1) {
    const tried = mix(color, ink, part);
    if (contrast(tried, behind) >= 4.5) return tried;
  }
  return ink;
}

// 'mid' has white text too, but is too light to put even lighter glass on.
const toneOf = (hex) => (inkOn(hex) !== WHITE ? 'light' : contrast(WHITE, hex) >= 8 ? 'dark' : 'mid');

function themeOf(picked = {}) {
  if (!Object.values(picked).some(Boolean)) return { tone: null, panel: null, vars: {} };
  const c = { ...DEFAULT_COLORS, ...Object.fromEntries(Object.entries(picked).filter(([, v]) => v)) };
  const accentInk = inkOn(c.accent);
  const vars = {
    '--accent': c.accent, '--on-accent': accentInk,
    // The shine on buttons always moves away from their text colour.
    '--accent-top': accentInk === WHITE ? c.accent : mix(c.accent, WHITE, 0.25),
    '--accent-low': accentInk === WHITE ? mix(c.accent, '#000000', 0.18) : c.accent,
    '--mark': readable(c.accent, c.background), '--panel-mark': readable(c.accent, picked.panels || c.background),
    '--table': c.table, '--on-table': inkOn(c.table),
    '--waiting': c.waiting, '--on-waiting': inkOn(c.waiting),
    '--late': c.late, '--on-late': inkOn(c.late),
  };
  const tone = picked.background ? toneOf(c.background) : null;
  if (tone) {
    const by = { dark: 0.12, mid: -0.07, light: 0.05 }[tone];
    const glow = (turn) => `oklch(from ${c.background} calc(l + ${by}) c calc(h + ${turn}))`;
    vars['--page'] = `radial-gradient(52% 62% at 8% 4%, ${glow(0)}, transparent), radial-gradient(46% 60% at 96% 12%, ${glow(35)}, transparent), `
      + `radial-gradient(50% 58% at 78% 104%, ${glow(-35)}, transparent), ${c.background}`;
    vars['--dialog'] = tone === 'light' ? mix(c.background, WHITE, 0.6) : mix(c.background, '#000000', 0.12);
  }
  if (picked.panels) vars['--panel'] = c.panels;
  return { tone, panel: picked.panels ? toneOf(c.panels) : null, vars };
}

const THEME_VARS = ['--accent', '--on-accent', '--accent-top', '--accent-low', '--mark', '--panel-mark', '--table', '--on-table',
  '--waiting', '--on-waiting', '--late', '--on-late', '--page', '--dialog', '--panel'];

function applyTheme(picked) {
  const root = document.documentElement;
  const { tone, panel, vars } = themeOf(picked);
  for (const [name, value] of [['tone', tone], ['panel', panel]]) if (value) root.dataset[name] = value; else delete root.dataset[name];
  for (const name of THEME_VARS) if (vars[name]) root.style.setProperty(name, vars[name]); else root.style.removeProperty(name);
}

if (typeof module !== 'undefined') module.exports = { themeOf, contrast, inkOn, toneOf, THEME_VARS, DEFAULT_COLORS };
