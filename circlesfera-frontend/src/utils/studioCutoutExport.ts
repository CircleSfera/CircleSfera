import type { FFmpeg } from '@ffmpeg/ffmpeg';
import type { MediaClip } from '../types/studio';
import { CUTOUT_MAX_FPS, CUTOUT_PIXELS, CUTOUT_SIDE } from './studioCutout';
import { loadCutoutModel, personMask } from './studioCutoutModel';
import { StudioExportError } from './studioExportHelpers';

// Pictures held at a time: each takes a quarter of a megabyte.
const AT_A_TIME = 150;
const PICTURES = 'cutout_pictures.raw';
const MASKS = 'cutout_masks.raw';
const SMALL = 'cutout_small.mp4';
const PICTURE_BYTES = CUTOUT_PIXELS * 4;
const SQUARE = `${CUTOUT_SIDE}x${CUTOUT_SIDE}`;

// How much of the work making the small copy of a video counts for.
const COPY_SHARE = 0.3;

const encodeFailed = () =>
  new StudioExportError('studio.export_errors.encode_failed');

/**
 * Writes the masks of a clip and returns the arguments that read them as an
 * input. A video is first copied small, with its pictures chosen just as
 * the export chooses them, at an even rate: the copy can then be read a few
 * seconds at a time without losing the place. The masks are kept
 * compressed, as those of a long clip would not fit in memory.
 */
export async function writeCutoutMasks(
  ffmpeg: FFmpeg,
  clip: MediaClip,
  files: { input: string; masks: string },
  fps: number,
  /** Called as the work goes on, with the share of it done; may throw. */
  onShare: (share: number) => void = () => undefined,
): Promise<string[]> {
  try {
    await loadCutoutModel();
  } catch {
    throw new StudioExportError('studio.export_errors.cutout_failed');
  }
  const isImage = clip.type === 'image';
  const rate = Math.min(fps, CUTOUT_MAX_FPS);
  const total = isImage ? 1 : Math.max(1, Math.round(clip.duration * rate));
  const run = async (args: string[]) => {
    if ((await ffmpeg.exec(args)) !== 0) throw encodeFailed();
  };

  let before = 0;
  if (!isImage) {
    await copySmall(ffmpeg, run, clip, files.input, rate, (share) =>
      onShare(share * COPY_SHARE),
    );
    before = COPY_SHARE;
  }

  const parts: string[] = [];
  for (let done = 0; done < total; done += AT_A_TIME) {
    await run([
      // Just before the picture, so that rounding does not skip it.
      ...(done > 0 ? ['-ss', String((done - 0.5) / rate)] : []),
      '-i',
      isImage ? files.input : SMALL,
      '-vf',
      `scale=${CUTOUT_SIDE}:${CUTOUT_SIDE}`,
      '-frames:v',
      String(Math.min(AT_A_TIME, total - done)),
      '-vsync',
      '0',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      PICTURES,
    ]);
    const pictures = (await ffmpeg.readFile(PICTURES)) as Uint8Array;
    const count = Math.floor(pictures.length / PICTURE_BYTES);
    // The file ends before its clip: the last mask stays from there on.
    if (count === 0) break;
    const masks = new Uint8Array(count * CUTOUT_PIXELS);
    for (let i = 0; i < count; i++) {
      const picture = pictures.subarray(
        i * PICTURE_BYTES,
        (i + 1) * PICTURE_BYTES,
      );
      masks.set(await personMask(picture), i * CUTOUT_PIXELS);
      onShare(before + ((done + i + 1) / total) * (1 - before));
    }
    const part = `${files.masks}_${parts.length}.avi`;
    await ffmpeg.writeFile(MASKS, masks);
    await run([
      '-f',
      'rawvideo',
      '-pixel_format',
      'gray',
      '-video_size',
      SQUARE,
      '-framerate',
      String(rate),
      '-i',
      MASKS,
      '-c:v',
      'ffv1',
      part,
    ]);
    parts.push(part);
  }
  if (parts.length === 0) throw encodeFailed();

  for (const file of [PICTURES, MASKS, ...(isImage ? [] : [SMALL])]) {
    await ffmpeg.deleteFile(file);
  }
  const list = `${files.masks}.txt`;
  await ffmpeg.writeFile(
    list,
    new TextEncoder().encode(parts.map((part) => `file '${part}'\n`).join('')),
  );
  return ['-f', 'concat', '-safe', '0', '-i', list];
}

/** Writes a video at the size the model reads, with the pictures it shows. */
async function copySmall(
  ffmpeg: FFmpeg,
  run: (args: string[]) => Promise<void>,
  clip: MediaClip,
  input: string,
  rate: number,
  onShare: (share: number) => void,
) {
  const speed = clip.speed ?? 1;
  // The encoder tells the moment it is at in millionths of a second.
  const onProgress = ({ time }: { time: number }) => {
    const share = time / 1_000_000 / clip.duration;
    onShare(Math.max(0, Math.min(1, share)));
  };
  ffmpeg.on('progress', onProgress);
  try {
    await run([
      '-i',
      input,
      '-an',
      '-vf',
      [
        `trim=start=${clip.mediaStart}:duration=${clip.duration * speed}`,
        'setpts=PTS-STARTPTS',
        `setpts=${1 / speed}*PTS`,
        `fps=${rate}`,
        `scale=${CUTOUT_SIDE}:${CUTOUT_SIDE}`,
      ].join(','),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-qp',
      '12',
      '-pix_fmt',
      'yuv420p',
      // A whole picture where each reading starts.
      '-g',
      String(AT_A_TIME),
      SMALL,
    ]);
  } finally {
    ffmpeg.off('progress', onProgress);
  }
}
