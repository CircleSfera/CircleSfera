import { BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import { CryptoService } from '../../common/services/crypto.service.js';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import { AccountEmailsService } from '../../email/account-emails.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SignInNotices } from '../sign-in-notices.js';
import { normalizeRecoveryCode } from './recovery-codes.js';
import { SecondStepResetService } from './second-step-reset.service.js';
import { TwoFactorService } from './two-factor.service.js';
import { TwoFactorTries, WRONG_CODES_PER_WINDOW } from './two-factor-tries.js';

vi.mock('otplib', () => ({
  generateSecret: vi.fn(() => 'GENERATED_SECRET'),
  generateURI: vi.fn(
    ({ issuer, label }: { issuer: string; label: string }) =>
      `otpauth://totp/${issuer}:${label}?secret=GENERATED_SECRET`,
  ),
  verifySync: vi.fn(),
}));

vi.mock('qrcode', () => ({
  toDataURL: vi.fn(async (url: string) => `data:image/png;base64,${url}`),
}));

import { generateSecret, verifySync } from 'otplib';

const wrongCode = {
  status: 400,
  errorCode: 'TWO_FACTOR_CODE_INVALID',
  message: 'Invalid authentication code',
};
const ENCRYPTED = /^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/;
const TIME_STEP = 59_000_000;
const sessionOf = (signInId?: string) => ({
  userId: 'user-1',
  signInId,
  sessionId: 'session-1',
});

describe('TwoFactorService', () => {
  let service: TwoFactorService;
  let cryptoService: CryptoService;
  let redis: FakeRedis;

  const mockPrismaService = {
    signIn: {
      findFirst: vi.fn(),
      // Every write of the second step names what must still be true.
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    recoveryCode: {
      count: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
    },
    secondStepReset: { updateMany: vi.fn() },
    // The session that asks, open or closed.
    refreshToken: { count: vi.fn() },
    $queryRaw: vi.fn(),
    // What is written together is written with this client, and only while
    // the transaction runs.
    $transaction: vi.fn(async (write: (tx: unknown) => Promise<unknown>) => {
      inTransaction = true;
      try {
        return await write(mockPrismaService);
      } finally {
        inTransaction = false;
      }
    }),
  };
  let inTransaction = false;

  const mockResets = { ofSignIn: vi.fn(), stopAsTurnedOn: vi.fn() };

  const mockEmailService = {
    sendRecoveryCodeUsedEmail: vi.fn(),
    sendRecoveryCodesMadeEmail: vi.fn(),
    sendSignInChangedEmail: vi.fn(),
  };

  const mockConfigService = {
    get: vi.fn((key: string) => {
      if (key === 'ENCRYPTION_KEY') return 'test-32-character-secret-key!!!!';
      if (key === 'APP_NAME') return 'CircleSfera';
      return null;
    }),
  };

  // The sign-in of the session, with the secret the database holds.
  const signInHolds = (
    twoFactorSecret: string | null,
    id = 'sign-in-1',
    isTwoFactorEnabled = true,
  ) =>
    mockPrismaService.signIn.findFirst.mockResolvedValue({
      id,
      email: 'own@example.com',
      isTwoFactorEnabled,
      twoFactorSecret,
      user: { locale: 'en' },
    });
  // Whoever has a right code does not need the second step taken off.
  const expectResetStopped = (signInId: string) =>
    expect(mockPrismaService.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: expect.objectContaining({ signInId }),
          data: expect.objectContaining({
            state: 'STOPPED',
            endedBy: 'SECOND_STEP',
          }),
        },
      ],
    ]);
  const codeIs = (valid: boolean) =>
    vi
      .mocked(verifySync)
      .mockReturnValue(
        (valid ? { valid, delta: 0, timeStep: TIME_STEP } : { valid }) as never,
      );

  beforeEach(async () => {
    vi.clearAllMocks();
    mockPrismaService.signIn.findFirst.mockResolvedValue(null);
    mockPrismaService.signIn.updateMany.mockResolvedValue({ count: 1 });
    mockPrismaService.signIn.count.mockResolvedValue(0);
    mockPrismaService.refreshToken.count.mockResolvedValue(1);
    mockPrismaService.recoveryCode.updateMany.mockResolvedValue({ count: 1 });
    redis = new FakeRedis();
    for (const write of [
      mockPrismaService.recoveryCode.deleteMany,
      mockPrismaService.recoveryCode.createMany,
      mockPrismaService.secondStepReset.updateMany,
    ]) {
      write.mockImplementation(async () => {
        expect(inTransaction).toBe(true);
        return { count: 1 };
      });
    }
    mockEmailService.sendRecoveryCodeUsedEmail.mockResolvedValue(undefined);
    mockEmailService.sendRecoveryCodesMadeEmail.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TwoFactorService,
        TwoFactorTries,
        SignInNotices,
        { provide: REDIS_CLIENT, useValue: redis },
        CryptoService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: AccountEmailsService, useValue: mockEmailService },
        { provide: SecondStepResetService, useValue: mockResets },
      ],
    }).compile();

    service = module.get<TwoFactorService>(TwoFactorService);
    cryptoService = module.get<CryptoService>(CryptoService);
  });

  describe('generateTwoFactorAuthenticationSecret', () => {
    const assertProven = vi.fn(async (_tx: unknown) => {
      expect(inTransaction).toBe(true);
    });
    const generate = (signInId?: string) =>
      service.generateTwoFactorAuthenticationSecret(
        sessionOf(signInId),
        'user@example.com',
        assertProven,
      );

    it('keeps a new secret, encrypted, on the sign-in only while its second step is off', async () => {
      signInHolds(null);

      const result = await generate();

      expect(generateSecret).toHaveBeenCalled();
      expect(mockPrismaService.signIn.updateMany.mock.calls).toEqual([
        [
          {
            where: { id: 'sign-in-1', isTwoFactorEnabled: false },
            data: {
              twoFactorSecret: expect.stringMatching(ENCRYPTED),
              // The last code's step belonged to the old secret.
              twoFactorLastTimeStep: null,
            },
          },
        ],
      ]);
      // The client receives plaintext for display in QR / authenticator setup
      expect(result.secret).toBe('GENERATED_SECRET');
      expect(result.otpauthUrl).toContain('user@example.com');
    });

    it('gives no secret while the second step is on: it is turned off first', async () => {
      signInHolds(cryptoService.encrypt('SECRET_IN_USE'));
      // The write found it on.
      mockPrismaService.signIn.updateMany.mockResolvedValue({ count: 0 });

      await expect(generate()).rejects.toMatchObject({
        status: 409,
        errorCode: 'TWO_FACTOR_ALREADY_ON',
        message: 'Two-factor authentication is already on',
      });
    });

    it('makes it for the sign-in of the session, and no other of the account', async () => {
      signInHolds(null, 'sign-in-own');

      await generate('sign-in-own');

      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'user-1', id: 'sign-in-own' },
        }),
      );
      expect(mockPrismaService.signIn.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sign-in-own', isTwoFactorEnabled: false },
        }),
      );
    });

    it('makes none for a session that was closed meanwhile', async () => {
      signInHolds(null);
      mockPrismaService.refreshToken.count.mockResolvedValue(0);

      await expect(generate()).rejects.toMatchObject({
        errorCode: 'SESSION_NOT_KNOWN',
      });
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });

    it('leaves the one there is when the person is no longer proven', async () => {
      signInHolds(null);
      assertProven.mockRejectedValueOnce(new Error('not proven'));

      await expect(generate()).rejects.toThrow('not proven');
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });

    it('generates no secret for an account without a sign-in, and writes nothing', async () => {
      await expect(generate()).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });

    it('generates a QR code data URL from an OTP auth URI', async () => {
      const dataUrl = await service.generateQrCodeDataURL(
        'otpauth://totp/CircleSfera:user@test.com?secret=XYZ',
      );
      expect(dataUrl).toBe(
        'data:image/png;base64,otpauth://totp/CircleSfera:user@test.com?secret=XYZ',
      );
    });
  });

  // Turning it on, turning it off and making new recovery codes take a code
  // of the app alike.
  describe.each([
    [
      'turning it on',
      (signInId?: string) =>
        service.turnOnTwoFactorAuthentication(sessionOf(signInId), '123456'),
      { isTwoFactorEnabled: true },
      false,
      { isTwoFactorEnabled: false },
    ],
    [
      'turning it off',
      (signInId?: string) =>
        service.turnOffTwoFactorAuthentication(
          'user-1',
          { code: '123456' },
          signInId,
        ),
      { isTwoFactorEnabled: false, twoFactorSecret: null },
      true,
      {},
    ],
    [
      'making new recovery codes',
      (signInId?: string) =>
        service.makeRecoveryCodes('user-1', '123456', signInId),
      {},
      true,
      {},
    ],
  ])('%s', (_, turn, change, isOn, onlyWhile) => {
    it('checks the code against the decrypted secret of the first sign-in of the account', async () => {
      signInHolds(
        cryptoService.encrypt('SECRET_OF_THE_SIGN_IN'),
        'sign-in-1',
        isOn,
      );
      codeIs(true);

      await turn();

      expect(mockPrismaService.signIn.findFirst.mock.calls).toEqual([
        [
          {
            where: { userId: 'user-1' },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              email: true,
              isTwoFactorEnabled: true,
              twoFactorSecret: true,
              user: { select: { locale: true } },
            },
          },
        ],
      ]);
      expect(verifySync).toHaveBeenCalledWith(
        expect.objectContaining({
          token: '123456',
          secret: 'SECRET_OF_THE_SIGN_IN',
        }),
      );
    });

    it('takes the code and makes the change in one write, only while the secret is the one it was checked with', async () => {
      const stored = cryptoService.encrypt('SECRET_OF_ITS_OWN');
      signInHolds(stored, 'sign-in-own', isOn);
      codeIs(true);

      await turn('sign-in-own');

      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'user-1', id: 'sign-in-own' },
        }),
      );
      expect(mockPrismaService.signIn.updateMany.mock.calls).toEqual([
        [
          {
            where: {
              ...onlyWhile,
              id: 'sign-in-own',
              twoFactorSecret: stored,
              OR: [
                { twoFactorLastTimeStep: null },
                { twoFactorLastTimeStep: { lt: TIME_STEP } },
              ],
            },
            data: { ...change, twoFactorLastTimeStep: TIME_STEP },
          },
        ],
      ]);
      // The codes it had go with that write, in the same transaction.
      expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.recoveryCode.deleteMany.mock.calls).toEqual([
        [{ where: { signInId: 'sign-in-own' } }],
      ]);
      expectResetStopped('sign-in-own');
    });

    it('refuses a right code that was used already, or whose secret changed meanwhile', async () => {
      signInHolds(cryptoService.encrypt('GENERATED_SECRET'), 'sign-in-1', isOn);
      codeIs(true);
      // The write matched nothing.
      mockPrismaService.signIn.updateMany.mockResolvedValue({ count: 0 });

      await expect(turn()).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.recoveryCode.deleteMany).not.toHaveBeenCalled();
      expect(mockPrismaService.recoveryCode.createMany).not.toHaveBeenCalled();
      expect(
        mockEmailService.sendRecoveryCodesMadeEmail,
      ).not.toHaveBeenCalled();
    });

    it('says a wrong code is not right, and writes nothing', async () => {
      signInHolds(cryptoService.encrypt('GENERATED_SECRET'), 'sign-in-1', isOn);
      codeIs(false);

      await expect(turn()).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
      expect(mockPrismaService.recoveryCode.deleteMany).not.toHaveBeenCalled();
      expect(
        mockPrismaService.secondStepReset.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('checks no code, right or not, once too many were wrong', async () => {
      signInHolds(cryptoService.encrypt('GENERATED_SECRET'), 'sign-in-1', isOn);
      codeIs(false);
      for (let i = 0; i < WRONG_CODES_PER_WINDOW; i++) {
        await expect(turn()).rejects.toMatchObject(wrongCode);
      }
      codeIs(true);
      vi.mocked(verifySync).mockClear();

      await expect(turn()).rejects.toMatchObject({ status: 429 });
      expect(verifySync).not.toHaveBeenCalled();
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['no sign-in', () => undefined],
      ['no secret', () => signInHolds(null, 'sign-in-1', isOn)],
    ])('takes no code with %s', async (what, given) => {
      given();

      // Off and with a secret no more: the set-up that was begun is over.
      await expect(turn()).rejects.toMatchObject(
        what === 'no secret' && !isOn
          ? { status: 409, errorCode: 'TWO_FACTOR_SETUP_ENDED' }
          : wrongCode,
      );
      expect(verifySync).not.toHaveBeenCalled();
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('turning it on while it is on', () => {
    const alreadyOn = { status: 409, errorCode: 'TWO_FACTOR_ALREADY_ON' };
    const turnOn = () =>
      service.turnOnTwoFactorAuthentication(sessionOf(), '123456');

    it('hands out no codes and checks none', async () => {
      signInHolds(cryptoService.encrypt('SECRET'));
      codeIs(true);

      await expect(turnOn()).rejects.toMatchObject(alreadyOn);
      expect(verifySync).not.toHaveBeenCalled();
      expect(mockPrismaService.recoveryCode.deleteMany).not.toHaveBeenCalled();
    });

    it('is not turned on by a session that was closed', async () => {
      signInHolds(cryptoService.encrypt('SECRET'), 'sign-in-1', false);
      codeIs(true);
      mockPrismaService.refreshToken.count.mockResolvedValue(0);

      await expect(turnOn()).rejects.toMatchObject({
        errorCode: 'SESSION_NOT_KNOWN',
      });
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });

    it('says the same when another request turned it on meanwhile', async () => {
      signInHolds(cryptoService.encrypt('SECRET'), 'sign-in-1', false);
      codeIs(true);
      // The write found it on.
      mockPrismaService.signIn.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.signIn.count.mockResolvedValue(1);

      await expect(turnOn()).rejects.toMatchObject(alreadyOn);
      expect(mockPrismaService.signIn.count).toHaveBeenCalledWith({
        where: { id: 'sign-in-1', isTwoFactorEnabled: true },
      });
      expect(mockPrismaService.recoveryCode.deleteMany).not.toHaveBeenCalled();
      expect(mockPrismaService.recoveryCode.createMany).not.toHaveBeenCalled();
    });
  });

  it('tells the email of the sign-in when it is turned on and when it is turned off', async () => {
    codeIs(true);
    signInHolds(cryptoService.encrypt('SECRET'), 'sign-in-1', false);
    await service.turnOnTwoFactorAuthentication(sessionOf(), '123456');
    signInHolds(cryptoService.encrypt('SECRET'));
    await service.turnOffTwoFactorAuthentication('user-1', { code: '123456' });

    expect(mockEmailService.sendSignInChangedEmail.mock.calls).toEqual([
      ['own@example.com', 'en', 'secondStepOn', undefined],
      ['own@example.com', 'en', 'secondStepOff', undefined],
    ]);
  });

  it('tells nobody of a code that is not right', async () => {
    codeIs(false);
    signInHolds(cryptoService.encrypt('SECRET'));
    await expect(
      service.turnOffTwoFactorAuthentication('user-1', { code: '123456' }),
    ).rejects.toMatchObject(wrongCode);

    expect(mockEmailService.sendSignInChangedEmail).not.toHaveBeenCalled();
  });

  it('has nothing to turn off when another device did it already', async () => {
    signInHolds(null, 'sign-in-1', false);

    await expect(
      service.turnOffTwoFactorAuthentication('user-1', { code: '123456' }),
    ).resolves.toBeUndefined();

    expect(verifySync).not.toHaveBeenCalled();
    expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
  });

  describe('its recovery codes', () => {
    const keptHashes = () =>
      (
        mockPrismaService.recoveryCode.createMany.mock.calls as unknown as [
          { data: { signInId: string; codeHash: string }[] },
        ][]
      ).flatMap(([{ data }]) => data);

    it.each([
      [
        'turning it on',
        false,
        () => service.turnOnTwoFactorAuthentication(sessionOf(), '123456'),
      ],
      [
        'making new ones',
        true,
        () => service.makeRecoveryCodes('user-1', '123456'),
      ],
    ])(
      '%s answers ten, and keeps only the keyed fingerprint of each',
      async (_, isOn, make) => {
        signInHolds(cryptoService.encrypt('SECRET'), 'sign-in-1', isOn);
        codeIs(true);

        const codes = await make();

        expect(new Set(codes).size).toBe(10);
        expect(keptHashes()).toEqual(
          codes.map((code) => ({
            signInId: 'sign-in-1',
            codeHash: cryptoService.fingerprint(
              'recovery-code',
              normalizeRecoveryCode(code),
            ),
          })),
        );
        // Turned on, what was to be taken off with it is not any more.
        expect(mockResets.stopAsTurnedOn.mock.calls).toEqual(
          isOn ? [] : [[mockPrismaService, 'sign-in-1']],
        );
      },
    );

    it('are not made while it is off, whatever secret is being set up', async () => {
      signInHolds(cryptoService.encrypt('SECRET'), 'sign-in-1', false);
      codeIs(true);

      await expect(
        service.makeRecoveryCodes('user-1', '123456'),
      ).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
      expect(mockPrismaService.recoveryCode.deleteMany).not.toHaveBeenCalled();
    });

    it('are told by email to the sign-in when new ones replace them, not when they are the first', async () => {
      codeIs(true);
      signInHolds(cryptoService.encrypt('SECRET'), 'sign-in-1', false);
      await service.turnOnTwoFactorAuthentication(sessionOf(), '123456');
      expect(
        mockEmailService.sendRecoveryCodesMadeEmail,
      ).not.toHaveBeenCalled();

      signInHolds(cryptoService.encrypt('SECRET'));
      await service.makeRecoveryCodes('user-1', '123456');
      expect(mockEmailService.sendRecoveryCodesMadeEmail.mock.calls).toEqual([
        ['own@example.com', 'en'],
      ]);
    });

    it('are answered even when the notice cannot be sent, which is logged without the address', async () => {
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      signInHolds(cryptoService.encrypt('SECRET'));
      codeIs(true);
      mockEmailService.sendRecoveryCodesMadeEmail
        .mockRejectedValueOnce(new TypeError('to own@example.com'))
        .mockRejectedValueOnce('down');

      await expect(
        service.makeRecoveryCodes('user-1', '123456'),
      ).resolves.toHaveLength(10);
      await expect(
        service.makeRecoveryCodes('user-1', '123456'),
      ).resolves.toHaveLength(10);

      expect(logged.mock.calls).toEqual([
        ['Recovery code notice for sign-in sign-in-1 was not sent: TypeError'],
        [
          'Recovery code notice for sign-in sign-in-1 was not sent: unknown error',
        ],
      ]);
      logged.mockRestore();
    });
  });

  describe('turning it off with a recovery code', () => {
    const off = (recoveryCode?: string) =>
      service.turnOffTwoFactorAuthentication('user-1', { recoveryCode });

    it('takes the code, removes the rest and tells the email of the sign-in', async () => {
      signInHolds(cryptoService.encrypt('SECRET'));

      await off('ABCDE fghij');

      expect(mockPrismaService.signIn.updateMany.mock.calls).toEqual([
        [
          {
            where: { id: 'sign-in-1', isTwoFactorEnabled: true },
            data: { isTwoFactorEnabled: false, twoFactorSecret: null },
          },
        ],
      ]);
      expect(mockPrismaService.recoveryCode.updateMany.mock.calls).toEqual([
        [
          {
            where: {
              signInId: 'sign-in-1',
              codeHash: {
                in: [cryptoService.fingerprint('recovery-code', 'abcdefghij')],
              },
              usedAt: null,
            },
            data: { usedAt: expect.any(Date) },
          },
        ],
      ]);
      expect(mockPrismaService.recoveryCode.deleteMany.mock.calls).toEqual([
        [{ where: { signInId: 'sign-in-1' } }],
      ]);
      expectResetStopped('sign-in-1');
      // None is left.
      expect(mockEmailService.sendRecoveryCodeUsedEmail.mock.calls).toEqual([
        ['own@example.com', 'en', null],
      ]);
      expect(verifySync).not.toHaveBeenCalled();
    });

    it.each([
      [
        'it is wrong, used or of another sign-in',
        () =>
          mockPrismaService.recoveryCode.updateMany.mockResolvedValue({
            count: 0,
          }),
      ],
      [
        'the second step was turned off meanwhile',
        () =>
          mockPrismaService.signIn.updateMany.mockResolvedValue({ count: 0 }),
      ],
    ])('answers as a wrong code of the app when %s', async (_, given) => {
      signInHolds(cryptoService.encrypt('SECRET'));
      given();

      await expect(off('abcde-fghij')).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.recoveryCode.deleteMany).not.toHaveBeenCalled();
      expect(mockEmailService.sendRecoveryCodeUsedEmail).not.toHaveBeenCalled();
    });

    it('checks none once too many codes were wrong, of either kind', async () => {
      signInHolds(cryptoService.encrypt('SECRET'));
      codeIs(false);
      mockPrismaService.recoveryCode.updateMany.mockResolvedValue({ count: 0 });
      for (let i = 0; i < WRONG_CODES_PER_WINDOW; i++) {
        await expect(
          i % 2
            ? off('abcde-fghij')
            : service.makeRecoveryCodes('user-1', '123456'),
        ).rejects.toMatchObject(wrongCode);
      }
      mockPrismaService.recoveryCode.updateMany.mockClear();

      await expect(off('abcde-fghij')).rejects.toMatchObject({ status: 429 });
      expect(mockPrismaService.recoveryCode.updateMany).not.toHaveBeenCalled();
    });

    it('needs one code or the other, and a sign-in', async () => {
      await expect(off('abcde-fghij')).rejects.toMatchObject(wrongCode);
      signInHolds(cryptoService.encrypt('SECRET'));
      await expect(off()).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it('leaves it alone when a code of the app comes too', async () => {
      signInHolds(cryptoService.encrypt('SECRET'));
      codeIs(false);

      await expect(
        service.turnOffTwoFactorAuthentication('user-1', {
          code: '123456',
          recoveryCode: 'abcde-fghij',
        }),
      ).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.recoveryCode.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('its status', () => {
    it('says whether it is on, how many codes are left unused and whether it is about to be taken off', async () => {
      signInHolds('stored-secret', 'sign-in-own');
      mockPrismaService.recoveryCode.count.mockResolvedValue(7);
      const reset = { state: 'WAITING', until: new Date() };
      mockResets.ofSignIn.mockResolvedValue(reset);

      await expect(service.status('user-1', 'sign-in-own')).resolves.toEqual({
        isTwoFactorEnabled: true,
        recoveryCodesLeft: 7,
        reset,
      });
      expect(mockResets.ofSignIn).toHaveBeenCalledWith('sign-in-own');
      expect(mockPrismaService.recoveryCode.count).toHaveBeenCalledWith({
        where: { signInId: 'sign-in-own', usedAt: null },
      });
    });

    it('is off with none for a session without a sign-in', async () => {
      await expect(service.status('user-1')).resolves.toEqual({
        isTwoFactorEnabled: false,
        recoveryCodesLeft: 0,
        reset: null,
      });
      expect(mockPrismaService.recoveryCode.count).not.toHaveBeenCalled();
    });
  });

  describe('a secret kept from before they were encrypted', () => {
    beforeEach(() => {
      signInHolds('LEGACY_PLAINTEXT_SECRET');
      codeIs(true);
    });

    it('is encrypted by the write that turns the second step on', async () => {
      signInHolds('LEGACY_PLAINTEXT_SECRET', 'sign-in-1', false);
      await service.turnOnTwoFactorAuthentication(sessionOf(), '123456');

      expect(verifySync).toHaveBeenCalledWith(
        expect.objectContaining({ secret: 'LEGACY_PLAINTEXT_SECRET' }),
      );
      expect(mockPrismaService.signIn.updateMany.mock.calls).toEqual([
        [
          {
            where: expect.objectContaining({
              id: 'sign-in-1',
              twoFactorSecret: 'LEGACY_PLAINTEXT_SECRET',
            }),
            data: {
              isTwoFactorEnabled: true,
              twoFactorSecret: expect.stringMatching(ENCRYPTED),
              twoFactorLastTimeStep: TIME_STEP,
            },
          },
        ],
      ]);
    });

    it('is removed, and not written again, when the second step is turned off', async () => {
      await service.turnOffTwoFactorAuthentication('user-1', {
        code: '123456',
      });

      expect(mockPrismaService.signIn.updateMany.mock.calls).toEqual([
        [
          expect.objectContaining({
            data: {
              isTwoFactorEnabled: false,
              twoFactorSecret: null,
              twoFactorLastTimeStep: TIME_STEP,
            },
          }),
        ],
      ]);
    });
  });
});
