import { ErrorCode } from '@circlesfera/shared';
import { HttpException, Logger, NotFoundException } from '@nestjs/common';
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { AppException } from '../../common/errors/app.exception.js';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import { softwarePasskey } from '../../common/testing/software-passkey.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SignInNotices } from '../sign-in-notices.js';
import {
  counterGoesBack,
  MAX_PASSKEYS_PER_SIGN_IN,
  PASSKEY_SIGN_IN_REFUSED,
  type PasskeyOwner,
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

// The one refusal of a passkey ceremony, whatever failed in it.
const refused = AppException.BadRequest(
  ErrorCode.PASSKEY_REFUSED,
  PASSKEY_SIGN_IN_REFUSED,
);
// The refusals of a new passkey: each its sentence, one code for all.
const notAdded = (message: string) =>
  AppException.BadRequest(ErrorCode.PASSKEY_NOT_ADDED, message);
const passkeyNotFound = AppException.NotFound(
  ErrorCode.PASSKEY_NOT_FOUND,
  'Passkey not found',
);

describe('PasskeyService', () => {
  let service: PasskeyService;
  const notices = { tellChanged: vi.fn() };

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

  // The sign-in of the account each test describes, and the passkeys stored,
  // by their credential id: those a test keeps with keepPasskey.
  const SIGN_IN = {
    id: 'sign-in-1',
    email: 'test@example.com',
    password: 'hash',
  };
  type PasskeyRow = {
    credentialID: string;
    userId: string;
    signInId: string | null;
    publicKey: Buffer;
    counter: bigint | number;
    transports: string[];
  };
  const passkeyRows = new Map<string, PasskeyRow>();
  const keepPasskey = (row: Partial<PasskeyRow> & { credentialID: string }) =>
    passkeyRows.set(row.credentialID, {
      userId: 'user-1',
      signInId: SIGN_IN.id,
      publicKey: Buffer.from('key'),
      counter: 0,
      transports: [],
      ...row,
    });
  const mockPrismaService = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    signIn: {
      findFirst: vi.fn(
        async (): Promise<Omit<typeof SIGN_IN, 'password'> | null> => SIGN_IN,
      ),
    },
    passkey: {
      count: vi.fn(async () => 0),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    secondStepReset: {
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    // The live tokens of the session that asks: one, so it is open.
    refreshToken: { count: vi.fn(async () => 1) },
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
    // The rows locked before a passkey is stored, all there: the account, the
    // sign-in, and the sign-in with the password it had.
    $queryRaw: vi.fn(async (): Promise<unknown[]> => [{ id: 'locked' }]),
  };

  const sessionOf = (userId: string) => ({ userId, sessionId: 'session-1' });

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
    record: { signInId: string | null },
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
    passkeyRows.clear();
    redis = new FakeRedis();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PasskeyService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: SignInNotices, useValue: notices },
      ],
    }).compile();

    service = module.get<PasskeyService>(PasskeyService);
    vi.clearAllMocks();
    mockPrismaService.passkey.findUnique.mockImplementation(
      async ({ where }: { where: { credentialID?: string } }) =>
        passkeyRows.get(where.credentialID ?? '') ?? null,
    );
    mockPrismaService.passkey.findMany.mockImplementation(
      async ({ where }: { where: { signInId?: string } }) =>
        [...passkeyRows.values()].filter((p) => p.signInId === where.signInId),
    );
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

    it('offers none while support has a request open to remove those of the sign-in', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        passkeys: [],
      });
      mockPrismaService.secondStepReset.count.mockResolvedValueOnce(1);

      await expect(
        service.generateRegistrationOptions('user-1'),
      ).rejects.toMatchObject({ errorCode: 'PASSKEYS_IN_QUESTION' });
      expect(mockGenerateRegistrationOptions).not.toHaveBeenCalled();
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
      const result = await service.verifyRegistration(sessionOf(userId), body);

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
      // The account's old single slot is neither read nor written: only the
      // language is, for the notice.
      expect(mockPrismaService.user.findUnique.mock.calls).toEqual([
        [{ where: { id: userId }, select: { locale: true } }],
      ]);
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    const register = () => {
      keepRegistrationChallenge('expected-challenge', 'user-1');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-1', publicKey: Buffer.from('k'), counter: 0 },
        },
      } as unknown as VerifiedRegistrationResponse);
      return service.verifyRegistration(sessionOf('user-1'), {
        challenge: 'expected-challenge',
        response: {},
      });
    };

    it('tells the email of the sign-in that it has a new passkey, in the language of the account', async () => {
      mockPrismaService.user.findUnique.mockResolvedValueOnce({ locale: 'es' });

      await register();

      expect(notices.tellChanged.mock.calls).toEqual([
        [SIGN_IN, 'es', 'passkeyAdded'],
      ]);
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
        service.verifyRegistration(sessionOf('user-1'), {
          challenge: 'expected-challenge',
          response: {},
        }),
      ).rejects.toThrow('Sign-in not found');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
      expect(notices.tellChanged).not.toHaveBeenCalled();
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
        .verifyRegistration(sessionOf('user-1'), {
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

      await service.verifyRegistration(sessionOf('user-1'), {
        challenge: 'expected-challenge',
        response: {},
      });

      // SELECT … FOR UPDATE on the rows of the account and of the sign-in,
      // not a write to them.
      const locks = mockPrismaService.$queryRaw.mock.calls as unknown as [
        TemplateStringsArray,
      ][];
      expect(locks.map(([sql]) => sql.join('?'))).toEqual([
        'SELECT id FROM users WHERE id = ? FOR UPDATE',
        'SELECT id FROM sign_ins WHERE id = ? FOR UPDATE',
        // With the sign-in locked: whether its password is still the same.
        'SELECT id FROM sign_ins WHERE id = ? AND password = ? FOR SHARE',
      ]);
      const lock = mockPrismaService.$queryRaw.mock.invocationCallOrder[1];
      const session =
        mockPrismaService.refreshToken.count.mock.invocationCallOrder[0];
      const count = mockPrismaService.passkey.count.mock.invocationCallOrder[0];
      const create =
        mockPrismaService.passkey.create.mock.invocationCallOrder[0];
      expect(lock).toBeLessThan(session);
      expect(session).toBeLessThan(count);
      expect(count).toBeLessThan(create);
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
    });

    it('stores no passkey once the password is another', async () => {
      keepRegistrationChallenge('expected-challenge', 'user-1');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-2', publicKey: Buffer.from('k'), counter: 0 },
        },
      } as unknown as VerifiedRegistrationResponse);
      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ id: 'user-1' }])
        .mockResolvedValueOnce([{ id: SIGN_IN.id }])
        .mockResolvedValueOnce([]);

      await expect(
        service.verifyRegistration(sessionOf('user-1'), {
          challenge: 'expected-challenge',
          response: {},
        }),
      ).rejects.toMatchObject({ errorCode: 'PASSKEY_NOT_ADDED' });
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it.each([
      ['was closed', sessionOf('user-1'), 0],
      ['is not named', { userId: 'user-1' }, 1],
    ])('stores no passkey for a session that %s', async (_, session, live) => {
      keepRegistrationChallenge('expected-challenge', 'user-1');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-2', publicKey: Buffer.from('k'), counter: 0 },
        },
      } as unknown as VerifiedRegistrationResponse);
      mockPrismaService.refreshToken.count.mockResolvedValueOnce(live);

      await expect(
        service.verifyRegistration(session, {
          challenge: 'expected-challenge',
          response: {},
        }),
      ).rejects.toMatchObject({ errorCode: 'SESSION_NOT_KNOWN' });
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
      expect(notices.tellChanged).not.toHaveBeenCalled();
    });

    it('refuses an answer that names no challenge', async () => {
      await expect(
        service.verifyRegistration(sessionOf('user-1'), {} as any),
      ).rejects.toThrow(notAdded('Registration challenge not found'));
    });
  });

  describe('generateAuthenticationOptions', () => {
    it('names no credential to sign in, and keeps a challenge that names nobody', async () => {
      keepPasskey({ credentialID: 'cred-1' });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'auth-challenge',
      } as PublicKeyCredentialRequestOptionsJSON);

      const options = await service.generateAuthenticationOptions('anyone');

      expect(options.challenge).toBe('auth-challenge');
      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith({
        rpID: 'localhost',
        userVerification: 'required',
      });
      expect(mockPrismaService.passkey.findMany).not.toHaveBeenCalled();
      expect(await keptChallenge('auth-challenge')).toEqual({ signInId: null });
      // No row holds a sign-in challenge.
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
      expect(mockPrismaService.passkeyChallenge.create).not.toHaveBeenCalled();
    });

    it('names, for a step-up, the passkeys of that sign-in and no other', async () => {
      keepPasskey({ credentialID: 'cred-1', transports: ['usb'] });
      keepPasskey({ credentialID: 'cred-2', signInId: 'sign-in-2' });
      mockGenerateAuthenticationOptions.mockResolvedValue({
        challenge: 'step-up',
      } as PublicKeyCredentialRequestOptionsJSON);

      await service.generateAuthenticationOptions({ signInId: SIGN_IN.id });

      expect(mockGenerateAuthenticationOptions).toHaveBeenCalledWith({
        rpID: 'localhost',
        userVerification: 'required',
        allowCredentials: [
          { id: 'cred-1', type: 'public-key', transports: ['usb'] },
        ],
      });
      expect(await keptChallenge('step-up')).toEqual({ signInId: SIGN_IN.id });
    });
  });

  describe('verifyAuthentication', () => {
    it.each([
      ['refuses a passkey removed since it was read', 'P2025'],
      ['passes on any other failure of the write', 'P1001'],
    ])('%s', async (_name, code) => {
      await keepChallenge('auth-challenge', { signInId: null });
      keepPasskey({
        credentialID: 'cred-1',
        userId: 'user-7',
        signInId: 'sign-in-7',
      });
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      } as unknown as VerifiedAuthenticationResponse);
      const failure = Object.assign(new Error('not written'), { code });
      mockPrismaService.passkey.update.mockRejectedValueOnce(failure);

      await expect(
        service.verifyAuthentication('anyone', {
          id: 'cred-1',
          challenge: 'auth-challenge',
        }),
      ).rejects.toMatchObject(
        code === 'P2025'
          ? { errorCode: 'PASSKEY_REFUSED', status: 400 }
          : { message: 'not written' },
      );
    });

    it('signs in the account and the sign-in of the passkey, moves its counter on, and takes the challenge once', async () => {
      await keepChallenge('auth-challenge', { signInId: null });
      keepPasskey({
        credentialID: 'cred-1',
        userId: 'user-7',
        signInId: 'sign-in-7',
      });
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      } as unknown as VerifiedAuthenticationResponse);

      const body = { id: 'cred-1', challenge: 'auth-challenge' };
      const result = await service.verifyAuthentication('anyone', body);

      expect(result).toEqual({
        verified: true,
        userId: 'user-7',
        signInId: 'sign-in-7',
        userVerified: true,
      });
      expect(mockPrismaService.passkey.update).toHaveBeenCalledWith({
        where: { credentialID: 'cred-1' },
        data: { counter: BigInt(1) },
      });
      // Taken: the same answer again finds no challenge.
      expect(await keptChallenge('auth-challenge')).toBeNull();
      await expect(
        service.verifyAuthentication('anyone', body),
      ).rejects.toThrow(PASSKEY_SIGN_IN_REFUSED);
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
      const result1 = await service.verifyRegistration(sessionOf(userId), {
        response: {
          clientDataJSON: makeClientDataJSON('challenge-tab-1'),
          transports: ['internal'],
        },
      });
      expect(result1.verified).toBe(true);
      expect(challengeStore.has('challenge-tab-1')).toBe(false); // Atomically consumed
      expect(challengeStore.has('challenge-tab-2')).toBe(true); // Still valid for Tab 2!

      // Ceremony 2 completes
      const result2 = await service.verifyRegistration(sessionOf(userId), {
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
      const first = await service.verifyRegistration(
        sessionOf(userId),
        payload,
      );
      expect(first.verified).toBe(true);

      // Replay attempt fails immediately because the challenge was atomically consumed
      await expect(
        service.verifyRegistration(sessionOf(userId), payload),
      ).rejects.toThrow('Challenge not found or already consumed');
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
        .verifyRegistration(sessionOf('user-1'), {
          challenge: 'raced-challenge',
          response: {},
        })
        .catch((e: unknown) => e);

      expect(error).toEqual(
        notAdded('Challenge not found or already consumed'),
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

      await expect(
        service.verifyRegistration(sessionOf(userId), payload),
      ).rejects.toThrow(notAdded('Challenge has expired'));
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
          service.verifyRegistration(sessionOf(userId), payload),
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
      await expect(
        service.verifyRegistration(sessionOf(userId), payload),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: 'PASSKEY_NOT_ADDED',
        message: expect.stringMatching(/Challenge scope mismatch/),
      });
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
        service.verifyRegistration(sessionOf('user-b'), payload),
      ).rejects.toThrow(notAdded('Challenge user mismatch'));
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
        service.verifyRegistration(sessionOf('user-legacy'), {
          response: { clientDataJSON: makeClientDataJSON('legacy-challenge') },
        }),
      ).rejects.toThrow(notAdded('Challenge not found or already consumed'));
      await expect(
        service.verifyRegistration(sessionOf('user-legacy'), {
          challenge: 'legacy-challenge',
          response: {},
        }),
      ).rejects.toThrow(notAdded('Challenge not found or already consumed'));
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
        service.verifyRegistration(sessionOf('user-1'), {
          response: {
            clientDataJSON: makeClientDataJSON('sensitive-challenge'),
          },
        }),
      ).rejects.toThrow(notAdded('Challenge not found or already consumed'));
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.create).not.toHaveBeenCalled();
    });

    it('refuses a challenge issued for another sign-in of the account', async () => {
      keepRegistrationChallenge('other-sign-in-challenge', 'user-1', {
        signInId: 'sign-in-2',
      });
      anyAnswerVerifies();

      await expect(
        service.verifyRegistration(sessionOf('user-1'), {
          challenge: 'other-sign-in-challenge',
          response: {},
        }),
      ).rejects.toThrow(notAdded('Challenge sign-in mismatch'));
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      // Left for the sign-in it was issued for.
      expect(challengeStore.has('other-sign-in-challenge')).toBe(true);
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
        service.verifyRegistration(sessionOf('user-corrupt'), payload),
      ).rejects.toThrow('Registration challenge not found');
      expect(mockVerifyRegistrationResponse).not.toHaveBeenCalled();
      expect(challengeStore.has('fallback-ch')).toBe(true);
    });

    it('extracts challenge when body is null or primitive without crashing', async () => {
      await expect(
        service.verifyRegistration(sessionOf('u-null'), null),
      ).rejects.toThrow('Registration challenge not found');
      await expect(
        service.verifyRegistration(sessionOf('u-null'), 'string-body'),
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

      const result = await service.verifyRegistration(sessionOf(userId), {
        challenge: 'fail-ch',
      });
      expect(result).toEqual({ verified: false });
    });

    it('answers a passkey that cannot be stored without the reason, and logs its name and code only', async () => {
      keepRegistrationChallenge('store-ch', 'user-store');
      mockVerifyRegistrationResponse.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: { id: 'cred-x', publicKey: Buffer.from('k'), counter: 0 },
          userVerified: true,
        },
      } as unknown as VerifiedRegistrationResponse);
      const logged = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
      onTestFinished(() => logged.mockRestore());
      const store = (failure: unknown) => {
        mockPrismaService.passkey.create.mockRejectedValueOnce(failure);
        keepRegistrationChallenge('store-ch', 'user-store');
        return service.verifyRegistration(sessionOf('user-store'), {
          challenge: 'store-ch',
          response: {},
        });
      };

      await expect(
        store(
          Object.assign(new Error('Invalid create() with user-store'), {
            name: 'PrismaClientKnownRequestError',
            code: 'P2002',
          }),
        ),
      ).rejects.toThrow(notAdded('Passkey registration failed'));
      await expect(store('no error object')).rejects.toThrow(
        notAdded('Passkey registration failed'),
      );

      expect(logged.mock.calls).toEqual([
        ['Passkey not stored: PrismaClientKnownRequestError P2002'],
        ['Passkey not stored: unknown error'],
      ]);
    });

    it('answers an answer that cannot be verified without the reason, which is logged', async () => {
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
      const logged = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
      onTestFinished(() => logged.mockRestore());

      await expect(
        service.verifyRegistration(sessionOf(userId), { challenge: 'err-ch' }),
      ).rejects.toThrow(notAdded('Passkey registration failed'));
      expect(logged).toHaveBeenCalledWith(
        'Passkey registration refused: Cryptographic signature failed',
      );
    });

    it('answers a failure that is not an Error the same', async () => {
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
        service.verifyRegistration(sessionOf(userId), {
          challenge: 'non-err-ch',
        }),
      ).rejects.toThrow(notAdded('Passkey registration failed'));
    });
  });

  describe('verifyAuthentication error handling', () => {
    it.each([
      ['no answer at all', null],
      ['an answer without a challenge', {}],
      [
        'a challenge that was never issued',
        { challenge: 'made-up', id: 'cred-1' },
      ],
    ])('refuses %s with the one refusal', async (_case, body) => {
      keepPasskey({ credentialID: 'cred-1' });

      await expect(
        service.verifyAuthentication('anyone', body),
      ).rejects.toThrow(refused);
    });

    it('lets a Redis failure while taking the challenge through, not as a refusal', async () => {
      keepPasskey({ credentialID: 'cred-1' });
      redis.failing = true;

      await expect(
        service.verifyAuthentication('anyone', {
          challenge: 'any',
          id: 'cred-1',
        }),
      ).rejects.toThrow('redis down');
    });

    // A refused answer is still checked once, against a key nobody holds, and
    // refused whatever that check says.
    it.each([
      [
        'a challenge to sign in, as a step-up',
        { challengeOf: null, owner: { signInId: 'sign-in-1' } },
      ],
      [
        'the challenge of a step-up, to sign in',
        { challengeOf: 'sign-in-1', owner: 'anyone' as const },
      ],
      [
        'the challenge of the step-up of another sign-in',
        { challengeOf: 'sign-in-2', owner: { signInId: 'sign-in-1' } },
      ],
      [
        'a passkey of another sign-in, as a step-up',
        { challengeOf: 'sign-in-2', owner: { signInId: 'sign-in-2' } },
      ],
      [
        'a credential nobody has',
        { challengeOf: null, owner: 'anyone' as const, id: 'unknown' },
      ],
      [
        'what cannot be the id of a credential',
        { challengeOf: null, owner: 'anyone' as const, id: '\u0000' },
      ],
      [
        'a passkey that signs in to nothing',
        { challengeOf: null, owner: 'anyone' as const, passkeyOf: null },
      ],
    ])(
      'refuses %s, after one check against a key nobody holds',
      async (_case, asked) => {
        const {
          challengeOf,
          owner,
          id = 'cred-1',
          passkeyOf,
        } = {
          passkeyOf: 'sign-in-1' as string | null,
          ...asked,
        } as {
          challengeOf: string | null;
          owner: PasskeyOwner;
          id?: string;
          passkeyOf: string | null;
        };
        const accountKey = Buffer.from('the-account-key');
        keepPasskey({
          credentialID: 'cred-1',
          signInId: passkeyOf,
          publicKey: accountKey,
        });
        await keepChallenge('issued', { signInId: challengeOf });
        mockVerifyAuthenticationResponse.mockResolvedValue({
          verified: true,
          authenticationInfo: { newCounter: 1 },
        } as unknown as VerifiedAuthenticationResponse);

        await expect(
          service.verifyAuthentication(owner, { challenge: 'issued', id }),
        ).rejects.toThrow(refused);

        expect(mockVerifyAuthenticationResponse).toHaveBeenCalledTimes(1);
        const [{ credential }] = mockVerifyAuthenticationResponse.mock.calls[0];
        expect(Buffer.from(credential.publicKey)).not.toEqual(accountKey);
        expect(mockPrismaService.passkey.update).not.toHaveBeenCalled();
      },
    );

    it('does not look for a passkey under what cannot be the id of one', async () => {
      for (const id of ['\u0000', 'a b', '', 'x'.repeat(1365), 7, undefined]) {
        await expect(
          service.verifyAuthentication('anyone', { challenge: 'c', id }),
        ).rejects.toThrow(refused);
      }
      expect(mockPrismaService.passkey.findUnique).not.toHaveBeenCalled();
    });

    it('checks a refused answer against one key, made once', async () => {
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: false,
      } as unknown as VerifiedAuthenticationResponse);
      const keyChecked = async () => {
        await service
          .verifyAuthentication('anyone', { id: 'x' })
          .catch(() => undefined);
        return mockVerifyAuthenticationResponse.mock.calls.at(-1)?.[0]
          .credential;
      };

      const first = await keyChecked();
      const second = await keyChecked();

      expect(second?.publicKey).toEqual(first?.publicKey);
      expect(first).toMatchObject({ id: 'x', counter: 0 });
    });

    it('returns verified: false when the check says it is not verified', async () => {
      keepPasskey({ credentialID: 'cred-1' });
      await keepChallenge('auth-ch', { signInId: null });
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: false,
      } as unknown as VerifiedAuthenticationResponse);

      await expect(
        service.verifyAuthentication('anyone', {
          challenge: 'auth-ch',
          id: 'cred-1',
        }),
      ).resolves.toEqual({ verified: false });
      expect(mockPrismaService.passkey.update).not.toHaveBeenCalled();
    });

    it.each([
      ['an answer that does not verify', new Error('Signature invalid')],
      ['a failure that is not an Error', 'String crash'],
    ])(
      'answers %s with the one refusal, not its reason',
      async (_case, reason) => {
        keepPasskey({ credentialID: 'cred-1' });
        await keepChallenge('auth-ch', { signInId: null });
        mockVerifyAuthenticationResponse.mockRejectedValue(reason);

        await expect(
          service.verifyAuthentication('anyone', {
            challenge: 'auth-ch',
            id: 'cred-1',
          }),
        ).rejects.toThrow(refused);
      },
    );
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
    // A device keeps one passkey per user id of a site: were it the account,
    // the passkey of one sign-in would take the place of another's.
    it('registers each sign-in of an account under an id of its own, as a passkey the device can offer', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        passkeys: [],
      });
      mockGenerateRegistrationOptions.mockResolvedValue({
        challenge: 'c',
      } as PublicKeyCredentialCreationOptionsJSON);
      const registeredAs = async (signInId: string) => {
        mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
          id: signInId,
          email: 'test@example.com',
        });
        await service.generateRegistrationOptions(
          'user-1',
          'sensitive',
          signInId,
        );
        const [options] = mockGenerateRegistrationOptions.mock.lastCall ?? [];
        expect(options?.authenticatorSelection?.residentKey).toBe('required');
        return Buffer.from(options?.userID ?? []).toString();
      };

      expect(await registeredAs('sign-in-1')).toBe('sign-in-1');
      expect(await registeredAs('sign-in-2')).toBe('sign-in-2');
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
        select: { id: true, email: true, password: true },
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

  // What anyone can ask, run through the real SimpleWebAuthn: neither the
  // options nor the refusals say who has an account or a passkey.
  describe('signing in names nobody', () => {
    const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };
    const passkey = softwarePasskey();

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
      keepPasskey({
        credentialID: passkey.id,
        publicKey: passkey.publicKey,
        transports: ['internal'],
      });
    });

    afterEach(() => {
      mockGenerateAuthenticationOptions.mockReset();
      mockVerifyAuthenticationResponse.mockReset();
    });

    const signInChallenge = async () =>
      (await service.generateAuthenticationOptions('anyone')).challenge;

    it('offers options that list no credential and read no row', async () => {
      const options = await service.generateAuthenticationOptions('anyone');

      expect(options.allowCredentials).toBeUndefined();
      expect(options.userVerification).toBe('required');
      expect(mockPrismaService.passkey.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.passkey.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.signIn.findFirst).not.toHaveBeenCalled();
    });

    it('signs in with a real passkey answer to the challenge it was given', async () => {
      const result = await service.verifyAuthentication(
        'anyone',
        passkey.answer(await signInChallenge(), rp),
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

    it('confirms a step-up with a real answer of a passkey of that sign-in', async () => {
      const { challenge, allowCredentials } =
        await service.generateAuthenticationOptions({ signInId: 'sign-in-1' });
      expect(allowCredentials).toEqual([
        { id: passkey.id, type: 'public-key', transports: ['internal'] },
      ]);

      await expect(
        service.verifyAuthentication(
          { signInId: 'sign-in-1' },
          passkey.answer(challenge, rp),
        ),
      ).resolves.toMatchObject({ verified: true, signInId: 'sign-in-1' });
    });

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
    // What refusing an answer costs: the reads, the challenge taken, and
    // whether its one check went as far as the signature.
    const costOf = async (answer: object) => {
      vi.clearAllMocks();
      const taken = vi.spyOn(redis, 'getdel');
      const outcome = await service
        .verifyAuthentication('anyone', answer)
        .catch((error: HttpException) => ({
          status: error.getStatus(),
          ...(error.getResponse() as object),
        }));
      return {
        outcome,
        cost: {
          reads: mockPrismaService.passkey.findUnique.mock.calls.length,
          writes: mockPrismaService.passkey.update.mock.calls.length,
          taken: taken.mock.calls.length,
          checks: await checksMade(),
        },
      };
    };

    it('refuses a credential nobody has at the cost of a forged one, one signature check included', async () => {
      const unknown = await costOf(
        softwarePasskey().answer(await signInChallenge(), rp),
      );
      // A credential of an account, signed by someone without its key: not
      // verified, which the controller answers with the same refusal.
      const forged = await costOf(
        softwarePasskey().answer(await signInChallenge(), rp, passkey.id),
      );

      expect(unknown.cost).toEqual(forged.cost);
      expect(forged.cost).toEqual({
        reads: 1,
        writes: 0,
        taken: 1,
        checks: ['signature refused'],
      });
      expect(forged.outcome).toEqual({ verified: false });
      expect(unknown.outcome).toEqual({
        status: 400,
        message: PASSKEY_SIGN_IN_REFUSED,
        errorCode: 'PASSKEY_REFUSED',
      });
    });

    // SimpleWebAuthn refuses a counter gone back before it checks the
    // signature; only a stored passkey has a counter to go back from.
    it('refuses an answer whose counter went back after one signature check, as for nobody', async () => {
      // The stored counter is 7; a fresh copy of the passkey signs with 1.
      const cloned = softwarePasskey();
      keepPasskey({
        credentialID: cloned.id,
        publicKey: cloned.publicKey,
        counter: BigInt(7),
      });

      const unknown = await costOf(
        softwarePasskey().answer(await signInChallenge(), rp),
      );
      const wentBack = await costOf(cloned.answer(await signInChallenge(), rp));

      expect(wentBack).toEqual(unknown);
      expect(wentBack.cost.checks).toEqual(['signature refused']);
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

      expect(spy).toHaveBeenCalledWith({ signInId: 'sign-in-1' });
      spy.mockRestore();
    });

    it('finds the sign-in of the session by its id, whatever the case its email is stored in', async () => {
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'Me@Example.com',
      });
      keepPasskey({ credentialID: 'cred-1' });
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
      });
    });
  });

  // The second step of the sign-in is not taken off for its person as lost.
  const expectSecondStepKept = () =>
    expect(
      mockPrismaService.secondStepReset.updateMany.mock.calls,
    ).toMatchObject([
      [
        {
          // Not one that removes the passkeys.
          where: { signInId: 'sign-in-1', removesPasskeys: false },
          data: { state: 'STOPPED', endedBy: 'SECOND_STEP' },
        },
      ],
    ]);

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
        .mockResolvedValue(proven as never);

      await expect(
        service.provesSignIn(session, { id: 'cred-1' }),
      ).resolves.toBe(true);
      expect(verify).toHaveBeenCalledWith(
        { signInId: 'sign-in-1' },
        { id: 'cred-1' },
      );
      expectSecondStepKept();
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
        .mockResolvedValue(result as never);

      await expect(
        service.provesSignIn(session, { id: 'cred-1' }),
      ).resolves.toBe(false);
      expect(
        mockPrismaService.secondStepReset.updateMany,
      ).not.toHaveBeenCalled();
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
      expect(options).toHaveBeenCalledWith({ signInId: 'sign-in-own' });
      options.mockRestore();
    });
  });

  const stillProven = vi.fn();
  const remove = (passkeyId: string, signInId?: string) =>
    service.deletePasskey('user-1', passkeyId, signInId, stillProven);

  describe('deletePasskey', () => {
    it('removes nothing once what proved who the person is no longer does', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-1',
        signInId: 'sign-in-1',
      });
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      const refusal = new Error('no longer proven');
      stillProven.mockRejectedValueOnce(refusal);

      await expect(remove('pk-1')).rejects.toBe(refusal);
      expect(mockPrismaService.passkey.deleteMany).not.toHaveBeenCalled();
    });

    it('says a passkey that does not exist is not found', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue(null);

      await expect(remove('pk-999')).rejects.toThrow(passkeyNotFound);
    });

    it('answers the passkey of another account as one that does not exist', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-other',
      });

      await expect(remove('pk-1')).rejects.toThrow(passkeyNotFound);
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

      await expect(remove('pk-1', 'sign-in-1')).rejects.toThrow(
        passkeyNotFound,
      );
      expect(mockPrismaService.passkey.deleteMany).not.toHaveBeenCalled();
    });

    it('deletes a passkey of the sign-in of the session', async () => {
      mockPrismaService.passkey.findUnique.mockResolvedValue({
        id: 'pk-1',
        userId: 'user-1',
        signInId: 'sign-in-1',
      });
      mockPrismaService.signIn.findFirst.mockResolvedValueOnce({
        id: 'sign-in-1',
        email: 'me@example.com',
      });
      mockPrismaService.passkey.deleteMany.mockResolvedValue({ count: 1 });

      const result = await remove('pk-1');

      expect(result).toEqual({ deleted: true, rpId: 'localhost' });
      expect(mockPrismaService.passkey.deleteMany).toHaveBeenCalledWith({
        where: { id: 'pk-1', userId: 'user-1' },
      });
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
      mockPrismaService.passkey.deleteMany.mockResolvedValue({ count: 0 });

      await expect(remove('pk-1')).rejects.toThrow(passkeyNotFound);
      // It got as far as the removal, which found nothing.
      expect(mockPrismaService.passkey.deleteMany).toHaveBeenCalled();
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
        service.verifyRegistration(sessionOf('user-uv-fail'), body),
      ).rejects.toThrow(
        notAdded(
          'Passkey registration failed: User verification is required for sensitive operations',
        ),
      );
    });

    it('refuses an authentication that did not verify the person, whatever the check says', async () => {
      keepPasskey({ credentialID: 'cred-present-only' });
      await keepChallenge('present-only', { signInId: null });
      mockVerifyAuthenticationResponse.mockResolvedValue({
        verified: true,
        authenticationInfo: {
          newCounter: 1,
          userVerified: false, // Present, with no biometric or PIN
        },
      } as unknown as VerifiedAuthenticationResponse);

      await expect(
        service.verifyAuthentication('anyone', {
          id: 'cred-present-only',
          response: {
            clientDataJSON: Buffer.from(
              JSON.stringify({
                type: 'webauthn.get',
                challenge: 'present-only',
                origin: 'http://localhost:5173',
              }),
            ).toString('base64url'),
          },
        }),
      ).rejects.toThrow(refused);
      expect(mockVerifyAuthenticationResponse).toHaveBeenCalledWith(
        expect.objectContaining({ requireUserVerification: true }),
      );
      expect(mockPrismaService.passkey.update).not.toHaveBeenCalled();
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
            notices as any,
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
            notices as any,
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
            notices as any,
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
