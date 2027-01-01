import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaClip } from '../test/studio-fixtures';
import { CUTOUT_PIXELS } from './studioCutout';
import { CutoutFrames } from './studioCutoutFrames';
import { personMask, useCutoutModel } from './studioCutoutModel';

vi.mock('./studioCutoutModel', async () => {
  const { create } = await import('zustand');
  return {
    personMask: vi.fn(),
    useCutoutModel: create(() => ({ state: 'ready' })),
  };
});

const ctx = {
  drawImage: vi.fn(),
  getImageData: vi.fn(),
  putImageData: vi.fn(),
};
const clip = mediaClip('a');
const videoAt = (currentTime: number, over: object = {}) => {
  const el = document.createElement('video');
  for (const [key, value] of Object.entries({
    readyState: 4,
    seeking: false,
    videoWidth: 1920,
    videoHeight: 1080,
    currentTime,
    ...over,
  })) {
    Object.defineProperty(el, key, { value, configurable: true });
  }
  return el;
};
const settle = () => new Promise((ok) => setTimeout(ok, 0));

describe('the preview of a clip without its background', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCutoutModel.setState({ state: 'ready' });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as never,
    );
    ctx.getImageData.mockImplementation(() => ({
      data: new Uint8ClampedArray(CUTOUT_PIXELS * 4).fill(9),
    }));
    vi.mocked(personMask).mockResolvedValue(
      new Uint8Array(CUTOUT_PIXELS).fill(200),
    );
  });

  it('shows a picture with its own mask, and the last one until the next is ready', async () => {
    const frames = new CutoutFrames();
    expect(frames.of(clip, videoAt(1))).toBeNull();
    await settle();
    const first = frames.of(clip, videoAt(1));
    expect(first?.moment).toMatch(/@1$/);
    // No larger than the preview needs.
    expect([first?.picture.width, first?.picture.height]).toEqual([1280, 720]);
    expect(ctx.putImageData.mock.calls[0][0].data[3]).toBe(200);
    expect(personMask).toHaveBeenCalledTimes(1);

    expect(frames.of(clip, videoAt(2))).toBe(first);
    await settle();
    const second = frames.of(clip, videoAt(2));
    expect(second?.moment).toMatch(/@2$/);
    expect(second?.picture).not.toBe(first?.picture);

    // Two canvases take turns, however long it plays.
    frames.of(clip, videoAt(3));
    await settle();
    expect(frames.of(clip, videoAt(3))?.picture).toBe(first?.picture);
  });

  it('looks at one moment of a clip at a time, and at none while it seeks', async () => {
    const frames = new CutoutFrames();
    frames.of(clip, videoAt(1, { seeking: true }));
    frames.of(clip, undefined);
    expect(personMask).not.toHaveBeenCalled();
    frames.of(clip, videoAt(1));
    frames.of(clip, videoAt(2));
    expect(personMask).toHaveBeenCalledTimes(1);
    await settle();
  });

  it('cuts a photo once, when it is there', async () => {
    const frames = new CutoutFrames();
    const photo = new Image();
    Object.defineProperty(photo, 'complete', { value: true });
    frames.of(clip, photo);
    expect(personMask).not.toHaveBeenCalled();
    Object.defineProperty(photo, 'naturalWidth', { value: 400 });
    Object.defineProperty(photo, 'naturalHeight', { value: 500 });
    frames.of(clip, photo);
    await settle();
    expect(frames.of(clip, photo)?.picture.width).toBe(400);
    expect(personMask).toHaveBeenCalledTimes(1);
  });

  it('forgets a clip that is no longer cut out', async () => {
    const frames = new CutoutFrames();
    frames.of(clip, videoAt(1));
    await settle();
    frames.keep(new Set(['a']));
    expect(frames.of(clip, videoAt(1))).not.toBeNull();
    frames.keep(new Set());
    expect(frames.of(clip, undefined)).toBeNull();
  });

  it('does not ask for every picture after the model failed', async () => {
    const frames = new CutoutFrames();
    vi.mocked(personMask).mockRejectedValueOnce(new Error('offline'));
    frames.of(clip, videoAt(1));
    await settle();
    useCutoutModel.setState({ state: 'failed' });
    expect(frames.of(clip, videoAt(1))).toBeNull();
    expect(personMask).toHaveBeenCalledTimes(1);
    useCutoutModel.setState({ state: 'ready' });
    frames.of(clip, videoAt(1));
    await settle();
    expect(frames.of(clip, videoAt(1))).not.toBeNull();
  });
});
