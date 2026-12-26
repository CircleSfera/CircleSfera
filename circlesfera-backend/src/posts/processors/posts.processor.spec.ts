import { type Job, UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { PostsProcessor } from './posts.processor.js';

describe('PostsProcessor', () => {
  const sendOut = vi.fn();
  const processor = new PostsProcessor({ sendOut } as never);
  const job = (name: string, data?: unknown) => ({ name, data }) as Job;

  it('sends out the post that was published', async () => {
    await processor.process(
      job('post-published', { postId: 'post-1', moderationUnchecked: true }),
    );

    expect(sendOut).toHaveBeenCalledWith('post-1', {
      moderationUnchecked: true,
    });
  });

  it('fails when sending fails, so the queue tries again', async () => {
    sendOut.mockRejectedValueOnce(new Error('queue'));

    await expect(
      processor.process(job('post-published', { postId: 'post-1' })),
    ).rejects.toThrow('queue');
  });

  it.each([
    ['another job', job('other', { postId: 'post-1' })],
    ['one that names no post', job('post-published', {})],
    ['one with nothing in it', job('post-published')],
  ])('refuses %s for good', async (_what, wrong) => {
    await expect(processor.process(wrong)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
