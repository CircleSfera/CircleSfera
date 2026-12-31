import { ErrorCode } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppException } from '../../common/errors/app.exception.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../../common/testing/http-controller.js';
import { AuthService } from '../auth.service.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import { SignInProofs } from '../sign-ins/sign-in-proofs.js';
import { codeTriesPerMinute } from '../two-factor/two-factor.controller.js';
import {
  PasskeyController,
  passkeySignInPerMinute,
} from './passkey.controller.js';
import {
  PASSKEY_SIGN_IN_REFUSED,
  PasskeyService,
  passkeySignInRefused,
} from './passkey.service.js';

const ABUSE_HEADERS = {
  'User-Agent': 'Vitest',
  'x-forwarded-for': '203.0.113.10',
  'cf-ipcountry': 'ES',
} as const;

const expectedAbuseMeta = {
  ip: '127.0.0.1',
  userAgent: 'Vitest',
  country: 'ES',
  turnstileBypassToken: null,
};

function cookieHeader(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  if (!raw) return '';
  return Array.isArray(raw) ? raw.join('\n') : String(raw);
}

describe('PasskeyController', () => {
  let app: INestApplication;

  const mockPasskey = {
    getUserPasskeys: vi.fn(),
    generateRegistrationOptions: vi.fn(),
    verifyRegistration: vi.fn(),
    generateAuthenticationOptions: vi.fn(),
    verifyAuthentication: vi.fn(),
    generateStepUpOptions: vi.fn(),
    deletePasskey: vi.fn(),
  };

  const mockAuth = {
    loginById: vi.fn(),
  };
  const mockProofs = {
    assert: vi.fn(),
    assertStill: vi.fn(),
    whileProven: vi.fn(
      async (_session: unknown, _proof: unknown, begin: () => unknown) =>
        begin(),
    ),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [PasskeyController],
      providers: [
        { provide: PasskeyService, useValue: mockPasskey },
        { provide: AuthService, useValue: mockAuth },
        { provide: SignInProofs, useValue: mockProofs },
      ],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects listing passkeys without a session', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/passkey').expect(401);
    expect(mockPasskey.getUserPasskeys).not.toHaveBeenCalled();
  });

  it('lists passkeys and registration options as the caller userId', async () => {
    mockPasskey.getUserPasskeys.mockResolvedValue([]);
    mockPasskey.generateRegistrationOptions.mockResolvedValue({
      challenge: 'c',
    });

    await request(app.getHttpServer())
      .get('/api/v1/auth/passkey')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/register-options')
      .set(BEARER)
      .send({ currentPassword: 'the-password' })
      .expect(201);

    // Both act on the sign-in of the session.
    expect(mockPasskey.getUserPasskeys).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.signInId,
    );
    expect(mockPasskey.generateRegistrationOptions).toHaveBeenCalledWith(
      TEST_USER.userId,
      undefined,
      TEST_USER.signInId,
    );
  });

  it('verifies registration as the caller userId and unwraps the body', async () => {
    const registrationResponse = { id: 'cred-1' };
    mockPasskey.verifyRegistration.mockResolvedValue({ verified: true });

    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/register-verify')
      .set(BEARER)
      .send({ registrationResponse })
      .expect(201);

    expect(mockPasskey.verifyRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: TEST_USER.userId,
        signInId: TEST_USER.signInId,
        sessionId: TEST_USER.sessionId,
      }),
      registrationResponse,
    );
  });

  it('rejects login options with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .send({ email: 'test@example.com', userId: 'attacker' })
      .expect(400);

    expect(mockPasskey.generateAuthenticationOptions).not.toHaveBeenCalled();
  });

  // An email is accepted, so an app that sends one can sign in, and not read.
  it.each([
    ['nothing', {}],
    ['an email', { email: 'test@example.com' }],
  ])(
    'asks for login options that name nobody when sent %s',
    async (_case, body) => {
      mockPasskey.generateAuthenticationOptions.mockResolvedValue({
        challenge: 'c',
      });

      await request(app.getHttpServer())
        .post('/api/v1/auth/passkey/login-options')
        .send(body)
        .expect(201);

      expect(mockPasskey.generateAuthenticationOptions).toHaveBeenCalledWith(
        'anyone',
      );
    },
  );

  it('verifies login, issues cookies via loginById, and returns success', async () => {
    mockPasskey.verifyAuthentication.mockResolvedValue({
      verified: true,
      userId: 'user-1',
      signInId: 'sign-in-1',
      passkeyId: 'passkey-1',
    });
    mockAuth.loginById.mockResolvedValue({
      accessToken: 'access-test',
      refreshToken: 'refresh-test',
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-verify')
      .set(ABUSE_HEADERS)
      .send({ authenticationResponse: { id: 'cred-1' }, visitorId: 'v-1' })
      .expect(200);

    expect(res.body).toEqual({ message: 'Passkey login successful' });
    expect(cookieHeader(res)).toContain('access_token=access-test');
    expect(cookieHeader(res)).toContain('refresh_token=refresh-test');
    expect(mockPasskey.verifyAuthentication).toHaveBeenCalledWith('anyone', {
      id: 'cred-1',
    });
    // The session is opened by the sign-in the passkey belongs to.
    expect(mockAuth.loginById).toHaveBeenCalledWith(
      'user-1',
      { ...expectedAbuseMeta, visitorId: 'v-1' },
      'sign-in-1',
      'passkey-1',
    );
  });

  it('rejects a failed passkey login without issuing cookies', async () => {
    mockPasskey.verifyAuthentication.mockResolvedValue({ verified: false });

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-verify')
      .set(ABUSE_HEADERS)
      .send({
        email: 'test@example.com',
        authenticationResponse: { id: 'cred-1' },
      })
      .expect(400);

    expect(res.body.message).toBe(PASSKEY_SIGN_IN_REFUSED);
    expect(mockAuth.loginById).not.toHaveBeenCalled();
    expect(cookieHeader(res)).not.toContain('access_token=');
  });

  it('answers an answer that does not verify exactly as a credential nobody has', async () => {
    const verify = () =>
      request(app.getHttpServer())
        .post('/api/v1/auth/passkey/login-verify')
        .set(ABUSE_HEADERS)
        .send({ authenticationResponse: { id: 'cred-1' } });
    const answer = (res: request.Response) => {
      const { timestamp: _moment, ...body } = res.body as Record<
        string,
        unknown
      >;
      return { status: res.status, body };
    };

    mockPasskey.verifyAuthentication.mockResolvedValueOnce({
      verified: false,
    });
    const notVerified = answer(await verify());
    mockPasskey.verifyAuthentication.mockRejectedValueOnce(
      passkeySignInRefused(),
    );
    const nobody = answer(await verify());

    expect(nobody).toEqual(notVerified);
    expect(nobody).toMatchObject({
      status: 400,
      body: {
        message: PASSKEY_SIGN_IN_REFUSED,
        errorCode: 'PASSKEY_REFUSED',
      },
    });
  });

  it('deletes a passkey as the caller userId', async () => {
    mockPasskey.deletePasskey.mockResolvedValue({ ok: true });
    mockProofs.assert.mockResolvedValueOnce('proven');

    await request(app.getHttpServer())
      .delete('/api/v1/auth/passkey/pk-1')
      .set(BEARER)
      .send({ passkeyAssertion: { id: 'cred-1' } })
      .expect(200);

    expect(mockPasskey.deletePasskey).toHaveBeenCalledWith(
      TEST_USER.userId,
      'pk-1',
      TEST_USER.signInId,
      expect.any(Function),
    );
    // What proved it is asked about again as it is removed.
    const tx = {};
    await mockPasskey.deletePasskey.mock.lastCall?.[3](tx);
    expect(mockProofs.assertStill).toHaveBeenCalledWith(tx, 'proven');
  });

  it.each([
    [
      'add',
      'post',
      'register-options',
      'generateRegistrationOptions',
      'whileProven',
    ],
    ['remove', 'delete', 'pk-1', 'deletePasskey', 'assert'],
  ] as const)(
    'does nothing to %s a passkey until the person of the session is proven',
    async (_, verb, path, action, check) => {
      const proof = {
        currentPassword: 'the-password',
        passkeyAssertion: { id: 'cred-1' },
      };
      mockProofs[check].mockRejectedValueOnce(
        AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID),
      );

      await request(app.getHttpServer())
        [verb](`/api/v1/auth/passkey/${path}`)
        .set(BEARER)
        .send(proof)
        .expect(400);

      expect(mockProofs[check].mock.calls[0].slice(0, 2)).toEqual([
        expect.objectContaining({
          userId: TEST_USER.userId,
          signInId: TEST_USER.signInId,
        }),
        proof,
      ]);
      expect(mockPasskey[action]).not.toHaveBeenCalled();
    },
  );

  it.each(['generateRegistrationOptions', 'deletePasskey'] as const)(
    'limits the proofs of %s per IP a minute',
    (handler) => {
      const method = PasskeyController.prototype[handler];

      expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(
        codeTriesPerMinute(),
      );
      expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(60_000);
    },
  );

  it('issues step-up options for the signed-in user', async () => {
    mockPasskey.generateStepUpOptions.mockResolvedValue({ challenge: 'c' });

    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/step-up-options')
      .set(BEARER)
      .expect(201);

    expect(mockPasskey.generateStepUpOptions).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.signInId,
    );
  });

  // Each login-options call keeps a challenge in Redis for five minutes.
  it.each(['generateAuthenticationOptions', 'verifyAuthentication'] as const)(
    'limits %s per IP to its own count a minute',
    (handler) => {
      const method = PasskeyController.prototype[handler];

      expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(
        passkeySignInPerMinute(),
      );
      expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(60_000);
    },
  );

  it('allows 20 passkey sign-in calls a minute in production, 100 elsewhere', () => {
    expect(passkeySignInPerMinute({ NODE_ENV: 'production' })).toBe(20);
    expect(passkeySignInPerMinute({ NODE_ENV: 'test' })).toBe(100);
    expect(
      passkeySignInPerMinute({
        NODE_ENV: 'production',
        THROTTLE_AUTH_LIMIT: '5000',
      }),
    ).toBe(5000);
  });
});
