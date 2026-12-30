import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../../common/services/crypto.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TwoFactorService } from './two-factor.service.js';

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

describe('TwoFactorService', () => {
  let service: TwoFactorService;
  let cryptoService: CryptoService;

  const mockPrismaService = {
    signIn: {
      findFirst: vi.fn(),
      // Every write of the second step names what must still be true.
      updateMany: vi.fn(),
    },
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
      isTwoFactorEnabled,
      twoFactorSecret,
    });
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

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TwoFactorService,
        CryptoService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    service = module.get<TwoFactorService>(TwoFactorService);
    cryptoService = module.get<CryptoService>(CryptoService);
  });

  describe('generateTwoFactorAuthenticationSecret', () => {
    const generate = (signInId?: string) =>
      service.generateTwoFactorAuthenticationSecret({
        id: 'user-1',
        email: 'user@example.com',
        signInId,
      });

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

  // Turning it on and turning it off take a code alike.
  describe.each([
    ['on', 'turnOnTwoFactorAuthentication'],
    ['off', 'turnOffTwoFactorAuthentication'],
  ] as const)('turning it %s', (_, method) => {
    const turn = (signInId?: string) =>
      service[method]('user-1', '123456', signInId);

    it('checks the code against the decrypted secret of the first sign-in of the account', async () => {
      signInHolds(cryptoService.encrypt('SECRET_OF_THE_SIGN_IN'));
      codeIs(true);

      await turn();

      expect(mockPrismaService.signIn.findFirst.mock.calls).toEqual([
        [
          {
            where: { userId: 'user-1' },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              isTwoFactorEnabled: true,
              twoFactorSecret: true,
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
      signInHolds(stored, 'sign-in-own');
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
              id: 'sign-in-own',
              twoFactorSecret: stored,
              OR: [
                { twoFactorLastTimeStep: null },
                { twoFactorLastTimeStep: { lt: TIME_STEP } },
              ],
            },
            data: {
              ...(method === 'turnOnTwoFactorAuthentication'
                ? { isTwoFactorEnabled: true }
                : { isTwoFactorEnabled: false, twoFactorSecret: null }),
              twoFactorLastTimeStep: TIME_STEP,
            },
          },
        ],
      ]);
    });

    it('refuses a right code that was used already, or whose secret changed meanwhile', async () => {
      signInHolds(cryptoService.encrypt('GENERATED_SECRET'));
      codeIs(true);
      // The write matched nothing.
      mockPrismaService.signIn.updateMany.mockResolvedValue({ count: 0 });

      await expect(turn()).rejects.toMatchObject(wrongCode);
    });

    it('says a wrong code is not right, and writes nothing', async () => {
      signInHolds(cryptoService.encrypt('GENERATED_SECRET'));
      codeIs(false);

      await expect(turn()).rejects.toMatchObject(wrongCode);
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['no sign-in', () => undefined],
      ['no secret', () => signInHolds(null)],
    ])('takes no code with %s', async (_case, given) => {
      given();

      await expect(turn()).rejects.toMatchObject(wrongCode);
      expect(verifySync).not.toHaveBeenCalled();
      expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
    });
  });

  it('has nothing to turn off when another device did it already', async () => {
    signInHolds(null, 'sign-in-1', false);

    await expect(
      service.turnOffTwoFactorAuthentication('user-1', '123456'),
    ).resolves.toBeUndefined();

    expect(verifySync).not.toHaveBeenCalled();
    expect(mockPrismaService.signIn.updateMany).not.toHaveBeenCalled();
  });

  describe('a secret kept from before they were encrypted', () => {
    beforeEach(() => {
      signInHolds('LEGACY_PLAINTEXT_SECRET');
      codeIs(true);
    });

    it('is encrypted by the write that turns the second step on', async () => {
      await service.turnOnTwoFactorAuthentication('user-1', '123456');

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
      await service.turnOffTwoFactorAuthentication('user-1', '123456');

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
