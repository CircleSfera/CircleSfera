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

const wrongCode = {
  status: 400,
  errorCode: 'TWO_FACTOR_CODE_INVALID',
  message: 'Invalid authentication code',
};

vi.mock('qrcode', () => ({
  toDataURL: vi.fn(async (url: string) => `data:image/png;base64,${url}`),
}));

import { generateSecret, verifySync } from 'otplib';

describe('TwoFactorService', () => {
  let service: TwoFactorService;
  let cryptoService: CryptoService;

  // The sign-in holds a copy of the secret of the account each test
  // describes; the database keeps it equal.
  const mockPrismaService = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
    },
    signIn: {
      update: vi.fn().mockResolvedValue({}),
      // A code is taken once: its step is later than the last.
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn(async (args?: unknown) => {
        const account = await mockPrismaService.user.findUnique(args);
        return account ? { id: 'sign-in-1', ...account } : account;
      }),
    },
  };

  const mockConfigService = {
    get: vi.fn((key: string) => {
      if (key === 'ENCRYPTION_KEY') return 'test-32-character-secret-key!!!!';
      if (key === 'APP_NAME') return 'CircleSfera';
      return null;
    }),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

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

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateTwoFactorAuthenticationSecret', () => {
    it('generates a secret, encrypts it before persistence, and returns the plaintext to user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({});
      const result = await service.generateTwoFactorAuthenticationSecret({
        id: 'user-1',
        email: 'user@example.com',
      });

      expect(generateSecret).toHaveBeenCalled();
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-1' },
        data: {
          twoFactorSecret: expect.stringMatching(
            /^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/,
          ),
          // The last code's step belonged to the old secret.
          twoFactorLastTimeStep: null,
        },
      });
      // The client receives plaintext for display in QR / authenticator setup
      expect(result.secret).toBe('GENERATED_SECRET');
      expect(result.otpauthUrl).toContain('user@example.com');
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

  describe('isTwoFactorAuthenticationCodeValid', () => {
    it('returns false when the user has no stored secret', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: null,
      });

      const isValid = await service.isTwoFactorAuthenticationCodeValid(
        '123456',
        { id: 'user-1' },
      );

      expect(isValid).toBe(false);
      expect(verifySync).not.toHaveBeenCalled();
    });

    it('returns false when the user does not exist', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      const isValid = await service.isTwoFactorAuthenticationCodeValid(
        '123456',
        { id: 'missing-user' },
      );

      expect(isValid).toBe(false);
    });

    it('decrypts stored ciphertext and delegates to otplib for validation', async () => {
      const encryptedSecret = cryptoService.encrypt('MY_TEST_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      const isValid = await service.isTwoFactorAuthenticationCodeValid(
        '123456',
        { id: 'user-1' },
      );

      expect(verifySync).toHaveBeenCalledWith(
        expect.objectContaining({
          token: '123456',
          secret: 'MY_TEST_SECRET',
        }),
      );
      expect(isValid).toBe(true);
      // Already encrypted, so no opportunistic migration needed
      expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
    });

    it('reads the secret of the first sign-in of the account, not the one of the account', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        twoFactorSecret: cryptoService.encrypt('SECRET_OF_THE_SIGN_IN'),
      });
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      await service.isTwoFactorAuthenticationCodeValid('123456', {
        id: 'user-1',
      });

      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, twoFactorSecret: true },
      });
      expect(mockPrismaService.user.findUnique).not.toHaveBeenCalled();
      expect(verifySync).toHaveBeenCalledWith(
        expect.objectContaining({ secret: 'SECRET_OF_THE_SIGN_IN' }),
      );
    });

    it('writes on the sign-in of the session when the session names one, inside its account', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValue({
        id: 'sign-in-own',
        twoFactorSecret: cryptoService.encrypt('SECRET_OF_ITS_OWN'),
      } as never);
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      await service.turnOnTwoFactorAuthentication(
        'user-1',
        '123456',
        'sign-in-own',
      );

      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'user-1', id: 'sign-in-own' },
        }),
      );
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-own' },
        data: { isTwoFactorEnabled: true },
      });
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
      mockPrismaService.signIn.findFirst.mockImplementation(
        async (args?: unknown) => {
          const account = await mockPrismaService.user.findUnique(args);
          return account ? { id: 'sign-in-1', ...account } : account;
        },
      );
    });

    it('generates no secret for an account without a sign-in, and writes nothing', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce(null as never);

      await expect(
        service.generateTwoFactorAuthenticationSecret({
          id: 'user-1',
          email: 'user@example.com',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('refuses any code for an account without a sign-in', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.isTwoFactorAuthenticationCodeValid('123456', { id: 'user-1' }),
      ).resolves.toBe(false);
    });

    it('supports legacy unencrypted plaintext secrets and triggers opportunistic migration', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: 'LEGACY_PLAINTEXT_SECRET',
      });
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      const isValid = await service.isTwoFactorAuthenticationCodeValid(
        '123456',
        { id: 'user-1' },
      );

      expect(verifySync).toHaveBeenCalledWith(
        expect.objectContaining({
          token: '123456',
          secret: 'LEGACY_PLAINTEXT_SECRET',
        }),
      );
      expect(isValid).toBe(true);

      // Verify opportunistic migration was triggered to encrypt the legacy secret
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-1' },
        data: {
          twoFactorSecret: expect.stringMatching(
            /^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/,
          ),
        },
      });
    });

    it('handles opportunistic migration update errors gracefully without failing validation', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: 'LEGACY_PLAINTEXT_SECRET',
      });
      mockPrismaService.signIn.update.mockRejectedValueOnce(
        new Error('DB failure'),
      );
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      const isValid = await service.isTwoFactorAuthenticationCodeValid(
        '123456',
        { id: 'user-1' },
      );

      expect(isValid).toBe(true);
    });

    it('returns false for an invalid code', async () => {
      const encryptedSecret = cryptoService.encrypt('GENERATED_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({ valid: false });

      const isValid = await service.isTwoFactorAuthenticationCodeValid(
        'wrong-code',
        { id: 'user-1' },
      );

      expect(isValid).toBe(false);
    });
  });

  describe('turnOnTwoFactorAuthentication', () => {
    it('enables 2FA when the code is valid', async () => {
      const encryptedSecret = cryptoService.encrypt('GENERATED_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      await service.turnOnTwoFactorAuthentication('user-1', '123456');

      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-1' },
        data: { isTwoFactorEnabled: true },
      });
    });

    it('refuses a right code already used, and changes nothing', async () => {
      const encryptedSecret = cryptoService.encrypt('GENERATED_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);
      // Its step was taken already: nothing matched.
      mockPrismaService.signIn.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.turnOnTwoFactorAuthentication('user-1', '123456'),
      ).rejects.toThrow();
      expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
    });

    it('says the code is not right when it is invalid', async () => {
      const encryptedSecret = cryptoService.encrypt('GENERATED_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({ valid: false });

      await expect(
        service.turnOnTwoFactorAuthentication('user-1', 'bad-code'),
      ).rejects.toMatchObject(wrongCode);
    });
  });

  describe('turnOffTwoFactorAuthentication', () => {
    it('disables 2FA and clears the stored secret when the code is valid', async () => {
      const encryptedSecret = cryptoService.encrypt('GENERATED_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({
        valid: true,
        delta: 0,
        timeStep: 59_000_000,
      } as never);

      await service.turnOffTwoFactorAuthentication('user-1', '123456');

      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-1' },
        data: { isTwoFactorEnabled: false, twoFactorSecret: null },
      });
    });

    it('says the code is not right when it is invalid', async () => {
      const encryptedSecret = cryptoService.encrypt('GENERATED_SECRET');
      mockPrismaService.user.findUnique.mockResolvedValue({
        twoFactorSecret: encryptedSecret,
      });
      vi.mocked(verifySync).mockReturnValue({ valid: false });

      await expect(
        service.turnOffTwoFactorAuthentication('user-1', 'bad-code'),
      ).rejects.toMatchObject(wrongCode);
    });
  });
});
