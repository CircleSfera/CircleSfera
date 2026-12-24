import type { Queue } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveReplaysService } from './live-replays.service.js';

describe('LiveReplaysService', () => {
  const queue = { add: vi.fn(), getJob: vi.fn() };
  const service = new LiveReplaysService(queue as unknown as Queue);

  beforeEach(() => vi.clearAllMocks());

  it('asks for one replay per broadcast', async () => {
    await service.enqueue('s-1');
    expect(queue.add).toHaveBeenCalledWith(
      'live-replay',
      { streamId: 's-1' },
      { jobId: expect.stringContaining('s-1') },
    );
  });

  it('asks again only when no job is kept', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    await expect(service.recover('s-1')).resolves.toBe('added');
    expect(queue.add).toHaveBeenCalledTimes(1);

    queue.getJob.mockResolvedValueOnce({ isFailed: async () => false });
    await expect(service.recover('s-1')).resolves.toBe('waiting');
    queue.getJob.mockResolvedValueOnce({ isFailed: async () => true });
    await expect(service.recover('s-1')).resolves.toBe('failed');
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});
