#!/usr/bin/env node

/**
 * CircleSfera frontend performance budgets
 *
 * Serves the production build of the frontend, measures the key public pages
 * with Lighthouse (mobile profile, performance category only) and compares
 * the median of several runs against the budgets in `lighthouse-budgets.json`:
 *
 *   - Largest Contentful Paint (ms)
 *   - Cumulative Layout Shift
 *   - Total Blocking Time (ms)
 *   - JavaScript transferred (KiB)
 *
 * A page over any budget is measured again before it fails the run: a shared
 * CI runner sometimes slows down for a while, which raises one page's times
 * with no change in the code. The second round runs after every other page,
 * and the median is taken over all the runs of that page. A real regression
 * is still over the budget; a slow moment of the runner is not.
 *
 * The times are of a phone, had by slowing the processor down. A fixed
 * slowdown would measure the runner too: the same code blocks the page more
 * than twice as long on the slowest shared runner than on a usual one. So the
 * slowdown follows the speed Lighthouse finds in the machine, which it says
 * in every report, and the phone is the same on all of them. `cpu` in the
 * budgets file is the speed the budgets were set at, and its slowdown.
 *
 * Budgets start at the measured baseline and only tighten. A page with no
 * budgets is measured and reported but cannot fail.
 *
 * Usage:
 *   npm run build --prefix circlesfera-frontend
 *   node scripts/lighthouse-budgets.mjs
 *
 * Set CHROME_PATH to use a specific Chrome or Chromium binary.
 */

import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const run = promisify(execFile);

const ROOT = process.cwd();
const DIST = resolve(ROOT, 'circlesfera-frontend/dist');
const REPORT_DIR = resolve(ROOT, 'lighthouse-report');
// Run with Node itself: the command npm links is not one Windows can start.
const LIGHTHOUSE = resolve(ROOT, 'node_modules/lighthouse/cli/index.js');
const config = JSON.parse(
  readFileSync(resolve(ROOT, 'lighthouse-budgets.json'), 'utf8'),
);

const METRICS = [
  { key: 'lcpMs', label: 'LCP (ms)', digits: 0 },
  { key: 'cls', label: 'CLS', digits: 3 },
  { key: 'tbtMs', label: 'TBT (ms)', digits: 0 },
  { key: 'scriptKb', label: 'JS (KiB)', digits: 0 },
];

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
};

const COMPRESSED = new Set(['.html', '.js', '.css', '.json', '.svg']);

// Static server for the build, like the production web server: gzip for text
// assets and the single-page-app fallback (a path that is not a file answers
// with index.html).
function serveBuild() {
  const gzipped = new Map();
  const server = createServer(async (req, res) => {
    // A request target that cannot be decoded must answer 404, not stop the
    // server, so the path is worked out inside the try.
    try {
      const path = normalize(
        decodeURIComponent(new URL(req.url, 'http://x').pathname),
      );
      let file = join(DIST, path);
      if (!file.startsWith(DIST) || !extname(file) || !existsSync(file)) {
        file = join(DIST, 'index.html');
      }
      const type = extname(file);
      const headers = {
        'content-type': CONTENT_TYPES[type] ?? 'application/octet-stream',
      };
      let body = await readFile(file);
      if (
        COMPRESSED.has(type) &&
        /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')
      ) {
        if (!gzipped.has(file)) gzipped.set(file, gzipSync(body));
        body = gzipped.get(file);
        headers['content-encoding'] = 'gzip';
      }
      res.writeHead(200, headers);
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done(server));
  });
}

// How fast the machine was in each run so far, and by how much the processor
// was slowed down in each run whose measures are used.
const speeds = [];
const slowdowns = [];

// Read from the last few runs: a shared runner also changes as it goes.
function slowdownNow() {
  const { benchmarkIndex, slowdown } = config.cpu;
  if (speeds.length === 0) return slowdown;
  return Math.max(1, (slowdown * median(speeds.slice(-5))) / benchmarkIndex);
}

// The browser now and then does not start on a shared runner. Nothing was
// measured then, so it is started again; any other failure is told at once.
const BROWSER_STARTS = 3;

async function lighthouse(args) {
  for (let start = 1; ; start++) {
    try {
      return await run(process.execPath, args, { maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      const notStarted = /waiting for dynamic debugging port/.test(
        `${error.message}\n${error.stderr ?? ''}`,
      );
      if (!notStarted || start === BROWSER_STARTS) throw error;
      console.warn(`The browser did not start (${start}); starting it again.`);
    }
  }
}

async function measureOnce(url, outputPath) {
  const slowdown = slowdownNow();
  await lighthouse([
    LIGHTHOUSE,
    url,
    '--only-categories=performance',
    '--output=json',
    `--output-path=${outputPath}`,
    '--chrome-flags=--headless=new --no-sandbox',
    '--quiet',
    `--throttling.cpuSlowdownMultiplier=${slowdown.toFixed(2)}`,
  ]);
  const report = JSON.parse(readFileSync(outputPath, 'utf8'));
  if (report.runtimeError) {
    throw new Error(`${url}: ${report.runtimeError.message}`);
  }
  speeds.push(report.environment.benchmarkIndex);
  slowdowns.push(slowdown);
  const requests = report.audits['network-requests']?.details?.items ?? [];
  const scriptBytes = requests
    .filter((request) => request.resourceType === 'Script')
    .reduce((total, request) => total + (request.transferSize ?? 0), 0);
  return {
    lcpMs: report.audits['largest-contentful-paint'].numericValue,
    cls: report.audits['cumulative-layout-shift'].numericValue,
    tbtMs: report.audits['total-blocking-time'].numericValue,
    scriptKb: scriptBytes / 1024,
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summaryTable(results) {
  const lines = [
    `| Page | ${METRICS.map((metric) => metric.label).join(' | ')} |`,
    `| --- | ${METRICS.map(() => '---').join(' | ')} |`,
  ];
  for (const { page, medians, runs } of results) {
    const cells = METRICS.map(({ key, digits }) => {
      const value = medians[key].toFixed(digits);
      const budget = page.budgets?.[key];
      if (budget === undefined) return `${value} (no budget)`;
      const mark = medians[key] > budget ? '❌' : '✅';
      return `${mark} ${value} / ${budget}`;
    });
    lines.push(
      `| ${page.name} \`${page.path}\` (${runs.length} runs) | ${cells.join(' | ')} |`,
    );
  }
  return lines.join('\n');
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error(`❌ No frontend build found at ${DIST}. Build it first.`);
    process.exit(1);
  }
  mkdirSync(REPORT_DIR, { recursive: true });

  const server = await serveBuild();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const results = [];
  const failures = [];
  const confirmRuns = config.confirmRuns ?? 0;

  const measure = async (page, runs, count) => {
    for (let n = 0; n < count; n++) {
      const output = join(REPORT_DIR, `${page.name}-${runs.length + 1}.json`);
      runs.push(await measureOnce(`${origin}${page.path}`, output));
    }
    return Object.fromEntries(
      METRICS.map(({ key }) => [key, median(runs.map((r) => r[key]))]),
    );
  };
  const overBudget = (page, medians) =>
    METRICS.filter(({ key }) => {
      const budget = page.budgets?.[key];
      return budget !== undefined && medians[key] > budget;
    });

  try {
    // One run only to know the machine: its measures are not used.
    await measureOnce(
      `${origin}${config.pages[0].path}`,
      join(REPORT_DIR, 'machine.json'),
    );
    slowdowns.length = 0;
    for (const page of config.pages) {
      const runs = [];
      const medians = await measure(page, runs, config.runs);
      results.push({ page, medians, runs });
    }
    // Second round, only for the pages that came out over a budget.
    for (const result of results) {
      const { page, runs } = result;
      if (overBudget(page, result.medians).length > 0 && confirmRuns > 0) {
        console.log(
          `${page.name} is over a budget after ${runs.length} runs; measuring ${confirmRuns} more.`,
        );
        result.medians = await measure(page, runs, confirmRuns);
      }
      for (const { key, label, digits } of overBudget(page, result.medians)) {
        failures.push(
          `${page.name}: ${label} ${result.medians[key].toFixed(digits)} is over the budget of ${page.budgets[key]} (median of ${runs.length} runs)`,
        );
      }
    }
  } finally {
    server.close();
  }

  const table = summaryTable(results);
  const machine = `Speed of the machine: ${Math.round(median(speeds))} (budgets set at ${config.cpu.benchmarkIndex}); processor slowed down ${Math.min(...slowdowns).toFixed(1)} to ${Math.max(...slowdowns).toFixed(1)} times.`;
  console.log(
    `\nMedian of the runs, measured / budget:\n\n${table}\n\n${machine}\n`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Performance budgets\n\nMedian of the runs, measured / budget.\n\n${table}\n\n${machine}\n`,
    );
  }

  if (failures.length > 0) {
    console.error('❌ Performance budgets exceeded:');
    for (const failure of failures) console.error(`   - ${failure}`);
    process.exit(1);
  }
  console.log('✅ Every page is within its performance budgets.');
}

main().catch((error) => {
  console.error(`❌ Lighthouse run failed: ${error.message}`);
  process.exit(1);
});
