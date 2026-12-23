import type { StoryStickerKind } from '@circlesfera/shared';

/**
 * Where a poll or a question sits on a story, so viewers answer it there.
 * The centre is a share of the story's width and height from its middle; the
 * ranges match what the server accepts.
 */
export interface StickerPlacement {
  x: number;
  y: number;
  scale: number;
  /** Degrees. */
  rotation: number;
}

/** A poll or a question as the story feed sends it. */
export interface StoryStickerRef {
  id: string;
  stickerX?: number | null;
  stickerY?: number | null;
  stickerScale?: number | null;
  stickerRotation?: number | null;
}

/** A sticker of a story as the story feed sends it. */
export interface FeedSticker {
  id: string;
  kind: StoryStickerKind;
  settings: Record<string, unknown>;
  x: number | null;
  y: number | null;
  scale: number | null;
  rotation: number | null;
}

/** Width of a sticker at scale 1, as a share of the story's width. */
export const STICKER_WIDTH_PCT = 82;
export const STICKER_MIN_SCALE = 0.5;
export const STICKER_MAX_SCALE = 1.35;
/** Sizes the server accepts: answerable stickers, and the rest (hashtag). */
export const ANSWERABLE_SCALE = {
  min: STICKER_MIN_SCALE,
  max: STICKER_MAX_SCALE,
};
export const FREE_SCALE = { min: 0.1, max: 8 };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** An angle in degrees, turned into (-180, 180]. */
export function normalizeDegrees(deg: number): number {
  const turned = ((((deg + 180) % 360) + 360) % 360) - 180;
  return turned === -180 ? 180 : turned;
}

/**
 * The place of a sticker of the composer, whose position is in pixels from
 * the centre of a canvas of the given size.
 */
export function placementFromElement(
  el: { x: number; y: number; scale: number; rotation: number },
  canvas: { width: number; height: number },
  scaleLimits: { min: number; max: number } = ANSWERABLE_SCALE,
): StickerPlacement | undefined {
  if (!(canvas.width > 0 && canvas.height > 0)) return undefined;
  return {
    x: clamp(el.x / canvas.width, -0.5, 0.5),
    y: clamp(el.y / canvas.height, -0.5, 0.5),
    scale: clamp(el.scale, scaleLimits.min, scaleLimits.max),
    rotation: normalizeDegrees(el.rotation),
  };
}

/** The place the creator gave, or null for a story that has none. */
export function placementOf(
  sticker: StoryStickerRef | null | undefined,
): StickerPlacement | null {
  if (
    !sticker ||
    sticker.stickerX == null ||
    sticker.stickerY == null ||
    sticker.stickerScale == null ||
    sticker.stickerRotation == null
  ) {
    return null;
  }
  return {
    x: sticker.stickerX,
    y: sticker.stickerY,
    scale: sticker.stickerScale,
    rotation: sticker.stickerRotation,
  };
}

/**
 * Where a sticker goes on a story shown whole at the given size, in pixels:
 * its centre and its width before its scale, as its creator left it.
 */
export function stickerOnStory(
  placement: StickerPlacement,
  story: { width: number; height: number },
): { left: number; top: number; width: number } {
  return {
    left: story.width * (0.5 + placement.x),
    top: story.height * (0.5 + placement.y),
    width: (story.width * STICKER_WIDTH_PCT) / 100,
  };
}

/** The place of a sticker of the feed, or null when it had none. */
export function placementOfSticker(
  sticker: FeedSticker,
): StickerPlacement | null {
  return placementOf({
    id: sticker.id,
    stickerX: sticker.x,
    stickerY: sticker.y,
    stickerScale: sticker.scale,
    stickerRotation: sticker.rotation,
  });
}
