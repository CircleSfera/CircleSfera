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
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../../common/testing/http-controller.js';
import { AuthService } from '../auth.service.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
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

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [PasskeyController],
      providers: [
        { provide: PasskeyService, useValue: mockPasskey },
        { provide: AuthService, useValue: mockAuth },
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
      TEST_USER.userId,
      registrationResponse,
      TEST_USER.signInId,
    );
  });

  it('rejects login options with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .send({ email: 'test@example.com', userId: 'attacker' })
      .expect(400);

    expect(mockPasskey.generateAuthenticationOptions).not.toHaveBeenCalled();
  });

  it('generates login options from the email body', async () => {
    mockPasskey.generateAuthenticationOptions.mockResolvedValue({
      challenge: 'c',
    });

    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .send({ email: 'test@example.com' })
      .expect(201);

    expect(mockPasskey.generateAuthenticationOptions).toHaveBeenCalledWith(
      'test@example.com',
    );
  });

  it('passes on how strict the login must be when the app asks for it', async () => {
    mockPasskey.generateAuthenticationOptions.mockResolvedValue({
      challenge: 'c',
    });

    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .send({ email: 'test@example.com', sensitivity: 'sensitive' })
      .expect(201);

    expect(mockPasskey.generateAuthenticationOptions).toHaveBeenCalledWith(
      'test@example.com',
      'sensitive',
    );
  });

  it('verifies login, issues cookies via loginById, and returns success', async () => {
    mockPasskey.verifyAuthentication.mockResolvedValue({
      verified: true,
      userId: 'user-1',
      signInId: 'sign-in-1',
    });
    mockAuth.loginById.mockResolvedValue({
      accessToken: 'access-test',
      refreshToken: 'refresh-test',
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-verify')
      .set(ABUSE_HEADERS)
      .send({
        email: 'test@example.com',
        authenticationResponse: { id: 'cred-1' },
      })
      .expect(200);

    expect(res.body).toEqual({ message: 'Passkey login successful' });
    expect(cookieHeader(res)).toContain('access_token=access-test');
    expect(cookieHeader(res)).toContain('refresh_token=refresh-test');
    expect(mockPasskey.verifyAuthentication).toHaveBeenCalledWith(
      'test@example.com',
      { id: 'cred-1' },
    );
    // The session is opened by the sign-in the passkey belongs to.
    expect(mockAuth.loginById).toHaveBeenCalledWith(
      'user-1',
      expectedAbuseMeta,
      'sign-in-1',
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

  it('answers an answer that does not verify exactly as an identifier that names nobody', async () => {
    const verify = (email: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/passkey/login-verify')
        .set(ABUSE_HEADERS)
        .send({ email, authenticationResponse: { id: 'cred-1' } });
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
    const notVerified = answer(await verify('test@example.com'));
    mockPasskey.verifyAuthentication.mockRejectedValueOnce(
      passkeySignInRefused(),
    );
    const nobody = answer(await verify('nobody@example.com'));

    expect(nobody).toEqual(notVerified);
    expect(nobody).toMatchObject({
      status: 400,
      body: { message: PASSKEY_SIGN_IN_REFUSED },
    });
  });

  it('deletes a passkey as the caller userId with the step-up assertion', async () => {
    mockPasskey.deletePasskey.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .delete('/api/v1/auth/passkey/pk-1')
      .set(BEARER)
      .send({ authenticationResponse: { id: 'cred-1' } })
      .expect(200);

    expect(mockPasskey.deletePasskey).toHaveBeenCalledWith(
      TEST_USER.userId,
      'pk-1',
      { id: 'cred-1' },
      TEST_USER.signInId,
    );
  });

  it('rejects a passkey deletion without a step-up assertion', async () => {
    await request(app.getHttpServer())
      .delete('/api/v1/auth/passkey/pk-1')
      .set(BEARER)
      .expect(400);

    expect(mockPasskey.deletePasskey).not.toHaveBeenCalled();
  });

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
