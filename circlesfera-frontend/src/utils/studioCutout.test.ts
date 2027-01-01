import { describe, expect, it } from 'vitest';
import {
  CUTOUT_PIXELS,
  CUTOUT_SIDE,
  cutoutFilter,
  cutoutMask,
  cutoutTensor,
} from './studioCutout';

describe('what the model reads', () => {
  it('has every red first, then every green, then every blue, from 0 to 1', () => {
    const rgba = new Uint8ClampedArray(CUTOUT_PIXELS * 4);
    rgba.set([255, 51, 0, 255], 4);
    const data = cutoutTensor(rgba);
    expect(data).toHaveLength(CUTOUT_PIXELS * 3);
    expect(data[1]).toBe(1);
    expect(data[1 + CUTOUT_PIXELS]).toBeCloseTo(0.2);
    expect(data[1 + CUTOUT_PIXELS * 2]).toBe(0);
    expect(data[0]).toBe(0);
  });
});

describe('the mask of a picture', () => {
  it('takes out what is surely background and keeps what is surely the person', () => {
    expect(cutoutMask(new Float32Array(CUTOUT_PIXELS).fill(0.3))).toEqual(
      new Uint8Array(CUTOUT_PIXELS),
    );
    expect(cutoutMask(new Float32Array(CUTOUT_PIXELS).fill(0.8))).toEqual(
      new Uint8Array(CUTOUT_PIXELS).fill(255),
    );
    expect(cutoutMask(new Float32Array(CUTOUT_PIXELS).fill(0.55))[9]).toBe(128);
  });

  it('fades across the edge, the same whichever side the person is on', () => {
    const sure = Float32Array.from({ length: CUTOUT_PIXELS }, (_, i) =>
      i % CUTOUT_SIDE < 128 ? 1 : 0,
    );
    const row = cutoutMask(sure).subarray(CUTOUT_SIDE, CUTOUT_SIDE * 2);
    expect([...row.subarray(125, 131)]).toEqual([255, 255, 191, 64, 0, 0]);
    // The rim of the picture is not an edge.
    expect(row[0]).toBe(255);
  });

  it('fades down the edge too, and not at the top or the bottom', () => {
    const sure = Float32Array.from({ length: CUTOUT_PIXELS }, (_, i) =>
      i < CUTOUT_PIXELS / 2 ? 1 : 0,
    );
    const mask = cutoutMask(sure);
    const column = [0, 127, 128, 255].map((y) => mask[y * CUTOUT_SIDE]);
    expect(column).toEqual([255, 191, 64, 0]);
  });
});

describe('taking the background out in the export', () => {
  it('joins the clip and its masks at one rate, the masks the size of the clip', () => {
    expect(cutoutFilter({ duration: 4 }, 3, 'k1', 60)).toBe(
      'fps=60,format=rgba[k1a];[3:v]fps=60,tpad=stop_mode=clone:stop_duration=5[k1b];[k1b][k1a]scale2ref=flags=bicubic[k1c][k1d];[k1d][k1c]alphamerge=shortest=1',
    );
  });

  it('mirrors the masks as the clip is', () => {
    expect(
      cutoutFilter({ duration: 4, flipX: true, flipY: true }, 3, 'k1', 30),
    ).toContain('[3:v]hflip,vflip,fps=30');
  });
});
