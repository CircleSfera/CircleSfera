import { LEGAL_TEXTS_VERSION } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// The notice that the Privacy Policy and the Terms changed: a new account
// starts at the texts in force, an older one is told once, and saying it was
// seen needs a session and can be said twice.
describe('Legal texts notice (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;

  const id = uniqueSuffix();
  const person = {
    email: `legal_notice_${id}@example.com`,
    password: 'violet-harbour-lantern-42',
    username: `legal_notice_${id}`,
    dateOfBirth: '1990-01-15',
  };

  const sessionCookies = (res: request.Response) =>
    ((res.get('Set-Cookie') as string[]) || []).map((c) => c.split(';')[0]);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: person.email } });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';
  });

  afterAll(async () => {
    try {
      await prisma?.user.deleteMany({ where: { email: person.email } });
    } finally {
      await app?.close();
    }
  });

  it('a new account starts at the texts in force, and an older one is told once', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(person)
      .expect(201);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: person.email, password: person.password })
      .expect(200);
    const cookies = [csrfCookie, ...sessionCookies(login)];
    const seenVersion = async () =>
      (
        await request(app.getHttpServer())
          .get('/api/v1/profiles/me')
          .set('Cookie', cookies)
          .expect(200)
      ).body.user.legalNoticeSeenVersion;

    expect(await seenVersion()).toBe(LEGAL_TEXTS_VERSION);

    // An account from before the notice: never told.
    await prisma.user.update({
      where: { email: person.email },
      data: { legalNoticeSeenVersion: null },
    });
    expect(await seenVersion()).toBeNull();

    for (let i = 0; i < 2; i++) {
      const seen = await request(app.getHttpServer())
        .post('/api/v1/users/me/legal-notice-seen')
        .set('Cookie', cookies)
        .set('x-csrf-token', csrfToken)
        .expect(200);
      expect(seen.body).toEqual({
        legalNoticeSeenVersion: LEGAL_TEXTS_VERSION,
      });
    }
    expect(await seenVersion()).toBe(LEGAL_TEXTS_VERSION);
  });

  // The CSRF token is asked in main.ts, which this app does not run: that
  // the route is not exempt is proven in csrf.config.spec.ts.
  it('saying the notice was seen needs a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .expect(401);
  });
});
