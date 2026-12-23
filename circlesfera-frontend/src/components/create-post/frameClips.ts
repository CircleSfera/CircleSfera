import {
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
} from '../../constants/uploadLimits';

/** A clip of a Frame as it goes to the server: its file and its window. */
export interface FrameClip {
  file: File;
  /** How long the recorded clip is, in ms. */
  ms: number;
  startMs: number;
  endMs: number;
}

/** The shortest piece a clip may be trimmed to, in ms. */
export const CLIP_MIN_MS = 500;

/** A clip as it was recorded, whole. */
export function wholeClip(clip: { file: File; ms: number }): FrameClip {
  return trimClip({ ...clip, startMs: 0, endMs: clip.ms }, {});
}

/**
 * The clips of a Frame as they were recorded, whole. A recording stops at the
 * longest Frame by the clock, and its file may last a little more: the last
 * clip ends where the longest Frame does. What a short last clip cannot give
 * is taken from the ones before it.
 */
export function wholeClips(
  recorded: { file: File; ms: number }[],
): FrameClip[] {
  const clips = recorded.map(wholeClip);
  let over = clipsLength(clips) - FRAME_MAX_DURATION_SEC * 1000;
  for (let i = clips.length - 1; i >= 0 && over > 0; i--) {
    const { endMs } = clips[i];
    clips[i] = trimClip(clips[i], { endMs: endMs - over });
    over -= endMs - clips[i].endMs;
  }
  return clips;
}

/** Whether they are the same clips, cut the same, in the same order. */
export function sameClips(a: FrameClip[], b: FrameClip[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      ({ file, startMs, endMs }, i) =>
        file === b[i].file && startMs === b[i].startMs && endMs === b[i].endMs,
    )
  );
}

/** How long the clips last together, in ms. */
export function clipsLength(clips: FrameClip[]): number {
  return clips.reduce((sum, clip) => sum + (clip.endMs - clip.startMs), 0);
}

/** Whether the clips together make a Frame: not too short, nor too long. */
export function clipsMakeAFrame(clips: FrameClip[]): boolean {
  const ms = clipsLength(clips);
  return (
    clips.length > 0 &&
    ms >= FRAME_MIN_DURATION_SEC * 1000 &&
    ms <= FRAME_MAX_DURATION_SEC * 1000
  );
}

/**
 * A new window for a clip: the start before the end by at least the shortest
 * piece, both inside the clip. Every window is made here, in whole
 * milliseconds, which is all the server takes: a drag gives any fraction.
 * A clip shorter than the shortest piece stays whole.
 */
export function trimClip(
  clip: FrameClip,
  next: { startMs?: number; endMs?: number },
): FrameClip {
  // Rounded down, so that the end never goes past the clip's own.
  const ms = Math.floor(clip.ms);
  const shortest = Math.min(CLIP_MIN_MS, ms);
  const endMs = Math.min(
    ms,
    Math.max(shortest, Math.round(next.endMs ?? clip.endMs)),
  );
  const startMs = Math.max(
    0,
    Math.min(Math.round(next.startMs ?? clip.startMs), endMs - shortest),
  );
  return { file: clip.file, ms, startMs, endMs };
}

/** The clips with one moved a place earlier (-1) or later (+1). */
export function moveClip(
  clips: FrameClip[],
  index: number,
  by: -1 | 1,
): FrameClip[] {
  const to = index + by;
  if (to < 0 || to >= clips.length) return clips;
  const next = [...clips];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** The clips with the one at `from` taken out and put at `to`. */
export function moveClipTo(
  clips: FrameClip[],
  from: number,
  to: number,
): FrameClip[] {
  if (from === to || from < 0 || from >= clips.length) return clips;
  const target = Math.max(0, Math.min(clips.length - 1, to));
  const next = [...clips];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}
