import { ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import {
  PASSWORD_CHANGE_TRIES_PER_WINDOW,
  PASSWORD_CHANGE_WINDOW_SECONDS,
  PasswordChangeLimit,
} from './password-change-limit.js';

// The tries one sign-in has at changing its password: an atomic counter in
// Redis per sign-in, refused past the allowance and without Redis.
describe('PasswordChangeLimit', () => {
  let redis: FakeRedis;
  let limit: PasswordChangeLimit;

  const outcome = (signInId: string) =>
    limit.take(signInId).then(
      () => 'taken',
      (error: { status?: number }) => error.status,
    );

  beforeEach(() => {
    redis = new FakeRedis();
    limit = new PasswordChangeLimit(redis as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('takes the allowed tries of one sign-in, then refuses, and counts each sign-in apart', async () => {
    for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
      expect(await outcome('sign-in-a')).toBe('taken');
    }
    expect(await outcome('sign-in-a')).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(await outcome('sign-in-b')).toBe('taken');
  });

  it('waits the whole window when Redis cannot say what is left of it', async () => {
    for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
      await limit.take('sign-in-a');
    }
    vi.spyOn(redis, 'ttl').mockRejectedValueOnce(new Error('redis down'));

    await expect(limit.take('sign-in-a')).rejects.toMatchObject({
      errorCode: ErrorCode.PASSWORD_CHANGE_LIMIT_REACHED,
      details: { retryAfterSeconds: PASSWORD_CHANGE_WINDOW_SECONDS },
    });
  });

  it('waits one second, not the whole window, when the window is about to end', async () => {
    for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
      await limit.take('sign-in-a');
    }
    vi.spyOn(redis, 'ttl').mockResolvedValueOnce(0);

    await expect(limit.take('sign-in-a')).rejects.toMatchObject({
      errorCode: ErrorCode.PASSWORD_CHANGE_LIMIT_REACHED,
      details: { retryAfterSeconds: 1 },
    });
  });

  it('gives the tries back, and only logs when it cannot', async () => {
    await limit.take('sign-in-a');
    await limit.clear('sign-in-a');
    expect(redis.keys()).toEqual([]);

    await limit.take('sign-in-a');
    const warned = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    redis.failing = true;

    await expect(limit.clear('sign-in-a')).resolves.toBeUndefined();
    const said = warned.mock.calls.flat().map(String).join(' ');
    expect(said).toContain('sign-in-a');
    expect(said).not.toContain('redis down');
  });

  it('takes no try while Redis cannot count it', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    redis.failing = true;

    expect(await outcome('sign-in-a')).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });

  it('takes no try when Redis answers the transaction with an error', async () => {
    vi.spyOn(redis, 'multi').mockReturnValueOnce({
      incr: () => ({
        expire: () => ({
          exec: async () => [[new Error('READONLY'), null]],
        }),
      }),
    } as never);

    expect(await outcome('sign-in-a')).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });
});
