import {
  BadRequestException,
  HttpException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type VerifiedAuthenticationResponse,
  type VerifiedRegistrationResponse,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import { softwarePasskey } from '../../common/testing/software-passkey.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  counterGoesBack,
  MAX_PASSKEYS_PER_SIGN_IN,
  PASSKEY_SIGN_IN_REFUSED,
  PasskeyService,
} from './passkey.service.js';

vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));

const mockGenerateRegistrationOptions = vi.mocked(generateRegistrationOptions);
const mockVerifyRegistrationResponse = vi.mocked(verifyRegistrationResponse);
const mockGenerateAuthenticationOptions = vi.mocked(
  generateAuthenticationOptions,
);
const mockVerifyAuthenticationResponse = vi.mocked(
  verifyAuthenticationResponse,
);

describe('PasskeyService', () => {
  let service: PasskeyService;

  const challengeStore = new Map<string, any>();
  const removeChallenge = (id: string) => {
    for (const [key, val] of challengeStore.entries()) {
      if (val.id === id) {
        challengeStore.delete(key);
        return val;
      }
    }
    return null;
  };

  // The sign-in of the account each test describes. The one an email names
  // is the account user.findFirst answers, and carries its passkeys; other
  // sign-ins a test needs (of a Profile, of a session) it adds to signInRows.
  // A sign-in and its passkeys are then read by id, from signInRows.
  const SIGN_IN = { id: 'sign-in-1', email: 'test@example.com' };
  type SignInRow = { id: string; userId: string; passkeys: unknown[] };
  const signInRows = new Map<string, SignInRow>();
  const mockPrismaService = {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    signIn: {
      findFirst: vi.fn(async (): Promise<typeof SIGN_IN | null> => SIGN_IN),
      findUnique: vi.fn(async (args?: unknown) => {
        const { where } = args as { where: { id?: string } };
        const row = signInRows.get(where.id ?? '');
        return row ? { id: row.id, userId: row.userId } : null;
      }),
      // The sign-ins an email names, in any case: the one of the account
      // user.findFirst answers, asked with the email's lookup (emailEquals).
      findMany: vi.fn(async (args?: unknown) => {
        const account = await mockPrismaService.user.findFirst(args);
        if (!account) return [];
        signInRows.set(SIGN_IN.id, {
          id: SIGN_IN.id,
          userId: account.id,
          passkeys: account.passkeys ?? [],
        });
        return [{ id: SIGN_IN.id }];
      }),
    },
    profile: {
      findUnique: vi.fn(async (): Promise<unknown> => null),
      findFirst: vi.fn(async (): Promise<unknown> => null),
    },
    passkey: {
      count: vi.fn(async () => 0),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(
        async (args?: unknown): Promise<unknown[]> =>
          signInRows.get(
            (args as { where?: { signInId?: string } } | undefined)?.where
              ?.signInId ?? '',
          )?.passkeys ?? [],
      ),
      findUnique: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    passkeyChallenge: {
      create: vi.fn(async ({ data }: { data: any }) => {
        const record = { id: `chall-${Date.now()}-${Math.random()}`, ...data };
        challengeStore.set(data.challenge, record);
        return record;
      }),
      findUnique: vi.fn(async ({ where }: { where: { challenge: string } }) => {
        return challengeStore.get(where.challenge) || null;
      }),
      // As Prisma does: delete throws when the row is gone (P2025),
      // deleteMany counts what it removed.
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const removed = removeChallenge(where.id);
        if (!removed) {
          throw Object.assign(new Error('No record was found for a delete.'), {
            code: 'P2025',
          });
        }
        return removed;
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => ({
        count: removeChallenge(where.id) ? 1 : 0,
      })),
    },
    $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) =>
      cb(mockPrismaService),
    ),
    // The account row locked before passkeys are counted.
    $queryRaw: vi.fn(async (): Promise<unknown[]> => []),
  };

  const mockConfigService = {
    get: vi.fn((key: string) => {
      if (key === 'WEBAUTHN_RP_ID') return 'localhost';
      if (key === 'WEBAUTHN_ORIGIN') return 'http://localhost:5173';
      if (key === 'JWT_SECRET') return 'unit-test-jwt-secret';
      return null;
    }),
  };

  // Where sign-in challenges are kept: Redis, here in memory.
  let redis: FakeRedis;
  const SIGN_IN_CHALLENGE = 'passkey:sign-in-challenge:';
  const keepChallenge = (
    challenge: string,
    record: { userId: string | null; signInId: string | null; scope: string },
  ) =>
    redis.set(
      SIGN_IN_CHALLENGE + challenge,
      JSON.stringify(record),
      'PX',
      60_000,
    );
  const keptChallenge = async (challenge: string) => {
    const kept = await redis.get(SIGN_IN_CHALLENGE + challenge);
    return kept === null ? null : JSON.parse(kept);
  };

  // A registration challenge kept for the first sign-in of the account, as
  // generateRegistrationOptions keeps one: its own row, running.
  const keepRegistrationChallenge = (
    challenge: string,
    userId: string,
    row: Record<string, unknown> = {},
  ) =>
    challengeStore.set(challenge, {
      id: `chall-${challenge}`,
      userId,
      signInId: SIGN_IN.id,
      scope: 'REGISTRATION',
      challenge,
      expiresAt: new Date(Date.now() + 60_000),
      ...row,
    });

  beforeEach(async () => {
    challengeStore.clear();
    signInRows.clear();
    redis = new FakeRedis();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PasskeyService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: REDIS_CLIENT, useValue: redis },
      ],
    }).compile();

    service = module.get<PasskeyService>(PasskeyService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateRegistrationOptions', () => {
    it('should generate options for a valid user', async () => {
      const userId = 'user-1';
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: userId,
        email: 'test@example.com',
        passkeys: [{ credentialID: 'existing-cred-1' }],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'mock-challenge',
      } as PublicKeyCredentialCreationOptionsJSON);

      const options = await service.generateRegistrationOptions(userId);

      expect(options.challenge).toBe('mock-challenge');
      // Kept in its own row only: the account's old single slot
      // (User.currentChallenge) is not written.
      expect(mockPrismaService.passkeyChallenge.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId,
          signInId: SIGN_IN.id,
          challenge: 'mock-challenge',
        }),
      });
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it("works on the sign-in of the session: its passkeys, its Profile's name, its challenge", async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-2',
        email: 'shop@example.com',
      });
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'me@example.com',
        profiles: [{ username: 'shop', fullName: 'The Shop' }],
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'mock-challenge',
      } as PublicKeyCredentialCreationOptionsJSON);

      await service.generateRegistrationOptions(
        'user-1',
        'sensitive',
        'sign-in-2',
      );

      // The sign-in is looked for inside the account of the session.
      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sign-in-2', userId: 'user-1' },
        }),
      );
      expect(mockPrismaService.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            passkeys: { where: { signInId: 'sign-in-2' } },
            profiles: expect.objectContaining({
              where: { signInId: 'sign-in-2' },
            }),
          }),
        }),
      );
      expect(mockGenerateRegistrationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          userName: 'shop',
          userDisplayName: 'The Shop',
        }),
      );
    });

    it('refuses a sign-in that is not of the account of the session', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        passkeys: [],
      });

      await expect(
        service.generateRegistrationOptions('user-1', 'sensitive', 'sign-in-x'),
      ).rejects.toThrow(NotFoundException);
      expect(mockGenerateRegistrationOptions).not.toHaveBeenCalled();
    });

    it('refuses a new passkey once the account has the most it may register', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        passkeys: Array.from({ length: MAX_PASSKEYS_PER_SIGN_IN }, (_, i) => ({
          credentialID: `cred-${i}`,
        })),
      });

      const error = await service
        .generateRegistrationOptions('user-1')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toMatchObject({
        errorCode: 'PASSKEY_LIMIT_REACHED',
        details: { max: MAX_PASSKEYS_PER_SIGN_IN },
      });
      expect(mockGenerateRegistrationOptions).not.toHaveBeenCalled();
      expect(mockPrismaService.passkeyChallenge.create).not.toHaveBeenCalled();
    });

    it('still offers a passkey to an account one below the limit', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        passkeys: Array.from(
          { length: MAX_PASSKEYS_PER_SIGN_IN - 1 },
          (_, i) => ({ credentialID: `cred-${i}` }),
        ),
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'c',
      } as PublicKeyCredentialCreationOptionsJSON);

      await expect(
        service.generateRegistrationOptions('user-1'),
      ).resolves.toMatchObject({ challenge: 'c' });
    });

    it('should throw NotFoundException if user does not exist', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await expect(
        service.generateRegistrationOptions('invalid'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('verifyRegistration', () => {
    it('should verify registration and create passkey', async () => {
      const userId = 'user-1';
      keepRegistrationChallenge('expected-challenge', userId);
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-1',
            publicKey: Buffer.from('pubkey'),
            counter: 0,
          },
        },
      } as unknown as VerifiedRegistrationResponse);

      const body = {
        challenge: 'expected-challenge',
        response: { transports: ['usb'] },
      };
      const result = await service.verifyRegistration(userId, body);

      expect(result.verified).toBe(true);
      expect(challengeStore.has('expected-challenge')).toBe(false);
      // Stored on the sign-in, and counted against its limit.
      expect(mockPrismaService.passkey.count).toHaveBeenCalledWith({
        where: { signInId: 'sign-in-1' },
      });
      expect(mockPrismaService.passkey.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: expect.any(String),
          signInId: 'sign-in-1',
        }),
      });
      // The account's old single slot is neither read nor written.
      expect(mockPrismaService.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('does not store a passkey for an account with no sign-in to hold it', async () => {
      keepRegistrationChallenge('expected-challenge', 'user-1');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-1', publicKey: Buffer.from('k'), counter: 0 },
        },
      } as unknown as VerifiedRegistrationResponse);
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.verifyRegistration('user-1', {
          challenge: 'expected-challenge',
          response: {},
        }),
      ).rejects.toThrow('Sign-in not found');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it('does not store a passkey that would go past the limit, even after a valid ceremony', async () => {
      keepRegistrationChallenge('expected-challenge', 'user-1');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-6', publicKey: Buffer.from('k'), counter: 0 },
        },
      } as unknown as VerifiedRegistrationResponse);
      mockPrismaService.passkey.count.mockResolvedValueOnce(
        MAX_PASSKEYS_PER_SIGN_IN,
      );

      const error = await service
        .verifyRegistration('user-1', {
          challenge: 'expected-challenge',
          response: {},
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toMatchObject({
        errorCode: 'PASSKEY_LIMIT_REACHED',
      });
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it('locks the account before counting so simultaneous registrations are counted in turn', async () => {
      keepRegistrationChallenge('expected-challenge', 'user-1');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-2', publicKey: Buffer.from('k'), counter: 0 },
        },
      } as unknown as VerifiedRegistrationResponse);

      await service.verifyRegistration('user-1', {
        challenge: 'expected-challenge',
        response: {},
      });

      // SELECT … FOR UPDATE on the account's row, not a write to it.
      const [sql] = mockPrismaService.$queryRaw.mock.calls[0] as unknown as [
        TemplateStringsArray,
      ];
      expect(sql.join('?')).toBe(
        'SELECT id FROM users WHERE id = ? FOR UPDATE',
      );
      const lock = mockPrismaService.$queryRaw.mock.invocationCallOrder[0];
      const count = mockPrismaService.passkey.count.mock.invocationCallOrder[0];
      const create =
        mockPrismaService.passkey.create.mock.invocationCallOrder[0];
      expect(lock).toBeLessThan(count);
      expect(count).toBeLessThan(create);
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
    });

    it('should throw BadRequestException if challenge is missing', async () => {
      await expect(
        service.verifyRegistration('user-1', {} as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('generateAuthenticationOptions', () => {
    it('should generate options for valid email', async () => {
      const email = 'test@example.com';
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'user-1',
        passkeys: [{ credentialID: 'cred-1' }],
      });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'auth-challenge',
      } as PublicKeyCredentialRequestOptionsJSON);

      const options = await service.generateAuthenticationOptions(email);

      expect(options.challenge).toBe('auth-challenge');
      expect(await keptChallenge('auth-challenge')).toEqual({
        userId: 'user-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });
      // No row holds a sign-in challenge.
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
      expect(mockPrismaService.passkeyChallenge.create).not.toHaveBeenCalled();
    });
  });

  describe('verifyAuthentication', () => {
    it('should verify authentication and update counter', async () => {
      const email = 'test@example.com';
      await keepChallenge('auth-challenge', {
        userId: 'user-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'user-1',
        passkeys: [
          {
            credentialID: 'cred-1',
            publicKey: Buffer.from('pubkey'),
            counter: 0,
            transports: [],
          },
        ],
      });
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      } as unknown as VerifiedAuthenticationResponse);

      const body = { id: 'cred-1', challenge: 'auth-challenge' };
      const result = await service.verifyAuthentication(email, body);

      expect(result.verified).toBe(true);
      expect(mockPrismaService.passkey.update).toHaveBeenCalled();
      // Taken: the same answer again finds no challenge.
      expect(await keptChallenge('auth-challenge')).toBeNull();
      await expect(service.verifyAuthentication(email, body)).rejects.toThrow(
        PASSKEY_SIGN_IN_REFUSED,
      );
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });
  });

  describe('challenge lifecycle and security hardening', () => {
    function makeClientDataJSON(challenge: string): string {
      return Buffer.from(
        JSON.stringify({
          type: 'webauthn.create',
          challenge,
          origin: 'http://localhost:5173',
          crossOrigin: false,
        }),
      ).toString('base64url');
    }

    it('supports concurrent ceremonies without overwriting challenges', async () => {
      const userId = 'user-concurrent';
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: userId,
        email: 'concurrent@example.com',
        passkeys: [],
      });

      // Ceremony 1
      mockGenerateRegistrationOptions.mockResolvedValueOnce({
        challenge: 'challenge-tab-1',
      } as PublicKeyCredentialCreationOptionsJSON);
      const opt1 = await service.generateRegistrationOptions(userId);

      // Ceremony 2 in another tab
      mockGenerateRegistrationOptions.mockResolvedValueOnce({
        challenge: 'challenge-tab-2',
      } as PublicKeyCredentialCreationOptionsJSON);
      const opt2 = await service.generateRegistrationOptions(userId);

      expect(opt1.challenge).toBe('challenge-tab-1');
      expect(opt2.challenge).toBe('challenge-tab-2');

      // Both challenge records exist simultaneously
      expect(challengeStore.has('challenge-tab-1')).toBe(true);
      expect(challengeStore.has('challenge-tab-2')).toBe(true);

      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-tab-1',
            publicKey: Buffer.from('pub1'),
            counter: 0,
          },
        },
      } as unknown as VerifiedRegistrationResponse);

      // Ceremony 1 completes
      const result1 = await service.verifyRegistration(userId, {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-tab-1'),
          transports: ['internal'],
        },
      });
      expect(result1.verified).toBe(true);
      expect(challengeStore.has('challenge-tab-1')).toBe(false); // Atomically consumed
      expect(challengeStore.has('challenge-tab-2')).toBe(true); // Still valid for Tab 2!

      // Ceremony 2 completes
      const result2 = await service.verifyRegistration(userId, {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-tab-2'),
          transports: ['internal'],
        },
      });
      expect(result2.verified).toBe(true);
      expect(challengeStore.has('challenge-tab-2')).toBe(false); // Also consumed
    });

    it('strictly prevents challenge reuse (single-use atomic consumption)', async () => {
      const userId = 'user-replay';
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: userId,
        email: 'replay@example.com',
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValueOnce({
        challenge: 'challenge-replay',
      } as PublicKeyCredentialCreationOptionsJSON);

      await service.generateRegistrationOptions(userId);

      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-replay',
            publicKey: Buffer.from('pub'),
            counter: 0,
          },
        },
      } as unknown as VerifiedRegistrationResponse);

      const payload = {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-replay'),
          transports: ['internal'],
        },
      };

      // First verification succeeds
      const first = await service.verifyRegistration(userId, payload);
      expect(first.verified).toBe(true);

      // Replay attempt fails immediately because the challenge was atomically consumed
      await expect(service.verifyRegistration(userId, payload)).rejects.toThrow(
        'Challenge not found or already consumed',
      );
    });

    it('refuses the second of two answers that read the challenge at once, with a 400', async () => {
      keepRegistrationChallenge('raced-challenge', 'user-1');
      const row = challengeStore.get('raced-challenge');
      // This answer read the row; the other took it before this delete.
      mockPrismaService.passkeyChallenge.findUnique.mockImplementationOnce(
        async () => {
          challengeStore.delete('raced-challenge');
          return row;
        },
      );
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-race',
            publicKey: Buffer.from('k'),
            counter: 0,
          },
        },
      } as unknown as VerifiedRegistrationResponse);

      const error = await service
        .verifyRegistration('user-1', {
          challenge: 'raced-challenge',
          response: {},
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toBe(
        'Challenge not found or already consumed',
      );
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it('rejects expired challenges and deletes them', async () => {
      const userId = 'user-expired';
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: userId,
        email: 'expired@example.com',
        passkeys: [],
      });

      // Insert an already-expired challenge record directly
      challengeStore.set('challenge-old', {
        id: 'chall-old-1',
        userId,
        signInId: SIGN_IN.id,
        scope: 'REGISTRATION',
        challenge: 'challenge-old',
        expiresAt: new Date(Date.now() - 60 * 1000), // 1 minute ago
      });

      const payload = {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-old'),
          transports: ['internal'],
        },
      };

      await expect(service.verifyRegistration(userId, payload)).rejects.toThrow(
        'Challenge has expired',
      );
      expect(challengeStore.has('challenge-old')).toBe(false);
    });

    it('handles error gracefully when deleting expired challenge throws', async () => {
      const userId = 'user-expired-err';
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: userId,
        email: 'expired-err@example.com',
        passkeys: [],
      });

      challengeStore.set('challenge-old-err', {
        id: 'chall-old-2',
        userId,
        signInId: SIGN_IN.id,
        scope: 'REGISTRATION',
        challenge: 'challenge-old-err',
        expiresAt: new Date(Date.now() - 60 * 1000),
      });

      const origDelete = mockPrismaService.passkeyChallenge.delete;
      mockPrismaService.passkeyChallenge.delete.mockRejectedValueOnce(
        new Error('DB connection drop during challenge delete'),
      );

      try {
        const payload = {
          response: {
            clientDataJSON: makeClientDataJSON('challenge-old-err'),
            transports: ['internal'],
          },
        };

        await expect(
          service.verifyRegistration(userId, payload),
        ).rejects.toThrow('Challenge has expired');
      } finally {
        mockPrismaService.passkeyChallenge.delete = origDelete;
      }
    });

    it('rejects challenge if scope mismatches (e.g. auth challenge sent to registration)', async () => {
      const userId = 'user-scope';
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: userId,
        email: 'scope@example.com',
        passkeys: [],
      });

      // Insert an AUTHENTICATION challenge record
      challengeStore.set('challenge-for-auth', {
        id: 'chall-auth-1',
        userId,
        signInId: SIGN_IN.id,
        scope: 'AUTHENTICATION',
        challenge: 'challenge-for-auth',
        expiresAt: new Date(Date.now() + 60 * 1000),
      });

      const payload = {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-for-auth'),
          transports: ['internal'],
        },
      };

      // Attempt to use it for REGISTRATION
      await expect(service.verifyRegistration(userId, payload)).rejects.toThrow(
        /Challenge scope mismatch/,
      );
    });

    it('rejects challenge if user mismatches (cross-account challenge injection)', async () => {
      challengeStore.set('challenge-user-a', {
        id: 'chall-a-1',
        userId: 'user-a',
        scope: 'REGISTRATION',
        challenge: 'challenge-user-a',
        expiresAt: new Date(Date.now() + 60 * 1000),
      });

      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-b',
        email: 'b@example.com',
        passkeys: [],
      });

      const payload = {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-user-a'),
          transports: ['internal'],
        },
      };

      // User B tries to consume User A's challenge
      await expect(
        service.verifyRegistration('user-b', payload),
      ).rejects.toThrow('Challenge user mismatch');
    });

    // A registration that verifies whatever it is sent, so only the
    // challenge can refuse it.
    const anyAnswerVerifies = () =>
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-x', publicKey: Buffer.from('k'), counter: 0 },
          userVerified: false,
        },
      } as unknown as VerifiedRegistrationResponse);

    it("refuses a challenge held only in the account's old single slot", async () => {
      // The slot (User.currentChallenge) holds it, no row does.
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-legacy',
        currentChallenge: 'legacy-challenge',
      });
      anyAnswerVerifies();

      await expect(
        service.verifyRegistration('user-legacy', {
          response: { clientDataJSON: makeClientDataJSON('legacy-challenge') },
        }),
      ).rejects.toThrow('Challenge not found or already consumed');
      await expect(
        service.verifyRegistration('user-legacy', {
          challenge: 'legacy-challenge',
          response: {},
        }),
      ).rejects.toThrow('Challenge not found or already consumed');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it('refuses a sensitive challenge whose row expired and was deleted', async () => {
      // The account as the database holds it, the slot included as the
      // old registration left it.
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        currentChallenge: 'sensitive-challenge',
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValueOnce({
        challenge: 'sensitive-challenge',
      } as PublicKeyCredentialCreationOptionsJSON);
      await service.generateRegistrationOptions('user-1', 'sensitive');
      // Its time is over and the nightly job deleted its row.
      challengeStore.delete('sensitive-challenge');
      anyAnswerVerifies();

      await expect(
        service.verifyRegistration('user-1', {
          response: {
            clientDataJSON: makeClientDataJSON('sensitive-challenge'),
          },
        }),
      ).rejects.toThrow('Challenge not found or already consumed');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it('refuses a challenge issued for another sign-in of the account', async () => {
      keepRegistrationChallenge('other-sign-in-challenge', 'user-1', {
        signInId: 'sign-in-2',
      });
      anyAnswerVerifies();

      await expect(
        service.verifyRegistration('user-1', {
          challenge: 'other-sign-in-challenge',
          response: {},
        }),
      ).rejects.toThrow('Challenge sign-in mismatch');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      // Left for the sign-in it was issued for.
      expect(challengeStore.has('other-sign-in-challenge')).toBe(true);
    });

    it('handles direct execution when prisma.$transaction is not available', async () => {
      const userId = 'user-no-tx';
      const originalTx = mockPrismaService.$transaction;
      delete (mockPrismaService as any).$transaction;

      try {
        mockPrismaService.user.findUnique.mockResolvedValue({
          id: userId,
          email: 'notx@example.com',
          passkeys: [],
        });

        mockGenerateRegistrationOptions.mockResolvedValueOnce({
          challenge: 'challenge-no-tx',
        } as PublicKeyCredentialCreationOptionsJSON);

        await service.generateRegistrationOptions(userId);

        mockVerifyRegistrationResponse.mockResolvedValue({
          verified: true,
          registrationInfo: {
            credential: {
              id: 'cred-no-tx',
              publicKey: Buffer.from('pub'),
              counter: 0,
            },
          },
        } as unknown as VerifiedRegistrationResponse);

        const payload = {
          response: {
            clientDataJSON: makeClientDataJSON('challenge-no-tx'),
            transports: ['internal'],
          },
        };

        const result = await service.verifyRegistration(userId, payload);
        expect(result.verified).toBe(true);
      } finally {
        mockPrismaService.$transaction = originalTx;
      }
    });

    it("refuses client data that cannot be read, even with a challenge in the account's slot", async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-corrupt',
        currentChallenge: 'fallback-ch',
      });
      keepRegistrationChallenge('fallback-ch', 'user-corrupt');
      anyAnswerVerifies();

      // Pass corrupted base64 clientDataJSON
      const payload = {
        response: {
          clientDataJSON: 'not-valid-base64-json!!!',
        },
      };

      await expect(
        service.verifyRegistration('user-corrupt', payload),
      ).rejects.toThrow('Registration challenge not found');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(challengeStore.has('fallback-ch')).toBe(true);
    });

    it('extracts challenge when body is null or primitive without crashing', async () => {
      await expect(service.verifyRegistration('u-null', null)).rejects.toThrow(
        'Registration challenge not found',
      );
      await expect(
        service.verifyRegistration('u-null', 'string-body'),
      ).rejects.toThrow('Registration challenge not found');
    });
  });

  describe('verifyRegistration error handling', () => {
    it('returns verified: false when verification fails', async () => {
      const userId = 'user-fail';
      challengeStore.set('fail-ch', {
        id: 'c-fail',
        userId,
        signInId: SIGN_IN.id,
        scope: 'REGISTRATION',
        challenge: 'fail-ch',
      });

      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: false,
      } as unknown as VerifiedRegistrationResponse);

      const result = await service.verifyRegistration(userId, {
        challenge: 'fail-ch',
      });
      expect(result).toEqual({ verified: false });
    });

    it('catches and wraps Error instances into BadRequestException', async () => {
      const userId = 'user-err';
      challengeStore.set('err-ch', {
        id: 'c-err',
        userId,
        signInId: SIGN_IN.id,
        scope: 'REGISTRATION',
        challenge: 'err-ch',
      });

      mockVerifyRegistrationResponse.mockRejectedValue(
        new Error('Cryptographic signature failed'),
      );

      await expect(
        service.verifyRegistration(userId, { challenge: 'err-ch' }),
      ).rejects.toThrow(
        'Passkey registration failed: Cryptographic signature failed',
      );
    });

    it('catches and wraps non-Error instances into BadRequestException', async () => {
      const userId = 'user-non-err';
      challengeStore.set('non-err-ch', {
        id: 'c-non-err',
        userId,
        signInId: SIGN_IN.id,
        scope: 'REGISTRATION',
        challenge: 'non-err-ch',
      });

      mockVerifyRegistrationResponse.mockRejectedValue('Unknown string crash');

      await expect(
        service.verifyRegistration(userId, { challenge: 'non-err-ch' }),
      ).rejects.toThrow('Passkey registration failed: Unknown error');
    });
  });

  describe('generateAuthenticationOptions for an identifier that names nobody', () => {
    it('answers options with decoy credentials, and keeps a challenge that names nobody', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'c',
      } as PublicKeyCredentialRequestOptionsJSON);

      await expect(
        service.generateAuthenticationOptions('missing@example.com'),
      ).resolves.toEqual({ challenge: 'c' });
      const [{ allowCredentials }] =
        mockGenerateAuthenticationOptions.mock.calls[0];
      expect(allowCredentials?.length).toBeGreaterThanOrEqual(1);
      for (const credential of allowCredentials ?? []) {
        expect(credential).toEqual({
          id: expect.stringMatching(/^[A-Za-z0-9_-]{22,86}$/),
          type: 'public-key',
          transports: expect.any(Array),
        });
      }
      // Kept as for an account, in the same place, but for no sign-in.
      expect(await keptChallenge('c')).toEqual({
        userId: null,
        signInId: null,
        scope: 'AUTHENTICATION',
      });
      expect(mockPrismaService.passkeyChallenge.create).not.toHaveBeenCalled();
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('offers no decoy made without the server secret', async () => {
      const withoutSecret = new PasskeyService(
        mockPrismaService as never,
        { get: vi.fn(() => null) } as never,
        redis as never,
      );
      mockPrismaService.user.findFirst.mockResolvedValue(null);

      await expect(
        withoutSecret.generateAuthenticationOptions('missing@example.com'),
      ).rejects.toThrow('JWT_SECRET is not set');
      expect(mockGenerateAuthenticationOptions).not.toHaveBeenCalled();
    });
  });

  describe('verifyAuthentication error handling', () => {
    it('refuses an identifier that names nobody with the one refusal', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      await expect(
        service.verifyAuthentication('missing@example.com', {}),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });

    it('refuses an answer without a challenge with the one refusal', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-no-ch',
        currentChallenge: null,
        passkeys: [],
      });

      await expect(
        service.verifyAuthentication('user@example.com', {}),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });

    it('refuses a challenge that was never issued with the one refusal', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        currentChallenge: null,
        passkeys: [{ credentialID: 'cred-1' }],
      });

      await expect(
        service.verifyAuthentication('user@example.com', {
          challenge: 'made-up',
          id: 'cred-1',
        }),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });

    it('lets a Redis failure while taking the challenge through, not as a refusal', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        passkeys: [{ credentialID: 'cred-1' }],
      });
      redis.failing = true;

      await expect(
        service.verifyAuthentication('user@example.com', {
          challenge: 'any',
          id: 'cred-1',
        }),
      ).rejects.toThrow('redis down');
    });

    // A refused answer is still checked once, against a key nobody holds, and
    // refused whatever that check says.
    const accountKey = Buffer.from('the-account-key');
    const expectRefusedAfterOneCheck = async (body: object) => {
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      } as unknown as VerifiedAuthenticationResponse);

      await expect(
        service.verifyAuthentication('user@example.com', body),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
      expect(mockVerifyAuthenticationResponse).toHaveBeenCalledTimes(1);
      const [{ credential }] = mockVerifyAuthenticationResponse.mock.calls[0];
      expect(Buffer.from(credential.publicKey)).not.toEqual(accountKey);
      expect(mockPrismaService.passkey.update).not.toHaveBeenCalled();
    };

    it('refuses a challenge kept for nobody, even with the identifier and a credential of an account', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        passkeys: [{ credentialID: 'cred-1', publicKey: accountKey }],
      });
      await keepChallenge('for-nobody', {
        userId: null,
        signInId: null,
        scope: 'AUTHENTICATION',
      });

      await expectRefusedAfterOneCheck({
        challenge: 'for-nobody',
        id: 'cred-1',
      });
    });

    it.each([
      ['another account', { userId: 'u-2', signInId: 'sign-in-1' }],
      ['another sign-in of the account', { userId: 'u-1', signInId: 's-2' }],
    ])('refuses a challenge kept for %s', async (_case, owner) => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        passkeys: [{ credentialID: 'cred-1', publicKey: accountKey }],
      });
      await keepChallenge('foreign', { ...owner, scope: 'AUTHENTICATION' });

      await expectRefusedAfterOneCheck({ challenge: 'foreign', id: 'cred-1' });
    });

    it('checks a refused answer against one key, made once', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: false,
      } as unknown as VerifiedAuthenticationResponse);
      const keyChecked = async () => {
        await service
          .verifyAuthentication('nobody@example.com', { id: 'x' })
          .catch(() => undefined);
        return mockVerifyAuthenticationResponse.mock.calls.at(-1)?.[0]
          .credential;
      };

      const first = await keyChecked();
      const second = await keyChecked();

      expect(second?.publicKey).toEqual(first?.publicKey);
      expect(first).toMatchObject({ id: 'x', counter: 0 });
    });

    it('refuses a credential that is not of the account with the one refusal', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        passkeys: [{ credentialID: 'different-cred' }],
      });
      await keepChallenge('auth-ch', {
        userId: 'u-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });

      await expect(
        service.verifyAuthentication('user@example.com', {
          challenge: 'auth-ch',
          id: 'unregistered-cred',
        }),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });

    it('returns verified: false and logs warning when verification.verified is false', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        currentChallenge: 'auth-ch',
        passkeys: [
          {
            credentialID: 'cred-1',
            publicKey: Buffer.from('key'),
            counter: 0,
            transports: [],
          },
        ],
      });
      await keepChallenge('auth-ch', {
        userId: 'u-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });

      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: false,
      } as unknown as VerifiedAuthenticationResponse);

      const result = await service.verifyAuthentication('user@example.com', {
        challenge: 'auth-ch',
        id: 'cred-1',
      });

      expect(result).toEqual({ verified: false });
    });

    it('answers an answer that does not verify with the one refusal, not its reason', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        currentChallenge: 'auth-ch',
        passkeys: [
          {
            credentialID: 'cred-1',
            publicKey: Buffer.from('key'),
            counter: 0,
            transports: [],
          },
        ],
      });
      await keepChallenge('auth-ch', {
        userId: 'u-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });

      mockVerifyAuthenticationResponse.mockRejectedValue(
        new Error('Signature invalid'),
      );

      await expect(
        service.verifyAuthentication('user@example.com', {
          challenge: 'auth-ch',
          id: 'cred-1',
        }),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });

    it('answers a failure that is not an Error with the one refusal', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u-1',
        currentChallenge: 'auth-ch',
        passkeys: [
          {
            credentialID: 'cred-1',
            publicKey: Buffer.from('key'),
            counter: 0,
            transports: [],
          },
        ],
      });
      await keepChallenge('auth-ch', {
        userId: 'u-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });

      mockVerifyAuthenticationResponse.mockRejectedValue('String crash');

      await expect(
        service.verifyAuthentication('user@example.com', {
          challenge: 'auth-ch',
          id: 'cred-1',
        }),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });
  });

  describe('getUserPasskeys', () => {
    it('returns all passkeys belonging to user', async () => {
      const mockList = [
        {
          id: 'pk-1',
          credentialID: 'cred-1',
          transports: ['usb'],
          createdAt: new Date(),
        },
      ];
      mockPrismaService.passkey.findMany.mockResolvedValueOnce(mockList);

      const result = await service.getUserPasskeys('user-1');
      expect(result).toEqual(mockList);
      expect(mockPrismaService.passkey.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', signInId: 'sign-in-1' },
        select: {
          id: true,
          credentialID: true,
          transports: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });
    });
  });

  describe('passkeys belong to a sign-in', () => {
    const account = {
      id: 'user-1',
      currentChallenge: null,
      passkeys: [{ credentialID: 'cred-1', transports: [] }],
    };

    it('offers, for an email, the passkeys of the sign-in with that email, and binds the challenge to it', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(account);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'by-email',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions('test@example.com');

      expect(mockPrismaService.signIn.findMany).toHaveBeenCalledWith({
        where: { email: { in: ['test@example.com'], mode: 'insensitive' } },
        select: { id: true },
        take: 2,
      });
      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          allowCredentials: [expect.objectContaining({ id: 'cred-1' })],
        }),
      );
      expect(await keptChallenge('by-email')).toMatchObject({
        userId: 'user-1',
        signInId: 'sign-in-1',
      });
    });

    // Saved before emails had one form: found by the lower-case key.
    it('looks the email up in any case, by the lower-case key of what was typed', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(account);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'by-email-in-caps',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions('  Test@EXAMPLE.com ');

      expect(mockPrismaService.signIn.findMany).toHaveBeenCalledWith({
        where: { email: { in: ['test@example.com'], mode: 'insensitive' } },
        select: { id: true },
        take: 2,
      });
      expect(await keptChallenge('by-email-in-caps')).toMatchObject({
        signInId: 'sign-in-1',
      });
    });

    it('takes neither of two sign-ins holding one email in different cases, and warns without the email', async () => {
      signInRows.set('sign-in-twin', {
        id: 'sign-in-twin',
        userId: 'user-twin',
        passkeys: [{ credentialID: 'cred-twin', transports: [] }],
      });
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        { id: 'sign-in-twin' },
        { id: 'sign-in-other-twin' },
      ]);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'twins',
      } as PublicKeyCredentialRequestOptionsJSON);
      const warned = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        await service.generateAuthenticationOptions('Twin@Example.com');

        // Nobody's decoy and a challenge that names no sign-in.
        expect(mockGenerateAuthenticationOptions).not.toHaveBeenCalledWith(
          expect.objectContaining({
            allowCredentials: [expect.objectContaining({ id: 'cred-twin' })],
          }),
        );
        expect(await keptChallenge('twins')).toEqual({
          userId: null,
          signInId: null,
          scope: 'AUTHENTICATION',
        });
        expect(warned).toHaveBeenCalledTimes(1);
        const message = warned.mock.calls[0].join(' ');
        expect(message).not.toMatch(/twin@|sign-in-|user-/i);
      } finally {
        warned.mockRestore();
      }
    });

    // Ana's Profile, and the sign-in it names.
    const anasProfile = { username: 'ana', signInId: 'sign-in-of-profile' };
    beforeEach(() => {
      signInRows.set('sign-in-of-profile', {
        id: 'sign-in-of-profile',
        userId: 'user-2',
        passkeys: [{ credentialID: 'cred-of-profile', transports: [] }],
      });
    });

    it('offers, for a username, the passkeys of the sign-in of that Profile', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce(anasProfile);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'by-username',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions('ana');

      expect(mockPrismaService.profile.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { username: 'ana' } }),
      );
      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          allowCredentials: [
            expect.objectContaining({ id: 'cred-of-profile' }),
          ],
        }),
      );
      expect(await keptChallenge('by-username')).toMatchObject({
        userId: 'user-2',
        signInId: 'sign-in-of-profile',
      });
    });

    it("finds Ana's passkeys for ANA: a username in any case (PD-110)", async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      // Stored as Ana: no Profile is exactly the name read, ana.
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        ...anasProfile,
        username: 'Ana',
      });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'by-other-case',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions('ANA');

      expect(mockPrismaService.profile.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { username: 'ana' } }),
      );
      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { username: { in: ['ana'], mode: 'insensitive' } },
        }),
      );
      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          allowCredentials: [
            expect.objectContaining({ id: 'cred-of-profile' }),
          ],
        }),
      );
      expect(await keptChallenge('by-other-case')).toMatchObject({
        signInId: 'sign-in-of-profile',
      });
    });

    it('looks the username up by value: a_a does not find ana', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      // Were the pattern read as one, the database would answer ana.
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(anasProfile);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'c',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions('a_a');

      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { username: { in: ['a_a'], mode: 'insensitive' } },
        }),
      );
      expect(mockGenerateAuthenticationOptions).not.toHaveBeenCalledWith(
        expect.objectContaining({
          allowCredentials: [
            expect.objectContaining({ id: 'cred-of-profile' }),
          ],
        }),
      );
      expect(await keptChallenge('c')).toMatchObject({ signInId: null });
    });

    it.each([
      ['a Profile without a sign-in', { username: 'ana', signInId: null }],
      [
        'a Profile whose sign-in is gone',
        { username: 'ana', signInId: 'gone' },
      ],
    ])('answers %s like an unknown identifier', async (_case, profile) => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue(profile);
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'c',
      } as PublicKeyCredentialRequestOptionsJSON);

      await expect(
        service.generateAuthenticationOptions('ana'),
      ).resolves.toEqual({ challenge: 'c' });
      expect(await keptChallenge('c')).toMatchObject({ signInId: null });
      await expect(
        service.verifyAuthentication('ana', { challenge: 'c' }),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
      mockPrismaService.profile.findUnique.mockResolvedValue(null);
    });

    it('registers for the first sign-in of the account: its passkeys, its email and its challenge', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'account@example.com',
        profiles: [],
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'reg',
      } as never);

      await service.generateRegistrationOptions('user-1');

      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, email: true },
      });
      expect(mockPrismaService.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            passkeys: { where: { signInId: 'sign-in-1' } },
          }),
        }),
      );
      // With no Profile to name it, the passkey is named after the sign-in.
      expect(mockGenerateRegistrationOptions).toHaveBeenCalledWith(
        expect.objectContaining({ userName: 'test@example.com' }),
      );
      expect(mockPrismaService.passkeyChallenge.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ signInId: 'sign-in-1' }),
      });
    });

    it('refuses to register for an account without a sign-in', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'account@example.com',
        profiles: [],
        passkeys: [],
      });
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.generateRegistrationOptions('user-1'),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrismaService.passkeyChallenge.create).not.toHaveBeenCalled();
    });

    it('lists nothing and offers no step-up for an account without a sign-in', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValue(null);

      await expect(service.getUserPasskeys('user-1')).resolves.toEqual([]);
      expect(mockPrismaService.passkey.findMany).not.toHaveBeenCalled();
      await expect(service.generateStepUpOptions('user-1')).rejects.toThrow(
        NotFoundException,
      );
      mockPrismaService.signIn.findFirst.mockImplementation(
        async () => SIGN_IN,
      );
    });
  });

  // What anyone can ask, run through the real SimpleWebAuthn: the options and
  // the refusals say nothing of whether the identifier has an account.
  describe('an unknown identifier and an account answer alike', () => {
    const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };
    const passkey = softwarePasskey();
    const account = {
      id: 'user-1',
      currentChallenge: null,
      passkeys: [
        {
          credentialID: passkey.id,
          publicKey: passkey.publicKey,
          counter: 0,
          transports: ['internal'],
        },
      ],
    };

    beforeEach(async () => {
      const real = await vi.importActual<
        typeof import('@simplewebauthn/server')
      >('@simplewebauthn/server');
      mockGenerateAuthenticationOptions.mockImplementation(
        real.generateAuthenticationOptions,
      );
      mockVerifyAuthenticationResponse.mockImplementation(
        real.verifyAuthenticationResponse,
      );
    });

    afterEach(() => {
      mockGenerateAuthenticationOptions.mockReset();
      mockVerifyAuthenticationResponse.mockReset();
      mockPrismaService.user.findFirst.mockReset();
    });

    // The options with what changes on every call (the challenge) left out,
    // and each credential as what it shows of the passkey behind it: how long
    // its id is, and its transports.
    const shapeOf = (options: Record<string, unknown>) => ({
      ...options,
      challenge: typeof options.challenge,
      allowCredentials: (
        options.allowCredentials as { id: string; transports?: string[] }[]
      ).map(({ id, ...rest }) => ({
        ...rest,
        id: Buffer.from(id, 'base64url').length,
      })),
    });

    it('offers options with the same fields whether the identifier has an account or not', async () => {
      mockPrismaService.user.findFirst.mockResolvedValueOnce(account);
      const known =
        await service.generateAuthenticationOptions('test@example.com');
      mockPrismaService.user.findFirst.mockResolvedValueOnce(null);
      const unknown =
        await service.generateAuthenticationOptions('nobody@example.com');

      const fields = (options: object) => Object.keys(options).sort();
      expect(fields(unknown)).toEqual(fields(known));
      for (const credential of unknown.allowCredentials ?? []) {
        expect(fields(credential)).toEqual(
          fields(known.allowCredentials?.[0] ?? {}),
        );
      }
    });

    // A decoy always shaped one way would tell nobody from an account whose
    // passkeys are shaped otherwise.
    it.each([
      ['one Windows Hello passkey', [{ length: 32, transports: ['internal'] }]],
      [
        'an iPhone passkey and a Windows Hello one',
        [
          { length: 20, transports: ['hybrid', 'internal'] },
          { length: 32, transports: ['internal'] },
        ],
      ],
    ])(
      'offers some identifier that names nobody the shape of an account with %s',
      async (_case, passkeys) => {
        const shaped = {
          ...account,
          passkeys: passkeys.map(({ length, transports }, i) => ({
            credentialID: Buffer.alloc(length, i + 1).toString('base64url'),
            publicKey: passkey.publicKey,
            counter: 0,
            transports,
          })),
        };
        mockPrismaService.user.findFirst.mockResolvedValueOnce(shaped);
        const real = shapeOf(
          (await service.generateAuthenticationOptions(
            'test@example.com',
          )) as never,
        );

        mockPrismaService.user.findFirst.mockResolvedValue(null);
        let found = false;
        for (let i = 0; i < 3000 && !found; i++) {
          const decoy = shapeOf(
            (await service.generateAuthenticationOptions(
              `nobody-${i}@example.com`,
            )) as never,
          );
          found =
            JSON.stringify(decoy.allowCredentials) ===
            JSON.stringify(real.allowCredentials);
        }
        expect(found).toBe(true);
      },
    );

    it('varies the decoy between identifiers: one to five passkeys, of every shape registration stores', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      const counts = new Set<number>();
      const lengths = new Set<number>();
      const transports = new Set<string>();
      for (let i = 0; i < 400; i++) {
        const { allowCredentials = [] } =
          await service.generateAuthenticationOptions(
            `nobody-${i}@example.com`,
          );
        counts.add(allowCredentials.length);
        for (const credential of allowCredentials) {
          lengths.add(Buffer.from(credential.id, 'base64url').length);
          transports.add(JSON.stringify(credential.transports));
        }
      }

      // As many as a sign-in may hold.
      expect([...counts].sort()).toEqual(
        Array.from({ length: MAX_PASSKEYS_PER_SIGN_IN }, (_, i) => i + 1),
      );
      // The common lengths, and others up to what WebAuthn allows.
      for (const common of [16, 20, 32, 48, 64]) {
        expect(lengths).toContain(common);
      }
      expect([...lengths].some((length) => length > 64)).toBe(true);
      expect(Math.max(...lengths)).toBeLessThanOrEqual(1023);
      // The common sets of transports, and others.
      for (const common of [[], ['hybrid', 'internal'], ['nfc', 'usb']]) {
        expect(transports).toContain(JSON.stringify(common));
      }
      expect(transports.size).toBeGreaterThan(10);
    });

    // Two spellings of one email: if one found the account and the other a
    // decoy, the pair would tell an account from nobody.
    it('answers two spellings of an account alike, as two spellings of nobody are', async () => {
      // The sign-in is stored with this email, and found only by it.
      mockPrismaService.user.findFirst.mockImplementation(
        async (args?: unknown) =>
          (args as { where: { email?: { in?: string[] } } }).where.email
            ?.in?.[0] === 'test@example.com'
            ? account
            : null,
      );
      const offered = async (identifier: string) =>
        (await service.generateAuthenticationOptions(identifier))
          .allowCredentials;

      const known = await offered('test@example.com');
      expect(known).toEqual([expect.objectContaining({ id: passkey.id })]);
      expect(await offered('TEST@Example.com')).toEqual(known);
      expect(await offered('  test@example.com ')).toEqual(known);

      const nobody = await offered('nobody@example.com');
      expect(await offered('NOBODY@Example.com')).toEqual(nobody);
      expect(await offered('  nobody@example.com ')).toEqual(nobody);
      expect(nobody).not.toEqual(known);
      expect(await offered('somebody@example.com')).not.toEqual(nobody);
    });

    // Finding the account by its email reads no less than finding nobody.
    // Prisma loads a relation of a read with a query more, and only when the
    // row is found: no read here may ask for one.
    it('reads the sign-in and its passkeys with queries of their own, never as relations', async () => {
      const reads = async (identifier: string) => {
        vi.clearAllMocks();
        await service.generateAuthenticationOptions(identifier);
        return [
          ...mockPrismaService.signIn.findMany.mock.calls,
          ...mockPrismaService.signIn.findUnique.mock.calls,
          ...mockPrismaService.profile.findUnique.mock.calls,
          ...mockPrismaService.profile.findFirst.mock.calls,
          ...mockPrismaService.passkey.findMany.mock.calls,
        ].map(([args]) => args as { include?: unknown; select?: object });
      };

      mockPrismaService.user.findFirst.mockResolvedValue(account);
      const known = await reads('test@example.com');
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      const unknown = await reads('nobody@example.com');

      expect(known).toHaveLength(5);
      expect(unknown).toHaveLength(5);
      for (const args of [...known, ...unknown]) {
        expect(args.include).toBeUndefined();
        // Only columns: true, never a relation's own select.
        expect(Object.values(args.select ?? {})).not.toContainEqual(
          expect.any(Object),
        );
      }
      // Nobody's sign-in and passkeys are still read, by an id no row has.
      expect(mockPrismaService.signIn.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: '' } }),
      );
      expect(mockPrismaService.passkey.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { signInId: '' } }),
      );
    });

    it('offers a decoy to an account without passkeys too, and keeps its challenge', async () => {
      mockPrismaService.user.findFirst.mockResolvedValueOnce({
        ...account,
        passkeys: [],
      });
      const options =
        await service.generateAuthenticationOptions('test@example.com');
      mockPrismaService.user.findFirst.mockResolvedValueOnce(null);
      const asNobody =
        await service.generateAuthenticationOptions('test@example.com');

      expect(options.allowCredentials).toEqual(asNobody.allowCredentials);
      expect(await keptChallenge(options.challenge)).toEqual({
        userId: 'user-1',
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION',
      });
    });

    // Every call the service makes, to the database and to Redis, by name
    // and count: what one request costs.
    const callsMade = () => {
      const calls: Record<string, number> = {};
      for (const [model, methods] of Object.entries(mockPrismaService)) {
        for (const [method, fn] of Object.entries(methods)) {
          const count = vi.isMockFunction(fn) ? fn.mock.calls.length : 0;
          if (count) calls[`${model}.${method}`] = count;
        }
      }
      for (const command of ['get', 'set', 'getdel', 'del'] as const) {
        const count = vi.mocked(redis[command]).mock.calls.length;
        if (count) calls[`redis.${command}`] = count;
      }
      const checks = mockVerifyAuthenticationResponse.mock.calls.length;
      if (checks) calls.verifyAuthenticationResponse = checks;
      return calls;
    };
    // How far each check of an answer went: to its signature, or not.
    const checksMade = () =>
      Promise.all(
        mockVerifyAuthenticationResponse.mock.results.map(({ value }) =>
          Promise.resolve(value).then(
            (result) => (result.verified ? 'verified' : 'signature refused'),
            (error: Error) => `stopped: ${error.message}`,
          ),
        ),
      );
    const costOf = async (request: () => Promise<unknown>) => {
      vi.clearAllMocks();
      for (const command of ['get', 'set', 'getdel', 'del'] as const) {
        vi.spyOn(redis, command);
      }
      await request().catch(() => undefined);
      return callsMade();
    };

    it('makes the same calls for options to an account as to nobody: the same reads, one Redis write, no row', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(account);
      const known = await costOf(() =>
        service.generateAuthenticationOptions('test@example.com'),
      );
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      const unknown = await costOf(() =>
        service.generateAuthenticationOptions('nobody@example.com'),
      );

      expect(known).toEqual(unknown);
      expect(known).toEqual({
        'user.findFirst': 1, // the mock behind the email lookup
        'signIn.findMany': 1, // by email, in any case
        'signIn.findUnique': 1, // by id
        'profile.findUnique': 1,
        'profile.findFirst': 1,
        'passkey.findMany': 1,
        'redis.set': 1,
      });
    });

    it('makes the same calls to refuse an answer for nobody as for an account, one signature check included', async () => {
      // Nobody, answered with the decoy it was offered.
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      const decoy =
        await service.generateAuthenticationOptions('nobody@example.com');
      const unknown = await costOf(() =>
        service.verifyAuthentication(
          'nobody@example.com',
          softwarePasskey().answer(
            decoy.challenge,
            rp,
            decoy.allowCredentials?.[0]?.id,
          ),
        ),
      );
      const unknownChecks = await checksMade();

      // The account, answered with a passkey that is not its own.
      mockPrismaService.user.findFirst.mockResolvedValue(account);
      const issued =
        await service.generateAuthenticationOptions('test@example.com');
      const foreign = await costOf(() =>
        service.verifyAuthentication(
          'test@example.com',
          softwarePasskey().answer(issued.challenge, rp),
        ),
      );
      const foreignChecks = await checksMade();

      // The account, answered with its own credential id by someone without
      // its key: the check an account's answer always had.
      const again =
        await service.generateAuthenticationOptions('test@example.com');
      const forged = await costOf(() =>
        service.verifyAuthentication(
          'test@example.com',
          softwarePasskey().answer(again.challenge, rp, passkey.id),
        ),
      );
      const forgedChecks = await checksMade();

      expect(unknown).toEqual(forged);
      expect(foreign).toEqual(forged);
      expect(forged).toEqual({
        'user.findFirst': 1,
        'signIn.findMany': 1,
        'signIn.findUnique': 1,
        'profile.findUnique': 1,
        'profile.findFirst': 1,
        'passkey.findMany': 1,
        'redis.getdel': 1,
        verifyAuthenticationResponse: 1,
      });
      // Each check went as far as the signature.
      for (const checks of [unknownChecks, foreignChecks, forgedChecks]) {
        expect(checks).toEqual(['signature refused']);
      }
    });

    // SimpleWebAuthn refuses a counter gone back before it checks the
    // signature; only an account has a stored counter to go back from.
    it('refuses an answer whose counter went back after one signature check, as for nobody', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      const decoy =
        await service.generateAuthenticationOptions('nobody@example.com');
      const unknown = await costOf(() =>
        service.verifyAuthentication(
          'nobody@example.com',
          softwarePasskey().answer(
            decoy.challenge,
            rp,
            decoy.allowCredentials?.[0]?.id,
          ),
        ),
      );

      // The stored counter is 7; a fresh copy of the passkey signs with 1.
      const cloned = softwarePasskey();
      mockPrismaService.user.findFirst.mockResolvedValue({
        ...account,
        passkeys: [
          {
            credentialID: cloned.id,
            publicKey: cloned.publicKey,
            counter: BigInt(7),
            transports: ['internal'],
          },
        ],
      });
      const issued =
        await service.generateAuthenticationOptions('test@example.com');
      let refusal: unknown;
      const wentBack = await costOf(() =>
        service
          .verifyAuthentication(
            'test@example.com',
            cloned.answer(issued.challenge, rp),
          )
          .catch((error: unknown) => {
            refusal = error;
            throw error;
          }),
      );

      expect(refusal).toEqual(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
      expect(wentBack).toEqual(unknown);
      expect(wentBack.verifyAuthenticationResponse).toBe(1);
      // The one check went as far as the signature, and nothing was stored.
      expect(await checksMade()).toEqual(['signature refused']);
      expect(mockPrismaService.passkey.update).not.toHaveBeenCalled();
    });

    it('signs in with a real passkey answer to the challenge it was given', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(account);
      const options =
        await service.generateAuthenticationOptions('test@example.com');

      const result = await service.verifyAuthentication(
        'test@example.com',
        passkey.answer(options.challenge, rp),
      );

      expect(result).toEqual({
        verified: true,
        userId: 'user-1',
        signInId: 'sign-in-1',
        userVerified: true,
      });
      expect(mockPrismaService.passkey.update).toHaveBeenCalledWith({
        where: { credentialID: passkey.id },
        data: { counter: BigInt(1) },
      });
    });

    it('refuses alike an unknown identifier and a foreign credential, and verifies no forged signature', async () => {
      const refusal = (error: unknown) => {
        const e = error as BadRequestException;
        return { status: e.getStatus(), body: e.getResponse() };
      };

      // An identifier that names nobody, answered with the decoy it was given.
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      const decoy =
        await service.generateAuthenticationOptions('nobody@example.com');
      const unknown = await service
        .verifyAuthentication(
          'nobody@example.com',
          passkey.answer(decoy.challenge, rp, decoy.allowCredentials?.[0]?.id),
        )
        .catch((e: unknown) => e);

      // The account, answered with a passkey that is not one of its own.
      mockPrismaService.user.findFirst.mockResolvedValue(account);
      const issued =
        await service.generateAuthenticationOptions('test@example.com');
      const foreign = await service
        .verifyAuthentication(
          'test@example.com',
          softwarePasskey().answer(issued.challenge, rp),
        )
        .catch((e: unknown) => e);

      // The account, answered with its own credential id by someone without
      // its key: not verified, which the controller answers with the same
      // refusal (passkey.controller.spec.ts).
      const again =
        await service.generateAuthenticationOptions('test@example.com');
      await expect(
        service.verifyAuthentication(
          'test@example.com',
          softwarePasskey().answer(again.challenge, rp, passkey.id),
        ),
      ).resolves.toEqual({ verified: false });

      const expected = {
        status: 400,
        body: {
          statusCode: 400,
          message: PASSKEY_SIGN_IN_REFUSED,
          error: 'Bad Request',
        },
      };
      expect(refusal(unknown)).toEqual(expected);
      expect(refusal(foreign)).toEqual(expected);
    });
  });

  describe('generateStepUpOptions', () => {
    it('issues sensitive options bound to the signed-in user', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      const spy = vi
        .spyOn(service, 'generateAuthenticationOptions')
        .mockResolvedValue({ challenge: 'c' } as never);

      await service.generateStepUpOptions('user-1');

      expect(spy).toHaveBeenCalledWith({ signInId: 'sign-in-1' }, 'sensitive');
      spy.mockRestore();
    });

    it('finds the sign-in of the session by its id, whatever the case its email is stored in', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'Me@Example.com',
      });
      // Only the lookup by id finds it: no email names it in lower case.
      mockPrismaService.user.findFirst.mockResolvedValue(null);
      signInRows.set('sign-in-1', {
        id: 'sign-in-1',
        userId: 'user-1',
        passkeys: [{ credentialID: 'cred-1', transports: [] }],
      });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'step-up',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateStepUpOptions('user-1', 'sign-in-1');

      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          allowCredentials: [expect.objectContaining({ id: 'cred-1' })],
          userVerification: 'required',
        }),
      );
      expect(await keptChallenge('step-up')).toMatchObject({
        signInId: 'sign-in-1',
        scope: 'AUTHENTICATION:SENSITIVE',
      });
    });
  });

  describe('provesSignIn', () => {
    const session = {
      userId: 'user-1',
      signInId: 'sign-in-1',
      email: 'me@example.com',
    };
    const proven = {
      verified: true,
      userId: 'user-1',
      signInId: 'sign-in-1',
      userVerified: true,
    };

    it('is a yes for a verified answer, with user verification, of a passkey of that sign-in', async () => {
      const verify = vi
        .spyOn(service, 'verifyAuthentication')
        .mockResolvedValue(proven);

      await expect(
        service.provesSignIn(session, { id: 'cred-1' }),
      ).resolves.toBe(true);
      expect(verify).toHaveBeenCalledWith(
        { signInId: 'sign-in-1' },
        { id: 'cred-1' },
      );
      verify.mockRestore();
    });

    it.each([
      ['not verified', { ...proven, verified: false }],
      ['without user verification', { ...proven, userVerified: false }],
      ['of another account', { ...proven, userId: 'user-2' }],
      ['of another sign-in of the same person', { ...proven, signInId: 's-2' }],
    ])('is a no for an answer %s', async (_case, result) => {
      const verify = vi
        .spyOn(service, 'verifyAuthentication')
        .mockResolvedValue(result);

      await expect(
        service.provesSignIn(session, { id: 'cred-1' }),
      ).resolves.toBe(false);
      verify.mockRestore();
    });

    it('is a no, not an error, when the answer cannot be verified', async () => {
      const verify = vi
        .spyOn(service, 'verifyAuthentication')
        .mockRejectedValue(new Error('Challenge not found'));

      await expect(
        service.provesSignIn(session, { id: 'cred-1' }),
      ).resolves.toBe(false);
      verify.mockRestore();
    });

    it('asks the step-up of the sign-in of the session, looked for inside its account', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-own',
        email: 'own@example.com',
      });
      const options = vi
        .spyOn(service, 'generateAuthenticationOptions')
        .mockResolvedValue({ challenge: 'c' } as never);

      await service.generateStepUpOptions('user-1', 'sign-in-own');

      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { id: 'sign-in-own', userId: 'user-1' },
        select: { id: true, email: true },
      });
      expect(options).toHaveBeenCalledWith(
        { signInId: 'sign-in-own' },
        'sensitive',
      );
      options.mockRestore();
    });
  });

  describe('deletePasskey', () => {
    const assertion = { id: 'cred-1' };

    it('throws NotFoundException when passkey is not found', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue(null);

      await expect(
        service.deletePasskey('user-1', 'pk-999', assertion),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when passkey belongs to another user', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-other',
      });

      await expect(
        service.deletePasskey('user-1', 'pk-1', assertion),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrismaService.passkey.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses to delete a passkey of another sign-in of the account', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-1',
        signInId: 'sign-in-other',
      });
      mockPrismaService.signIn.findFirst.mockResolvedValue({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      const verify = vi.spyOn(service, 'verifyAuthentication');

      await expect(
        service.deletePasskey('user-1', 'pk-1', assertion, 'sign-in-1'),
      ).rejects.toThrow(NotFoundException);
      expect(verify).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.deleteMany).not.toHaveBeenCalled();
      verify.mockRestore();
    });

    it('refuses to delete without a verified step-up from the same user', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-1',
        signInId: 'sign-in-1',
      });
      mockPrismaService.signIn.findFirst.mockResolvedValue({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      const verify = vi.spyOn(service, 'verifyAuthentication');

      for (const result of [
        { verified: false },
        { verified: true, userId: 'user-other', userVerified: true },
        { verified: true, userId: 'user-1', userVerified: false },
      ]) {
        verify.mockResolvedValueOnce(result as never);
        await expect(
          service.deletePasskey('user-1', 'pk-1', assertion),
        ).rejects.toThrow(UnauthorizedException);
      }
      expect(mockPrismaService.passkey.deleteMany).not.toHaveBeenCalled();
      verify.mockRestore();
    });

    it('deletes the passkey after a verified step-up', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-1',
        signInId: 'sign-in-1',
      });
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      const verify = vi
        .spyOn(service, 'verifyAuthentication')
        .mockResolvedValue({
          verified: true,
          userId: 'user-1',
          userVerified: true,
        } as never);
      mockPrismaService.passkey.deleteMany.mockResolvedValue({ count: 1 });

      const result = await service.deletePasskey('user-1', 'pk-1', assertion);

      expect(result).toEqual({ deleted: true });
      expect(verify).toHaveBeenCalledWith({ signInId: 'sign-in-1' }, assertion);
      expect(mockPrismaService.passkey.deleteMany).toHaveBeenCalledWith({
        where: { id: 'pk-1', userId: 'user-1' },
      });
      verify.mockRestore();
    });
  });

  describe('deletePasskey, removed meanwhile', () => {
    it('says not found when the passkey was removed between the check and the removal', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-1',
        signInId: 'sign-in-1',
      });
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      const verify = vi
        .spyOn(service, 'verifyAuthentication')
        .mockResolvedValue({
          verified: true,
          userId: 'user-1',
          userVerified: true,
        } as never);
      mockPrismaService.passkey.deleteMany.mockResolvedValue({ count: 0 });

      await expect(
        service.deletePasskey('user-1', 'pk-1', { id: 'cred-1' }),
      ).rejects.toThrow(NotFoundException);
      // It got as far as the removal, which found nothing.
      expect(mockPrismaService.passkey.deleteMany).toHaveBeenCalled();
      verify.mockRestore();
    });
  });

  describe('User-Verification Assurance Policy', () => {
    it('sets userVerification: required and scope REGISTRATION:SENSITIVE for sensitive registration', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-sensitive-reg',
        email: 'sens-reg@example.com',
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'sens-reg-challenge',
      } as PublicKeyCredentialCreationOptionsJSON);

      await service.generateRegistrationOptions(
        'user-sensitive-reg',
        'sensitive',
      );

      expect(mockGenerateRegistrationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          authenticatorSelection: expect.objectContaining({
            userVerification: 'required',
          }),
        }),
      );

      const challengeRecord = challengeStore.get('sens-reg-challenge');
      expect(challengeRecord?.scope).toBe('REGISTRATION:SENSITIVE');
    });

    it('sets userVerification: preferred and scope REGISTRATION for standard registration', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-std-reg',
        email: 'std-reg@example.com',
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'std-reg-challenge',
      } as PublicKeyCredentialCreationOptionsJSON);

      await service.generateRegistrationOptions('user-std-reg', 'standard');

      expect(mockGenerateRegistrationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          authenticatorSelection: expect.objectContaining({
            userVerification: 'preferred',
          }),
        }),
      );

      const challengeRecord = challengeStore.get('std-reg-challenge');
      expect(challengeRecord?.scope).toBe('REGISTRATION');
    });

    it('rejects sensitive registration when userVerified is false', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-uv-fail',
        email: 'uv-fail@example.com',
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'chall-uv-fail',
      } as PublicKeyCredentialCreationOptionsJSON);

      await service.generateRegistrationOptions('user-uv-fail', 'sensitive');

      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-uv-fail',
            publicKey: Buffer.from('pub'),
            counter: 0,
          },
          userVerified: false, // Fails UV requirement!
        },
      } as unknown as VerifiedRegistrationResponse);

      const body = {
        response: {
          clientDataJSON: Buffer.from(
            JSON.stringify({
              type: 'webauthn.create',
              challenge: 'chall-uv-fail',
              origin: 'http://localhost:5173',
            }),
          ).toString('base64url'),
          transports: ['usb'],
        },
      };

      await expect(
        service.verifyRegistration('user-uv-fail', body),
      ).rejects.toThrow(
        'Passkey registration failed: User verification is required for sensitive operations',
      );
    });

    it('sets userVerification: required and scope AUTHENTICATION:SENSITIVE for sensitive login', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'user-sens-auth',
        passkeys: [{ credentialID: 'cred-sens' }],
      });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'sens-auth-challenge',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions(
        'sens-auth@example.com',
        'sensitive',
      );

      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          userVerification: 'required',
        }),
      );

      const challengeRecord = await keptChallenge('sens-auth-challenge');
      expect(challengeRecord?.scope).toBe('AUTHENTICATION:SENSITIVE');
    });

    it('rejects sensitive authentication when userVerified is false', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'user-auth-uv-fail',
        passkeys: [
          {
            credentialID: 'cred-auth-uv-fail',
            publicKey: Buffer.from('pub'),
            counter: 0,
            transports: [],
          },
        ],
      });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'chall-auth-uv-fail',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions(
        'auth-uv-fail@example.com',
        'sensitive',
      );

      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: {
          newCounter: 1,
          userVerified: false, // User presence only, no biometric UV
        },
      } as unknown as VerifiedAuthenticationResponse);

      const body = {
        id: 'cred-auth-uv-fail',
        response: {
          clientDataJSON: Buffer.from(
            JSON.stringify({
              type: 'webauthn.get',
              challenge: 'chall-auth-uv-fail',
              origin: 'http://localhost:5173',
            }),
          ).toString('base64url'),
        },
      };

      await expect(
        service.verifyAuthentication('auth-uv-fail@example.com', body),
      ).rejects.toThrow(new BadRequestException(PASSKEY_SIGN_IN_REFUSED));
    });

    it('accepts standard authentication with userVerified: false (UP only allowed for login)', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'user-std-auth',
        passkeys: [
          {
            credentialID: 'cred-std-auth',
            publicKey: Buffer.from('pub'),
            counter: 0,
            transports: [],
          },
        ],
      });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'chall-std-auth',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions(
        'std-auth@example.com',
        'standard',
      );

      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: {
          newCounter: 1,
          userVerified: false, // Security key UP without biometric
        },
      } as unknown as VerifiedAuthenticationResponse);

      const body = {
        id: 'cred-std-auth',
        response: {
          clientDataJSON: Buffer.from(
            JSON.stringify({
              type: 'webauthn.get',
              challenge: 'chall-std-auth',
              origin: 'http://localhost:5173',
            }),
          ).toString('base64url'),
        },
      };

      const result = await service.verifyAuthentication(
        'std-auth@example.com',
        body,
      );

      expect(result.verified).toBe(true);
      expect(result.userVerified).toBe(false);
    });
  });

  describe('Production WebAuthn Configuration Fail-Closed Invariant', () => {
    it('throws error when initializing PasskeyService in production with localhost RP ID', () => {
      const prodConfigService = {
        get: vi.fn((key: string) => {
          if (key === 'NODE_ENV') return 'production';
          if (key === 'WEBAUTHN_RP_ID') return 'localhost';
          if (key === 'WEBAUTHN_ORIGIN') return 'https://circlesfera.com';
          return null;
        }),
      };

      expect(
        () =>
          new PasskeyService(
            mockPrismaService as any,
            prodConfigService as any,
            redis as any,
          ),
      ).toThrow(
        'WEBAUTHN_RP_ID environment variable is required in production and cannot be localhost',
      );
    });

    it('throws error when initializing PasskeyService in production with missing WEBAUTHN_ORIGIN', () => {
      const prodConfigService = {
        get: vi.fn((key: string) => {
          if (key === 'NODE_ENV') return 'production';
          if (key === 'WEBAUTHN_RP_ID') return 'circlesfera.com';
          if (key === 'WEBAUTHN_ORIGIN') return '';
          return null;
        }),
      };

      expect(
        () =>
          new PasskeyService(
            mockPrismaService as any,
            prodConfigService as any,
            redis as any,
          ),
      ).toThrow(
        'WEBAUTHN_ORIGIN environment variable is required in production',
      );
    });

    it('throws error when initializing PasskeyService in production with insecure HTTP origin', () => {
      const prodConfigService = {
        get: vi.fn((key: string) => {
          if (key === 'NODE_ENV') return 'production';
          if (key === 'WEBAUTHN_RP_ID') return 'circlesfera.com';
          if (key === 'WEBAUTHN_ORIGIN') return 'http://circlesfera.com';
          return null;
        }),
      };

      expect(
        () =>
          new PasskeyService(
            mockPrismaService as any,
            prodConfigService as any,
            redis as any,
          ),
      ).toThrow(
        "Insecure WebAuthn origin 'http://circlesfera.com' is forbidden in production; HTTPS required",
      );
    });
  });
});

describe('counterGoesBack', () => {
  // Authenticator data: RP id hash, flags, then the counter, big-endian.
  const answerCounting = (counter: number) => {
    const data = Buffer.alloc(37);
    data.writeUInt32BE(counter, 33);
    return { response: { authenticatorData: data.toString('base64url') } };
  };

  it.each([
    ['the same counter as stored', 5, 5, true],
    ['a lower counter', 2, 5, true],
    ['no counter where one is stored', 0, 5, true],
    ['a higher counter', 6, 5, false],
    ['no counter, as an authenticator without one', 0, 0, false],
  ])('is %s', (_case, sent, stored, wentBack) => {
    expect(counterGoesBack(answerCounting(sent), BigInt(stored))).toBe(
      wentBack,
    );
  });

  it('leaves an answer without readable authenticator data to SimpleWebAuthn', () => {
    expect(counterGoesBack(null, 5)).toBe(false);
    expect(counterGoesBack({ response: {} }, 5)).toBe(false);
    expect(
      counterGoesBack({ response: { authenticatorData: 'AAAA' } }, 5),
    ).toBe(false);
  });
});
