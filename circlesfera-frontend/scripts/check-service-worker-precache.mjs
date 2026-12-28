#!/usr/bin/env node

/**
 * Checks what the built service worker downloads for every visitor.
 *
 * The service worker precaches the files listed in its manifest as soon as it
 * installs, so each one is downloaded by everyone who opens the site, whether
 * they use it or not. This fails the build when:
 *
 *   - a file that loads only on demand is listed (the video editor's FFmpeg
 *     files, the fonts used to export images, the legal notice, the map, the
 *     staff sites and their texts);
 *   - the legal notice, which names a person, is not a file of its own;
 *   - the listed files add up to more than the budget below.
 *
 * Usage (after `vite build`): node scripts/check-service-worker-precache.mjs
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dist = resolve(import.meta.dirname, '..', 'dist');
const serviceWorker = join(dist, 'service-worker.js');

// Files fetched only when a feature needs them.
const LEGAL_NOTICE = /^LegalNotice-.*\.js$/;
const ON_DEMAND = [
  /^ffmpeg\//,
  /^fonts\/.*\.ttf$/,
  /^assets\/LegalNotice-.*\.js$/,
  /^assets\/(ExploreMapPage|mapbox-gl-csp-worker)-/,
  /^assets\/(Admin|AdminPanelLogin|BackofficeApp|StaffPassword|staff\.(en|es))-/,
];

// Total precache size the service worker may download, in MiB: the measured
// size with some room, only to be tightened.
const BUDGET_MIB = 12;

if (!existsSync(serviceWorker)) {
  console.error(
    `No built service worker at ${serviceWorker}: run the build first.`,
  );
  process.exit(1);
}

const source = readFileSync(serviceWorker, 'utf8');
const urls = [...source.matchAll(/"url":"([^"]+)"/g)].map((match) => match[1]);

if (urls.length === 0) {
  console.error(
    'The built service worker lists no precached files: its manifest could not be read.',
  );
  process.exit(1);
}

const problems = [];
let totalBytes = 0;

for (const url of urls) {
  if (ON_DEMAND.some((pattern) => pattern.test(url))) {
    problems.push(
      `${url} loads only when it is used, so it must not be precached.`,
    );
  }
  const file = join(dist, url);
  if (existsSync(file)) totalBytes += statSync(file).size;
}

if (!readdirSync(join(dist, 'assets')).some((f) => LEGAL_NOTICE.test(f))) {
  problems.push(
    'The legal notice has no file of its own: who it names would be in one everybody downloads.',
  );
}

const totalMib = totalBytes / 1024 / 1024;
if (totalMib > BUDGET_MIB) {
  problems.push(
    `The precache adds up to ${totalMib.toFixed(1)} MiB, over the budget of ${BUDGET_MIB} MiB.`,
  );
}

if (problems.length > 0) {
  console.error('Service worker precache check failed:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `Service worker precache: ${urls.length} files, ${totalMib.toFixed(1)} MiB (budget ${BUDGET_MIB} MiB).`,
);
