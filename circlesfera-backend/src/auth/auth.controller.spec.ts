import {
  LEGAL_NOTICE_SEEN,
  NEW_USERNAME_RULE_MESSAGE,
} from '@circlesfera/shared';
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
} from '../common/testing/http-controller.js';
import { MEMBER_ALLOWED } from '../team/member-allowed.decorator.js';
import { AuthController, changePasswordPerMinute } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AuthSessionsService } from './auth-sessions.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { PasswordsService } from './passwords.service.js';
import { RegistrationService } from './registration.service.js';

const ABUSE_HEADERS = {
  'User-Agent': 'Vitest',
  'x-forwarded-for': '203.0.113.10',
  'cf-ipcountry': 'ES',
} as const;

// A client-sent X-Forwarded-For is ignored: the IP is the one Express
// resolves from the trusted proxy chain (the loopback in these tests).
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

describe('AuthController', () => {
  let app: INestApplication;

  const tokens = {
    accessToken: 'access-test',
    refreshToken: 'refresh-test',
  };

  const mockService = {
    isRegistrationOpen: vi.fn(),
    register: vi.fn(),
    login: vi.fn(),
    refreshToken: vi.fn(),
    logout: vi.fn(),
    verifyEmail: vi.fn(),
    resendVerification: vi.fn(),
    requestPasswordReset: vi.fn(),
    resetPassword: vi.fn(),
    getUserSessions: vi.fn(),
    revokeOtherSessions: vi.fn(),
    revokeSession: vi.fn(),
    changePassword: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AuthController],
      // One mock stands for every part.
      providers: [
        AuthService,
        AuthSessionsService,
        PasswordsService,
        RegistrationService,
      ].map((part) => ({ provide: part, useValue: mockService })),
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects logout without a session', async () => {
    await request(app.getHttpServer()).post('/api/v1/auth/logout').expect(401);

    expect(mockService.logout).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'says to anyone whether an account can be created: %s',
    async (open) => {
      mockService.isRegistrationOpen.mockResolvedValue(open);
      const res = await request(app.getHttpServer())
        .get('/api/v1/auth/registration')
        .expect(200);
      expect(res.body).toEqual({ open });
    },
  );

  it('rejects register with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set(ABUSE_HEADERS)
      .send({
        email: 'new@example.com',
        password: 'password1',
        username: 'newuser',
        dateOfBirth: '2000-01-01',
        role: 'ADMIN',
      })
      .expect(400);

    expect(mockService.register).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['malformed', 'not-an-email'],
  ])('rejects register with a %s email', async (_label, email) => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set(ABUSE_HEADERS)
      .send({
        ...(email === undefined ? {} : { email }),
        password: 'password1',
        username: 'newuser',
        dateOfBirth: '2000-01-01',
      })
      .expect(400);

    expect(mockService.register).not.toHaveBeenCalled();
  });

  it('passes a recovery code on as it is written, and refuses one longer than any', async () => {
    mockService.login.mockResolvedValue(tokens);
    const signIn = (recoveryCode: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set(ABUSE_HEADERS)
        .send({ identifier: 'ana', password: 'password1', recoveryCode });

    await signIn('a'.repeat(65)).expect(400);
    expect(mockService.login).not.toHaveBeenCalled();
    await signIn('ABCDE 23456').expect(200);
    expect(mockService.login).toHaveBeenCalledWith(
      expect.objectContaining({ recoveryCode: 'ABCDE 23456' }),
      expectedAbuseMeta,
    );
  });

  // As Instagram: a new name does not start or end with a dot, nor hold two
  // dots in a row.
  it.each(['.ana', 'ana.', 'an..a'])(
    'rejects register with the username %s',
    async (username) => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .set(ABUSE_HEADERS)
        .send({
          email: 'new@example.com',
          password: 'password1',
          username,
          dateOfBirth: '2000-01-01',
        })
        .expect(400);

      expect(JSON.stringify(res.body)).toContain(NEW_USERNAME_RULE_MESSAGE);
      expect(mockService.register).not.toHaveBeenCalled();
    },
  );

  it('takes the notice of the legal texts the app names at sign-up, and refuses one it does not know', async () => {
    mockService.register.mockResolvedValue(tokens);
    const signUp = (legalNotice: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .set(ABUSE_HEADERS)
        .send({
          email: 'new@example.com',
          password: 'password1',
          username: 'newuser',
          dateOfBirth: '2000-01-01',
          legalNotice,
        });

    await signUp('2099-01-01').expect(400);
    expect(mockService.register).not.toHaveBeenCalled();

    await signUp(LEGAL_NOTICE_SEEN).expect(201);
    expect(mockService.register).toHaveBeenCalledWith(
      expect.objectContaining({ legalNotice: LEGAL_NOTICE_SEEN }),
      expect.anything(),
    );
  });

  it('registers the username an.a, one dot between letters', async () => {
    mockService.register.mockResolvedValue(tokens);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set(ABUSE_HEADERS)
      .send({
        email: 'new@example.com',
        password: 'password1',
        username: 'an.a',
        dateOfBirth: '2000-01-01',
      })
      .expect(201);

    expect(mockService.register).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'an.a' }),
      expect.anything(),
    );
  });

  it('registers and sets auth cookies', async () => {
    const dto = {
      email: 'new@example.com',
      password: 'password1',
      username: 'newuser',
      dateOfBirth: '2000-01-01',
    };
    mockService.register.mockResolvedValue(tokens);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set(ABUSE_HEADERS)
      .send(dto)
      .expect(201);

    expect(res.body).toEqual({ message: 'Registration successful' });
    expect(cookieHeader(res)).toContain('access_token=access-test');
    expect(cookieHeader(res)).toContain('refresh_token=refresh-test');
    expect(mockService.register).toHaveBeenCalledWith(dto, expectedAbuseMeta);
  });

  it('logs in and sets auth cookies', async () => {
    const dto = { identifier: 'newuser', password: 'password1' };
    mockService.login.mockResolvedValue(tokens);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set(ABUSE_HEADERS)
      .send(dto)
      .expect(200);

    expect(res.body).toEqual({ message: 'Login successful' });
    expect(cookieHeader(res)).toContain('access_token=access-test');
    expect(cookieHeader(res)).toContain('refresh_token=refresh-test');
    expect(mockService.login).toHaveBeenCalledWith(dto, expectedAbuseMeta);
  });

  it('refreshes from the refresh cookie before the body', async () => {
    mockService.refreshToken.mockResolvedValue(tokens);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set(ABUSE_HEADERS)
      .set('Cookie', 'refresh_token=cookie-refresh')
      .set('x-renewal-id', 'renewal-1')
      .send({ refreshToken: 'body-refresh' })
      .expect(200);

    expect(res.body).toEqual({ message: 'Tokens refreshed' });
    expect(cookieHeader(res)).toContain('access_token=access-test');
    expect(cookieHeader(res)).toContain('refresh_token=refresh-test');
    expect(mockService.refreshToken).toHaveBeenCalledWith(
      { refreshToken: 'cookie-refresh' },
      expectedAbuseMeta,
      'renewal-1',
    );
  });

  it('refreshes from the body when the cookie is absent', async () => {
    mockService.refreshToken.mockResolvedValue(tokens);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set(ABUSE_HEADERS)
      .send({ refreshToken: 'body-refresh' })
      .expect(200);

    expect(mockService.refreshToken).toHaveBeenCalledWith(
      { refreshToken: 'body-refresh' },
      expectedAbuseMeta,
      undefined,
    );
  });

  it('logs out the caller userId, prefers the cookie, and clears cookies', async () => {
    mockService.logout.mockResolvedValue(undefined);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set(BEARER)
      .set('Cookie', 'refresh_token=cookie-refresh')
      .send({ refreshToken: 'body-refresh' })
      .expect(204);

    expect(cookieHeader(res)).toContain('access_token=');
    expect(cookieHeader(res)).toContain('refresh_token=');
    expect(res.headers['clear-site-data']).toBe('"cache"');
    expect(mockService.logout).toHaveBeenCalledWith(
      TEST_USER.userId,
      'cookie-refresh',
    );
  });

  it('forwards email verify and password reset bodies', async () => {
    const verifyDto = { token: 'verify-token-1' };
    const resetRequest = { email: 'test@example.com' };
    const resetDto = { token: 'reset-token-1', newPassword: 'newpass1' };
    mockService.verifyEmail.mockResolvedValue({ ok: true });
    mockService.requestPasswordReset.mockResolvedValue({ ok: true });
    mockService.resetPassword.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send(verifyDto)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/auth/request-reset')
      .send(resetRequest)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send(resetDto)
      .expect(200);

    expect(mockService.verifyEmail).toHaveBeenCalledWith(verifyDto);
    expect(mockService.requestPasswordReset).toHaveBeenCalledWith(resetRequest);
    expect(mockService.resetPassword).toHaveBeenCalledWith(resetDto);
  });

  it('refuses a new password under 8 characters, as at registration', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: 'reset-token-1', newPassword: 'short12' })
      .expect(400);

    expect(mockService.resetPassword).not.toHaveBeenCalled();
  });

  it('resends verification and lists sessions as the caller userId', async () => {
    mockService.resendVerification.mockResolvedValue({ ok: true });
    mockService.getUserSessions.mockResolvedValue([]);

    await request(app.getHttpServer())
      .post('/api/v1/auth/resend-verification')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/auth/sessions')
      .set(BEARER)
      .expect(200);

    expect(mockService.resendVerification).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.signInId,
    );
    // The list is told which session asks, to mark it.
    expect(mockService.getUserSessions).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.sessionId,
    );
  });

  it('revokes other sessions and one session as the caller userId', async () => {
    mockService.revokeOtherSessions.mockResolvedValue({ ok: true });
    mockService.revokeSession.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .delete('/api/v1/auth/sessions/other')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .delete('/api/v1/auth/sessions/session-1')
      .set(BEARER)
      .expect(200);

    // The session that asks is named, so it is the one kept.
    expect(mockService.revokeOtherSessions).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.sessionId,
    );
    expect(mockService.revokeSession).toHaveBeenCalledWith(
      TEST_USER.userId,
      'session-1',
    );
  });

  describe('change-password', () => {
    const body = { currentPassword: 'OldPassword1!', newPassword: 'NewPass1!' };

    it('changes the password of the session that asks and answers 200', async () => {
      mockService.changePassword.mockResolvedValue({
        message: 'Password changed',
      });

      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set(BEARER)
        .send(body)
        .expect(200);

      expect(res.body).toEqual({ message: 'Password changed' });
      // The whole session goes to the service: its sign-in and which
      // session it is decide what is changed and what stays open.
      expect(mockService.changePassword).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: TEST_USER.userId,
          signInId: TEST_USER.signInId,
          sessionId: TEST_USER.sessionId,
        }),
        body,
      );
    });

    it('refuses a request without a session', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .send(body)
        .expect(401);

      expect(mockService.changePassword).not.toHaveBeenCalled();
    });

    it.each([
      [
        'a new password under 8 characters',
        { ...body, newPassword: 'short12' },
      ],
      ['no current password', { newPassword: body.newPassword }],
      ['an empty current password', { ...body, currentPassword: '' }],
      ['no new password', { currentPassword: body.currentPassword }],
      ['a field it does not take', { ...body, userId: 'someone-else' }],
    ])('refuses %s', async (_case, sent) => {
      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set(BEARER)
        .send(sent)
        .expect(400);

      expect(mockService.changePassword).not.toHaveBeenCalled();
    });

    it('takes a short current password: one stored before the minimum still proves the sign-in', async () => {
      mockService.changePassword.mockResolvedValue({
        message: 'Password changed',
      });

      await request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set(BEARER)
        .send({ ...body, currentPassword: 'old' })
        .expect(200);
    });

    it('is behind the session guard and closed to team member sessions', () => {
      const method = AuthController.prototype.changePassword;

      expect(Reflect.getMetadata('__guards__', method)).toContain(JwtAuthGuard);
      expect(Reflect.getMetadata(MEMBER_ALLOWED, method)).toBeUndefined();
    });

    it('allows 5 tries a minute from one address in production, 100 elsewhere', () => {
      const method = AuthController.prototype.changePassword;

      expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(
        changePasswordPerMinute(),
      );
      expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(60_000);
      expect(changePasswordPerMinute({ NODE_ENV: 'production' })).toBe(5);
      expect(changePasswordPerMinute({ NODE_ENV: 'test' })).toBe(100);
    });
  });
});
