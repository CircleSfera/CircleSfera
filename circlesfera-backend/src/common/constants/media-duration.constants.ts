import {
  FRAME_CLIPS_MAX,
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
  POST_MAX_DURATION_SEC,
  STORY_MAX_DURATION_SEC,
} from '@circlesfera/shared';

/**
 * Media duration windows (seconds), and the most clips of a Frame, from the
 * values the app shares.
 */
export {
  FRAME_CLIPS_MAX,
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
  POST_MAX_DURATION_SEC,
  STORY_MAX_DURATION_SEC,
};

/** The latest moment a frame's cover can be asked for: its longest length. */
export const FRAME_COVER_MAX_TIME_MS = FRAME_MAX_DURATION_SEC * 1000;

/**
 * The same for a frame already published, which may be the recording of a
 * live and last for hours.
 */
export const PUBLISHED_COVER_MAX_TIME_MS = 24 * 60 * 60 * 1000;

export type MediaDurationKind = 'FRAME' | 'STORY' | 'POST';

export function assertMediaDurationInRange(
  kind: MediaDurationKind,
  durationSec: number,
): { ok: true } | { ok: false; code: string; min?: number; max: number } {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { ok: false, code: 'MEDIA_DURATION_UNKNOWN', max: 0 };
  }

  if (kind === 'FRAME') {
    if (
      durationSec < FRAME_MIN_DURATION_SEC ||
      durationSec > FRAME_MAX_DURATION_SEC
    ) {
      return {
        ok: false,
        code: 'FRAME_DURATION_OUT_OF_RANGE',
        min: FRAME_MIN_DURATION_SEC,
        max: FRAME_MAX_DURATION_SEC,
      };
    }
    return { ok: true };
  }

  if (kind === 'STORY' && durationSec > STORY_MAX_DURATION_SEC) {
    return {
      ok: false,
      code: 'STORY_DURATION_TOO_LONG',
      max: STORY_MAX_DURATION_SEC,
    };
  }

  if (kind === 'POST' && durationSec > POST_MAX_DURATION_SEC) {
    return {
      ok: false,
      code: 'POST_DURATION_TOO_LONG',
      max: POST_MAX_DURATION_SEC,
    };
  }

  return { ok: true };
}
