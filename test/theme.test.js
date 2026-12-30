'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { themeOf, contrast, THEME_VARS } = require('../src/shared/theme');

test('without a choice the original look is left alone', () => {
  assert.deepEqual(themeOf({}), { tone: null, panel: null, vars: {} });
});

test('whatever is picked, text on it can be read', () => {
  const steps = ['00', '55', '80', 'aa', 'ff'];
  for (const r of steps) for (const g of steps) for (const b of steps) {
    const color = `#${r}${g}${b}`;
    const { tone, vars } = themeOf({ background: color, accent: color, table: color, waiting: color, late: color });
    const text = tone === 'light' ? '#10201f' : '#ffffff';
    for (const [ink, behind] of [[text, color], [text, vars['--dialog']], [vars['--mark'], color], [vars['--on-table'], color],
      [vars['--on-accent'], vars['--accent-top']], [vars['--on-accent'], vars['--accent-low']]]) {
      assert.ok(contrast(ink, behind) >= 4, `${ink} on ${behind}: ${contrast(ink, behind).toFixed(2)}`);
    }
    for (const name of Object.keys(vars)) assert.ok(THEME_VARS.includes(name), `${name} would never be cleared`);
  }
});
