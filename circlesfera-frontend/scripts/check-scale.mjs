// The app is drawn with one short scale. Fails on a class outside it:
//
// - text on the dark surfaces: `text-white` (titles), `/80` (reading) and
//   `/60` (secondary); `placeholder:text-white/50`; below 35 only for an icon
//   that says nothing by itself. No greys of the Tailwind palette;
// - corners: `sm` (labels), `lg` (tiles), `xl` (buttons and boxes), `2xl`
//   (cards and dialogs) and `full`;
// - shadows: `lg` (raised) and `2xl` (floating), plus the glows of the brand;
// - labels in sentence case, never in capitals.
//
// Runs with `npm run lint`; kept out of the test suite so it does not count
// towards coverage.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src',
);

// Drawings of a phone in the public pages: a picture of the app.
const PICTURES = /Landing(Phone|[A-Za-z]*Screen)[^/]*\.tsx$/;
// The eyebrows of the public pages, the mark of a live and a typed code.
const CAPITALS = [
  /^components\/marketing\//,
  /^components\/live\/LivePieces\.tsx$/,
  /^pages\/AdminPanelLogin\.tsx$/,
];

const RULES = [
  [
    /(?<!placeholder:)\btext-white\/(?!80\b|60\b|[1-3]\d\b|\[)\d+/g,
    'text tone',
  ],
  [
    /\b(?:text|bg|border|placeholder|from|via|to)-(?:gray|zinc|neutral|slate|stone)-\d+/g,
    'grey',
  ],
  [/\brounded(?:-[trblse]{1,2})?-(?:md|3xl|4xl)\b/g, 'corner'],
  [/\bshadow-(?:sm|md|xl)\b/g, 'shadow'],
];

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const child = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(child);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
      ? [child]
      : [];
  });
}

const files = sourceFiles(src)
  .map((file) => [file, path.relative(src, file).split(path.sep).join('/')])
  .filter(([, rel]) => !PICTURES.test(rel));
const found = [];
for (const [file, rel] of files) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      for (const [rule, what] of RULES) {
        for (const m of line.matchAll(rule)) {
          found.push(`${rel}:${i + 1}: ${what} ${m[0]}`);
        }
      }
      if (
        /(^|[\s"'`])uppercase(?=[\s"'`]|$)/.test(line) &&
        !CAPITALS.some((place) => place.test(rel))
      ) {
        found.push(`${rel}:${i + 1}: capitals`);
      }
    });
}

if (found.length) {
  console.error(`Outside the scale of the design:\n  ${found.join('\n  ')}`);
  process.exit(1);
}
console.log(`design scale: ${files.length} files checked, one scale.`);
