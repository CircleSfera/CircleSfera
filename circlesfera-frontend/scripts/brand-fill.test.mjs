// The white text of the main button is read all along its gradient: 4.5 to 1
// at least, worked out from the colours in index.css. Runs with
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

test('white text is read all along the fill of the main button', () => {
  const kept = css.match(
    /var\(--brand-secondary-fill\) 0%,\s*color-mix\(in srgb, var\(--brand-primary\) (\d+)%, black\) 100%/,
  )?.[1];
  assert.ok(kept, 'index.css has no .brand-fill gradient');
  const from = token('brand-secondary-fill');
  const to = token('brand-primary').map((value) => (value * kept) / 100);
  for (let step = 0; step <= 10; step++) {
    const colour = from.map(
      (value, i) => value + ((to[i] - value) * step) / 10,
    );
    const contrast = 1.05 / (luminance(colour) + 0.05);
    assert.ok(contrast >= 4.5, `${contrast.toFixed(2)} to 1 at ${step * 10}%`);
  }
});
