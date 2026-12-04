// Every app and web icon tile and splash screen is what
// scripts/generate-brand-icons.mjs draws: the symbol on the brand's ambient
// background, at the size, shape and format each file had. This check draws
// them again and fails when a file on disk differs (an icon edited by hand,
// or the script changed without running it), and when the Android adaptive
// icon does not use the drawn background layer. Runs with `npm run lint`.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { drawTargets } from './generate-brand-icons.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// libvips may round a resampled pixel differently on another platform.
const TOLERANCE = 2;
const problems = [];

await drawTargets(async (spec, expected) => {
  const file = path.join(root, spec.file);
  const { data, info } = await sharp(file)
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (
    info.width !== spec.width ||
    info.height !== spec.height ||
    info.channels !== spec.channels
  ) {
    problems.push(
      `${spec.file}: ${info.width}×${info.height}, ${info.channels} channels; expected ${spec.width}×${spec.height}, ${spec.channels}`,
    );
    return;
  }
  let worst = 0;
  for (let i = 0; i < data.length; i++) {
    worst = Math.max(worst, Math.abs(data[i] - expected[i]));
  }
  if (worst > TOLERANCE) {
    problems.push(`${spec.file}: differs from the drawing by up to ${worst}`);
  }
});

for (const name of ['ic_launcher', 'ic_launcher_round']) {
  const file = `android/app/src/main/res/mipmap-anydpi-v26/${name}.xml`;
  const xml = readFileSync(path.join(root, file), 'utf8');
  if (
    !/<background android:drawable="@mipmap\/ic_launcher_background"/.test(xml)
  ) {
    problems.push(
      `${file}: the background must be @mipmap/ic_launcher_background`,
    );
  }
}

if (problems.length > 0) {
  console.error(
    `Brand icons out of date:\n  ${problems.join('\n  ')}\nRun: node scripts/generate-brand-icons.mjs`,
  );
  process.exit(1);
}
