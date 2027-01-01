import { ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { hashPassword, spendPasswordCheck } from './password.util.js';
import {
  PASSWORD_CHANGE_TRIES_PER_WINDOW,
  PASSWORD_CHANGE_WINDOW_SECONDS,
  PasswordChangeLimit,
} from './password-change-limit.js';
import { authServices } from './testing/auth-services.js';

// Watched, to see when a refusal spends a password check of its own.
vi.mock('./password.util.js', async (actual) => {
  const real = await actual<typeof import('./password.util.js')>();
  return { ...real, spendPasswordCheck: vi.fn(real.spendPasswordCheck) };
});

const USER = 'user-1';
const SIGN_IN = 'sign-in-1';
const SESSION = 'family-current';
const CURRENT = 'OldPassword1!';
const NEW = 'Brand-new-passphrase-7';

type Row = {
  id: string;
  userId: string;
  signInId: string | null;
  familyId: string | null;
};
type Where = Record<string, unknown>;

// Reads a refresh token filter as PostgreSQL does, for the shapes the
// service writes: equality, null, `not` (which never matches a null), OR and
// AND. Enough to see which stored sessions a filter closes.
function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') {
      return (condition as Where[]).some((part) => matches(row, part));
    }
    if (key === 'AND') {
      return (condition as Where[]).every((part) => matches(row, part));
    }
    const value = row[key as keyof Row];
    if (condition !== null && typeof condition === 'object') {
      const { not } = condition as { not: unknown };
      return value !== null && value !== not;
    }
    return value === condition;
  });
}

describe('PasswordsService.changePassword', () => {
  let storedHash: string;
  let tokens: Row[];
  let redis: FakeRedis;
  let service: ReturnType<typeof authServices>;
  const triesKey = `password-change:tries:${SIGN_IN}`;

  const signInRow = () => ({
    id: SIGN_IN,
    email: 'ana@example.com',
    password: storedHash,
    passwordResetRequiredAt: null as Date | null,
    user: { locale: 'en' },
  });

  // The stored refresh tokens, read and deleted through either client.
  const tokenStore = () => ({
    findMany: vi.fn(async ({ where }: { where: Where }) =>
      tokens.filter((row) => matches(row, where)),
    ),
    deleteMany: vi.fn(async ({ where }: { where: Where }) => {
      const before = tokens.length;
      tokens = tokens.filter((row) => !matches(row, where));
      return { count: before - tokens.length };
    }),
  });

  // The client of the transaction: a different object from the service's
  // own, so a write that skips the transaction shows on the wrong one.
  const tx = {
    signIn: { updateMany: vi.fn() },
    secondStepReset: { updateMany: vi.fn() },
    passkeyChallenge: { deleteMany: vi.fn() },
    refreshToken: tokenStore(),
    $queryRaw: vi.fn().mockResolvedValue([]),
  };
  const prisma = {
    signIn: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    refreshToken: { count: vi.fn(), ...tokenStore() },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
  };
  const emailService = { sendPasswordChangedEmail: vi.fn() };

  const session = { userId: USER, signInId: SIGN_IN, sessionId: SESSION };

  beforeEach(async () => {
    vi.clearAllMocks();
    storedHash ??= await hashPassword(CURRENT);
    redis = new FakeRedis();
    service = authServices({
      prisma: prisma,
      emails: emailService,
      passwordTries: new PasswordChangeLimit(redis as never),
    });
    tokens = [
      // The session that asks, and another of the same sign-in.
      { id: 't1', userId: USER, signInId: SIGN_IN, familyId: SESSION },
      { id: 't2', userId: USER, signInId: SIGN_IN, familyId: 'family-2' },
      // Stored before tokens named their sign-in or their session.
      { id: 't3', userId: USER, signInId: null, familyId: 'family-3' },
      { id: 't4', userId: USER, signInId: SIGN_IN, familyId: null },
      // A session of another sign-in of the same person.
      { id: 't5', userId: USER, signInId: 'sign-in-2', familyId: 'family-5' },
      // Someone else's session.
      { id: 't6', userId: 'user-2', signInId: SIGN_IN, familyId: 'family-6' },
    ];
    prisma.signIn.findFirst.mockImplementation(async () => signInRow());
    tx.signIn.updateMany.mockResolvedValue({ count: 1 });
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
    prisma.refreshToken.count.mockResolvedValue(1);
    emailService.sendPasswordChangedEmail.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const nothingWritten = () => {
    expect(tx.signIn.updateMany).not.toHaveBeenCalled();
    expect(prisma.signIn.updateMany).not.toHaveBeenCalled();
    expect(tx.refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(emailService.sendPasswordChangedEmail).not.toHaveBeenCalled();
    expect(tokens).toHaveLength(6);
  };

  it('stores the new password, closes the other sessions of this sign-in only, and emails the sign-in', async () => {
    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).resolves.toEqual({ message: 'Password changed' });

    const { where, data } = tx.signIn.updateMany.mock.calls[0][0] as {
      where: Where;
      data: { password: string; passwordResetRequiredAt: null };
    };
    // Only over the password that was checked.
    expect(where).toEqual({
      id: SIGN_IN,
      password: storedHash,
      passwordResetRequiredAt: null,
    });
    expect(data.passwordResetRequiredAt).toBeNull();
    expect(data.password).toMatch(/^\$argon2id\$/);
    expect(await argon2.verify(data.password, NEW)).toBe(true);

    // The session that asks stays, and so do the other sign-in's and
    // another person's.
    expect(tokens.map((row) => row.id).sort()).toEqual(['t1', 't5', 't6']);
    // The new password and the closing of the sessions, both through the
    // one transaction's client, never the service's own.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // And the end of a second step being set up, never of one that is on.
    expect(tx.signIn.updateMany.mock.calls.slice(1)).toEqual([
      [
        {
          where: {
            id: SIGN_IN,
            isTwoFactorEnabled: false,
            twoFactorSecret: { not: null },
          },
          data: { twoFactorSecret: null },
        },
      ],
    ]);
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.refreshToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.signIn.updateMany).not.toHaveBeenCalled();
    expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    // Nor does whoever knew the old one take the second step off.
    expect(tx.passkeyChallenge.deleteMany.mock.calls).toEqual([
      [{ where: { signInId: SIGN_IN } }],
    ]);
    expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: expect.objectContaining({ signInId: SIGN_IN }),
          data: expect.objectContaining({
            state: 'STOPPED',
            endedBy: 'PASSWORD',
          }),
        },
      ],
    ]);
    // A changed password gives its tries back.
    expect(redis.keys()).not.toContain(triesKey);

    expect(emailService.sendPasswordChangedEmail).toHaveBeenCalledWith(
      'ana@example.com',
      'en',
    );
    const sent = JSON.stringify(
      emailService.sendPasswordChangedEmail.mock.calls,
    );
    expect(sent).not.toContain(NEW);
    expect(sent).not.toContain(CURRENT);
  });

  it('refuses a wrong current password with no write and counts it for the sign-in', async () => {
    const refused = await service.passwords
      .changePassword(session, {
        currentPassword: 'not-the-password',
        newPassword: NEW,
      })
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({
      errorCode: ErrorCode.CURRENT_PASSWORD_INCORRECT,
      status: HttpStatus.UNAUTHORIZED,
    });
    nothingWritten();
    // The try took its place before the password was checked, with the
    // window's expiry, of which a few seconds may have gone by.
    expect(await redis.get(triesKey)).toBe('1');
    const left = await redis.ttl(triesKey);
    expect(left).toBeLessThanOrEqual(PASSWORD_CHANGE_WINDOW_SECONDS);
    expect(left).toBeGreaterThan(PASSWORD_CHANGE_WINDOW_SECONDS - 10);
  });

  it('stops checking the current password once the sign-in has used its tries, even the right one', async () => {
    for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
      await expect(
        service.passwords.changePassword(session, {
          currentPassword: `wrong-${i}`,
          newPassword: NEW,
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.CURRENT_PASSWORD_INCORRECT,
      });
    }
    // Some of the window has gone by: the wait is what is left of it.
    await redis.expire(triesKey, 600);
    const checks = vi.spyOn(service.passwords as never, 'checkStoredPassword');

    const refused = await service.passwords
      .changePassword(session, { currentPassword: CURRENT, newPassword: NEW })
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({
      errorCode: ErrorCode.PASSWORD_CHANGE_LIMIT_REACHED,
      status: HttpStatus.TOO_MANY_REQUESTS,
      details: { retryAfterSeconds: 600 },
    });
    expect(checks).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('checks no more than the allowed tries of guesses sent all at once', async () => {
    const checks = vi.spyOn(service.passwords as never, 'checkStoredPassword');

    const outcomes = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        service.passwords
          .changePassword(session, {
            currentPassword: `guess-${i}`,
            newPassword: NEW,
          })
          .then(
            () => 'changed',
            (error: { errorCode?: string }) => error.errorCode,
          ),
      ),
    );

    expect(checks).toHaveBeenCalledTimes(PASSWORD_CHANGE_TRIES_PER_WINDOW);
    expect(
      outcomes.filter((o) => o === ErrorCode.CURRENT_PASSWORD_INCORRECT),
    ).toHaveLength(PASSWORD_CHANGE_TRIES_PER_WINDOW);
    expect(
      outcomes.filter((o) => o === ErrorCode.PASSWORD_CHANGE_LIMIT_REACHED),
    ).toHaveLength(20 - PASSWORD_CHANGE_TRIES_PER_WINDOW);
    expect(await redis.get(triesKey)).toBe('20');
    nothingWritten();
  });

  it('checks no password while the limit cannot be counted: Redis down refuses with 503', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    redis.failing = true;
    const checks = vi.spyOn(service.passwords as never, 'checkStoredPassword');

    const refused = await service.passwords
      .changePassword(session, { currentPassword: CURRENT, newPassword: NEW })
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
    });
    expect(checks).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('gives the tries back once the password is changed', async () => {
    await service.passwords
      .changePassword(session, { currentPassword: 'wrong', newPassword: NEW })
      .catch(() => undefined);
    expect(await redis.get(triesKey)).toBe('1');

    await service.passwords.changePassword(session, {
      currentPassword: CURRENT,
      newPassword: NEW,
    });

    expect(redis.keys()).not.toContain(triesKey);
  });

  it('refuses the current password as the new one, with no write', async () => {
    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: CURRENT,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.PASSWORD_UNCHANGED,
      status: HttpStatus.BAD_REQUEST,
    });
    nothingWritten();
  });

  it('refuses a new password that an old bcrypt hash cannot tell from the current one', async () => {
    // bcrypt reads the first 72 bytes only.
    const long = 'a'.repeat(72);
    prisma.signIn.findFirst.mockResolvedValueOnce({
      ...signInRow(),
      password: await bcrypt.hash(long, 4),
    });

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: long,
        newPassword: `${long}-and-more`,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.PASSWORD_UNCHANGED });
    nothingWritten();
  });

  it('refuses a leaked new password, with no write', async () => {
    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: 'qwertyuiop',
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.PASSWORD_LEAKED });
    nothingWritten();
  });

  it('accepts the current password stored the old way, as signing in does', async () => {
    prisma.signIn.findFirst.mockResolvedValueOnce({
      ...signInRow(),
      password: await bcrypt.hash(CURRENT, 4),
    });

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).resolves.toEqual({ message: 'Password changed' });
  });

  it('refuses a stored hash it cannot read, after as long as a real check', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    prisma.signIn.findFirst.mockResolvedValueOnce({
      ...signInRow(),
      password: 'plain-text-password',
    });

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: 'plain-text-password',
        newPassword: NEW,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.CURRENT_PASSWORD_INCORRECT,
    });
    expect(vi.mocked(spendPasswordCheck).mock.calls).toEqual([
      ['plain-text-password'],
    ]);
    nothingWritten();
  });

  it('still answers that the password changed when the email cannot be queued, and logs no address', async () => {
    emailService.sendPasswordChangedEmail.mockRejectedValueOnce(
      Object.assign(new Error('Redis down for ana@example.com'), {
        name: 'ConnectionError',
      }),
    );
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).resolves.toEqual({ message: 'Password changed' });

    expect(tx.signIn.updateMany).toHaveBeenCalled();
    const said = logged.mock.calls.flat().map(String).join(' ');
    expect(said).toContain(SIGN_IN);
    expect(said).toContain('ConnectionError');
    expect(said).not.toContain('ana@example.com');
    expect(said).not.toContain(NEW);
  });

  it.each([
    // The session strategy always names a sign-in; this guards a caller
    // that does not.
    ['a caller that names no sign-in', { userId: USER, sessionId: SESSION }],
    ['a session that names no session', { userId: USER, signInId: SIGN_IN }],
  ])('changes nothing for %s', async (_case, unknown) => {
    await expect(
      service.passwords.changePassword(unknown, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.SESSION_NOT_KNOWN,
      status: HttpStatus.CONFLICT,
    });
    expect(prisma.signIn.findFirst).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('changes nothing for a session already closed, whose access token has not expired', async () => {
    prisma.refreshToken.count.mockResolvedValueOnce(0);

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.SESSION_NOT_KNOWN });
    expect(prisma.refreshToken.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: USER,
        familyId: SESSION,
        isRevoked: false,
      }),
    });
    nothingWritten();
  });

  it('looks the sign-in up inside the account of the session', async () => {
    prisma.signIn.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.SESSION_NOT_KNOWN });
    expect(prisma.signIn.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SIGN_IN, userId: USER } }),
    );
    nothingWritten();
  });

  it('refuses while the password is marked as exposed: only the email reset replaces it', async () => {
    prisma.signIn.findFirst.mockResolvedValueOnce({
      ...signInRow(),
      passwordResetRequiredAt: new Date(),
    });

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.PASSWORD_RESET_REQUIRED });
    nothingWritten();
  });

  it('refuses, closing nothing, when the password changed between the check and the write', async () => {
    tx.signIn.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.passwords.changePassword(session, {
        currentPassword: CURRENT,
        newPassword: NEW,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.CURRENT_PASSWORD_INCORRECT,
    });
    expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(emailService.sendPasswordChangedEmail).not.toHaveBeenCalled();
    expect(tokens).toHaveLength(6);
  });
});
