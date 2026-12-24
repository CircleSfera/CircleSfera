import type { Job } from 'bullmq';
import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { LiveReplaysService } from '../services/live-replays.service.js';
import { VideoProcessor } from './video.processor.js';

describe('VideoProcessor: a replay left in the queue of the videos', () => {
  const job = {
    name: 'live-replay',
    data: { streamId: 's1' },
    opts: { removeOnComplete: { count: 100 } },
  } as unknown as Job<{ url: string; streamId?: string }>;

  it('is passed on to the queue of the replays', async () => {
    const enqueue = vi.fn(async () => undefined);
    const processor = new VideoProcessor(
      {} as PrismaService,
      undefined,
      undefined,
      undefined,
      { enqueue } as unknown as LiveReplaysService,
    );
    await processor.process(job);
    expect(enqueue).toHaveBeenCalledWith('s1');
    expect(job.opts.removeOnComplete).toBe(true);
  });

  it('is refused where there is no such queue', async () => {
    const processor = new VideoProcessor({} as PrismaService);
    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
