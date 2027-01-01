import type { MediaClip } from '../types/studio';

/** The square, in pixels, the model reads a picture in and answers in. */
export const CUTOUT_SIDE = 256;
export const CUTOUT_PIXELS = CUTOUT_SIDE * CUTOUT_SIDE;

// What the model is less sure of than the first is background, more sure than
// the second is the person, and the edge fades between them.
const SURELY_OUT = 0.35;
const SURELY_IN = 0.75;

/** A picture's pixels (RGBA) laid out as the model reads them: by colour, 0 to 1. */
export function cutoutTensor(rgba: Uint8ClampedArray | Uint8Array) {
  const data = new Float32Array(CUTOUT_PIXELS * 3);
  for (let i = 0; i < CUTOUT_PIXELS; i++) {
    data[i] = rgba[i * 4] / 255;
    data[i + CUTOUT_PIXELS] = rgba[i * 4 + 1] / 255;
    data[i + CUTOUT_PIXELS * 2] = rgba[i * 4 + 2] / 255;
  }
  return data;
}

/**
 * How much of each pixel stays, 0 to 255, from how sure the model is of it.
 * Each is mixed with the ones around it: the mask is stretched over a larger
 * picture, where a hard edge would show its steps.
 */
export function cutoutMask(sure: ArrayLike<number>): Uint8Array {
  const hard = new Float32Array(CUTOUT_PIXELS);
  for (let i = 0; i < CUTOUT_PIXELS; i++) {
    const x = Math.max(
      0,
      Math.min(1, (sure[i] - SURELY_OUT) / (SURELY_IN - SURELY_OUT)),
    );
    hard[i] = x * x * (3 - 2 * x) * 255;
  }
  const end = CUTOUT_SIDE - 1;
  const across = new Float32Array(CUTOUT_PIXELS);
  for (let i = 0; i < CUTOUT_PIXELS; i++) {
    const x = i % CUTOUT_SIDE;
    const before = hard[x > 0 ? i - 1 : i];
    const after = hard[x < end ? i + 1 : i];
    across[i] = (before + 2 * hard[i] + after) / 4;
  }
  const mask = new Uint8Array(CUTOUT_PIXELS);
  for (let i = 0; i < CUTOUT_PIXELS; i++) {
    const above = across[i >= CUTOUT_SIDE ? i - CUTOUT_SIDE : i];
    const below = across[i < CUTOUT_PIXELS - CUTOUT_SIDE ? i + CUTOUT_SIDE : i];
    mask[i] = Math.round((above + 2 * across[i] + below) / 4);
  }
  return mask;
}

/** The mask files of an export have at most this many pictures a second. */
export const CUTOUT_MAX_FPS = 30;

/**
 * The ffmpeg filters that take the background out of a clip: its masks,
 * another input of the same length, mirrored as the clip is and stretched
 * over it. Both go at the same rate, as they are joined picture by picture;
 * the last mask stays if they end a moment before.
 */
export function cutoutFilter(
  clip: Pick<MediaClip, 'flipX' | 'flipY' | 'duration'>,
  maskInput: number,
  tag: string,
  fps: number,
): string {
  const mirrored = [clip.flipX && 'hflip', clip.flipY && 'vflip'].filter(
    Boolean,
  );
  const mask = [
    ...mirrored,
    `fps=${fps}`,
    `tpad=stop_mode=clone:stop_duration=${clip.duration + 1}`,
  ].join(',');
  return [
    `fps=${fps},format=rgba[${tag}a]`,
    `[${maskInput}:v]${mask}[${tag}b]`,
    `[${tag}b][${tag}a]scale2ref=flags=bicubic[${tag}c][${tag}d]`,
    `[${tag}d][${tag}c]alphamerge=shortest=1`,
  ].join(';');
}
