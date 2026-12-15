import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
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
    // What the app reads of the notice seen: the version alone, which app
    // bundles from before revisions compare, and the value as recorded.
    const seenNotice = async () => {
      const { user } = (
        await request(app.getHttpServer())
          .get('/api/v1/profiles/me')
          .set('Cookie', cookies)
          .expect(200)
      ).body;
      return {
        legalNoticeSeenVersion: user.legalNoticeSeenVersion,
        legalNoticeSeen: user.legalNoticeSeen,
      };
    };
    const recorded = async () =>
      (
        await prisma.user.findUniqueOrThrow({
          where: { email: person.email },
          select: { legalNoticeSeenVersion: true },
        })
      ).legalNoticeSeenVersion;
    const inForce = {
      legalNoticeSeenVersion: '2026-12-27',
      legalNoticeSeen: '2026-12-27#2',
    };

    expect(LEGAL_NOTICE_SEEN).toBe('2026-12-27#2');
    expect(await recorded()).toBe(LEGAL_NOTICE_SEEN);
    expect(await seenNotice()).toEqual(inForce);

    // An account told of the version before revisions: both say it.
    await prisma.user.update({
      where: { email: person.email },
      data: { legalNoticeSeenVersion: '2026-12-05' },
    });
    expect(await seenNotice()).toEqual({
      legalNoticeSeenVersion: '2026-12-05',
      legalNoticeSeen: '2026-12-05',
    });

    // An account from before the notice: never told.
    await prisma.user.update({
      where: { email: person.email },
      data: { legalNoticeSeenVersion: null },
    });
    expect(await seenNotice()).toEqual({
      legalNoticeSeenVersion: null,
      legalNoticeSeen: null,
    });

    // An app bundle from before revisions says nothing of which notice it
    // showed: only the version is recorded, so the app of today still tells
    // the revision.
    const firstWords = await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .expect(200);
    expect(firstWords.body).toEqual({
      legalNoticeSeenVersion: '2026-12-27',
      legalNoticeSeen: '2026-12-27',
    });
    expect(await recorded()).toBe('2026-12-27');

    for (let i = 0; i < 2; i++) {
      const seen = await request(app.getHttpServer())
        .post('/api/v1/users/me/legal-notice-seen')
        .set('Cookie', cookies)
        .set('x-csrf-token', csrfToken)
        .send({ seen: LEGAL_NOTICE_SEEN })
        .expect(200);
      expect(seen.body).toEqual(inForce);
    }
    // The column keeps the whole value.
    expect(await recorded()).toBe(LEGAL_NOTICE_SEEN);
    expect(await seenNotice()).toEqual(inForce);

    // An old app bundle open elsewhere says nothing after that: the revision
    // already acknowledged stays, so the app of today does not tell it again.
    const oldTab = await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .expect(200);
    expect(oldTab.body).toEqual(inForce);
    expect(await recorded()).toBe(LEGAL_NOTICE_SEEN);

    // Told only of an earlier version, the old app bundle records this one.
    await prisma.user.update({
      where: { email: person.email },
      data: { legalNoticeSeenVersion: '2026-12-05' },
    });
    await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .expect(200);
    expect(await recorded()).toBe('2026-12-27');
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
