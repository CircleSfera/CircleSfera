import { createHash } from 'node:crypto';
import {
  ApiErrorCode,
  ErrorCode,
  LEGAL_NOTICE_SEEN,
} from '@circlesfera/shared';
import { getQueueToken } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  ConflictException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceSignalService } from '../abuse/device-signal.service.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';
import { AuthService, SIGN_IN_REFUSED } from './auth.service.js';
import {
  AuthSessionsService,
  REFRESH_RETRY_GRACE_MS,
} from './auth-sessions.service.js';
import { spendPasswordCheck } from './password.util.js';
import { PasswordChangeLimit } from './password-change-limit.js';
import {
  PASSWORD_RESET_REQUESTED,
  PasswordsService,
} from './passwords.service.js';
import { RegistrationService } from './registration.service.js';
import { AccountStateService } from './services/account-state.service.js';
import { SignInNotices } from './sign-in-notices.js';
import type { authServices } from './testing/auth-services.js';
import { TwoFactorTries } from './two-factor/two-factor-tries.js';

// Watched, to see when a refusal spends a password check of its own.
vi.mock('./password.util.js', async (actual) => {
  const real = await actual<typeof import('./password.util.js')>();
  return { ...real, spendPasswordCheck: vi.fn(real.spendPasswordCheck) };
});

vi.mock('otplib', () => ({
  verifySync: vi.fn(({ token, secret }: { token: string; secret: string }) => ({
    valid: token === '123456' && secret === 'totp-base32-secret',
    timeStep: 59_000_000,
  })),
}));

// What each refusal answers: the status and the sentence of always, and the
// code the app chooses the text by.
const signInRefused = AppException.Unauthorized(
  ErrorCode.SIGN_IN_REFUSED,
  SIGN_IN_REFUSED,
);
const emailTaken = AppException.Conflict(
  ErrorCode.EMAIL_ALREADY_REGISTERED,
  'Email already registered',
);
const usernameTaken = AppException.Conflict(
  ErrorCode.USERNAME_TAKEN,
  'Username already taken',
);
const resetLinkInvalid = AppException.BadRequest(
  ErrorCode.RESET_LINK_INVALID,
  'Invalid or expired reset token',
);
const sessionNotKnown = AppException.Conflict(
  ErrorCode.SESSION_NOT_KNOWN,
  'The current session is not known',
);

describe('AuthService', () => {
  let service: ReturnType<typeof authServices>;

  // The credentials are on the sign-in. Tests describe the account with its
  // credentials, and its sign-in is read from that description, with the
  // account behind it.
  type AccountDouble = Record<string, unknown> & { id?: string };
  const signInOf = (account: AccountDouble | null | undefined) =>
    account
      ? {
          id: `sign-in-${account.id}`,
          userId: account.id,
          email: account.email,
          password: account.password,
          emailVerified: account.emailVerified ?? null,
          passwordResetRequiredAt: account.passwordResetRequiredAt ?? null,
          resetTokenExpires: account.resetTokenExpires ?? null,
          verificationTokenExpires:
            account.verificationTokenExpires ?? new Date(Date.now() + 100000),
          isTwoFactorEnabled: account.isTwoFactorEnabled ?? false,
          twoFactorSecret: account.twoFactorSecret ?? null,
          user: account,
        }
      : null;

  // The write that stops the reset of the second step a sign-in has open.
  const stopped = (signInId: string, endedBy: string) => [
    [
      {
        where: {
          signInId,
          OR: [
            { state: 'UNCONFIRMED', confirmBy: { gt: expect.any(Date) } },
            { state: 'WAITING' },
          ],
        },
        data: {
          state: 'STOPPED',
          endedAt: expect.any(Date),
          endedBy,
          tokenHash: null,
        },
      },
    ],
  ];

  const mockPrismaService = {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn(),
    },
    signIn: {
      create: vi.fn().mockResolvedValue({ id: 'sign-in-new' }),
      update: vi.fn().mockResolvedValue({}),
      // A two-step code is taken once: its step is later than the last.
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn(async (args?: unknown) => {
        // A read of the id alone finds no sign-in with an email of its own.
        const asked = args as { select?: Record<string, boolean> };
        if (asked?.select && Object.keys(asked.select).join() === 'id') {
          return null;
        }
        return signInOf(
          (await mockPrismaService.user.findUnique(args)) as AccountDouble,
        );
      }),
      // Signing in and asking for a reset look the sign-in up by its email,
      // in any case: the one of the account the test describes.
      findMany: vi.fn(async (args?: unknown) => {
        const account = (await mockPrismaService.user.findUnique(
          args,
        )) as AccountDouble | null;
        return account ? [signInOf(account)] : [];
      }),
      findFirst: vi.fn(async (args?: unknown) => {
        // Opening a session asks only for the id of its sign-in, inside the
        // account: the one named, or the one of the account.
        const asked = args as {
          where: { userId: string; id?: string; email?: unknown };
          select?: Record<string, boolean>;
        };
        // Signing up asks only whether a sign-in holds the email. No test
        // account has a sign-in with an email of its own, so none does.
        if (asked?.where?.email !== undefined) {
          return null;
        }
        if (asked?.select && Object.keys(asked.select).join() === 'id') {
          return { id: asked.where.id ?? `sign-in-${asked.where.userId}` };
        }
        return signInOf(
          (await mockPrismaService.user.findUnique(args)) as AccountDouble,
        );
      }),
    },
    profile: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'profile-new',
        ...data,
      })),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      // Sign-in reads the account's Profiles; tests configure the single
      // Profile through findFirst.
      findMany: vi.fn(async () => {
        const profile = await mockPrismaService.profile.findFirst();
        return profile ? [profile] : [];
      }),
    },
    // Signing up writes the account, its sign-in and its Profile together.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn(mockPrismaService),
    ),
    waitlist: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    secondStepReset: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    passkey: { deleteMany: vi.fn(), count: vi.fn().mockResolvedValue(0) },
    passkeyChallenge: { deleteMany: vi.fn() },
    // Renewing locks the token and its family's live tokens.
    $queryRaw: vi.fn().mockResolvedValue([]),
    // Signing up locks the username it takes.
    $executeRaw: vi.fn().mockResolvedValue(1),
    refreshToken: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const mockJwtService = {
    sign: vi.fn(() => 'mock-token'),
    verify: vi.fn(),
  };

  const mockConfigService = {
    get: vi.fn((key: string): string | null => {
      if (key === 'JWT_SECRET') return 'secret';
      if (key === 'JWT_REFRESH_SECRET') return 'refresh-secret';
      return null;
    }),
    getOrThrow: vi.fn((key: string): string => {
      if (key === 'JWT_SECRET') return 'secret';
      if (key === 'JWT_REFRESH_SECRET') return 'refresh-secret';
      throw new Error(`Missing key ${key}`);
    }),
  };

  const mockEmailService = {
    sendVerificationEmail: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    failingWhenUnqueued: vi.fn((act: () => Promise<unknown>) => act()),
  };

  const mockUsersQueue = {
    add: vi.fn(),
    getJob: vi.fn(),
  };

  const mockWaitlist = { invitedEmail: vi.fn() };

  const mockSystemSettings = {
    isEnabled: vi.fn(async (key: string) => {
      if (key === 'registration_open') return true;
      return false;
    }),
  };

  const mockCryptoService = {
    encrypt: vi.fn((val: string) => `enc:${val}`),
    decrypt: vi.fn((val: string) =>
      val.startsWith('enc:') ? val.slice(4) : val,
    ),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        AuthSessionsService,
        PasswordsService,
        RegistrationService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: AccountEmailsService, useValue: mockEmailService },
        { provide: EmailDeliveryService, useValue: mockEmailService },
        {
          provide: getQueueToken('users-processing'),
          useValue: mockUsersQueue,
        },
        { provide: SystemSettingsService, useValue: mockSystemSettings },
        { provide: WaitlistService, useValue: mockWaitlist },
        {
          provide: TurnstileService,
          useValue: {
            assertValid: vi.fn().mockResolvedValue(undefined),
            incrementEmailForbidden: vi.fn(),
          },
        },
        {
          provide: DeviceSignalService,
          useValue: {
            recordSignup: vi.fn().mockResolvedValue(undefined),
            recordLogin: vi.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: CACHE_MANAGER,
          useValue: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
        },
        {
          provide: CryptoService,
          useValue: mockCryptoService,
        },
        AccountStateService,
        {
          provide: PasswordChangeLimit,
          useValue: { take: vi.fn(), clear: vi.fn() },
        },
        {
          provide: TwoFactorTries,
          useValue: new TwoFactorTries(new FakeRedis() as never),
        },
        { provide: SignInNotices, useValue: { tellNewDevice: vi.fn() } },
      ],
    }).compile();

    service = {
      signIn: module.get(AuthService),
      sessions: module.get(AuthSessionsService),
      passwords: module.get(PasswordsService),
      registration: module.get(RegistrationService),
    };
    vi.clearAllMocks();
    mockSystemSettings.isEnabled.mockImplementation(async (key: string) => {
      if (key === 'registration_open') return true;
      return false;
    });
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('register', () => {
    const dto = {
      email: 'test@example.com',
      password: 'violet-harbour-lantern-42',
      username: 'testuser',
      fullName: 'Test User',
      dateOfBirth: '1990-01-15',
    };

    it('should hash password with argon2 and create user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });

      const result = await service.registration.register(dto);

      // The credentials go on the sign-in, never on the account.
      const account = mockPrismaService.user.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(account.data).not.toHaveProperty('password');
      expect(account.data).not.toHaveProperty('verificationToken');
      const signIn = mockPrismaService.signIn.create.mock.calls[0][0] as {
        data: { userId: string; email: string; password: string };
      };
      expect(signIn.data).toMatchObject({ userId: '1', email: dto.email });
      expect(signIn.data.password).toContain('$argon2');
      expect(signIn.data).toHaveProperty('verificationToken');
      expect(signIn.data).toHaveProperty(
        'verificationTokenExpires',
        expect.any(Date),
      );
      // The first Profile signs in with that sign-in.
      expect(mockPrismaService.profile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: '1',
          signInId: 'sign-in-new',
          username: dto.username,
        }),
      });
      expect(result).toHaveProperty('accessToken');
    });

    it('checks the username again under its lock and creates nothing when Ana was taken meanwhile', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      // Free when first asked; taken by a rename or a new Profile that
      // committed while this sign-up waited for the lock.
      mockPrismaService.profile.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'p-other' });

      try {
        await expect(
          service.registration.register({ ...dto, username: 'Ana' }),
        ).rejects.toThrow(usernameTaken);
        expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(1);
        expect(
          (
            mockPrismaService.$executeRaw.mock.calls[0] as unknown as [
              TemplateStringsArray,
            ]
          )[0].join('?'),
        ).toContain('pg_advisory_xact_lock');
        expect(mockPrismaService.profile.findFirst).toHaveBeenLastCalledWith({
          where: { username: { in: ['Ana'], mode: 'insensitive' } },
          select: { id: true },
        });
        expect(mockPrismaService.user.create).not.toHaveBeenCalled();
        expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
      } finally {
        mockPrismaService.profile.findFirst.mockReset();
      }
    });

    // What Prisma throws, through the Postgres adapter, when a unique index
    // refuses a row.
    const uniqueViolation = (index: string) =>
      Object.assign(new Error(`Unique constraint failed: ${index}`), {
        code: 'P2002',
        meta: {
          driverAdapterError: {
            cause: { kind: 'UniqueConstraintViolation', constraint: { index } },
          },
        },
      });

    // A writer that skipped the lock took ana after the checks: the unique
    // index on lower(username) refuses the Profile, and the answer is the
    // one the checks give, never a server error. Nothing is sent.
    it('answers a sign-up the username index refuses as the username being taken', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });
      mockPrismaService.profile.create.mockRejectedValueOnce(
        uniqueViolation('profiles_username_lower_key'),
      );

      await expect(
        service.registration.register({ ...dto, username: 'ana' }),
      ).rejects.toThrow(usernameTaken);
      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('answers an email taken meanwhile as the email, never as the username', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });
      mockPrismaService.profile.create.mockRejectedValueOnce(
        uniqueViolation('sign_ins_email_key'),
      );

      await expect(service.registration.register(dto)).rejects.toThrow(
        emailTaken,
      );
    });

    it('keeps the date of birth as a day, at midnight UTC, whatever time an API client sends', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });

      await service.registration.register({
        ...dto,
        dateOfBirth: '1990-01-15T13:45:00Z',
      });

      const account = mockPrismaService.user.create.mock.calls.at(-1)?.[0] as {
        data: { dateOfBirth: Date };
      };
      expect(account.data.dateOfBirth.toISOString()).toBe(
        '1990-01-15T00:00:00.000Z',
      );
    });

    it('refuses a leaked password before creating anything', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockClear();

      await expect(
        service.registration.register({ ...dto, password: 'Password123' }),
      ).rejects.toMatchObject({ errorCode: 'PASSWORD_LEAKED' });
      expect(mockPrismaService.user.create).not.toHaveBeenCalled();
    });

    it('stores the app language of the new account', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });

      await service.registration.register({ ...dto, locale: 'en' });
      await service.registration.register(dto);

      const locales = mockPrismaService.user.create.mock.calls.map(
        (call) => (call[0] as { data: { locale: string } }).data.locale,
      );
      expect(locales).toEqual(['en', 'es']);
    });

    it('starts the new account at the legal texts its app showed, and at none when the app does not say', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });

      await service.registration.register({
        ...dto,
        legalNotice: LEGAL_NOTICE_SEEN,
      });
      await service.registration.register(dto);

      const recorded = mockPrismaService.user.create.mock.calls.map(
        (call) =>
          (call[0] as { data: { legalNoticeSeenVersion: string | null } }).data
            .legalNoticeSeenVersion,
      );
      expect(recorded).toEqual([LEGAL_NOTICE_SEEN, null]);
    });

    // A Profile's page is circlesfera.com/<username>: no account signs up with
    // the name of an address of the site.
    it.each(['explore', 'Pricing', 'api', 'robots.txt'])(
      'refuses the reserved username %s, and creates nothing',
      async (username) => {
        await expect(
          service.registration.register({ ...dto, username }),
        ).rejects.toMatchObject({
          status: 400,
          errorCode: 'USERNAME_RESERVED',
          message: 'This username is reserved',
        });
        expect(mockPrismaService.user.create).not.toHaveBeenCalled();
      },
    );

    it('keeps the newsletter off when the person says no at sign-up, on otherwise', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });

      await service.registration.register({ ...dto, newsletter: false });
      await service.registration.register({ ...dto, newsletter: true });
      await service.registration.register(dto);

      const settings = mockPrismaService.user.create.mock.calls.map(
        (call) => (call[0] as { data: { settings?: unknown } }).data.settings,
      );
      // No row means the default, which is on.
      expect(settings).toEqual([
        { create: { newsletter: false } },
        undefined,
        undefined,
      ]);
    });

    it('refuses someone under the age to have an account, and says which it is', async () => {
      const underage = {
        ...dto,
        dateOfBirth: new Date().toISOString().slice(0, 10),
      };
      await expect(
        service.registration.register(underage),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: 'SIGN_UP_UNDER_AGE',
        message: 'You must be at least 16 years old to register',
        details: { minAge: 16 },
      });
    });

    it('says whether an account can be created now', async () => {
      mockSystemSettings.isEnabled.mockResolvedValue(false);
      await expect(service.registration.isRegistrationOpen()).resolves.toBe(
        false,
      );
      expect(mockSystemSettings.isEnabled).toHaveBeenLastCalledWith(
        'registration_open',
      );
    });

    it('should reject when registration is closed', async () => {
      mockSystemSettings.isEnabled.mockImplementation(async (key: string) => {
        if (key === 'registration_open') return false;
        return false;
      });
      await expect(service.registration.register(dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    describe('while sign-ups are closed', () => {
      const signUp = (change: object) => {
        mockSystemSettings.isEnabled.mockResolvedValue(false);
        mockPrismaService.user.findUnique.mockResolvedValue(null);
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.user.create.mockClear();
        mockPrismaService.user.create.mockResolvedValue({
          id: '1',
          email: dto.email,
        });
        return service.registration.register({ ...dto, ...change });
      };

      it('lets in someone of the Waitlist with the link sent to them, however the address is written', async () => {
        mockWaitlist.invitedEmail.mockResolvedValueOnce(
          dto.email.toUpperCase(),
        );
        await signUp({ invitationToken: 'genuine' });
        expect(mockWaitlist.invitedEmail).toHaveBeenLastCalledWith('genuine');
        expect(mockPrismaService.user.create).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['the link of another address', 'eva@example.com'],
        ['a link that is not genuine, or over', null],
      ])('refuses %s', async (_what, invited) => {
        mockWaitlist.invitedEmail.mockResolvedValueOnce(invited);
        await expect(signUp({ invitationToken: 'token' })).rejects.toThrow(
          'REGISTRATION_CLOSED',
        );
        expect(mockPrismaService.user.create).not.toHaveBeenCalled();
      });

      it('refuses whoever has no link, without looking at the Waitlist', async () => {
        mockWaitlist.invitedEmail.mockClear();
        await expect(signUp({})).rejects.toThrow('REGISTRATION_CLOSED');
        expect(mockWaitlist.invitedEmail).not.toHaveBeenCalled();
      });
    });

    it('never asks for an invite code: there are none', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });

      await service.registration.register(dto);

      const asked = mockSystemSettings.isEnabled.mock.calls.map((c) => c[0]);
      expect(asked).not.toContain('require_invite_code');
      const data = (
        mockPrismaService.user.create.mock.calls[0][0] as {
          data: Record<string, unknown>;
        }
      ).data;
      expect(data).not.toHaveProperty('inviteCode');
      expect(data).not.toHaveProperty('referredById');
    });

    it('refuses an email an account holds', async () => {
      mockPrismaService.user.findFirst.mockResolvedValueOnce({ id: '1' });
      await expect(service.registration.register(dto)).rejects.toThrow(
        emailTaken,
      );
    });

    it('refuses an email that a sign-in of some Profile already holds', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-of-a-profile',
      } as never);

      await expect(service.registration.register(dto)).rejects.toThrow(
        emailTaken,
      );
      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { email: { in: [dto.email], mode: 'insensitive' } },
        select: { id: true },
      });
      expect(mockPrismaService.user.create).not.toHaveBeenCalled();
    });

    // Ana signed up before emails had one form: her rows hold Ana@Example.com.
    it.each([
      ['an account', 'user'],
      ['a sign-in', 'signIn'],
    ] as const)(
      'refuses an email %s holds in other case exactly as an exact duplicate',
      async (_case, holder) => {
        const refusal = (email: string) => {
          mockPrismaService[holder].findFirst.mockResolvedValueOnce({
            id: 'ana',
          } as never);
          return service.registration
            .register({ ...dto, email })
            .catch((error: unknown) => error);
        };

        const exact = await refusal('Ana@Example.com');
        const otherCase = await refusal('ana@example.com');

        expect(otherCase).toEqual(exact);
        expect(otherCase).toEqual(emailTaken);
        // Both looked up by the one form, matched in any case.
        for (const [args] of mockPrismaService[holder].findFirst.mock.calls) {
          expect(args).toEqual({
            where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
            select: { id: true },
          });
        }
        expect(mockPrismaService.user.create).not.toHaveBeenCalled();
      },
    );

    it('stores the email of the account and of its sign-in trimmed and in lower case', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: 'ana@example.com',
      });

      await service.registration.register({
        ...dto,
        email: '  Ana@Example.COM ',
      });

      const account = mockPrismaService.user.create.mock.calls[0][0] as {
        data: { email: string };
      };
      const signIn = mockPrismaService.signIn.create.mock.calls[0][0] as {
        data: { email: string };
      };
      expect(account.data.email).toBe('ana@example.com');
      expect(signIn.data.email).toBe('ana@example.com');
    });

    // uniqueViolation, above: a unique violation as the Postgres adapter
    // reports it.
    it.each([
      ['the account', 'user', 'users_email_key'],
      ['the sign-in', 'signIn', 'sign_ins_email_key'],
    ] as const)(
      'answers a sign-up that lost the race for its email, on %s, as an exact duplicate: 409, not 500',
      async (_case, model, index) => {
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.user.create.mockResolvedValue({
          id: '1',
          email: dto.email,
        });
        mockPrismaService[model].create.mockRejectedValueOnce(
          uniqueViolation(index),
        );

        await expect(service.registration.register(dto)).rejects.toThrow(
          emailTaken,
        );
        expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
      },
    );

    it('answers the exact username index as the username, never as a taken email', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });
      mockPrismaService.profile.create.mockRejectedValueOnce(
        uniqueViolation('profiles_username_key'),
      );

      await expect(service.registration.register(dto)).rejects.toThrow(
        usernameTaken,
      );
    });

    it('lets a unique violation on any other index through as it is', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockPrismaService.user.create.mockResolvedValue({
        id: '1',
        email: dto.email,
      });
      const clash = uniqueViolation('profiles_pkey');
      mockPrismaService.profile.create.mockRejectedValueOnce(clash);

      await expect(service.registration.register(dto)).rejects.toBe(clash);
    });
  });

  describe('login', () => {
    const dto = {
      identifier: 'test@example.com',
      password: 'violet-harbour-lantern-42',
    };

    it('should login successfully with argon2 hash', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
      });

      const result = await service.signIn.login(dto);
      expect(result).toHaveProperty('accessToken');
    });

    it('rejects a correct password while a password reset is required', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        passwordResetRequiredAt: new Date(),
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(
        new UnauthorizedException(ApiErrorCode.PASSWORD_RESET_REQUIRED),
      );
    });

    it('does not reveal a required reset when the password is wrong', async () => {
      const argonHash = await argon2.hash('another-password');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        passwordResetRequiredAt: new Date(),
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
    });

    // What the person receives: the body the exception filter writes, but
    // for the moment it was written at.
    const answerTo = (error: unknown) => {
      const reply = vi.fn();
      const filter = new AllExceptionsFilter({
        httpAdapter: {
          reply,
          getRequestUrl: () => '/api/v1/auth/login',
          getRequestMethod: () => 'POST',
        },
      } as never);
      filter.catch(error, {
        switchToHttp: () => ({
          getRequest: () => ({}),
          getResponse: () => ({}),
        }),
      } as never);
      const [, { timestamp: _moment, ...body }, status] = reply.mock.calls[0];
      return { status, body };
    };

    it('answers an unknown identifier exactly as a wrong password', async () => {
      // An account with that email, and another password.
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        id: '1',
        email: dto.identifier,
        password: await argon2.hash('another-password'),
        isActive: true,
      });
      const wrongPassword = await service.signIn
        .login(dto)
        .catch((e: unknown) => e);

      // Nobody with that email, nor a Profile with that username.
      mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce(null);
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      const unknown = await service.signIn
        .login({ ...dto, identifier: 'nobody@example.com' })
        .catch((e: unknown) => e);

      expect(answerTo(unknown)).toEqual(answerTo(wrongPassword));
      expect(answerTo(unknown)).toEqual({
        status: 401,
        body: {
          statusCode: 401,
          path: '/api/v1/auth/login',
          message: SIGN_IN_REFUSED,
          errorCode: 'SIGN_IN_REFUSED',
          details: null,
        },
      });
    });

    // Ana signed up before emails had one form: her sign-in holds
    // Ana@Example.com.
    it.each(['ana@example.com', 'ANA@EXAMPLE.COM', ' Ana@Example.com '])(
      'signs in an account saved with capitals when its email is typed %j',
      async (identifier) => {
        mockPrismaService.user.findUnique.mockResolvedValueOnce({
          id: '1',
          email: 'Ana@Example.com',
          password: await argon2.hash(dto.password),
          isActive: true,
        });

        await expect(
          service.signIn.login({ ...dto, identifier }),
        ).resolves.toHaveProperty('accessToken');
        expect(mockPrismaService.signIn.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
            take: 2,
          }),
        );
      },
    );

    it('signs neither of two sign-ins holding the email in different cases in, and answers as for nobody', async () => {
      const password = await argon2.hash(dto.password);
      const twin = (id: string, email: string) => ({
        id: `sign-in-${id}`,
        userId: id,
        email,
        password,
        passwordResetRequiredAt: null,
        isTwoFactorEnabled: false,
        twoFactorSecret: null,
        user: { id, email, isActive: true },
      });
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        twin('a', 'Twin@Example.com'),
        twin('b', 'twin@example.com'),
      ] as never);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce(null);
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      const warned = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        // The right password of both.
        const twins = await service.signIn
          .login({ ...dto, identifier: 'twin@example.com' })
          .catch((e: unknown) => e);
        const twinsReads = {
          profiles: mockPrismaService.profile.findUnique.mock.calls.length,
          inAnyCase: mockPrismaService.profile.findFirst.mock.calls.length,
          checks: vi.mocked(spendPasswordCheck).mock.calls.length,
        };
        const sessionsOpened = mockJwtService.sign.mock.calls.length;
        const warnings = warned.mock.calls.map((call) => call.join(' '));

        vi.clearAllMocks();
        mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
        mockPrismaService.profile.findUnique.mockResolvedValueOnce(null);
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
        const nobody = await service.signIn
          .login({ ...dto, identifier: 'nobody@example.com' })
          .catch((e: unknown) => e);

        expect(twins).toEqual(signInRefused);
        expect(answerTo(twins)).toEqual(answerTo(nobody));
        // The same reads and one password check spent, as for nobody.
        expect(twinsReads).toEqual({
          profiles: mockPrismaService.profile.findUnique.mock.calls.length,
          inAnyCase: mockPrismaService.profile.findFirst.mock.calls.length,
          checks: vi.mocked(spendPasswordCheck).mock.calls.length,
        });
        expect(twinsReads.checks).toBe(1);
        expect(sessionsOpened).toBe(0);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).not.toMatch(/twin|sign-in-/i);
      } finally {
        warned.mockRestore();
      }
    });

    // Every refusal costs one argon2 check of the password given: against
    // the stored hash when it can be read, else against a hash nobody knows.
    it.each([
      ['no account matches', null],
      ['the stored hash is in no known format', 'plain-text-password'],
      ['the stored argon2 hash cannot be read', '$argon2id$bad'],
      // bcrypt refuses it without hashing anything.
      ['the stored bcrypt hash cannot be read', '$2b$10$short'],
    ])(
      'checks the password against a hash nobody knows when %s',
      async (_case, stored) => {
        if (stored === null) {
          mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
          mockPrismaService.profile.findUnique.mockResolvedValueOnce(null);
          mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
        } else {
          mockPrismaService.user.findUnique.mockResolvedValueOnce({
            id: '1',
            email: dto.identifier,
            password: stored,
            isActive: true,
          });
        }

        await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
        expect(vi.mocked(spendPasswordCheck).mock.calls).toEqual([
          [dto.password],
        ]);
      },
    );

    it('checks a wrong password once, against its stored hash only', async () => {
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        id: '1',
        email: dto.identifier,
        password: await argon2.hash('another-password'),
        isActive: true,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
      expect(spendPasswordCheck).not.toHaveBeenCalled();
    });

    it('should fallback to bcrypt and migrate to argon2', async () => {
      const bcryptHash = await bcrypt.hash(dto.password, 10);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: bcryptHash,
        isActive: true,
      });

      const result = await service.signIn.login(dto);

      // The new format is written on the sign-in that signed in.
      const updateArgs = mockPrismaService.signIn.update.mock.calls.at(
        -1,
      )?.[0] as { where: { id: string }; data: { password: string } };
      expect(updateArgs.where).toEqual({ id: 'sign-in-1' });
      expect(updateArgs.data.password).toContain('$argon2');
      expect(result).toHaveProperty('accessToken');
    });

    it('signs in with the right bcrypt password when storing it as argon2 fails, and logs neither', async () => {
      const bcryptHash = await bcrypt.hash(dto.password, 10);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: bcryptHash,
        isActive: true,
      });
      // A database error whose text holds the arguments of the write, as
      // Prisma's do.
      mockPrismaService.signIn.update.mockImplementationOnce(
        async (args: { data: { password: string } }) => {
          throw Object.assign(
            new Error(
              `Invalid prisma.signIn.update() invocation: ${JSON.stringify(args)} for ${dto.password} over ${bcryptHash}`,
            ),
            { name: 'PrismaClientKnownRequestError', code: 'P1001' },
          );
        },
      );
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const result = await service.signIn.login(dto);

      expect(result).toHaveProperty('accessToken');
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'sign-in-1' } }),
      );
      const said = logged.mock.calls.flat().map(String).join(' ');
      expect(said).toContain('sign-in-1');
      expect(said).toContain('PrismaClientKnownRequestError P1001');
      expect(said).not.toContain(dto.password);
      expect(said).not.toContain('$2');
      expect(said).not.toContain('$argon2');
      logged.mockRestore();
    });

    it('refuses a wrong password against a bcrypt hash once, without storing anything', async () => {
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        id: '1',
        email: dto.identifier,
        password: await bcrypt.hash('another-password', 10),
        isActive: true,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
      expect(spendPasswordCheck).not.toHaveBeenCalled();
      expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException for invalid password', async () => {
      const argonHash = await argon2.hash('wrongpassword');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
    });

    it('keeps rejecting accounts deactivated by moderation (no deactivatedAt)', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: false,
        deactivatedAt: null,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockPrismaService.user.updateMany).not.toHaveBeenCalled();
    });

    it('reactivates a self-deactivated account on login', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: false,
        deactivatedAt: new Date('2026-09-01T00:00:00.000Z'),
      });

      // Login continues past the account-state gate; later steps are not
      // under test here, so only the reactivation write is asserted.
      await service.signIn.login(dto).catch(() => undefined);

      expect(mockPrismaService.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: '1',
          deactivatedAt: { not: null },
          scheduledDeletionAt: null,
        },
        data: { isActive: true, deactivatedAt: null },
      });
    });

    it('never reactivates a self-deactivated account that is also root-banned', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: dto.identifier,
        password: argonHash,
        isActive: false,
        isRootBanned: true,
        deactivatedAt: new Date('2026-09-01T00:00:00.000Z'),
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockPrismaService.user.updateMany).not.toHaveBeenCalled();
    });

    it('should strictly reject plaintext passwords and fail closed without updating user', async () => {
      // Stored password matches dto.password in plaintext
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-plaintext',
        email: dto.identifier,
        password: dto.password,
        isActive: true,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('should fail closed on unknown or malformed password hash', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-malformed',
        email: dto.identifier,
        password: 'corrupted_hash_format_xyz',
        isActive: true,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('should fail closed when JWT_SECRET is missing during appeal token generation', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'banned-user',
        email: dto.identifier,
        password: argonHash,
        isActive: false,
        deletedAt: null,
        isRootBanned: false,
      });

      mockConfigService.getOrThrow.mockImplementation((key: string) => {
        if (key === 'JWT_SECRET') {
          throw new Error('Missing key JWT_SECRET');
        }
        return 'dummy';
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(
        'Missing key JWT_SECRET',
      );
    });

    it('should generate appeal token with configured JWT_SECRET without hardcoded fallback', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'banned-user',
        email: dto.identifier,
        password: argonHash,
        isActive: false,
        deletedAt: null,
        isRootBanned: false,
      });

      mockConfigService.getOrThrow.mockImplementation((key: string) => {
        if (key === 'JWT_SECRET') return 'configured-production-secret';
        return 'dummy';
      });

      try {
        await service.signIn.login(dto);
        expect.unreachable('Should have thrown UnauthorizedException');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(UnauthorizedException);
        expect(mockJwtService.sign).toHaveBeenCalledWith(
          { sub: 'banned-user', isAppealToken: true },
          { expiresIn: '15m', secret: 'configured-production-secret' },
        );
      }
    });

    it('should require 2FA code when user has 2FA enabled', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '2fa-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'enc:totp-base32-secret',
      });

      await expect(service.signIn.login(dto)).rejects.toThrow('2FA_REQUIRED');
    });

    it('should decrypt secret and login successfully when 2FA code is valid', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '2fa-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'enc:totp-base32-secret',
      });

      const result = await service.signIn.login({
        ...dto,
        twoFactorCode: '123456',
      });

      expect(mockCryptoService.decrypt).toHaveBeenCalledWith(
        'enc:totp-base32-secret',
      );
      // A secret replaced since it was read is not the one of the code.
      expect(mockPrismaService.signIn.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          twoFactorSecret: 'enc:totp-base32-secret',
        }),
        data: { twoFactorLastTimeStep: expect.any(Number) },
      });
      expect(mockPrismaService.secondStepReset.updateMany.mock.calls).toEqual(
        stopped('sign-in-2fa-user', 'SECOND_STEP'),
      );
      expect(result).toHaveProperty('accessToken');
    });

    it('encrypts a plaintext 2FA secret by the write that takes its code', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '2fa-legacy-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'totp-base32-secret', // no colon, plaintext legacy
      });

      const result = await service.signIn.login({
        ...dto,
        twoFactorCode: '123456',
      });

      expect(mockCryptoService.decrypt).toHaveBeenCalledWith(
        'totp-base32-secret',
      );
      expect(mockCryptoService.encrypt).toHaveBeenCalledWith(
        'totp-base32-secret',
      );
      // Only over the secret the code was checked with.
      expect(mockPrismaService.signIn.updateMany.mock.calls).toEqual([
        [
          {
            where: expect.objectContaining({
              id: 'sign-in-2fa-legacy-user',
              twoFactorSecret: 'totp-base32-secret',
            }),
            data: {
              twoFactorSecret: 'enc:totp-base32-secret',
              twoFactorLastTimeStep: expect.any(Number),
            },
          },
        ],
      ]);
      expect(result).toHaveProperty('accessToken');
    });

    it('should throw UnauthorizedException when 2FA code is invalid', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '2fa-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'enc:totp-base32-secret',
      });

      await expect(
        service.signIn.login({
          ...dto,
          twoFactorCode: '999999',
        }),
      ).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_CODE_INVALID',
        message: 'Invalid 2FA code',
      });
    });

    it('should fail securely when argon2.verify throws an exception', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-err',
        email: dto.identifier,
        password: '$argon2id$bad',
        isActive: true,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(signInRefused);
    });

    it('should throw ACCOUNT_BANNED when inactive user is root banned on login', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'banned-inactive-user',
        email: dto.identifier,
        password: argonHash,
        isActive: false,
        isRootBanned: true,
        rootBanReason: 'Major violation',
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(
        new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          details: {
            reason: 'Major violation',
          },
        }),
      );
    });

    it('signs nobody in when the code could not be taken', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '2fa-legacy-user-catch',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'totp-base32-secret',
      });
      mockPrismaService.signIn.updateMany.mockRejectedValueOnce(
        new Error('DB write collision'),
      );

      await expect(
        service.signIn.login({ ...dto, twoFactorCode: '123456' }),
      ).rejects.toMatchObject({ errorCode: 'TWO_FACTOR_NOT_CHECKED' });
    });

    it('should throw ACCOUNT_BANNED when profile is account banned on login', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'profile-banned-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isRootBanned: false,
      });
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'prof-banned',
        isAccountBanned: true,
        accountBanReason: 'Community strike 3',
        suspendedUntil: null,
      });

      await expect(service.signIn.login(dto)).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            message: ApiErrorCode.ACCOUNT_BANNED,
            details: expect.objectContaining({
              reason: 'Community strike 3',
              appealToken: expect.any(String),
            }),
          }),
        }),
      );
    });

    it('signs in with another Profile when the first Profile is banned', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'multi-profile-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isRootBanned: false,
      });
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        {
          id: 'prof-banned',
          isAccountBanned: true,
          accountBanReason: 'Community strike 3',
          suspendedUntil: null,
        },
        {
          id: 'prof-ok',
          isAccountBanned: false,
          accountBanReason: null,
          suspendedUntil: null,
        },
      ]);
      const issue = vi.spyOn(service.sessions, 'generateTokens');

      const result = await service.signIn.login(dto);

      expect(result).toHaveProperty('accessToken');
      expect(issue).toHaveBeenCalledWith(
        'multi-profile-user',
        dto.identifier,
        undefined,
        undefined,
        undefined,
        'prof-ok',
        'sign-in-multi-profile-user',
        mockPrismaService,
      );
      issue.mockRestore();
    });

    it('refuses sign-in only when every Profile is banned', async () => {
      const argonHash = await argon2.hash(dto.password);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'all-banned-user',
        email: dto.identifier,
        password: argonHash,
        isActive: true,
        isRootBanned: false,
      });
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        {
          id: 'prof-a',
          isAccountBanned: true,
          accountBanReason: 'First ban',
          suspendedUntil: null,
        },
        {
          id: 'prof-b',
          isAccountBanned: true,
          accountBanReason: 'Second ban',
          suspendedUntil: null,
        },
      ]);

      await expect(service.signIn.login(dto)).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            message: ApiErrorCode.ACCOUNT_BANNED,
            details: expect.objectContaining({
              reason: 'First ban',
            }),
          }),
        }),
      );
    });
  });

  describe('verifyEmail', () => {
    it('verifies the email and reads the Profiles of that sign-in to drop their cached view', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'bob@example.com',
      });
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { username: 'bob' },
      ]);
      const result = await service.registration.verifyEmail({ token: 'token' });
      // Every Profile that signs in with it now shows its email confirmed.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { signInId: 'sign-in-1' },
        select: { username: true },
      });
      // The token is looked for, and the verification written, on the sign-in.
      expect(mockPrismaService.signIn.findUnique).toHaveBeenCalledWith({
        where: { verificationToken: 'token' },
        select: {
          id: true,
          userId: true,
          email: true,
          verificationTokenExpires: true,
        },
      });
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-1' },
        data: {
          emailVerified: expect.any(Date),
          verificationToken: null,
          verificationTokenExpires: null,
        },
      });
      expect(result.message).toContain('successfully');
    });

    it('takes the confirmed email off the Waitlist, in whatever case it was left', async () => {
      mockPrismaService.signIn.findUnique.mockResolvedValueOnce({
        id: 'sign-in-1',
        userId: '1',
        email: 'ana@example.com',
        verificationTokenExpires: new Date(Date.now() + 100000),
      } as never);
      await service.registration.verifyEmail({ token: 'token' });
      expect(mockPrismaService.waitlist.deleteMany).toHaveBeenCalledWith({
        where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
      });
    });

    it('says the link no longer works for a token no sign-in holds', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await expect(
        service.registration.verifyEmail({ token: 'invalid' }),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: 'VERIFICATION_LINK_INVALID',
        message: 'Invalid or expired verification token',
      });
    });

    it.each([
      ['whose time has passed', new Date(Date.now() - 1000)],
      ['with no end date', null],
    ])(
      'confirms nothing with a link %s, and answers as for one that does not exist',
      async (_what, verificationTokenExpires) => {
        mockPrismaService.signIn.findUnique.mockResolvedValueOnce({
          id: 'sign-in-1',
          userId: '1',
          email: 'ana@example.com',
          verificationTokenExpires,
        } as never);
        mockPrismaService.signIn.update.mockClear();
        mockPrismaService.waitlist.deleteMany.mockClear();
        await expect(
          service.registration.verifyEmail({ token: 'token' }),
        ).rejects.toMatchObject({
          status: 400,
          errorCode: 'VERIFICATION_LINK_INVALID',
          message: 'Invalid or expired verification token',
        });
        expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
        expect(mockPrismaService.waitlist.deleteMany).not.toHaveBeenCalled();
      },
    );
  });

  describe('requestPasswordReset', () => {
    it('should generate reset token and send email', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'test@example.com',
      });
      const result = await service.passwords.requestPasswordReset({
        email: 'test@example.com',
      });
      expect(mockPrismaService.signIn.findMany).toHaveBeenCalledWith({
        where: { email: { in: ['test@example.com'], mode: 'insensitive' } },
        select: { id: true, userId: true, email: true },
        take: 2,
      });
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith({
        where: { id: 'sign-in-1' },
        data: {
          resetToken: expect.any(String),
          resetTokenExpires: expect.any(Date),
        },
      });
      expect(result.message).toContain('email has been sent');
    });

    // A promise the test settles when it chooses, and whether it has.
    const pending = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    // Whether the request has answered once every step that does not wait
    // on the database or the queue has run.
    const answeredAtOnce = (answer: Promise<unknown>) =>
      Promise.race([
        answer.then(() => 'answered'),
        new Promise((done) => setTimeout(() => done('waiting'), 20)),
      ]);

    it('answers without waiting for the token to be written or the email to be queued', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'test@example.com',
      });
      const written = pending<object>();
      const queued = pending<void>();
      mockPrismaService.signIn.update.mockReturnValueOnce(written.promise);
      mockEmailService.sendPasswordResetEmail.mockReturnValueOnce(
        queued.promise,
      );

      await expect(
        answeredAtOnce(
          service.passwords.requestPasswordReset({ email: 'test@example.com' }),
        ),
      ).resolves.toBe('answered');

      // Then the token is written, and only then its email queued.
      expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
      written.resolve({});
      await vi.waitFor(() =>
        expect(mockEmailService.sendPasswordResetEmail).toHaveBeenCalled(),
      );
      queued.resolve();
    });

    it('queues the reset email with the token it wrote on the sign-in', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'test@example.com',
      });

      await service.passwords.requestPasswordReset({
        email: 'test@example.com',
      });

      await vi.waitFor(() =>
        expect(mockEmailService.sendPasswordResetEmail).toHaveBeenCalled(),
      );
      const written = mockPrismaService.signIn.update.mock.calls[0][0] as {
        where: { id: string };
        data: { resetToken: string; resetTokenExpires: Date };
      };
      expect(written.where).toEqual({ id: 'sign-in-1' });
      expect(written.data.resetToken).toMatch(/^[0-9a-f]{64}$/);
      expect(mockEmailService.sendPasswordResetEmail).toHaveBeenCalledWith(
        'test@example.com',
        written.data.resetToken,
      );
    });

    it('answers an email with an account exactly as one without', async () => {
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        id: '1',
        email: 'test@example.com',
      });
      const known = await service.passwords.requestPasswordReset({
        email: 'test@example.com',
      });
      mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
      const unknown = await service.passwords.requestPasswordReset({
        email: 'nobody@example.com',
      });

      expect(unknown).toEqual(known);
      expect(known).toEqual({ message: PASSWORD_RESET_REQUESTED });
    });

    it('writes the reset on a sign-in saved with capitals, for its email in any case', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'Ana@Example.com',
      });

      await service.passwords.requestPasswordReset({
        email: ' ANA@example.COM ',
      });

      expect(mockPrismaService.signIn.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
        }),
      );
      // Sent where the address was saved.
      await vi.waitFor(() =>
        expect(mockEmailService.sendPasswordResetEmail).toHaveBeenCalledWith(
          'Ana@Example.com',
          expect.any(String),
        ),
      );
    });

    it('writes and sends nothing when two sign-ins hold the email in different cases, answers as for nobody, and warns without the email', async () => {
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        { id: 'sign-in-a', userId: 'u-a', email: 'Twin@Example.com' },
        { id: 'sign-in-b', userId: 'u-b', email: 'twin@example.com' },
      ] as never);
      const warned = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        const twins = await service.passwords.requestPasswordReset({
          email: 'twin@example.com',
        });
        mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
        const nobody = await service.passwords.requestPasswordReset({
          email: 'nobody@example.com',
        });

        expect(twins).toEqual(nobody);
        await new Promise((done) => setTimeout(done, 20));
        expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
        expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
        expect(warned).toHaveBeenCalledTimes(1);
        expect(warned.mock.calls[0].join(' ')).not.toMatch(/twin|sign-in-|u-/i);
      } finally {
        warned.mockRestore();
      }
    });

    it('answers the same when the token cannot be written, and logs it without the email', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'test@example.com',
      });
      mockPrismaService.signIn.update.mockRejectedValueOnce(
        new Error('database unavailable for test@example.com'),
      );
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(
        service.passwords.requestPasswordReset({ email: 'test@example.com' }),
      ).resolves.toEqual({ message: PASSWORD_RESET_REQUESTED });

      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
      expect(logged.mock.calls[0].join(' ')).toContain('sign-in-1');
      expect(logged.mock.calls[0].join(' ')).not.toContain('test@example.com');
      expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
      logged.mockRestore();
    });
  });

  describe('resetPassword', () => {
    it('refuses a leaked password as the new one', async () => {
      mockPrismaService.signIn.update.mockClear();
      await expect(
        service.passwords.resetPassword({
          token: 'token',
          newPassword: 'qwertyuiop',
        }),
      ).rejects.toMatchObject({ errorCode: 'PASSWORD_LEAKED' });
      expect(mockPrismaService.signIn.update).not.toHaveBeenCalled();
    });

    it('should reset password with argon2 hash', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        resetTokenExpires: new Date(Date.now() + 100000),
      });
      const result = await service.passwords.resetPassword({
        token: 'token',
        newPassword: 'newPassword123',
      });
      expect(mockPrismaService.signIn.findUnique).toHaveBeenCalledWith({
        where: { resetToken: 'token' },
        select: { id: true, userId: true, resetTokenExpires: true },
      });
      expect(mockPrismaService.signIn.update).toHaveBeenCalled();
      expect(result.message).toContain('successfully');

      const updateArgs = mockPrismaService.signIn.update.mock.calls[
        mockPrismaService.signIn.update.mock.calls.length - 1
      ][0] as {
        data: {
          password: string;
          passwordResetRequiredAt: null;
          passwordResetByEmailAt: Date;
        };
      };
      expect(updateArgs.data.password).toContain('$argon2');
      expect(updateArgs.data.passwordResetRequiredAt).toBeNull();
      // That it was by email is kept: for some days it proves only that.
      expect(
        Date.now() - updateArgs.data.passwordResetByEmailAt.getTime(),
      ).toBeLessThan(60_000);
      expect(mockPrismaService.secondStepReset.updateMany.mock.calls).toEqual(
        stopped('sign-in-1', 'PASSWORD'),
      );
    });

    it.each([
      ['asked', true, false, 0, false],
      ['not asked', false, false, null, false],
      ['nothing is said', undefined, false, null, false],
      ['asked, two-step verification on, none older', true, true, 0, false],
      ['asked, two-step verification on, some older', true, true, 2, true],
    ])(
      'removes the passkeys of that sign-in, or says they stay: %s',
      async (_, removePasskeys, isTwoFactorEnabled, left, passkeysKept) => {
        mockPrismaService.passkey.deleteMany.mockClear();
        mockPrismaService.passkey.count.mockResolvedValue(left ?? 0);
        mockPrismaService.signIn.update.mockResolvedValueOnce({
          isTwoFactorEnabled,
        });

        await expect(
          service.passwords.resetPassword({
            token: 'token',
            newPassword: 'newPassword123',
            removePasskeys,
          }),
        ).resolves.toMatchObject({ passkeysKept });

        expect(mockPrismaService.passkey.deleteMany.mock.calls).toEqual(
          left === null
            ? []
            : [
                [
                  {
                    where: {
                      signInId: 'sign-in-1',
                      ...(isTwoFactorEnabled && {
                        createdAt: { gt: expect.any(Date) },
                      }),
                    },
                  },
                ],
              ],
        );
      },
    );
  });

  describe('refreshToken', () => {
    // The account's Profile is in good standing unless a test says otherwise.
    beforeEach(() => {
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'profile-1',
        suspendedUntil: null,
      });
    });

    it('should refresh tokens successfully and mark old token as revoked', async () => {
      mockJwtService.verify.mockReturnValue({
        sub: '1',
        email: 'test@example.com',
        familyId: 'family-1',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValue({
        id: 'token-id',
        userId: '1',
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 100000),
      });
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        isActive: true,
        isRootBanned: false,
        profiles: [{ id: 'p-1', isAccountBanned: false, suspendedUntil: null }],
      });

      const result = await service.sessions.refreshToken({
        refreshToken: 'mock-refresh',
      });
      expect(result).toHaveProperty('accessToken');
      // Revoked inside the transaction that locks the session's tokens.
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(2);
      expect(mockPrismaService.refreshToken.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'token-id' },
          data: expect.objectContaining({ isRevoked: true }),
        }),
      );
    });

    it('should throw UnauthorizedException and delete token if user is banned during refreshToken', async () => {
      mockJwtService.verify.mockReturnValue({
        sub: '1',
        email: 'test@example.com',
        familyId: 'family-1',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValue({
        id: 'token-banned',
        userId: '1',
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 100000),
      });
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        isActive: false,
        isRootBanned: true,
        rootBanReason: 'Violation',
        profiles: [],
      });

      await expect(
        service.sessions.refreshToken({
          refreshToken: 'mock-refresh',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrismaService.refreshToken.delete).toHaveBeenCalledWith({
        where: { id: 'token-banned' },
      });
    });

    it('should detect token replay, revoke entire family and throw UnauthorizedException', async () => {
      mockJwtService.verify.mockReturnValue({
        sub: '1',
        email: 'test@example.com',
        familyId: 'family-compromised',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValue({
        id: 'old-token-id',
        userId: '1',
        familyId: 'family-compromised',
        isRevoked: true,
        expiresAt: new Date(Date.now() + 100000),
      });

      await expect(
        service.sessions.refreshToken({
          refreshToken: 'mock-reused-token',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: '1',
          familyId: 'family-compromised',
        },
      });
    });

    it('should throw UnauthorizedException if token is expired', async () => {
      mockJwtService.verify.mockReturnValue({
        sub: '1',
        email: 'test@example.com',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValue({
        id: 'token-id',
        userId: '1',
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() - 1000),
      });

      await expect(
        service.sessions.refreshToken({
          refreshToken: 'mock-refresh',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('the sign-in of a session', () => {
    // The account's Profile is in good standing unless a test says otherwise.
    beforeEach(() => {
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'profile-1',
        suspendedUntil: null,
      });
    });

    it('is written in both tokens and in the stored refresh token', async () => {
      mockPrismaService.refreshToken.create.mockClear();
      mockJwtService.sign.mockClear();

      await service.sessions.generateTokens(
        'user-1',
        'own@example.com',
        undefined,
        undefined,
        undefined,
        'prof-1',
        'sign-in-own',
      );

      // Looked for inside the account that opens the session.
      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1', id: 'sign-in-own' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      const [access, refresh] = mockJwtService.sign.mock.calls.map(
        (call) => (call as unknown[])[0] as Record<string, unknown>,
      );
      expect(access.signInId).toBe('sign-in-own');
      expect(refresh.signInId).toBe('sign-in-own');
      expect(
        mockPrismaService.refreshToken.create.mock.calls[0][0].data.signInId,
      ).toBe('sign-in-own');
    });

    it('is the first of the account when none is named', async () => {
      mockPrismaService.refreshToken.create.mockClear();

      await service.sessions.generateTokens('user-1', 'user@example.com');

      expect(
        mockPrismaService.signIn.findFirst.mock.calls.at(-1)?.[0],
      ).toMatchObject({ where: { userId: 'user-1' } });
      expect(
        mockPrismaService.refreshToken.create.mock.calls[0][0].data.signInId,
      ).toBe('sign-in-user-1');
    });

    it('opens no session for a sign-in of another account, or for an account without one', async () => {
      mockPrismaService.refreshToken.create.mockClear();
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce(null as never);

      await expect(
        service.sessions.generateTokens(
          'user-1',
          'user@example.com',
          undefined,
          undefined,
          undefined,
          undefined,
          'sign-in-of-another',
        ),
      ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
      expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
    });

    const renewable = (stored: object, token: object) => {
      mockJwtService.verify.mockReturnValue({
        sub: '1',
        email: 'test@example.com',
        familyId: 'family-1',
        ...token,
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValue({
        id: 'token-id',
        userId: '1',
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 100000),
        ...stored,
      });
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        isActive: true,
        isRootBanned: false,
        profiles: [{ id: 'p-1', isAccountBanned: false, suspendedUntil: null }],
      });
    };

    it('is kept when the session is renewed: the stored token says which', async () => {
      renewable({ signInId: 'sign-in-own' }, { signInId: 'sign-in-own' });
      const issue = vi.spyOn(service.sessions, 'generateTokens');

      await service.sessions.refreshToken({ refreshToken: 'mock-refresh' });

      expect(issue.mock.calls[0][6]).toBe('sign-in-own');
      issue.mockRestore();
    });

    it('is the first of the account when a session opened before this is renewed', async () => {
      renewable({ signInId: null }, {});
      const issue = vi.spyOn(service.sessions, 'generateTokens');

      await service.sessions.refreshToken({ refreshToken: 'mock-refresh' });

      expect(issue.mock.calls[0][6]).toBeUndefined();
      issue.mockRestore();
    });

    it('refuses to renew with a token that names another sign-in than the stored one, and ends that session', async () => {
      renewable({ signInId: 'sign-in-own' }, { signInId: 'sign-in-other' });
      mockPrismaService.refreshToken.delete.mockClear();
      const issue = vi.spyOn(service.sessions, 'generateTokens');

      await expect(
        service.sessions.refreshToken({ refreshToken: 'mock-refresh' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));

      expect(mockPrismaService.refreshToken.delete).toHaveBeenCalledWith({
        where: { id: 'token-id' },
      });
      expect(issue).not.toHaveBeenCalled();
      issue.mockRestore();
    });

    it('a password reset revokes the sessions of that sign-in, and any that names none', async () => {
      mockPrismaService.refreshToken.deleteMany.mockClear();
      mockPrismaService.passkeyChallenge.deleteMany.mockClear();
      mockPrismaService.$transaction.mockClear();
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        resetTokenExpires: new Date(Date.now() + 100000),
      });

      await service.passwords.resetPassword({
        token: 'token',
        newPassword: 'newPassword123',
      });

      // With the new password, in one transaction: not in one of their own.
      expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.passkeyChallenge.deleteMany,
      ).toHaveBeenCalledWith({ where: { signInId: 'sign-in-1' } });

      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: '1',
          OR: [{ signInId: 'sign-in-1' }, { signInId: null }],
        },
      });
    });
  });

  describe('generateTokens', () => {
    // A renewal writes the token inside its transaction, where a
    // failed write ends the transaction: no second write is tried in it.
    it('lets a failed write inside a transaction fail, with no fallback', async () => {
      const tx = {
        signIn: { findFirst: vi.fn().mockResolvedValue({ id: 'sign-in-1' }) },
        refreshToken: {
          create: vi.fn().mockRejectedValue(new Error('write failed')),
        },
      };

      await expect(
        service.sessions.generateTokens(
          'user-1',
          'user@example.com',
          undefined,
          undefined,
          'family-1',
          undefined,
          undefined,
          tx as never,
        ),
      ).rejects.toThrow('write failed');
      expect(tx.refreshToken.create).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
    });

    it('should store cryptographic sha256 digest of refresh token at rest, not raw token', async () => {
      mockPrismaService.refreshToken.create.mockClear();

      const result = await service.sessions.generateTokens(
        'user-1',
        'user@example.com',
      );
      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');

      expect(mockPrismaService.refreshToken.create).toHaveBeenCalled();
      const createCall = mockPrismaService.refreshToken.create.mock.calls[0][0];
      const storedToken = createCall.data.token;

      // Must be a 64-character hex string (SHA-256 digest)
      expect(storedToken).toMatch(/^[a-f0-9]{64}$/);
      // Must not match the raw token returned to client
      expect(storedToken).not.toBe(result.refreshToken);
      // Family ID must be set
      expect(createCall.data.familyId).toBeDefined();
      expect(createCall.data.isRevoked).toBe(false);
    });
  });

  describe('logout', () => {
    it('should delete refresh tokens by family or hash', async () => {
      mockPrismaService.refreshToken.findFirst.mockResolvedValue({
        id: 'token-1',
        userId: '1',
        familyId: 'family-logout',
      });

      await service.sessions.logout('1', 'token');
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: '1',
          familyId: 'family-logout',
        },
      });
    });
  });

  describe('session management', () => {
    it('should fetch only non-revoked active user sessions', async () => {
      mockPrismaService.refreshToken.findMany = vi
        .fn()
        .mockResolvedValue([
          { id: 's1', userAgent: 'Chrome', ipAddress: '127.0.0.1' },
        ]);
      const sessions = await service.sessions.getUserSessions('user-1');
      expect(sessions).toHaveLength(1);
      expect(mockPrismaService.refreshToken.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'user-1',
            isRevoked: false,
          }),
        }),
      );
    });

    it('should revoke a single session and its family', async () => {
      mockPrismaService.refreshToken.findFirst.mockResolvedValue({
        id: 's1',
        userId: 'user-1',
        familyId: 'family-session-1',
      });

      await service.sessions.revokeSession('user-1', 's1');
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { familyId: 'family-session-1', userId: 'user-1' },
      });
    });

    it('should revoke session without familyId directly by id and userId', async () => {
      mockPrismaService.refreshToken.findFirst.mockResolvedValue({
        id: 's2',
        userId: 'user-1',
        familyId: null,
      });

      await service.sessions.revokeSession('user-1', 's2');
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { id: 's2', userId: 'user-1' },
      });
    });

    it('closes every session but the one that asks, sessions with no family included', async () => {
      mockPrismaService.refreshToken.count = vi.fn().mockResolvedValue(1);
      await service.sessions.revokeOtherSessions('user-1', 'family-current');
      // The session that asks is looked for among the open ones.
      expect(mockPrismaService.refreshToken.count).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          familyId: 'family-current',
          isRevoked: false,
          expiresAt: { gt: expect.any(Date) },
        },
      });
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          OR: [{ familyId: null }, { familyId: { not: 'family-current' } }],
        },
      });
    });

    it('closes nothing when the request does not say which session it is', async () => {
      mockPrismaService.refreshToken.deleteMany.mockClear();
      await expect(
        service.sessions.revokeOtherSessions('user-1'),
      ).rejects.toThrow(sessionNotKnown);
      expect(mockPrismaService.refreshToken.deleteMany).not.toHaveBeenCalled();
    });

    it('closes nothing when the session that asks is already closed', async () => {
      mockPrismaService.refreshToken.count = vi.fn().mockResolvedValue(0);
      mockPrismaService.refreshToken.deleteMany.mockClear();

      await expect(
        service.sessions.revokeOtherSessions('user-1', 'family-closed'),
      ).rejects.toThrow(sessionNotKnown);
      expect(mockPrismaService.refreshToken.deleteMany).not.toHaveBeenCalled();
    });

    it('marks the session that asks and lists it first, whatever its age', async () => {
      mockPrismaService.refreshToken.findMany = vi.fn().mockResolvedValue([
        { id: 'newest', familyId: 'family-other', userAgent: 'Firefox' },
        { id: 'older', familyId: 'family-current', userAgent: 'Chrome' },
      ]);

      const sessions = await service.sessions.getUserSessions(
        'user-1',
        'family-current',
      );

      expect(sessions).toEqual([
        { id: 'older', userAgent: 'Chrome', isCurrent: true },
        { id: 'newest', userAgent: 'Firefox', isCurrent: false },
      ]);
    });

    it('marks no session when the request does not say which one it is', async () => {
      mockPrismaService.refreshToken.findMany = vi
        .fn()
        .mockResolvedValue([{ id: 's1', familyId: 'family-1' }]);

      const sessions = await service.sessions.getUserSessions('user-1');

      expect(sessions).toEqual([{ id: 's1', isCurrent: false }]);
    });

    it('lists a session once when it holds more than one live token', async () => {
      mockPrismaService.refreshToken.findMany = vi.fn().mockResolvedValue([
        { id: 'after-switch', familyId: 'family-1' },
        { id: 'before-switch', familyId: 'family-1' },
        { id: 'no-family-a', familyId: null },
        { id: 'no-family-b', familyId: null },
      ]);

      const sessions = await service.sessions.getUserSessions(
        'user-1',
        'family-1',
      );

      expect(sessions.map((session) => session.id)).toEqual([
        'after-switch',
        'no-family-a',
        'no-family-b',
      ]);
    });

    it('names the session in the access token, the same one as the stored token', async () => {
      mockJwtService.sign.mockClear();
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
      });

      await service.sessions.generateTokens(
        'user-1',
        'a@example.com',
        undefined,
        undefined,
        'family-kept',
      );

      // The access token is the first of the two that are signed.
      expect(mockJwtService.sign).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ sessionId: 'family-kept' }),
        expect.anything(),
      );
      expect(mockPrismaService.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ familyId: 'family-kept' }),
        }),
      );
    });
  });

  describe('resendVerification', () => {
    it('throws BadRequestException when user is not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await expect(
        service.registration.resendVerification('u-404'),
      ).rejects.toThrow(new BadRequestException('User not found'));
    });

    it('returns message when email is already verified', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        email: 'v@example.com',
        emailVerified: new Date(),
      });
      const result =
        await service.registration.resendVerification('u-verified');
      expect(result).toEqual({
        message: 'Email already verified',
        sent: false,
      });
      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('updates token and sends email when user is unverified', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-unverified',
        email: 'unv@example.com',
        emailVerified: null,
      });
      const result =
        await service.registration.resendVerification('u-unverified');
      expect(result).toEqual({
        message: 'Verification email sent',
        sent: true,
      });
      expect(mockPrismaService.signIn.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sign-in-u-unverified' },
          data: expect.objectContaining({
            verificationToken: expect.any(String),
            verificationTokenExpires: expect.any(Date),
          }),
        }),
      );
      expect(mockEmailService.sendVerificationEmail).toHaveBeenCalled();
    });

    it('says that it could not be sent when the email is not queued', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-unverified',
        email: 'unv@example.com',
        emailVerified: null,
      });
      // Only a caller that asks to know is told.
      mockEmailService.failingWhenUnqueued.mockRejectedValueOnce(
        new Error('no queue'),
      );
      await expect(
        service.registration.resendVerification('u-unverified'),
      ).rejects.toMatchObject({ status: 503 });
    });
  });

  describe('loginById', () => {
    // The account's Profile is in good standing unless a test says otherwise.
    beforeEach(() => {
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'profile-1',
        suspendedUntil: null,
      });
    });

    it('throws UnauthorizedException when user is not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await expect(service.signIn.loginById('u-missing')).rejects.toThrow(
        new UnauthorizedException('User not found'),
      );
    });

    it('auto-restores user if inactive during scheduled deletion grace period', async () => {
      const futureDate = new Date(Date.now() + 100000);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-restored',
        email: 'restored@example.com',
        isActive: false,
        scheduledDeletionAt: futureDate,
      });
      const mockJob = { remove: vi.fn() };
      mockUsersQueue.getJob.mockResolvedValue(mockJob);

      const result = await service.signIn.loginById('u-restored');
      expect(mockPrismaService.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'u-restored',
          scheduledDeletionAt: { gt: expect.any(Date) },
        },
        data: {
          isActive: true,
          deletedAt: null,
          scheduledDeletionAt: null,
        },
      });
      expect(mockJob.remove).toHaveBeenCalled();
      expect(result).toHaveProperty('accessToken');
      // Its Profiles show the account active again.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-restored' },
        select: { username: true },
      });
    });

    it('opens no session of an account that began to be erased meanwhile, unless another sign-in brought it back', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-restored',
        email: 'restored@example.com',
        isActive: false,
        scheduledDeletionAt: new Date(Date.now() + 100000),
      });
      mockPrismaService.user.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrismaService.user.count.mockResolvedValueOnce(0);
      await expect(
        service.signIn.loginById('u-restored'),
      ).rejects.toMatchObject({
        status: 401,
      });
      expect(mockUsersQueue.getJob).not.toHaveBeenCalled();

      mockPrismaService.user.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrismaService.user.count.mockResolvedValueOnce(1);
      await expect(
        service.signIn.loginById('u-restored'),
      ).resolves.toHaveProperty('accessToken');
    });

    it('opens the session again when the database ends it to break a deadlock', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-good',
        email: 'good@example.com',
        isActive: true,
        isRootBanned: false,
      });
      mockPrismaService.refreshToken.create.mockRejectedValueOnce(
        Object.assign(new Error('deadlock'), { code: 'P2034' }),
      );

      await expect(service.signIn.loginById('u-good')).resolves.toHaveProperty(
        'accessToken',
      );
    });

    it.each(['a password', 'a passkey'])(
      'calls off the deletion of an account with no usable Profile, and still refuses to sign in, with %s',
      async (way) => {
        const user = {
          id: 'u-leaving',
          email: 'leaving@example.com',
          password: await argon2.hash('Password123!'),
          isActive: false,
          scheduledDeletionAt: new Date(Date.now() + 100000),
        };
        mockPrismaService.user.findUnique.mockResolvedValue(user);
        const paused = [
          { id: 'p-1', suspendedUntil: new Date(Date.now() + 100000) },
        ];
        mockPrismaService.profile.findMany.mockResolvedValueOnce(paused);
        mockPrismaService.passkey.count.mockResolvedValue(1);
        const enter = () =>
          way === 'a passkey'
            ? service.signIn.loginById(user.id, {}, 'sign-in-1', 'passkey-1')
            : service.signIn.login({
                identifier: user.email,
                password: 'Password123!',
              });

        await expect(enter()).rejects.toMatchObject({
          response: { message: ApiErrorCode.ACCOUNT_SUSPENDED },
        });
        expect(mockPrismaService.user.updateMany).toHaveBeenCalledOnce();
        expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
        // Coming in with a passkey stops a request for the second step.
        expect(
          mockPrismaService.secondStepReset.updateMany,
        ).toHaveBeenCalledTimes(way === 'a passkey' ? 1 : 0);

        // One that is not leaving is only refused, and so is a failed read.
        mockPrismaService.user.updateMany.mockClear();
        mockPrismaService.user.findUnique.mockResolvedValue({
          ...user,
          isActive: true,
          scheduledDeletionAt: null,
        });
        mockPrismaService.profile.findMany.mockResolvedValueOnce(paused);
        await expect(enter()).rejects.toMatchObject({
          response: { message: ApiErrorCode.ACCOUNT_SUSPENDED },
        });
        mockPrismaService.user.findUnique.mockResolvedValue(user);
        mockPrismaService.profile.findMany.mockRejectedValueOnce(
          new Error('down'),
        );
        await expect(enter()).rejects.toThrow('down');
        expect(mockPrismaService.user.updateMany).not.toHaveBeenCalled();
      },
    );

    it('signs in all the same when the deletion job cannot be reached', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-restored',
        email: 'restored@example.com',
        isActive: false,
        scheduledDeletionAt: new Date(Date.now() + 100000),
      });
      for (const reason of [new Error('queue down'), 'down']) {
        mockUsersQueue.getJob.mockRejectedValueOnce(reason);
        await expect(
          service.signIn.loginById('u-restored'),
        ).resolves.toHaveProperty('accessToken');
      }
    });

    it('throws UnauthorizedException with ACCOUNT_BANNED when inactive user is root banned', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-banned-inactive',
        isActive: false,
        isRootBanned: true,
        rootBanReason: 'Fraud violation',
      });

      await expect(
        service.signIn.loginById('u-banned-inactive'),
      ).rejects.toThrow(
        new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          details: {
            reason: 'Fraud violation',
          },
        }),
      );
    });

    it('brings back an account its owner deactivated when they sign in with a passkey', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-back',
        email: 'back@example.com',
        isActive: false,
        isRootBanned: false,
        deactivatedAt: new Date('2026-09-01T00:00:00.000Z'),
      });

      const result = await service.signIn.loginById('u-back');

      expect(mockPrismaService.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'u-back',
          deactivatedAt: { not: null },
          scheduledDeletionAt: null,
        },
        data: { isActive: true, deactivatedAt: null },
      });
      expect(result).toHaveProperty('accessToken');
      // Its Profiles show the account active again.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-back' },
        select: { username: true },
      });
    });

    it('throws UnauthorizedException with appealToken when inactive user is not root banned', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-deactivated',
        isActive: false,
        isRootBanned: false,
      });

      await expect(service.signIn.loginById('u-deactivated')).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            message: ApiErrorCode.ACCOUNT_BANNED,
            details: expect.objectContaining({
              appealToken: expect.any(String),
            }),
          }),
        }),
      );
    });

    it('throws UnauthorizedException with ACCOUNT_BANNED when active user is root banned', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-banned-active',
        isActive: true,
        isRootBanned: true,
        rootBanReason: 'Spam violation',
      });

      await expect(service.signIn.loginById('u-banned-active')).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            message: ApiErrorCode.ACCOUNT_BANNED,
            details: expect.objectContaining({
              reason: 'Spam violation',
              appealToken: expect.any(String),
            }),
          }),
        }),
      );
    });

    it('returns tokens when user is active and in good standing', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-good',
        email: 'good@example.com',
        isActive: true,
        isRootBanned: false,
      });

      const result = await service.signIn.loginById(
        'u-good',
        {},
        'sign-in-good',
      );
      // Whoever has a passkey does not need the second step taken off.
      // One that removes the passkeys goes on.
      const [[{ where, data }]] = stopped('sign-in-good', 'SECOND_STEP');
      expect(mockPrismaService.secondStepReset.updateMany.mock.calls).toEqual([
        [{ where: { ...where, removesPasskeys: false }, data }],
      ]);
      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
    });

    it('opens no session with a passkey that was removed meanwhile', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-good',
        email: 'good@example.com',
        isActive: true,
        isRootBanned: false,
      });
      const signIn = () =>
        service.signIn.loginById('u-good', {}, 'sign-in-good', 'passkey-1');

      mockPrismaService.passkey.count.mockResolvedValueOnce(0);
      await expect(signIn()).rejects.toMatchObject({
        status: 400,
        errorCode: 'PASSKEY_REFUSED',
      });
      expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.count).toHaveBeenCalledWith({
        where: { id: 'passkey-1', signInId: 'sign-in-good' },
      });

      // Refused, it does not call off the deletion that was asked for.
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        id: 'u-good',
        email: 'good@example.com',
        isActive: false,
        scheduledDeletionAt: new Date(Date.now() + 100000),
      });
      mockPrismaService.passkey.count.mockResolvedValueOnce(0);
      await expect(signIn()).rejects.toMatchObject({
        errorCode: 'PASSKEY_REFUSED',
      });
      expect(mockPrismaService.user.updateMany).not.toHaveBeenCalled();
      expect(mockUsersQueue.getJob).not.toHaveBeenCalled();

      mockPrismaService.passkey.count.mockResolvedValueOnce(1);
      await expect(signIn()).resolves.toHaveProperty('refreshToken');
      expect(mockPrismaService.refreshToken.create).toHaveBeenCalledOnce();
    });
  });

  describe('register edge cases', () => {
    it('refuses a date of birth it cannot read', async () => {
      await expect(
        service.registration.register({
          email: 'valid@example.com',
          username: 'validuser',
          password: 'Password123!',
          dateOfBirth: 'not-a-valid-date',
        }),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: 'INVALID_INPUT',
        message: 'Invalid date of birth',
      });
    });

    it('throws ConflictException when username is already taken', async () => {
      const validDob = new Date();
      validDob.setFullYear(validDob.getFullYear() - 20);

      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'prof-existing',
      });

      await expect(
        service.registration.register({
          email: 'new@example.com',
          username: 'takenusername',
          password: 'Password123!',
          dateOfBirth: validDob.toISOString(),
        }),
      ).rejects.toThrow(usernameTaken);
    });
  });

  describe('login edge cases', () => {
    it('logs in with username when identifier does not match email', async () => {
      const hashedPassword = await argon2.hash('MySecretPassword!');
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        username: 'My_Cool_Handle',
        signIn: signInOf({
          id: 'u-by-username',
          email: 'user@example.com',
          password: hashedPassword,
          isActive: true,
          isRootBanned: false,
          isTwoFactorEnabled: false,
        }),
      });

      const result = await service.signIn.login({
        identifier: 'my_cool_handle',
        password: 'MySecretPassword!',
      });
      expect(result).toHaveProperty('accessToken');
      const named = {
        id: true,
        username: true,
        signIn: expect.objectContaining({
          omit: { password: false, twoFactorSecret: false },
        }),
      };
      // The username exactly first; then in other case, by value (an `in`,
      // never a pattern), so the `_` matches only itself. The password
      // checked is the one of the sign-in of that Profile.
      expect(mockPrismaService.profile.findUnique).toHaveBeenCalledWith({
        where: { username: 'my_cool_handle' },
        select: named,
      });
      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith({
        where: {
          username: { in: ['my_cool_handle'], mode: 'insensitive' },
        },
        select: named,
      });
    });

    it('takes the Profile with exactly that username before one in other case', async () => {
      const hashedPassword = await argon2.hash('MySecretPassword!');
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        id: 'prof-exact',
        username: 'ana',
        signIn: signInOf({
          id: 'u-exact',
          email: 'ana@example.com',
          password: hashedPassword,
          isActive: true,
        }),
      });
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { id: 'prof-exact', isAccountBanned: false, suspendedUntil: null },
      ]);
      const issue = vi.spyOn(service.sessions, 'generateTokens');

      await service.signIn.login({
        identifier: 'ana',
        password: 'MySecretPassword!',
      });

      expect(issue.mock.calls[0][0]).toBe('u-exact');
      expect(issue.mock.calls[0][5]).toBe('prof-exact');
      // No Profile named Ana or ANA is looked for.
      expect(mockPrismaService.profile.findFirst).not.toHaveBeenCalled();
      issue.mockRestore();
    });

    it('never signs in a Profile whose username is not the identifier, whatever the database matched', async () => {
      const hashedPassword = await argon2.hash('MySecretPassword!');
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      // A row a pattern would match: j_hn reads as john.
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'prof-john',
        username: 'john',
        signIn: signInOf({
          id: 'u-john',
          email: 'john@example.com',
          password: hashedPassword,
          isActive: true,
        }),
      });

      await expect(
        service.signIn.login({
          identifier: 'j_hn',
          password: 'MySecretPassword!',
        }),
      ).rejects.toThrow(signInRefused);
    });

    it('opens the session on the Profile named, among those its sign-in serves', async () => {
      const hashedPassword = await argon2.hash('MySecretPassword!');
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'prof-named',
        username: 'the_shop',
        signIn: signInOf({
          id: 'u-two',
          email: 'shop@example.com',
          password: hashedPassword,
          isActive: true,
        }),
      });
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { id: 'prof-older', isAccountBanned: false, suspendedUntil: null },
        { id: 'prof-named', isAccountBanned: false, suspendedUntil: null },
      ]);
      const issue = vi.spyOn(service.sessions, 'generateTokens');

      await service.signIn.login({
        identifier: 'the_shop',
        password: 'MySecretPassword!',
      });

      // Only the Profiles that sign in with this sign-in are candidates.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'u-two', signInId: 'sign-in-u-two' },
        }),
      );
      expect(issue.mock.calls[0][5]).toBe('prof-named');
      expect(issue.mock.calls[0][6]).toBe('sign-in-u-two');
      issue.mockRestore();
    });

    it('answers a Profile that has no sign-in like an unknown identifier', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        username: 'orphan',
        signIn: null,
      });

      await expect(
        service.signIn.login({
          identifier: 'orphan',
          password: 'Password123!',
        }),
      ).rejects.toThrow(signInRefused);
    });

    it('answers a sign-in whose account is missing like an unknown identifier', async () => {
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        {
          id: 'sign-in-1',
          userId: 'gone',
          email: 'gone@example.com',
          password: await argon2.hash('Password123!'),
          user: null,
        },
      ] as never);

      await expect(
        service.signIn.login({
          identifier: 'gone@example.com',
          password: 'Password123!',
        }),
      ).rejects.toThrow(signInRefused);
    });

    it('asks for the two-factor code when the sign-in has it on, whatever the account says', async () => {
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        {
          id: 'sign-in-1',
          userId: 'u-1',
          email: 'own@example.com',
          password: await argon2.hash('SignInPassword1!'),
          passwordResetRequiredAt: null,
          isTwoFactorEnabled: true,
          twoFactorSecret: 'secret-of-the-sign-in',
          user: {
            id: 'u-1',
            email: 'own@example.com',
            isActive: true,
            isTwoFactorEnabled: false,
            twoFactorSecret: null,
          },
        },
      ] as never);

      await expect(
        service.signIn.login({
          identifier: 'own@example.com',
          password: 'SignInPassword1!',
        }),
      ).rejects.toThrow(
        new UnauthorizedException(ApiErrorCode.TWO_FA_REQUIRED),
      );
    });

    it('checks the password and the required reset of the sign-in, not those of the account', async () => {
      // The hash the sign-in holds; the account below holds another one.
      const password = await argon2.hash('SignInPassword1!');
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        {
          id: 'sign-in-1',
          userId: 'u-1',
          email: 'own@example.com',
          password,
          passwordResetRequiredAt: null,
          user: {
            id: 'u-1',
            email: 'account@example.com',
            password: await argon2.hash('AccountPassword1!'),
            passwordResetRequiredAt: new Date(),
            isActive: true,
          },
        },
      ] as never);

      await expect(
        service.signIn.login({
          identifier: 'own@example.com',
          password: 'SignInPassword1!',
        }),
      ).resolves.toHaveProperty('accessToken');
      expect(mockPrismaService.signIn.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { email: { in: ['own@example.com'], mode: 'insensitive' } },
          omit: { password: false, twoFactorSecret: false },
        }),
      );
      // The session is opened for the email of the sign-in.
      expect(mockJwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'own@example.com' }),
        expect.anything(),
      );
    });

    it('throws UnauthorizedException when identifier matches neither email nor username', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      await expect(
        service.signIn.login({
          identifier: 'ghost_user',
          password: 'Password123!',
        }),
      ).rejects.toThrow(signInRefused);
    });

    it('throws UnauthorizedException with ACCOUNT_SUSPENDED when profile is suspended', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      const futureDate = new Date(Date.now() + 86400000);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-suspended',
        email: 'suspended@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: false,
      });
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'prof-suspended',
        suspendedUntil: futureDate,
      });

      await expect(
        service.signIn.login({
          identifier: 'suspended@example.com',
          password: 'Password123!',
        }),
      ).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            message: ApiErrorCode.ACCOUNT_SUSPENDED,
            details: expect.objectContaining({
              suspendedUntil: futureDate.toISOString(),
            }),
          }),
        }),
      );
    });

    it('gives no appeal token to a Profile paused because someone else got into it, and names the cause', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      const futureDate = new Date(Date.now() + 86400000);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-suspended',
        email: 'suspended@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: false,
      });
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'prof-suspended',
        suspendedUntil: futureDate,
        suspensionCause: 'COMPROMISED',
      });

      await expect(
        service.signIn.login({
          identifier: 'suspended@example.com',
          password: 'Password123!',
        }),
      ).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            details: {
              suspendedUntil: futureDate.toISOString(),
              reason: undefined,
              cause: 'COMPROMISED',
              appealToken: undefined,
            },
          }),
        }),
      );
    });

    it('auto-restores inactive user during GDPR grace period on login', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      const futureDate = new Date(Date.now() + 86400000);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-gdpr',
        email: 'gdpr@example.com',
        password: hashedPassword,
        isActive: false,
        scheduledDeletionAt: futureDate,
      });
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      const mockJob = { remove: vi.fn() };
      mockUsersQueue.getJob.mockResolvedValue(mockJob);

      const result = await service.signIn.login({
        identifier: 'gdpr@example.com',
        password: 'Password123!',
      });
      expect(mockPrismaService.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'u-gdpr',
          scheduledDeletionAt: { gt: expect.any(Date) },
        },
        data: {
          isActive: true,
          deletedAt: null,
          scheduledDeletionAt: null,
        },
      });
      expect(mockJob.remove).toHaveBeenCalled();
      expect(result).toHaveProperty('accessToken');
    });

    it('throws UnauthorizedException with ACCOUNT_BANNED when active user is root banned', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-banned',
        email: 'banned@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: true,
        rootBanReason: 'TOS violation',
      });
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      await expect(
        service.signIn.login({
          identifier: 'banned@example.com',
          password: 'Password123!',
        }),
      ).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            message: ApiErrorCode.ACCOUNT_BANNED,
            details: expect.objectContaining({
              reason: 'TOS violation',
              appealToken: expect.any(String),
            }),
          }),
        }),
      );
    });

    it('throws UnauthorizedException when 2FA is enabled but twoFactorSecret is missing', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-2fa-misconfigured',
        email: '2fa@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: false,
        isTwoFactorEnabled: true,
        twoFactorSecret: null,
      });
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      await expect(
        service.signIn.login({
          identifier: '2fa@example.com',
          password: 'Password123!',
          twoFactorCode: '123456',
        }),
      ).rejects.toMatchObject({
        status: 401,
        errorCode: 'TWO_FACTOR_NOT_CHECKED',
        message: '2FA configuration error',
      });
    });

    it('throws UnauthorizedException when verifySync throws unexpected error during 2FA', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-2fa-error',
        email: '2fa-err@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: false,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'enc:secret',
      });
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      const { verifySync } = await import('otplib');
      (verifySync as any).mockImplementationOnce(() => {
        throw new Error('OTPLIB unexpected failure');
      });

      await expect(
        service.signIn.login({
          identifier: '2fa-err@example.com',
          password: 'Password123!',
          twoFactorCode: '123456',
        }),
        // otplib failing reads as a wrong code.
      ).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_CODE_INVALID',
        status: 401,
      });
    });

    it('says the configuration failed when the stored 2FA secret cannot be read', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-2fa-unreadable',
        email: '2fa-unreadable@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: false,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'enc:secret',
      });
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      mockCryptoService.decrypt.mockImplementationOnce(() => {
        throw new Error('bad key');
      });

      await expect(
        service.signIn.login({
          identifier: '2fa-unreadable@example.com',
          password: 'Password123!',
          twoFactorCode: '123456',
        }),
      ).rejects.toMatchObject({
        status: 401,
        errorCode: 'TWO_FACTOR_NOT_CHECKED',
        message: 'Invalid 2FA code or configuration',
      });
    });

    it('refuses a right 2FA code already used, at sign-in', async () => {
      const hashedPassword = await argon2.hash('Password123!');
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-2fa-reuse',
        email: '2fa-reuse@example.com',
        password: hashedPassword,
        isActive: true,
        isRootBanned: false,
        isTwoFactorEnabled: true,
        twoFactorSecret: 'enc:totp-base32-secret',
      });
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      // Its step was taken already: nothing matched.
      mockPrismaService.signIn.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.signIn.login({
          identifier: '2fa-reuse@example.com',
          password: 'Password123!',
          twoFactorCode: '123456',
        }),
      ).rejects.toMatchObject({
        errorCode: 'TWO_FACTOR_CODE_INVALID',
        status: 401,
      });
    });
  });

  describe('refreshToken edge cases', () => {
    it('throws UnauthorizedException when refreshToken is missing', async () => {
      await expect(
        service.sessions.refreshToken({ refreshToken: '' }),
      ).rejects.toThrow(new UnauthorizedException('Refresh token required'));
    });

    it('throws UnauthorizedException when jwtService.verify throws', async () => {
      mockJwtService.verify.mockImplementationOnce(() => {
        throw new Error('JWT expired or malformed');
      });

      await expect(
        service.sessions.refreshToken({ refreshToken: 'bad-token' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
    });

    it('throws UnauthorizedException when token record is not in database', async () => {
      mockJwtService.verify.mockReturnValueOnce({
        sub: 'u-1',
        email: 'u@example.com',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValue(null);

      await expect(
        service.sessions.refreshToken({
          refreshToken: 'valid-jwt-but-not-in-db',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
    });

    it('throws UnauthorizedException when token userId does not match payload sub', async () => {
      mockJwtService.verify.mockReturnValueOnce({
        sub: 'u-1',
        email: 'u@example.com',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValueOnce({
        userId: 'u-different',
        token: 'hashed-token',
      });

      await expect(
        service.sessions.refreshToken({
          refreshToken: 'mismatched-user-token',
        }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
    });

    it('deletes single record when revoked token has no familyId and throws', async () => {
      mockJwtService.verify.mockReturnValueOnce({
        sub: 'u-1',
        email: 'u@example.com',
      });
      mockPrismaService.refreshToken.findUnique.mockResolvedValueOnce({
        id: 'tok-revoked-no-fam',
        userId: 'u-1',
        isRevoked: true,
        familyId: null,
      });

      await expect(
        service.sessions.refreshToken({ refreshToken: 'revoked-token' }),
      ).rejects.toThrow(
        new UnauthorizedException('Refresh token reuse detected'),
      );

      expect(mockPrismaService.refreshToken.delete).toHaveBeenCalledWith({
        where: { id: 'tok-revoked-no-fam' },
      });
    });
  });

  // A renewal whose answer never arrived leaves the person with
  // the token it replaced; sending it again soon is that retry, not theft.
  describe('refreshToken retried after a lost answer', () => {
    const operationalUser = {
      id: '1',
      isActive: true,
      isRootBanned: false,
      profiles: [{ id: 'p-1', isAccountBanned: false, suspendedUntil: null }],
    };
    const recently = () => new Date(Date.now() - 5_000);

    // A refusal before the second read leaves its answer queued: none may
    // reach the next test.
    afterEach(() => {
      mockPrismaService.refreshToken.findUnique.mockReset();
      mockPrismaService.refreshToken.count.mockReset();
      mockPrismaService.refreshToken.findMany.mockReset().mockResolvedValue([]);
    });

    function token(over: Record<string, unknown>) {
      return {
        id: 'sent-token',
        userId: '1',
        familyId: 'family-1',
        isRevoked: false,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 100000),
        ...over,
      };
    }

    // The token as first read, then as read again with the family locked.
    function sent(first: unknown, locked: unknown = first) {
      mockJwtService.verify.mockReturnValue({
        sub: '1',
        email: 'test@example.com',
        familyId: 'family-1',
      });
      mockPrismaService.refreshToken.findUnique
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(locked);
      mockPrismaService.user.findUnique.mockResolvedValue(operationalUser);
    }

    // What isLastRotation reads: how many renewals came after, and
    // which token each live one of the family was issued in place of.
    function family(renewedSince: number, live: (string | null)[]) {
      mockPrismaService.refreshToken.count.mockResolvedValueOnce(renewedSince);
      mockPrismaService.refreshToken.findMany.mockResolvedValueOnce(
        live.map((replacesId) => ({ replacesId })),
      );
    }

    async function expectFamilyEnded() {
      await expect(
        service.sessions.refreshToken({ refreshToken: 'sent' }),
      ).rejects.toThrow(
        new UnauthorizedException('Refresh token reuse detected'),
      );
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { userId: '1', familyId: 'family-1' },
      });
      expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
    }

    it.each([
      ['once', ['sent-token']],
      ['several times', ['sent-token', 'sent-token', 'sent-token']],
      ['of a renewal made before what it replaced was kept', [null]],
    ])(
      'renews again within the window while no token it issued was used: %s',
      async (_case, live) => {
        const replaced = token({ isRevoked: true, revokedAt: recently() });
        sent(replaced);
        family(0, live);

        const result = await service.sessions.refreshToken({
          refreshToken: 'sent',
        });

        expect(result).toHaveProperty('refreshToken');
        // Decided with the token and the family's live tokens locked.
        expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(2);
        expect(mockPrismaService.refreshToken.count).toHaveBeenNthCalledWith(
          1,
          {
            where: {
              userId: '1',
              familyId: 'family-1',
              isRevoked: true,
              revokedAt: { gt: replaced.revokedAt },
            },
          },
        );
        expect(mockPrismaService.refreshToken.findMany).toHaveBeenCalledWith({
          where: { userId: '1', familyId: 'family-1', isRevoked: false },
          select: { replacesId: true },
        });
        // Any of the answers may be the one that arrives: none is withdrawn,
        // and one that did not say what it replaced does from now on.
        expect(
          mockPrismaService.refreshToken.updateMany,
        ).toHaveBeenCalledExactlyOnceWith({
          where: {
            userId: '1',
            familyId: 'family-1',
            replacesId: null,
            isRevoked: false,
          },
          data: { replacesId: 'sent-token' },
        });
        expect(
          mockPrismaService.refreshToken.deleteMany,
        ).not.toHaveBeenCalled();
        expect(mockPrismaService.refreshToken.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              familyId: 'family-1',
              replacesId: 'sent-token',
            }),
          }),
        );
      },
    );

    it('withdraws every other token of the session once one is used', async () => {
      sent(token({}));

      await service.sessions.refreshToken({ refreshToken: 'sent' });

      expect(
        mockPrismaService.refreshToken.updateMany,
      ).toHaveBeenCalledExactlyOnceWith({
        where: {
          userId: '1',
          familyId: 'family-1',
          isRevoked: false,
        },
        data: { isRevoked: true, revokedAt: expect.any(Date) },
      });
    });

    it('withdraws nothing for a token stored without its own family', async () => {
      sent(token({ familyId: null }));

      await service.sessions.refreshToken({ refreshToken: 'sent' });

      expect(mockPrismaService.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('ends the family once the window has passed', async () => {
      sent(
        token({
          isRevoked: true,
          revokedAt: new Date(Date.now() - REFRESH_RETRY_GRACE_MS - 1_000),
        }),
      );

      await expectFamilyEnded();
      expect(mockPrismaService.refreshToken.count).not.toHaveBeenCalled();
    });

    it('ends the family when the token it issued was already renewed', async () => {
      sent(token({ isRevoked: true, revokedAt: recently() }));
      family(1, ['next-token']);

      await expectFamilyEnded();
    });

    // Withdrawn at the same moment as the one that was used, so nothing is
    // later than it: what is live was issued in place of another.
    it('ends the family for a token withdrawn when another was used', async () => {
      sent(token({ isRevoked: true, revokedAt: recently() }));
      family(0, ['the-one-used']);

      await expectFamilyEnded();
    });

    it('ends the family when the session changed Profile meanwhile', async () => {
      sent(token({ isRevoked: true, revokedAt: recently() }));
      family(0, ['sent-token', null]);

      await expectFamilyEnded();
    });

    it('ends the family for a revoked token that never said when', async () => {
      sent(token({ isRevoked: true, revokedAt: null }));

      await expectFamilyEnded();
      expect(mockPrismaService.refreshToken.count).not.toHaveBeenCalled();
    });

    it('gives no window to a token stored without its own family', async () => {
      sent(token({ familyId: null, isRevoked: true, revokedAt: recently() }));

      await expectFamilyEnded();
      expect(mockPrismaService.refreshToken.count).not.toHaveBeenCalled();
    });

    it('renews a token stored without a family, locking only that token', async () => {
      sent(token({ familyId: null }));

      const result = await service.sessions.refreshToken({
        refreshToken: 'sent',
      });

      expect(result).toHaveProperty('refreshToken');
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.refreshToken.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'sent-token' } }),
      );
    });

    it('still refuses an account that may not be used', async () => {
      sent(token({ isRevoked: true, revokedAt: recently() }));
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: '1',
        isActive: false,
        isRootBanned: true,
        rootBanReason: 'Violation',
        profiles: [],
      });

      await expect(
        service.sessions.refreshToken({ refreshToken: 'sent' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
    });

    it('takes the second of two renewals with the same token as its retry', async () => {
      // Read live, then found revoked by the other renewal once locked.
      sent(token({}), token({ isRevoked: true, revokedAt: new Date() }));
      family(0, ['sent-token']);

      const result = await service.sessions.refreshToken({
        refreshToken: 'sent',
      });

      expect(result).toHaveProperty('refreshToken');
      expect(mockPrismaService.refreshToken.update).not.toHaveBeenCalled();
      expect(mockPrismaService.refreshToken.deleteMany).not.toHaveBeenCalled();
    });

    it('ends the family when the token, read again locked, was revoked long ago', async () => {
      sent(
        token({}),
        token({
          isRevoked: true,
          revokedAt: new Date(Date.now() - REFRESH_RETRY_GRACE_MS - 1_000),
        }),
      );

      await expectFamilyEnded();
      expect(mockPrismaService.refreshToken.count).not.toHaveBeenCalled();
    });

    describe('told by the id of the renewal', () => {
      const RENEWAL = '3f0c8a52-6d1e-4b7a-9c35-0e2f4a6b8d10';
      const OTHER = '8b1d2c3e-4f50-4a61-b728-394a5b6c7d8e';
      const hashed = createHash('sha256').update(RENEWAL).digest('hex');
      const longAgo = () => new Date(Date.now() - 60 * 60_000);
      const renewed = (over = {}) =>
        token({
          isRevoked: true,
          revokedAt: longAgo(),
          renewalId: hashed,
          ...over,
        });
      const renew = (id?: string) =>
        service.sessions.refreshToken({ refreshToken: 'sent' }, {}, id);
      const expectEnded = async (work: Promise<unknown>) => {
        await expect(work).rejects.toThrow('Refresh token reuse detected');
        expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
          where: { userId: '1', familyId: 'family-1' },
        });
      };

      it.each([
        ['its hash', RENEWAL, hashed],
        ['nothing for one that is not an id', 'anything', null],
        ['nothing for one sent without', undefined, null],
      ])('keeps with the replaced token %s', async (_case, id, kept) => {
        sent(token({}));

        await renew(id);

        expect(mockPrismaService.refreshToken.update).toHaveBeenCalledWith({
          where: { id: 'sent-token' },
          data: {
            isRevoked: true,
            revokedAt: expect.any(Date),
            renewalId: kept,
          },
        });
      });

      it('renews again long after, while no token it issued was used', async () => {
        sent(renewed());
        family(0, ['sent-token']);

        await expect(renew(RENEWAL)).resolves.toHaveProperty('refreshToken');
        expect(
          mockPrismaService.refreshToken.deleteMany,
        ).not.toHaveBeenCalled();
      });

      it.each([
        ['went on', 1, ['next-token']],
        ['changed Profile', 0, ['sent-token', 'held-token']],
      ])(
        'is refused with the session left as it is once the session %s',
        async (_case, since, live) => {
          sent(renewed());
          family(since, live);

          await expect(renew(RENEWAL)).rejects.toThrow(ConflictException);
          expect(
            mockPrismaService.refreshToken.deleteMany,
          ).not.toHaveBeenCalled();
          expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
          expect(
            mockPrismaService.refreshToken.updateMany,
          ).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['another id', OTHER, {}],
        ['no id', undefined, {}],
        ['no id, for one replaced without', undefined, { renewalId: null }],
        ['an id, for one replaced without', RENEWAL, { renewalId: null }],
        ['its id, stored without its own family', RENEWAL, { familyId: null }],
      ])(
        'ends the session for a replaced token with %s',
        async (_case, id, over) => {
          sent(renewed(over));

          await expectEnded(renew(id));
        },
      );
    });

    // PostgreSQL may end the renewal to break a deadlock with a sign-out: it
    // did nothing, and runs again.
    it('renews again when PostgreSQL ended it for a deadlock', async () => {
      sent(token({}));
      mockPrismaService.$transaction.mockRejectedValueOnce(
        Object.assign(new Error('deadlock'), { code: 'P2034' }),
      );

      const result = await service.sessions.refreshToken({
        refreshToken: 'sent',
      });

      expect(result).toHaveProperty('refreshToken');
      expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(2);
    });

    // Sign-out, a password change or a ban deletes the session's tokens.
    it('issues nothing when the session was closed while it renewed', async () => {
      sent(token({}), null);

      await expect(
        service.sessions.refreshToken({ refreshToken: 'sent' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
      expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
      expect(mockPrismaService.refreshToken.update).not.toHaveBeenCalled();
      expect(mockPrismaService.refreshToken.updateMany).not.toHaveBeenCalled();
    });
  });

  // The other half of a session's tokens: one more, for another Profile.
  describe('switchSessionProfile', () => {
    const session = {
      userId: '1',
      email: 'test@example.com',
      sessionId: 'family-1',
      signInId: 'sign-in-1',
    };
    const change = (refreshToken = 'held', over = {}) =>
      service.sessions.switchSessionProfile(
        { ...session, ...over },
        refreshToken,
        'p-2',
      );

    afterEach(() => {
      mockPrismaService.refreshToken.findFirst.mockReset();
      mockPrismaService.refreshToken.count.mockReset();
    });

    it('issues a token of the session for the Profile, beside the one held', async () => {
      mockPrismaService.refreshToken.findFirst.mockResolvedValue({ id: 't1' });
      mockPrismaService.refreshToken.count.mockResolvedValue(1);

      await expect(change()).resolves.toHaveProperty('refreshToken');

      expect(mockPrismaService.refreshToken.findFirst).toHaveBeenCalledWith({
        where: {
          userId: '1',
          familyId: 'family-1',
          token: createHash('sha256').update('held').digest('hex'),
        },
        select: { id: true },
      });
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledOnce();
      expect(mockPrismaService.refreshToken.count).toHaveBeenCalledWith({
        where: {
          id: 't1',
          isRevoked: false,
          expiresAt: { gt: expect.any(Date) },
        },
      });
      expect(mockPrismaService.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          familyId: 'family-1',
          replacesId: null,
        }),
      });
      expect(mockPrismaService.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['replaced, withdrawn or expired', 'held', {}, { id: 't1' }],
      ['of another session, or of none', 'held', {}, null],
      ['not sent', '', {}, { id: 't1' }],
      [
        'sent with an access that names no session',
        'held',
        { sessionId: undefined },
        { id: 't1' },
      ],
    ])(
      'asks for a renewal first with a token %s',
      async (_case, refreshToken, over, stored) => {
        mockPrismaService.refreshToken.findFirst.mockResolvedValue(stored);
        mockPrismaService.refreshToken.count.mockResolvedValue(0);

        await expect(change(refreshToken, over)).rejects.toThrow(
          new UnauthorizedException('The session must be renewed first'),
        );
        expect(mockPrismaService.refreshToken.create).not.toHaveBeenCalled();
        expect(
          mockPrismaService.refreshToken.deleteMany,
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('logout edge cases', () => {
    it('deletes refresh token directly when stored token has no familyId', async () => {
      mockPrismaService.refreshToken.findFirst.mockResolvedValue({
        id: 'token-no-family',
        userId: 'user-1',
        familyId: null,
      });

      await service.sessions.logout('user-1', 'raw-token');
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'user-1' }),
        }),
      );
    });
  });

  describe('password reset edge cases', () => {
    it('returns silent success when requesting reset for non-existent user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      const result = await service.passwords.requestPasswordReset({
        email: 'nonexistent@example.com',
      });
      expect(result).toEqual({
        message: 'If an account exists, a reset email has been sent',
      });
      expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('answers a reset link that ran out exactly as one that never existed', async () => {
      const refusal = () =>
        service.passwords
          .resetPassword({ token: 'token', newPassword: 'NewPassword123!' })
          .catch((error: unknown) => error);

      mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
      const unknown = await refusal();
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        id: 'u-expired-token',
        resetTokenExpires: new Date(Date.now() - 100000),
      });
      const ranOut = await refusal();

      expect(unknown).toEqual(resetLinkInvalid);
      expect(ranOut).toEqual(unknown);
    });

    it('throws BadRequestException when resetting password with invalid token', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await expect(
        service.passwords.resetPassword({
          token: 'invalid-token',
          newPassword: 'NewPassword123!',
        }),
      ).rejects.toThrow(resetLinkInvalid);
    });

    it('throws BadRequestException when resetting password with expired token', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u-expired-token',
        resetTokenExpires: new Date(Date.now() - 100000),
      });
      await expect(
        service.passwords.resetPassword({
          token: 'expired-token',
          newPassword: 'NewPassword123!',
        }),
      ).rejects.toThrow(resetLinkInvalid);
    });
  });

  describe('generateTokens legacy DB column fallback', () => {
    it('falls back to minimal columns if primary insert throws', async () => {
      mockPrismaService.refreshToken.create
        .mockRejectedValueOnce(new Error('Column familyId does not exist'))
        .mockResolvedValueOnce({ id: 'fallback-tok' });

      const result = await service.sessions.generateTokens(
        'u-1',
        'u@example.com',
      );
      expect(result).toHaveProperty('accessToken');
      expect(mockPrismaService.refreshToken.create).toHaveBeenCalledTimes(2);
      expect(mockPrismaService.refreshToken.create).toHaveBeenNthCalledWith(2, {
        data: expect.objectContaining({
          userId: 'u-1',
          token: expect.any(String),
          expiresAt: expect.any(Date),
        }),
      });
    });
  });
});
