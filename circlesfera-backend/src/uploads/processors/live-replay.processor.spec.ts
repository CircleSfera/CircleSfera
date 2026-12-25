import type { Job } from 'bullmq';
import { DelayedError, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveReplayMaker } from './live-replay.maker.js';
import { LiveReplayProcessor, ROOM_WAIT_MS } from './live-replay.processor.js';

describe('LiveReplayProcessor', () => {
  const replays = {
    hasRoom: vi.fn(async () => true),
    make: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
  };
  const moveToDelayed = vi.fn(async () => undefined);
  const job = (over: Record<string, unknown> = {}) =>
    ({
      name: 'live-replay',
      data: { streamId: 's1' },
      attemptsMade: 0,
      opts: { attempts: 3 },
      moveToDelayed,
      ...over,
    }) as unknown as Job<{ streamId?: string }>;
  const processor = new LiveReplayProcessor(
    replays as unknown as LiveReplayMaker,
  );

  beforeEach(() => vi.clearAllMocks());

  it('makes the replay of the broadcast named', async () => {
    await processor.process(job());
    expect(replays.make).toHaveBeenCalledWith('s1', { lastTry: false });
    expect(replays.markFailed).not.toHaveBeenCalled();
  });

  it('says which try is the last', async () => {
    await processor.process(job({ attemptsMade: 2 }));
    expect(replays.make).toHaveBeenCalledWith('s1', { lastTry: true });
  });

  it('waits, without using up a try, when the disk has no room for it', async () => {
    replays.hasRoom.mockResolvedValueOnce(false);
    const before = Date.now();
    await expect(processor.process(job(), 'token')).rejects.toBeInstanceOf(
      DelayedError,
    );
    const [until, token] = moveToDelayed.mock.calls[0] as unknown as [
      number,
      string,
    ];
    expect(until).toBeGreaterThanOrEqual(before + ROOM_WAIT_MS);
    expect(token).toBe('token');
    expect(replays.make).not.toHaveBeenCalled();
    expect(replays.markFailed).not.toHaveBeenCalled();
  });

  it('leaves the recording waiting while tries remain', async () => {
    replays.make.mockRejectedValueOnce(new Error('busy'));
    await expect(processor.process(job())).rejects.toThrow('busy');
    expect(replays.markFailed).not.toHaveBeenCalled();
  });

  it.each([
    ['after the last try', { attemptsMade: 2 }],
    ['when no tries are told', { attemptsMade: undefined, opts: {} }],
  ])('marks the recording failed %s', async (_label, over) => {
    replays.make.mockRejectedValueOnce(new Error('busy'));
    await expect(processor.process(job(over))).rejects.toThrow('busy');
    expect(replays.markFailed).toHaveBeenCalledWith('s1');
  });

  it('marks it failed at once when no try can help, even if marking fails', async () => {
    replays.make.mockRejectedValueOnce(new UnrecoverableError('not its file'));
    replays.markFailed.mockRejectedValueOnce(new Error('db down'));
    await expect(processor.process(job())).rejects.toThrow('not its file');
    expect(replays.markFailed).toHaveBeenCalledWith('s1');
  });

  it('refuses a job of another name', async () => {
    await expect(
      processor.process(job({ name: 'transcode' })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(replays.make).not.toHaveBeenCalled();
  });
});
