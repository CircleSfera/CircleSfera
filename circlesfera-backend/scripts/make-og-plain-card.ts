// Makes the plain CircleSfera card of shared links (PD-095),
// src/seo/og-plain-card.png: 1200×630, the brand as the app shows it in its
// top bar and on sign-in: the logo and the wordmark "CircleSfera" in Inter
// Black with the silver gradient of .brand-wordmark, on the app's background
// (--surface-base, #030303) with a faint glow of --brand-primary. It names
// no one.
//
// The card is a picture kept in the repository, not drawn when asked for:
// the production image has no fonts, so text drawn there would come out
// empty. It is drawn here by the browser the end-to-end checks use, from
// the frontend's own font, logo and styles. Run again only to change the
// card (from the root of the repository, after `npx playwright install
// chromium`):
//   node circlesfera-backend/scripts/make-og-plain-card.ts
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.resolve(root, '../circlesfera-frontend/src');
const output = path.join(root, 'src/seo/og-plain-card.png');

const WIDTH = 1200;
const HEIGHT = 630;

const dataUrl = (file: string, type: string) =>
  `data:${type};base64,${readFileSync(file).toString('base64')}`;
const inter = dataUrl(
  path.join(frontend, 'assets/fonts/inter-normal-100-900-latin.woff2'),
  'font/woff2',
);
const logo = dataUrl(path.join(frontend, 'assets/logo.png'), 'image/png');

const html = `<!DOCTYPE html>
<html><head><style>
  @font-face {
    font-family: 'Inter';
    font-weight: 100 900;
    src: url(${inter}) format('woff2');
  }
  html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; }
  body {
    background:
      radial-gradient(ellipse 60% 70% at 50% 50%, rgba(136, 76, 255, 0.16), transparent 70%),
      #030303;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 28px;
  }
  img { width: 128px; height: 128px; }
  span {
    font-family: 'Inter';
    font-weight: 900;
    font-size: 116px;
    letter-spacing: -0.025em;
    line-height: 1.2;
    background: linear-gradient(180deg, #ffffff 0%, rgba(255, 255, 255, 0.72) 55%, rgba(255, 255, 255, 0.42) 100%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
</style></head>
<body><img src="${logo}" alt=""><span>CircleSfera</span></body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
  });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  const shot = await page.screenshot({ type: 'png' });
  await sharp(shot)
    .png({ compressionLevel: 9, palette: true, colours: 192 })
    .toFile(output);
} finally {
  await browser.close();
}

console.log(`Written ${path.relative(root, output)}`);
