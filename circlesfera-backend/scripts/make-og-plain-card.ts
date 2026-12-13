// Makes the plain CircleSfera card of shared links (PD-095),
// src/seo/og-plain-card.png: 1200×630, the wordmark "CircleSfera" in the
// brand gradient (#0EA5E9 to #6366F1) on the dark background, a bar of the
// same gradient at the top. It names no one.
//
// The card is a picture kept in the repository, not drawn when asked for:
// the production image has no fonts, so text drawn there would come out
// empty. Run again only to change the card:
//   node scripts/make-og-plain-card.ts
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const font = path.resolve(
  root,
  '../circlesfera-frontend/public/fonts/Roboto-Bold.ttf',
);
const output = path.join(root, 'src/seo/og-plain-card.png');

const WIDTH = 1200;
const HEIGHT = 630;

const gradient = (width: number, height: number) =>
  Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="brand" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#0EA5E9" />
      <stop offset="100%" stop-color="#6366F1" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#brand)" />
</svg>`);

const background =
  Buffer.from(`<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="dark" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0B0F19" />
      <stop offset="100%" stop-color="#111827" />
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#dark)" />
</svg>`);

// The wordmark's shape, drawn from the font file given (not from the
// system's fonts), then filled with the gradient.
const shape = await sharp({
  text: {
    text: '<span foreground="white">CircleSfera</span>',
    fontfile: font,
    font: 'Roboto Bold 132',
    rgba: true,
    dpi: 72,
  },
})
  .png()
  .toBuffer({ resolveWithObject: true });
const { width, height } = shape.info;
const wordmark = await sharp(gradient(width, height))
  .composite([{ input: shape.data, blend: 'dest-in' }])
  .png()
  .toBuffer();

await sharp(background)
  .composite([
    { input: gradient(WIDTH, 8), top: 0, left: 0 },
    {
      input: wordmark,
      top: Math.round((HEIGHT - height) / 2),
      left: Math.round((WIDTH - width) / 2),
    },
  ])
  .flatten({ background: '#0B0F19' })
  .png({ compressionLevel: 9, palette: true, colours: 128 })
  .toFile(output);

console.log(`Written ${path.relative(root, output)}`);
