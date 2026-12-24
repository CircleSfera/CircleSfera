// A date or time box keeps to the width of what holds it. Safari on iPhone
// ignores the width and the box sizing of one that keeps its own look, and no
// browser of the test suite does the same, so the style itself is checked.
// Runs with `npm run lint`: the test suite does not read the style sheet.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../src', import.meta.url));
const css = readFileSync(join(src, 'index.css'), 'utf8');

test('every kind of date and time box in use drops the look of the system', () => {
  const [, kinds, style] =
    css.match(/input:is\(((?:\[type="[a-z-]+"\],?\s*)+)\) \{([^}]+)\}/) ?? [];
  assert.ok(style, 'index.css has no rule for the date and time boxes');
  for (const line of [
    '-webkit-appearance: none;',
    ' appearance: none;',
    'box-sizing: border-box;',
    'min-width: 0;',
    'max-width: 100%;',
  ]) {
    assert.ok(style.includes(line), `the rule lacks "${line.trim()}"`);
  }

  const used = new Set();
  for (const file of readdirSync(src, { recursive: true })) {
    if (!file.endsWith('.tsx')) continue;
    const code = readFileSync(join(src, file), 'utf8');
    for (const [, kind] of code.matchAll(
      /type="(date|time|datetime-local|month|week)"/g,
    )) {
      used.add(kind);
    }
  }
  assert.ok(used.size > 0, 'no date box was found');
  for (const kind of used) {
    assert.ok(kinds.includes(`[type="${kind}"]`), `the rule lacks "${kind}"`);
  }
});
