import { describe, expect, it } from 'vitest';
import {
  normalizeDegrees,
  placementFromElement,
  placementOf,
  placementOfSticker,
  stickerOnStory,
} from './storySticker';

describe('the place of a sticker on a story', () => {
  const canvas = { width: 360, height: 640 };

  it('is the centre as a share of the canvas, with its size and angle', () => {
    expect(
      placementFromElement({ x: 90, y: -64, scale: 0.8, rotation: 15 }, canvas),
    ).toEqual({ x: 0.25, y: -0.1, scale: 0.8, rotation: 15 });
  });

  it('stays within the story and the sizes a sticker may have', () => {
    expect(
      placementFromElement(
        { x: 400, y: -900, scale: 0.2, rotation: 0 },
        canvas,
      ),
    ).toEqual({ x: 0.5, y: -0.5, scale: 0.5, rotation: 0 });
  });

  it('is none while the canvas has no size', () => {
    expect(
      placementFromElement(
        { x: 0, y: 0, scale: 1, rotation: 0 },
        { width: 0, height: 640 },
      ),
    ).toBeUndefined();
  });

  it('turns any angle into one between -180 and 180 degrees', () => {
    expect(normalizeDegrees(370)).toBe(10);
    expect(normalizeDegrees(-190)).toBe(170);
    expect(normalizeDegrees(180)).toBe(180);
    expect(normalizeDegrees(-180)).toBe(180);
    expect(normalizeDegrees(-45)).toBe(-45);
  });

  it('is read back from a story, or is none for one published without it', () => {
    expect(
      placementOf({
        id: 'p',
        stickerX: 0.1,
        stickerY: 0,
        stickerScale: 1,
        stickerRotation: -5,
      }),
    ).toEqual({ x: 0.1, y: 0, scale: 1, rotation: -5 });
    expect(placementOf({ id: 'p' })).toBeNull();
    expect(placementOf({ id: 'p', stickerX: 0.1, stickerY: null })).toBeNull();
    expect(placementOf(null)).toBeNull();
  });
});

describe('where a sticker goes on a story shown whole', () => {
  const phone = { width: 390, height: 693 };

  it('is where its creator left it, as a share of the story', () => {
    const spot = stickerOnStory(
      { x: 0.05, y: 0.2, scale: 1, rotation: 0 },
      { width: 360, height: 640 },
    );
    expect(spot.left).toBeCloseTo(198);
    expect(spot.top).toBeCloseTo(448);
    expect(spot.width).toBeCloseTo(295.2);
  });

  it.each([-0.45, 0.45])('is not moved in from a side (%s)', (x) => {
    const spot = stickerOnStory({ x, y: 0, scale: 1.35, rotation: 0 }, phone);
    expect(spot.left).toBeCloseTo(390 * (0.5 + x));
    expect(spot.width).toBeCloseTo(390 * 0.82);
  });

  it('has no size before the story is measured', () => {
    expect(
      stickerOnStory(
        { x: 0, y: 0, scale: 1, rotation: 0 },
        { width: 0, height: 0 },
      ).width,
    ).toBe(0);
  });
});

describe('the place of a sticker of the feed', () => {
  it('is read from its own fields, or is none when it had none', () => {
    const base = { id: 's', kind: 'POLL' as const, settings: {} };
    expect(
      placementOfSticker({ ...base, x: 0.1, y: -0.2, scale: 1, rotation: 4 }),
    ).toEqual({ x: 0.1, y: -0.2, scale: 1, rotation: 4 });
    expect(
      placementOfSticker({
        ...base,
        x: null,
        y: null,
        scale: null,
        rotation: null,
      }),
    ).toBeNull();
  });
});
