import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import {
  NOTICES_ANSWER_LIMIT_MS,
  NOTICES_PER_WINDOW,
  NOTICES_WINDOW_SECONDS,
  SignInNotices,
} from './sign-in-notices.js';

const NOW = new Date('2026-06-15T10:30:00.000Z');
const signIn = { id: 'sign-in-1', email: 'own@example.com' };

describe('SignInNotices', () => {
  const emailService = {
    sendNewSignInEmail: vi.fn(),
    sendSignInChangedEmail: vi.fn(),
  };
  let redis: FakeRedis;
  let notices: SignInNotices;
  const warned = vi.spyOn(Logger.prototype, 'warn');
  const failed = vi.spyOn(Logger.prototype, 'error');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
    warned.mockImplementation(() => {});
    failed.mockImplementation(() => {});
    emailService.sendNewSignInEmail.mockResolvedValue(undefined);
    emailService.sendSignInChangedEmail.mockResolvedValue(undefined);
    redis = new FakeRedis();
    notices = new SignInNotices(emailService as never, redis as never);
  });

  afterEach(() => vi.useRealTimers());

  it('tells the email of the sign-in of a new device, with what it says of itself and when', async () => {
    await notices.tellNewDevice(signIn, 'es', 'UA');

    expect(emailService.sendNewSignInEmail.mock.calls).toEqual([
      ['own@example.com', 'es', { userAgent: 'UA', at: NOW }],
    ]);
  });

  it.each([
    ['secondStepOn', undefined],
    ['secondStepOff', undefined],
    ['passkeyAdded', undefined],
    ['profileMoved', 'ana'],
  ] as const)('tells it of a change: %s', async (change, username) => {
    await notices.tellChanged(signIn, 'en', change, username);

    expect(emailService.sendSignInChangedEmail.mock.calls).toEqual([
      ['own@example.com', 'en', change, username],
    ]);
  });

  it('sends no more of a kind in a day than its number, and others all the same', async () => {
    for (let i = 0; i <= NOTICES_PER_WINDOW; i++) {
      await notices.tellNewDevice(signIn, 'es', 'UA');
    }
    expect(emailService.sendNewSignInEmail).toHaveBeenCalledTimes(
      NOTICES_PER_WINDOW,
    );
    expect(warned.mock.calls).toEqual([
      ['Notice newDevice for sign-in sign-in-1 was not sent: too many'],
    ]);

    await notices.tellChanged(signIn, 'es', 'passkeyAdded');
    expect(emailService.sendSignInChangedEmail).toHaveBeenCalledTimes(1);
    await notices.tellNewDevice({ ...signIn, id: 'sign-in-2' }, 'es', 'UA');
    expect(emailService.sendNewSignInEmail).toHaveBeenCalledTimes(
      NOTICES_PER_WINDOW + 1,
    );

    vi.setSystemTime(NOW.getTime() + NOTICES_WINDOW_SECONDS * 1000 + 1);
    await notices.tellNewDevice(signIn, 'es', 'UA');
    expect(emailService.sendNewSignInEmail).toHaveBeenCalledTimes(
      NOTICES_PER_WINDOW + 2,
    );
  });

  it('sends them when they cannot be counted', async () => {
    redis.failing = true;

    await notices.tellNewDevice(signIn, 'es', 'UA');

    expect(emailService.sendNewSignInEmail).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls).toEqual([
      ['Notice newDevice for sign-in sign-in-1 was not counted: Error'],
    ]);
  });

  it('does not wait for a count that does not come', async () => {
    const silent = { multi: () => silent, incr: () => silent } as object;
    Object.assign(silent, {
      expire: () => silent,
      exec: () => new Promise(() => {}),
    });
    notices = new SignInNotices(emailService as never, silent as never);

    const told = notices.tellNewDevice(signIn, 'es', 'UA');
    await vi.advanceTimersByTimeAsync(NOTICES_ANSWER_LIMIT_MS);
    await told;

    expect(emailService.sendNewSignInEmail).toHaveBeenCalledTimes(1);
  });

  it('does not wait for an email that cannot be queued yet', async () => {
    emailService.sendNewSignInEmail.mockReturnValue(new Promise(() => {}));

    const told = notices.tellNewDevice(signIn, 'es', 'UA');
    await vi.advanceTimersByTimeAsync(NOTICES_ANSWER_LIMIT_MS);

    await expect(told).resolves.toBeUndefined();
  });

  it.each([
    [new TypeError('to own@example.com'), 'TypeError'],
    ['down', 'unknown error'],
  ])(
    'lets what was done stand when it cannot be sent, and logs no address',
    async (failure, named) => {
      emailService.sendSignInChangedEmail.mockRejectedValue(failure);

      await expect(
        notices.tellChanged(signIn, 'es', 'secondStepOff'),
      ).resolves.toBeUndefined();

      expect(failed.mock.calls).toEqual([
        [
          `Notice secondStepOff for sign-in sign-in-1 may not have been sent: ${named}`,
        ],
      ]);
    },
  );
});
