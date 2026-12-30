// The dark text of the main button is read all over its silver: 7 to 1 at
// least, worked out from the colours in index.css. Runs with
// `npm run lint`: the test suite does not read the style sheet.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

const token = (name) => {
  const hex = css.match(new RegExp(`--${name}: #([0-9a-f]{6})`))?.[1];
  assert.ok(hex, `index.css has no colour --${name}`);
  return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
};
const luminance = (colour) => {
  const [r, g, b] = colour
    .map((value) => value / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('the text is read all over the fill of the main button', () => {
  assert.match(
    css,
    /\.action-fill \{\s*background: linear-gradient\(\s*180deg,\s*var\(--action-fill-from\) 0%,\s*var\(--action-fill-to\) 100%\s*\);\s*color: var\(--on-action\);/,
  );
  const from = token('action-fill-from');
  const to = token('action-fill-to');
  const text = luminance(token('on-action'));
  for (let step = 0; step <= 10; step++) {
    const colour = from.map(
      (value, i) => value + ((to[i] - value) * step) / 10,
    );
    const contrast = (luminance(colour) + 0.05) / (text + 0.05);
    assert.ok(contrast >= 7, `${contrast.toFixed(2)} to 1 at ${step * 10}%`);
  }
});
