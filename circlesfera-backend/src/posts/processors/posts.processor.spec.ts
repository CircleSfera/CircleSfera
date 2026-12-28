import { Logger } from '@nestjs/common';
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

  it('says when its author invited someone while it waited for its hour', async () => {
    await processor.process(
      job('post-published', {
        postId: 'post-1',
        moderationUnchecked: true,
        invitedAt: '2026-05-01T10:00:00.000Z',
      }),
    );

    expect(sendOut).toHaveBeenLastCalledWith('post-1', {
      moderationUnchecked: true,
      invitedAt: '2026-05-01T10:00:00.000Z',
    });
  });

  it('fails when sending fails, so the queue tries again', async () => {
    sendOut.mockRejectedValueOnce(new Error('queue'));

    await expect(
      processor.process(job('post-published', { postId: 'post-1' })),
    ).rejects.toThrow('queue');
  });

  it.each([
    ['warns of a failure that is tried again', 0, 0],
    ['says as an error the one that is not', 1, 1],
  ])('%s', async (_what, attemptsMade, errors) => {
    const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    sendOut.mockRejectedValueOnce(new Error('queue'));

    await expect(
      processor.process({
        ...job('post-published', { postId: 'post-1' }),
        attemptsMade,
        opts: { attempts: 2 },
      } as Job),
    ).rejects.toThrow('queue');

    expect(error).toHaveBeenCalledTimes(errors);
    expect(warn).toHaveBeenCalledTimes(1 - errors);
    error.mockRestore();
    warn.mockRestore();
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
