import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Founding creators are retired (BD-034, owner decision 2026-12-04:
// CircleSfera never recruits creators). None of their routes is served any
// more: a signed-in person asking for them, or anyone asking for the staff
// queue, is told the address does not exist, not that they lack access.
describe('Founding creators removed (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let cookies: string[];

  const id = uniqueSuffix();
  const person = {
    email: `fcr_${id}@example.com`,
    password: 'Password123!',
    username: `fcr_${id}`,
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
    const csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(person)
      .expect(201);
    cookies = [csrfCookie, ...sessionCookies(res)];
  });

  // The app is closed even when the cleanup fails or setup stopped early.
  afterAll(async () => {
    try {
      if (prisma)
        await prisma.user.deleteMany({ where: { email: person.email } });
    } finally {
      if (app) await app.close();
    }
  });

  it('serves no application or free year to a signed-in person', async () => {
    const server = app.getHttpServer();

    await request(server)
      .get('/api/v1/founding-creators')
      .set('Cookie', cookies)
      .expect(404);
    await request(server)
      .post('/api/v1/founding-creators')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .send({ links: ['https://example.com/work'], city: 'Valencia' })
      .expect(404);
    await request(server)
      .post('/api/v1/founding-creators/free-year')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .send({ accept: true })
      .expect(404);
  });

  it('serves no staff queue nor decision', async () => {
    const server = app.getHttpServer();

    await request(server).get('/api/v1/admin/founding-creators').expect(404);
    await request(server)
      .post('/api/v1/admin/founding-creators/any/decision')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .send({ decision: 'APPROVE' })
      .expect(404);
  });
});
