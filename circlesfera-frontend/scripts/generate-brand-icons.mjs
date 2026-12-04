// Draws every app and web icon tile and every splash screen of CircleSfera:
// the symbol (src/assets/logo.png) on the brand's ambient background, the
// look of the owner's profile picture and of the GitHub App logo.
//
//   node scripts/generate-brand-icons.mjs     from circlesfera-frontend
//
// The background is the layers of BrandAmbientBackground
// (src/components/common/BrandAmbientBackground.tsx), drawn here pixel by
// pixel as a browser composes them: the near-black base, the 135° wash from
// coral to violet, the violet glow at the bottom right, the coral glow at the
// top left, the fine noise and the dark vignette. Its last layer, the fade to
// the base at the top and the bottom of the window, is left out: it is there
// for Safari's bars, and the profile picture does not have it.
//
// The noise is the component's feTurbulence (fractal noise, base frequency
// 0.9, 4 octaves, stitched tiles, seed 0), computed with the reference
// algorithm of the SVG specification, so every run draws the same files.
//
// The symbol's size inside each tile is the one each platform expects
// (backlog item "App and web icon fill the space like a standard app"). On
// the icons it is drawn at four times the size and scaled down, as before; on
// the splash screens, where it is smaller than logo.png, at its size.
//
// `npm run lint` runs scripts/check-brand-icons.mjs, which fails when a file
// on disk is not what this script draws.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOGO = path.join(root, 'src/assets/logo.png');

// The layers of BrandAmbientBackground, as sRGB colours and alphas.
export const LAYERS = {
  base: [3, 3, 3], // --surface-base #030303
  coral: { color: [255, 87, 87], alpha: 0.1, at: [0.12, 0.12], end: 0.5 },
  violet: { color: [140, 82, 255], alpha: 0.16, at: [0.88, 0.88], end: 0.55 },
  wash: { angle: 135, from: [255, 87, 87, 0.06], to: [140, 82, 255, 0.12] },
  noise: { opacity: 0.04, tile: 128, frequency: 0.9, octaves: 4, seed: 0 },
  vignette: { color: [5, 4, 10], alpha: 0.45, start: 0.4 },
};

// --- feTurbulence, as the reference code of the SVG 1.1 specification ------

const BSize = 0x100;
const BM = 0xff;
const PerlinN = 0x1000;
const RAND_m = 2147483647;
const RAND_a = 16807;
const RAND_q = 127773;
const RAND_r = 2836;

function turbulenceTables(seed) {
  let lSeed = seed;
  if (lSeed <= 0) lSeed = -(lSeed % (RAND_m - 1)) + 1;
  if (lSeed > RAND_m - 1) lSeed = RAND_m - 1;
  const random = () => {
    let result =
      RAND_a * (lSeed % RAND_q) - RAND_r * Math.trunc(lSeed / RAND_q);
    if (result <= 0) result += RAND_m;
    lSeed = result;
    return result;
  };
  const lattice = new Int32Array(BSize + BSize + 2);
  const gradient = Array.from({ length: 4 }, () =>
    Array.from({ length: BSize + BSize + 2 }, () => [0, 0]),
  );
  let i = 0;
  for (let k = 0; k < 4; k++) {
    for (i = 0; i < BSize; i++) {
      lattice[i] = i;
      for (let j = 0; j < 2; j++) {
        gradient[k][i][j] = ((random() % (BSize + BSize)) - BSize) / BSize;
      }
      const s = Math.hypot(gradient[k][i][0], gradient[k][i][1]);
      gradient[k][i][0] /= s;
      gradient[k][i][1] /= s;
    }
  }
  while (--i) {
    const k = lattice[i];
    const j = random() % BSize;
    lattice[i] = lattice[j];
    lattice[j] = k;
  }
  for (i = 0; i < BSize + 2; i++) {
    lattice[BSize + i] = lattice[i];
    for (let k = 0; k < 4; k++) {
      gradient[k][BSize + i] = [...gradient[k][i]];
    }
  }
  return { lattice, gradient };
}

function noise2(tables, channel, x, y, stitch) {
  const sCurve = (t) => t * t * (3 - 2 * t);
  const lerp = (t, a, b) => a + t * (b - a);
  let t = x + PerlinN;
  let bx0 = Math.trunc(t) & BM;
  let bx1 = (bx0 + 1) & BM;
  const rx0 = t - Math.trunc(t);
  const rx1 = rx0 - 1;
  t = y + PerlinN;
  let by0 = Math.trunc(t) & BM;
  let by1 = (by0 + 1) & BM;
  const ry0 = t - Math.trunc(t);
  const ry1 = ry0 - 1;
  if (stitch) {
    if (bx0 >= stitch.wrapX) bx0 -= stitch.width;
    if (bx1 >= stitch.wrapX) bx1 -= stitch.width;
    if (by0 >= stitch.wrapY) by0 -= stitch.height;
    if (by1 >= stitch.wrapY) by1 -= stitch.height;
  }
  bx0 &= BM;
  bx1 &= BM;
  by0 &= BM;
  by1 &= BM;
  const { lattice, gradient } = tables;
  const i = lattice[bx0];
  const j = lattice[bx1];
  const g = gradient[channel];
  const sx = sCurve(rx0);
  const sy = sCurve(ry0);
  let q = g[lattice[i + by0]];
  let u = rx0 * q[0] + ry0 * q[1];
  q = g[lattice[j + by0]];
  let v = rx1 * q[0] + ry0 * q[1];
  const a = lerp(sx, u, v);
  q = g[lattice[i + by1]];
  u = rx0 * q[0] + ry1 * q[1];
  q = g[lattice[j + by1]];
  v = rx1 * q[0] + ry1 * q[1];
  const b = lerp(sx, u, v);
  return lerp(sy, a, b);
}

// The filter region of the component's SVG: its 256 × 256 rect, with the
// default margin of 10 % on every side.
function fractalNoise(tables, channel, px, py, frequency, octaves) {
  const tileX = -25.6;
  const tileWidth = 307.2;
  const lo = Math.floor(tileWidth * frequency) / tileWidth;
  const hi = Math.ceil(tileWidth * frequency) / tileWidth;
  const freq = frequency / lo < hi / frequency ? lo : hi;
  const size = Math.trunc(tileWidth * freq + 0.5);
  const wrap = Math.trunc(tileX * freq + PerlinN + size);
  const stitch = { width: size, height: size, wrapX: wrap, wrapY: wrap };
  let sum = 0;
  let x = px * freq;
  let y = py * freq;
  let ratio = 1;
  for (let octave = 0; octave < octaves; octave++) {
    sum += noise2(tables, channel, x, y, stitch) / ratio;
    x *= 2;
    y *= 2;
    ratio *= 2;
    stitch.width *= 2;
    stitch.wrapX = 2 * stitch.wrapX - PerlinN;
    stitch.height *= 2;
    stitch.wrapY = 2 * stitch.wrapY - PerlinN;
  }
  return Math.min(1, Math.max(0, (sum + 1) / 2));
}

const linearToSrgb = (v) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

// One tile of the noise as the component shows it: the 256-unit SVG drawn in
// 128 px, so each pixel samples the middle of its 2 × 2 units. The filter
// works in linearRGB, which the browser turns into sRGB.
let noiseTile;
function getNoiseTile() {
  if (noiseTile) return noiseTile;
  const { tile, frequency, octaves, seed } = LAYERS.noise;
  const tables = turbulenceTables(seed);
  noiseTile = new Float64Array(tile * tile * 4);
  const scale = 256 / tile;
  for (let y = 0; y < tile; y++) {
    for (let x = 0; x < tile; x++) {
      const i = (y * tile + x) * 4;
      const px = (x + 0.5) * scale;
      const py = (y + 0.5) * scale;
      for (let c = 0; c < 4; c++) {
        const v = fractalNoise(tables, c, px, py, frequency, octaves);
        noiseTile[i + c] = c < 3 ? linearToSrgb(v) : v;
      }
    }
  }
  return noiseTile;
}

// --- The ambient background -------------------------------------------------

const over = (dst, color, alpha) => {
  for (let c = 0; c < 3; c++) dst[c] = color[c] * alpha + dst[c] * (1 - alpha);
};

// The background of a width × height image, in 0–1 sRGB. `box` is where the
// component's box lies in the image (the whole image unless said otherwise);
// outside it, every layer goes on as CSS draws it past its last stop.
export function drawAmbient(
  width,
  height,
  box = { x: 0, y: 0, width, height },
) {
  const { base, coral, violet, wash, noise, vignette } = LAYERS;
  const out = new Float64Array(width * height * 3);
  const tile = getNoiseTile();
  const unit = (rgb) => rgb.map((v) => v / 255);
  const baseColor = unit(base);
  const glows = [violet, coral].map((glow) => {
    const cx = box.x + glow.at[0] * box.width;
    const cy = box.y + glow.at[1] * box.height;
    // circle, farthest-corner: the ray ends at the box's farthest corner.
    const radius = Math.max(
      Math.hypot(cx - box.x, cy - box.y),
      Math.hypot(cx - box.x - box.width, cy - box.y),
      Math.hypot(cx - box.x, cy - box.y - box.height),
      Math.hypot(cx - box.x - box.width, cy - box.y - box.height),
    );
    return { cx, cy, radius, color: unit(glow.color), glow };
  });
  const angle = (wash.angle * Math.PI) / 180;
  const dir = [Math.sin(angle), -Math.cos(angle)];
  const washLength =
    Math.abs(box.width * dir[0]) + Math.abs(box.height * dir[1]);
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const from = unit(wash.from.slice(0, 3));
  const to = unit(wash.to.slice(0, 3));
  const vignetteColor = unit(vignette.color);
  // The noise tiles from the box's top left corner.
  const noiseX = Math.floor(box.x);
  const noiseY = Math.floor(box.y);
  const wrap = (v) => ((v % noise.tile) + noise.tile) % noise.tile;
  const px = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = x + 0.5;
      const sy = y + 0.5;
      px[0] = baseColor[0];
      px[1] = baseColor[1];
      px[2] = baseColor[2];
      // The wash, interpolated with premultiplied alpha as CSS does.
      let t = ((sx - centerX) * dir[0] + (sy - centerY) * dir[1]) / washLength;
      t = Math.min(1, Math.max(0, t + 0.5));
      const washAlpha = (1 - t) * wash.from[3] + t * wash.to[3];
      for (let c = 0; c < 3; c++) {
        const premultiplied =
          (1 - t) * wash.from[3] * from[c] + t * wash.to[3] * to[c];
        px[c] = premultiplied + px[c] * (1 - washAlpha);
      }
      // The glows: from their colour to transparent at `end` of the ray.
      for (const { cx, cy, radius, color, glow } of glows) {
        const r = Math.hypot(sx - cx, sy - cy) / radius;
        if (r < glow.end) over(px, color, glow.alpha * (1 - r / glow.end));
      }
      // The noise, blended with `overlay` at the layer's opacity.
      const n = wrap(y - noiseY) * noise.tile + wrap(x - noiseX);
      const alpha = noise.opacity * tile[n * 4 + 3];
      for (let c = 0; c < 3; c++) {
        const b = px[c];
        const s = tile[n * 4 + c];
        const blended = b <= 0.5 ? 2 * s * b : 1 - 2 * (1 - s) * (1 - b);
        px[c] = b + alpha * (blended - b);
      }
      // The vignette: an ellipse the size of the box, dark from 40 % out.
      const e = Math.hypot(
        (sx - centerX) / box.width,
        (sy - centerY) / box.height,
      );
      if (e > vignette.start) {
        const v = Math.min(1, (e - vignette.start) / (1 - vignette.start));
        over(px, vignetteColor, vignette.alpha * v);
      }
      const o = (y * width + x) * 3;
      out[o] = px[0];
      out[o + 1] = px[1];
      out[o + 2] = px[2];
    }
  }
  return out;
}

// --- The symbol and the tile's shape ---------------------------------------

let trimmedLogo;
async function getLogo() {
  if (trimmedLogo) return trimmedLogo;
  const { data, info } = await sharp(LOGO)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let [left, top, right, bottom] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] > 0) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }
  const box = { left, top, width: right - left + 1, height: bottom - top + 1 };
  trimmedLogo = await sharp(LOGO).extract(box).png().toBuffer();
  return trimmedLogo;
}

// The symbol alone on transparency, as unpremultiplied RGBA bytes: its side is
// `fraction` of the image's shorter side, centred, drawn at `oversample`
// times the size and scaled down.
async function drawSymbol(width, height, fraction, oversample) {
  const w = width * oversample;
  const h = height * oversample;
  const size = Math.round(fraction * Math.min(w, h));
  const symbol = await sharp(await getLogo())
    .resize(size, size, { kernel: 'lanczos3' })
    .png()
    .toBuffer();
  let image = sharp({
    create: {
      width: w,
      height: h,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  }).composite([
    {
      input: symbol,
      left: Math.round((w - size) / 2),
      top: Math.round((h - size) / 2),
    },
  ]);
  if (oversample > 1) {
    image = sharp(await image.png().toBuffer()).resize(width, height, {
      kernel: 'lanczos3',
    });
  }
  return image.raw().toBuffer();
}

// How much of each pixel the tile's shape covers, sampled 4 × 4 per pixel.
// `rounded`: the corners of an iOS icon (radius 22.37 %); `circle`: the round
// Android icon.
function shapeCoverage(shape, x, y, size) {
  if (shape === 'square') return 1;
  const n = 4;
  let inside = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const sx = x + (i + 0.5) / n;
      const sy = y + (j + 0.5) / n;
      if (shape === 'circle') {
        if (Math.hypot(sx - size / 2, sy - size / 2) <= size / 2) inside++;
      } else {
        const r = 0.2237 * size;
        const dx = Math.max(r - sx, sx - (size - r), 0);
        const dy = Math.max(r - sy, sy - (size - r), 0);
        if (Math.hypot(dx, dy) <= r) inside++;
      }
    }
  }
  return inside / (n * n);
}

// One image: the background (or none), the symbol, the shape, as raw bytes
// with three channels or four.
export async function drawPixels(spec) {
  const { width, height, symbol, oversample = 4 } = spec;
  const shape = spec.shape ?? 'square';
  const background =
    spec.background === 'none'
      ? null
      : drawAmbient(width, height, spec.box?.(width, height));
  const glyph = symbol
    ? await drawSymbol(width, height, symbol, oversample)
    : null;
  const channels = spec.channels;
  const out = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const sa = glyph ? glyph[p * 4 + 3] / 255 : 0;
      let alpha = shapeCoverage(shape, x, y, width);
      const rgb = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const s = glyph ? glyph[p * 4 + c] / 255 : 0;
        rgb[c] = background ? s * sa + background[p * 3 + c] * (1 - sa) : s;
      }
      if (!background) alpha *= sa;
      for (let c = 0; c < 3; c++) {
        out[p * channels + c] =
          alpha === 0 ? 0 : Math.round(Math.min(1, Math.max(0, rgb[c])) * 255);
      }
      if (channels === 4) out[p * channels + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

const pngOf = (pixels, { width, height, channels }) =>
  sharp(pixels, { raw: { width, height, channels } })
    .png({ compressionLevel: 9 })
    .toBuffer();

// Draws every target once per distinct picture (the same splash serves
// several files) and hands each file with its raw bytes to `use`.
export async function drawTargets(use) {
  const drawn = new Map();
  for (const spec of TARGETS) {
    const { file, ...picture } = spec;
    const key = JSON.stringify({ ...picture, box: Boolean(picture.box) });
    if (!drawn.has(key)) drawn.set(key, await drawPixels(picture));
    await use(spec, drawn.get(key));
  }
}

// --- Every file -------------------------------------------------------------

// The Android adaptive layers are 108 dp; launchers show the middle 72 dp, so
// the background is laid out on those 72 dp as on any other tile.
const adaptiveBox = (width, height) => ({
  x: width / 6,
  y: height / 6,
  width: (width * 2) / 3,
  height: (height * 2) / 3,
});

const square = (size) => ({ width: size, height: size });

const ANDROID_RES = 'android/app/src/main/res';
const DENSITIES = {
  ldpi: 0.75,
  mdpi: 1,
  hdpi: 1.5,
  xhdpi: 2,
  xxhdpi: 3,
  xxxhdpi: 4,
};
const ANDROID_SPLASH = {
  ldpi: [240, 320],
  mdpi: [320, 480],
  hdpi: [480, 800],
  xhdpi: [720, 1280],
  xxhdpi: [960, 1600],
  xxxhdpi: [1280, 1920],
};
const IOS = 'ios/App/App/Assets.xcassets';

export const TARGETS = [
  // Web: index.html, manifest.webmanifest and vite.config.ts. The `any`
  // icons and the favicons keep round corners, as they are shown as they are.
  ...[192, 512].map((size) => ({
    file: `public/icons/icon-${size}.png`,
    ...square(size),
    symbol: 0.62,
    shape: 'rounded',
    channels: 4,
  })),
  ...[192, 512].map((size) => ({
    file: `public/icons/icon-maskable-${size}.png`,
    ...square(size),
    symbol: 0.52,
    channels: 3,
  })),
  {
    file: 'public/icons/apple-touch-icon.png',
    ...square(180),
    symbol: 0.62,
    channels: 3,
  },
  ...[32, 48, 96].map((size) => ({
    file: `public/icons/favicon-${size}.png`,
    ...square(size),
    symbol: 0.94,
    shape: 'rounded',
    channels: 4,
  })),
  {
    file: 'public/favicon.png',
    ...square(512),
    symbol: 0.94,
    shape: 'rounded',
    channels: 4,
  },
  // iOS: the system rounds the corners itself.
  {
    file: `${IOS}/AppIcon.appiconset/AppIcon-512@2x.png`,
    ...square(1024),
    symbol: 0.62,
    channels: 3,
  },
  ...['1x', '2x', '3x'].flatMap((scale) =>
    ['', '-dark'].map((mode) => ({
      file: `${IOS}/Splash.imageset/Default@${scale}~universal~anyany${mode}.png`,
      ...square(2732),
      symbol: 0.115,
      oversample: 1,
      channels: 3,
    })),
  ),
  // The sources of `npx capacitor-assets`.
  { file: 'assets/icon.png', ...square(512), symbol: 0.62, channels: 3 },
  ...['splash', 'splash-dark'].map((name) => ({
    file: `assets/${name}.png`,
    ...square(2732),
    symbol: 0.115,
    oversample: 1,
    channels: 4,
  })),
  // Android: square and round icons before 8.0, the adaptive layers after.
  ...Object.entries(DENSITIES).flatMap(([density, scale]) => [
    {
      file: `${ANDROID_RES}/mipmap-${density}/ic_launcher.png`,
      ...square(48 * scale),
      symbol: 0.62,
      channels: 3,
    },
    {
      file: `${ANDROID_RES}/mipmap-${density}/ic_launcher_round.png`,
      ...square(48 * scale),
      symbol: 0.56,
      shape: 'circle',
      channels: 4,
    },
    {
      file: `${ANDROID_RES}/mipmap-${density}/ic_launcher_background.png`,
      ...square(108 * scale),
      symbol: null,
      box: adaptiveBox,
      channels: 3,
    },
    {
      file: `${ANDROID_RES}/mipmap-${density}/ic_launcher_foreground.png`,
      ...square(108 * scale),
      symbol: 0.42,
      background: 'none',
      channels: 4,
    },
  ]),
  ...Object.entries(ANDROID_SPLASH).flatMap(([density, [short, long]]) =>
    ['', '-night'].flatMap((mode) => [
      {
        file: `${ANDROID_RES}/drawable-port${mode}-${density}/splash.png`,
        width: short,
        height: long,
        symbol: 0.19,
        oversample: 1,
        channels: 3,
      },
      {
        file: `${ANDROID_RES}/drawable-land${mode}-${density}/splash.png`,
        width: long,
        height: short,
        symbol: 0.19,
        oversample: 1,
        channels: 3,
      },
    ]),
  ),
  {
    file: `${ANDROID_RES}/drawable/splash.png`,
    width: 320,
    height: 480,
    symbol: 0.19,
    oversample: 1,
    channels: 3,
  },
  {
    file: `${ANDROID_RES}/drawable-night/splash.png`,
    width: 320,
    height: 240,
    symbol: 0.19,
    oversample: 1,
    channels: 3,
  },
];

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await drawTargets(async (spec, pixels) => {
    await writeFile(path.join(root, spec.file), await pngOf(pixels, spec));
    console.log(spec.file);
  });
}
