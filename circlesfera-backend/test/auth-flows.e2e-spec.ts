import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */

describe('Authentication Flows (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;

  const uniqueId = uniqueSuffix();
  const testUser = {
    email: `auth_flow_${uniqueId}@example.com`,
    password: 'Password123!',
    username: `auth_user_${uniqueId}`,
    fullName: 'Auth Flow User',
    dateOfBirth: '1990-01-15',
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);

    // Pre-test cleanup, scoped to this spec's own fixture
    await prisma.user.deleteMany({
      where: { email: testUser.email },
    });

    // Initial CSRF
    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    const cookies = (csrfRes.get('Set-Cookie') as string[]) || [];
    csrfCookie = cookies.find((c) => c.startsWith('x-csrf-token=')) || '';
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { email: testUser.email },
    });
    await app.close();
  });

  it('Flow: Register -> Verify Email -> Login', async () => {
    // 1. Register
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(testUser)
      .expect(201);

    // The credentials are on the sign-in with that email.
    const user = await prisma.signIn.findUnique({
      where: { email: testUser.email },
      omit: { verificationToken: false, resetToken: false },
    });
    expect(user).toBeDefined();
    expect(user?.emailVerified).toBeNull();

    // 2. Verify Email (Extract token from DB)
    const verificationToken = user?.verificationToken;
    expect(verificationToken).toBeDefined();

    // A link whose time has passed confirms nothing.
    const works = user?.verificationTokenExpires as Date;
    expect(works.getTime()).toBeGreaterThan(Date.now());
    const endsAt = (verificationTokenExpires: Date) =>
      prisma.signIn.update({
        where: { email: testUser.email },
        data: { verificationTokenExpires },
      });
    await endsAt(new Date(Date.now() - 1000));
    const late = await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: verificationToken })
      .expect(400);
    expect(late.body.errorCode).toBe('VERIFICATION_LINK_INVALID');
    await endsAt(works);

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: verificationToken })
      .expect(200);

    const verifiedUser = await prisma.signIn.findUnique({
      where: { email: testUser.email },
    });
    expect(verifiedUser?.emailVerified).not.toBeNull();

    // 3. Login
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({
        identifier: testUser.email,
        password: testUser.password,
      })
      .expect(200);

    const authCookies = (loginRes.get('Set-Cookie') as string[]) || [];
    expect(authCookies.some((c) => c.includes('access_token'))).toBe(true);
  });

  it('Flow: Password Reset', async () => {
    // 1. Request Reset: answered the same as for an email with no account.
    const requested = await request(app.getHttpServer())
      .post('/api/v1/auth/request-reset')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ email: testUser.email })
      .expect(200);
    const nobody = await request(app.getHttpServer())
      .post('/api/v1/auth/request-reset')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ email: `nobody_${uniqueId}@example.com` })
      .expect(200);
    expect(nobody.body).toEqual(requested.body);

    // The token is written after the answer has gone.
    const resetToken = await vi.waitFor(async () => {
      const signIn = await prisma.signIn.findUnique({
        where: { email: testUser.email },
        omit: { verificationToken: false, resetToken: false },
      });
      expect(signIn?.resetToken).toMatch(/^[0-9a-f]{64}$/);
      return signIn?.resetToken as string;
    });

    // 2. Reset Password
    const newPassword = 'NewPassword123!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({
        token: resetToken,
        newPassword,
      })
      .expect(200);

    // 3. Try login with old password (should fail)
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({
        identifier: testUser.email,
        password: testUser.password,
      })
      .expect(401);

    // 4. Login with new password
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({
        identifier: testUser.email,
        password: newPassword,
      })
      .expect(200);

    const authCookies = (loginRes.get('Set-Cookie') as string[]) || [];
    expect(authCookies.some((c) => c.includes('access_token'))).toBe(true);
  });
});
