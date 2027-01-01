import { Logger } from '@nestjs/common';
import * as argon2 from 'argon2';
import { verifySync } from 'otplib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../common/services/crypto.service.js';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { AuthService } from './auth.service.js';
import {
  TwoFactorTries,
  WRONG_CODES_PER_WINDOW,
} from './two-factor/two-factor-tries.js';

vi.mock('otplib', () => ({ verifySync: vi.fn(() => ({ valid: false })) }));

const PASSWORD = 'SignInPassword1!';
const wrongCode = {
  status: 401,
  errorCode: 'TWO_FACTOR_CODE_INVALID',
  message: 'Invalid 2FA code',
};

// Signing in with a recovery code in the place of the code of the
// authenticator app.
describe('AuthService.login with a recovery code', () => {
  let service: AuthService;
  let password: string;
  let signIn: Record<string, unknown>;

  const crypto = new CryptoService({
    get: (key: string) =>
      key === 'ENCRYPTION_KEY' ? 'test-32-character-secret-key!!!!' : undefined,
  } as never);
  const prisma = {
    signIn: {
      findMany: vi.fn(async () => [signIn]),
      findFirst: vi.fn(async () => ({ id: 'sign-in-1' })),
      updateMany: vi.fn(),
    },
    profile: { findMany: vi.fn(async () => []) },
    recoveryCode: { updateMany: vi.fn(), count: vi.fn() },
    refreshToken: { create: vi.fn() },
    secondStepReset: { updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(prisma)),
  };
  const emailService = { sendRecoveryCodeUsedEmail: vi.fn() };
  const notices = { tellNewDevice: vi.fn() };
  const deviceSignals = { recordLogin: vi.fn() };

  const login = (given: object = {}) =>
    service.login({
      identifier: 'own@example.com',
      password: PASSWORD,
      ...given,
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    // A light hash: these tests check the password many times in a row, and
    // what one check costs is not what they are about.
    password ??= await argon2.hash(PASSWORD, {
      memoryCost: 1024,
      timeCost: 2,
      parallelism: 1,
    });
    signIn = {
      id: 'sign-in-1',
      userId: 'u-1',
      email: 'own@example.com',
      password,
      passwordResetRequiredAt: null,
      isTwoFactorEnabled: true,
      twoFactorSecret: crypto.encrypt('SECRET'),
      // The account's email is another: the notice goes to the sign-in's.
      user: {
        id: 'u-1',
        email: 'account@example.com',
        isActive: true,
        locale: 'en',
      },
    };
    prisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });
    prisma.recoveryCode.count.mockResolvedValue(9);
    prisma.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
    emailService.sendRecoveryCodeUsedEmail.mockResolvedValue(undefined);
    service = new AuthService(
      prisma as never,
      { sign: () => 'a-token' } as never,
      { getOrThrow: () => 'a-secret' } as never,
      emailService as never,
      {} as never,
      {} as never,
      {} as never,
      { assertValid: vi.fn() } as never,
      deviceSignals as never,
      {} as never,
      crypto,
      {} as never,
      {} as never,
      {} as never,
      new TwoFactorTries(new FakeRedis() as never),
      notices as never,
    );
  });

  it('checks no more codes after ten wrong ones, of either kind, right or not', async () => {
    prisma.recoveryCode.updateMany.mockResolvedValue({ count: 0 });
    for (let i = 0; i < WRONG_CODES_PER_WINDOW; i++) {
      await expect(
        login(
          i % 2 ? { recoveryCode: 'abcde-23456' } : { twoFactorCode: '123456' },
        ),
      ).rejects.toMatchObject(wrongCode);
    }
    prisma.recoveryCode.updateMany.mockClear().mockResolvedValue({ count: 1 });

    await expect(login({ recoveryCode: 'abcde-23456' })).rejects.toMatchObject({
      status: 429,
    });
    expect(prisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('counts none for whoever does not have the password, nor for asking for the code', async () => {
    for (let i = 0; i <= WRONG_CODES_PER_WINDOW; i++) {
      await expect(
        login({ password: 'AnotherPassword1!', recoveryCode: 'abcde-23456' }),
      ).rejects.toMatchObject({ errorCode: 'SIGN_IN_REFUSED' });
      await expect(login()).rejects.toThrow('2FA_REQUIRED');
    }

    await expect(login({ recoveryCode: 'abcde-23456' })).resolves.toMatchObject(
      { accessToken: 'a-token' },
    );
  });

  it('opens the session, takes the code of that sign-in only, and leaves the second step on', async () => {
    await expect(login({ recoveryCode: 'ABCDE 23456' })).resolves.toEqual({
      accessToken: 'a-token',
      refreshToken: 'a-token',
    });

    expect(prisma.recoveryCode.updateMany.mock.calls).toEqual([
      [
        {
          where: {
            signInId: 'sign-in-1',
            codeHash: {
              in: [crypto.fingerprint('recovery-code', 'abcde23456')],
            },
            usedAt: null,
          },
          data: { usedAt: expect.any(Date) },
        },
      ],
    ]);
    expect(prisma.signIn.updateMany).not.toHaveBeenCalled();
  });

  it('stops taking the second step off, with the write that takes the code', async () => {
    await login({ recoveryCode: 'abcde-23456' });

    // One takes the code and stops the request, the other opens the session.
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: expect.objectContaining({ signInId: 'sign-in-1' }),
          data: expect.objectContaining({
            state: 'STOPPED',
            endedBy: 'SECOND_STEP',
          }),
        },
      ],
    ]);
  });

  it('opens it even when the secret of the app cannot be used', async () => {
    signIn.twoFactorSecret = null;

    await expect(login({ recoveryCode: 'abcde-23456' })).resolves.toMatchObject(
      { accessToken: 'a-token' },
    );
  });

  it('tells the email of the sign-in that a code was used, and how many are left', async () => {
    deviceSignals.recordLogin.mockResolvedValueOnce(true);
    await login({ recoveryCode: 'abcde-23456' });

    expect(emailService.sendRecoveryCodeUsedEmail.mock.calls).toEqual([
      ['own@example.com', 'en', 9],
    ]);
    // One notice of it is enough, from a new device too.
    expect(notices.tellNewDevice).not.toHaveBeenCalled();
    expect(prisma.recoveryCode.count).toHaveBeenCalledWith({
      where: { signInId: 'sign-in-1', usedAt: null },
    });
  });

  it('leaves nobody untold when a recovery code comes with a code of the app, which is the one taken', async () => {
    deviceSignals.recordLogin.mockResolvedValueOnce(true);
    prisma.signIn.updateMany.mockResolvedValueOnce({ count: 1 });
    vi.mocked(verifySync).mockReturnValueOnce({
      valid: true,
      delta: 0,
      timeStep: 1,
    } as never);

    await login({ twoFactorCode: '123456', recoveryCode: 'x' });

    expect(emailService.sendRecoveryCodeUsedEmail).not.toHaveBeenCalled();
    expect(notices.tellNewDevice).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new TypeError('to own@example.com'), 'TypeError'],
    ['down', 'unknown error'],
  ])(
    'opens it when the notice cannot be sent, and logs no address',
    async (failure, named) => {
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      emailService.sendRecoveryCodeUsedEmail.mockRejectedValue(failure);

      await expect(
        login({ recoveryCode: 'abcde-23456' }),
      ).resolves.toMatchObject({ accessToken: 'a-token' });

      expect(logged.mock.calls).toEqual([
        [`Recovery code notice for sign-in sign-in-1 was not sent: ${named}`],
      ]);
      logged.mockRestore();
    },
  );

  it('answers a code that is not taken exactly as a wrong code of the app', async () => {
    prisma.recoveryCode.updateMany.mockResolvedValue({ count: 0 });
    const answers = await Promise.all(
      [{ recoveryCode: 'abcde-23456' }, { twoFactorCode: '123456' }].map(
        (given) => login(given).catch((error) => error),
      ),
    );

    for (const answer of answers) expect(answer).toMatchObject(wrongCode);
    expect(answers[0].getResponse()).toEqual(answers[1].getResponse());
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(prisma.secondStepReset.updateMany).not.toHaveBeenCalled();
    expect(emailService.sendRecoveryCodeUsedEmail).not.toHaveBeenCalled();
  });

  it('takes none when the password is wrong, and says only that', async () => {
    await expect(
      login({ password: 'AnotherPassword1!', recoveryCode: 'abcde-23456' }),
    ).rejects.toMatchObject({ status: 401, errorCode: 'SIGN_IN_REFUSED' });
    expect(prisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('spends none when a code of the app comes too', async () => {
    await expect(
      login({ twoFactorCode: '123456', recoveryCode: 'abcde-23456' }),
    ).rejects.toMatchObject(wrongCode);
    expect(prisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('spends none while the second step is off', async () => {
    signIn.isTwoFactorEnabled = false;

    await expect(login({ recoveryCode: 'abcde-23456' })).resolves.toMatchObject(
      { accessToken: 'a-token' },
    );
    expect(prisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it.each([{}, { recoveryCode: '' }])(
    'asks for the second step without a code',
    async (given) => {
      await expect(login(given)).rejects.toThrow('2FA_REQUIRED');
    },
  );
});
