import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeVideoDuration } from './uploadLimits';

const file = new File(['v'], 'clip.webm', { type: 'video/webm' });

/** The element the length is read with, moved by the test as a browser does. */
function reading() {
  const video = {
    duration: Number.NaN,
    currentTime: 0,
    removeAttribute: vi.fn(),
  } as unknown as HTMLVideoElement;
  const make = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
    tag === 'video' ? video : make(tag),
  );
  const tell = (event: string, duration?: number) => {
    if (duration !== undefined) Object.assign(video, { duration });
    const answer = (video as unknown as Record<string, unknown>)[
      `on${event}`
    ] as (() => void) | null;
    answer?.();
  };
  return { video, tell };
}

describe('probeVideoDuration', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:clip');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('answers the length the file says', async () => {
    const { video, tell } = reading();
    const length = probeVideoDuration(file);
    tell('loadedmetadata', 12.5);
    await expect(length).resolves.toBe(12.5);
    expect(video.currentTime).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
  });

  it('reads a recording that does not say it to its end', async () => {
    const { video, tell } = reading();
    const length = probeVideoDuration(file);
    tell('loadedmetadata', Number.POSITIVE_INFINITY);
    // Sent past any end, where the browser finds the real one.
    expect(video.currentTime).toBeGreaterThan(1_000_000);
    tell('timeupdate');
    tell('durationchange', 14.98);
    await expect(length).resolves.toBe(14.98);
  });

  it.each([
    ['the file is not a video', 'error', undefined],
    ['it has no length', 'loadedmetadata', 0],
  ])('fails when %s', async (_why, event, duration) => {
    const { tell } = reading();
    const length = probeVideoDuration(file);
    tell(event, duration);
    await expect(length).rejects.toThrow();
  });

  it('gives up on a file that never says it', async () => {
    vi.useFakeTimers();
    const { tell } = reading();
    const length = expect(probeVideoDuration(file)).rejects.toThrow();
    tell('loadedmetadata', Number.POSITIVE_INFINITY);
    await vi.advanceTimersByTimeAsync(10_000);
    await length;
  });
});
