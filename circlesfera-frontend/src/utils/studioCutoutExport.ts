import type { FFmpeg } from '@ffmpeg/ffmpeg';
import type { MediaClip } from '../types/studio';
import { CUTOUT_MAX_FPS, CUTOUT_PIXELS, CUTOUT_SIDE } from './studioCutout';
import { personMask } from './studioCutoutModel';
import { StudioExportError } from './studioExportHelpers';

// Pictures read from the clip at a time: each takes a quarter of a megabyte.
const AT_A_TIME = 150;
const PICTURES = 'cutout_pictures.raw';

/**
 * Writes the masks of a clip, one grey picture after another, and returns
 * the arguments that read them as an input. The pictures the masks are made
 * of come out of the encoder at the same moments the export shows them.
 */
export async function writeCutoutMasks(
  ffmpeg: FFmpeg,
  clip: MediaClip,
  files: { input: string; masks: string },
  fps: number,
  /** Called after each picture, with the share of them done; may throw. */
  onPicture: (share: number) => void = () => undefined,
): Promise<string[]> {
  const isImage = clip.type === 'image';
  const speed = clip.speed ?? 1;
  const rate = Math.min(fps, CUTOUT_MAX_FPS);
  const total = isImage ? 1 : Math.max(1, Math.round(clip.duration * rate));
  const masks = new Uint8Array(total * CUTOUT_PIXELS);

  for (let done = 0; done < total; done += AT_A_TIME) {
    const count = Math.min(AT_A_TIME, total - done);
    const from = clip.mediaStart + (done / rate) * speed;
    const filters = [
      ...(isImage ? [] : [`setpts=${1 / speed}*(PTS-STARTPTS)`, `fps=${rate}`]),
      `scale=${CUTOUT_SIDE}:${CUTOUT_SIDE}`,
    ];
    const code = await ffmpeg.exec([
      ...(isImage ? [] : ['-ss', String(from)]),
      '-i',
      files.input,
      '-an',
      '-vf',
      filters.join(','),
      '-frames:v',
      String(count),
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      PICTURES,
    ]);
    const pictures =
      code === 0
        ? ((await ffmpeg.readFile(PICTURES)) as Uint8Array)
        : new Uint8Array();
    const size = CUTOUT_PIXELS * 4;
    for (let i = 0; i < count; i++) {
      const picture = pictures.subarray(i * size, (i + 1) * size);
      const at = (done + i) * CUTOUT_PIXELS;
      if (picture.length === size) {
        masks.set(await personMask(picture), at);
      } else if (at > 0) {
        // The file ends before its clip: its last mask stays.
        masks.copyWithin(at, at - CUTOUT_PIXELS, at);
      } else {
        throw new StudioExportError('studio.export_errors.encode_failed');
      }
      onPicture((done + i + 1) / total);
    }
  }
  await ffmpeg.deleteFile(PICTURES);
  await ffmpeg.writeFile(files.masks, masks);
  return [
    '-f',
    'rawvideo',
    '-pixel_format',
    'gray',
    '-video_size',
    `${CUTOUT_SIDE}x${CUTOUT_SIDE}`,
    '-framerate',
    String(rate),
    '-i',
    files.masks,
  ];
}
