import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Changing the password from the settings, against the real database: the
// sign-in of the session gets the new password, its other sessions are
// closed, and the session that asks and those of the person's other
// sign-ins stay open.
describe('Change password (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;
  let userId: string;
  let signInId: string;

  const id = uniqueSuffix();
  const account = {
    email: `chpw_${id}@example.com`,
    password: 'Password123!',
    username: `chpw_${id}`,
    dateOfBirth: '1990-01-15',
  };
  const otherSignInEmail = `chpw_own_${id}@example.com`;
  const newPassword = 'Another-Pass-9876';

  const cookiesOf = (res: request.Response) =>
    ((res.get('Set-Cookie') as string[]) || []).map((c) => c.split(';')[0]);

  const login = (password: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: account.email, password });

  const refresh = (cookies: string[]) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', [csrfCookie, ...cookies.filter(isRefresh)])
      .set('x-csrf-token', csrfToken)
      .send({});

  const isRefresh = (c: string) => c.startsWith('refresh_token=');

  const changePassword = (cookies: string[], body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Cookie', [csrfCookie, ...cookies])
      .set('x-csrf-token', csrfToken)
      .send(body);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: account.email } });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(account)
      .expect(201);
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    userId = signIn.userId;
    signInId = signIn.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('changes the password, keeps the session that asked, and closes only the other sessions of its sign-in', async () => {
    const here = cookiesOf(await login(account.password).expect(200));
    const elsewhere = cookiesOf(await login(account.password).expect(200));

    // Another sign-in of the same person, with a session of its own, and a
    // token stored before tokens named their sign-in.
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const otherSignIn = await prisma.signIn.create({
      data: { userId, email: otherSignInEmail, password: 'not-a-hash' },
      select: { id: true },
    });
    await prisma.refreshToken.createMany({
      data: [
        {
          token: `other-sign-in-${id}`,
          userId,
          signInId: otherSignIn.id,
          familyId: `other-sign-in-family-${id}`,
          expiresAt,
        },
        {
          token: `no-sign-in-${id}`,
          userId,
          signInId: null,
          familyId: `no-sign-in-family-${id}`,
          expiresAt,
        },
      ],
    });

    // A wrong current password changes nothing.
    const wrong = await changePassword(here, {
      currentPassword: 'Not-the-password-1',
      newPassword,
    }).expect(401);
    expect(wrong.body.errorCode).toBe('CURRENT_PASSWORD_INCORRECT');

    // Nor does the current password as the new one.
    const same = await changePassword(here, {
      currentPassword: account.password,
      newPassword: account.password,
    }).expect(400);
    expect(same.body.errorCode).toBe('PASSWORD_UNCHANGED');

    await changePassword(here, {
      currentPassword: account.password,
      newPassword: 'short',
    }).expect(400);
    await refresh(elsewhere).expect(200);

    const changed = await changePassword(here, {
      currentPassword: account.password,
      newPassword,
    }).expect(200);
    expect(changed.body).toEqual({ message: 'Password changed' });

    // Only the session that asked is left for this sign-in: the other one's
    // tokens are gone, whatever the refresh grace window would answer.
    const families = await prisma.refreshToken.findMany({
      where: { signInId },
      distinct: ['familyId'],
      select: { familyId: true },
    });
    expect(families).toHaveLength(1);

    // The old password no longer signs in; the new one does.
    await login(account.password).expect(401);
    await login(newPassword).expect(200);

    // The session that asked renews; the other one of this sign-in is gone.
    await refresh(here).expect(200);
    await refresh(elsewhere).expect(401);

    // The other sign-in's session stays; the token naming no sign-in goes.
    const left = await prisma.refreshToken.findMany({
      where: {
        userId,
        token: { in: [`other-sign-in-${id}`, `no-sign-in-${id}`] },
      },
      select: { token: true },
    });
    expect(left.map((t) => t.token)).toEqual([`other-sign-in-${id}`]);

    // Only this sign-in's password changed.
    const otherAfter = await prisma.signIn.findUniqueOrThrow({
      where: { id: otherSignIn.id },
      select: { password: true },
    });
    expect(otherAfter.password).toBe('not-a-hash');
    const mine = await prisma.signIn.findUniqueOrThrow({
      where: { id: signInId },
      select: { password: true },
    });
    expect(mine.password).toMatch(/^\$argon2id\$/);
  });

  it('refuses without a session', async () => {
    await changePassword([], {
      currentPassword: newPassword,
      newPassword: 'Yet-another-pass-1',
    }).expect(401);
  });
});
