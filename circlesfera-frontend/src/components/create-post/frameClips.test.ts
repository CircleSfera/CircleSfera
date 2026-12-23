import { describe, expect, it } from 'vitest';
import {
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
} from '../../constants/uploadLimits';
import {
  CLIP_MIN_MS,
  clipsLength,
  clipsMakeAFrame,
  moveClip,
  moveClipTo,
  sameClips,
  trimClip,
  wholeClip,
  wholeClips,
} from './frameClips';

const file = (name: string) => new File(['v'], name, { type: 'video/webm' });
const clip = (ms: number, name = 'a.webm') =>
  wholeClip({ file: file(name), ms });

describe('the clips of a Frame', () => {
  it('start whole, and last together the sum of their windows', () => {
    const a = clip(4000);
    expect(a).toMatchObject({ startMs: 0, endMs: 4000 });
    expect(clipsLength([a, trimClip(clip(3000), { startMs: 1000 })])).toBe(
      6000,
    );
  });

  it('make a Frame only between its shortest and longest length', () => {
    const min = FRAME_MIN_DURATION_SEC * 1000;
    const max = FRAME_MAX_DURATION_SEC * 1000;
    expect(clipsMakeAFrame([clip(min - 1)])).toBe(false);
    expect(clipsMakeAFrame([clip(min)])).toBe(true);
    expect(clipsMakeAFrame([clip(max), clip(1)])).toBe(false);
    expect(clipsMakeAFrame([])).toBe(false);
  });

  it('keep a start before the end, by the shortest piece, inside the clip', () => {
    const a = clip(5000);
    expect(trimClip(a, { startMs: 4900 })).toMatchObject({
      startMs: 5000 - CLIP_MIN_MS,
      endMs: 5000,
    });
    expect(trimClip(a, { endMs: 9000 }).endMs).toBe(5000);
    expect(trimClip(a, { endMs: 0 })).toMatchObject({
      startMs: 0,
      endMs: CLIP_MIN_MS,
    });
    expect(trimClip(a, { startMs: -10 }).startMs).toBe(0);
  });

  it('are trimmed to whole milliseconds, whatever a drag gives', () => {
    expect(
      trimClip(clip(8000), { startMs: 1234.567, endMs: 6789.4 }),
    ).toMatchObject({ startMs: 1235, endMs: 6789 });
    // The limits hold once rounded.
    expect(trimClip(clip(8000), { startMs: 7499.9 })).toMatchObject({
      startMs: 7500,
      endMs: 8000,
    });
    expect(trimClip(clip(8000), { endMs: 7999.9 }).endMs).toBe(8000);
  });

  it('are measured as they are sent, at the shortest and longest Frame', () => {
    const min = FRAME_MIN_DURATION_SEC * 1000;
    const max = FRAME_MAX_DURATION_SEC * 1000;
    const thirds = (total: number, startMs: number, off: number) =>
      [0, 1, 2].map(() =>
        trimClip(clip(total), { startMs, endMs: startMs + total / 3 + off }),
      );

    // Rounding brings these to the very edge: still a Frame.
    for (const total of [min, max]) {
      const atEdge = thirds(total, 100.3, 0.1);
      expect(clipsLength(atEdge)).toBe(total);
      expect(clipsMakeAFrame(atEdge)).toBe(true);
    }
    // And these past it, as the server would find: not a Frame.
    const short = thirds(min, 100.6, -0.2);
    expect(clipsLength(short)).toBe(min - 3);
    expect(clipsMakeAFrame(short)).toBe(false);
    const long = thirds(max, 100.4, 0.2);
    expect(clipsLength(long)).toBe(max + 3);
    expect(clipsMakeAFrame(long)).toBe(false);
    // Whole clips recorded up to the limit never go over it.
    expect(clipsMakeAFrame([clip(max / 2), clip(max / 2 + 0.9)])).toBe(true);
  });

  it('recorded up to the longest Frame stay a Frame when their files last a little more', () => {
    const max = FRAME_MAX_DURATION_SEC * 1000;
    const recorded = [
      { file: file('a'), ms: max - 5000 },
      { file: file('b'), ms: 5040.7 },
    ];
    const clips = wholeClips(recorded);
    expect(clips.map((c) => [c.startMs, c.endMs])).toEqual([
      [0, max - 5000],
      [0, 5000],
    ]);
    expect(clips[1].ms).toBe(5040);
    expect(clipsMakeAFrame(clips)).toBe(true);
    // Under the limit, each is whole.
    expect(wholeClips([recorded[1]])[0].endMs).toBe(5040);
  });

  it('take from the ones before what a short last clip cannot give', () => {
    const max = FRAME_MAX_DURATION_SEC * 1000;
    const clips = wholeClips([
      { file: file('a'), ms: max - 1000 },
      { file: file('b'), ms: 600 },
      { file: file('c'), ms: 500 },
    ]);
    // The last keeps the shortest piece there is, the one before gives what
    // it can, and the first the rest.
    expect(clips.map((c) => c.endMs)).toEqual([max - 1000, 500, 500]);
    expect(clipsMakeAFrame(clips)).toBe(true);

    const further = wholeClips([
      { file: file('a'), ms: max - 700 },
      { file: file('b'), ms: 500 },
      { file: file('c'), ms: 500 },
    ]);
    expect(further.map((c) => c.endMs)).toEqual([max - 1000, 500, 500]);
    expect(clipsMakeAFrame(further)).toBe(true);
  });

  it('are the same only with the same files, cuts and order', () => {
    const [a, b] = [clip(4000), clip(3000)];
    expect(sameClips([a, b], [{ ...a }, { ...b }])).toBe(true);
    expect(sameClips([a, b], [b, a])).toBe(false);
    expect(sameClips([a, b], [a])).toBe(false);
    expect(sameClips([a], [trimClip(a, { startMs: 1 })])).toBe(false);
    expect(sameClips([a], [clip(4000)])).toBe(false);
  });

  it('never end past a clip recorded for a fraction of a millisecond', () => {
    expect(clip(4000.9)).toMatchObject({ ms: 4000, startMs: 0, endMs: 4000 });
    expect(
      trimClip({ ...clip(1), ms: 4000.9, endMs: 4000.9 }, { startMs: 1000.2 }),
    ).toMatchObject({ startMs: 1000, endMs: 4000 });
  });

  it('stay whole when shorter than the shortest piece', () => {
    expect(trimClip(clip(300), { startMs: 200 })).toMatchObject({
      startMs: 0,
      endMs: 300,
    });
  });

  it('move one place, and stay put at either end', () => {
    const list = [clip(1, 'a'), clip(1, 'b'), clip(1, 'c')];
    expect(moveClip(list, 2, -1).map((c) => c.file.name)).toEqual([
      'a',
      'c',
      'b',
    ]);
    expect(moveClip(list, 0, -1)).toBe(list);
    expect(moveClip(list, 2, 1)).toBe(list);
  });
});

describe('moveClipTo', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((n) =>
    wholeClip({ file: new File([n], n), ms: 1000 }),
  );

  it('puts a clip at another place', () => {
    expect(moveClipTo([a, b, c], 0, 2)).toEqual([b, c, a]);
    expect(moveClipTo([a, b, c], 2, 0)).toEqual([c, a, b]);
  });

  it('keeps the clips as they are for a move to nowhere', () => {
    const clips = [a, b, c];
    expect(moveClipTo(clips, 1, 1)).toBe(clips);
    expect(moveClipTo(clips, 5, 0)).toBe(clips);
    expect(moveClipTo(clips, 0, 9)).toEqual([b, c, a]);
  });
});
