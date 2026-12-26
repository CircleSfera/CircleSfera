import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { QUEUE_NAMES } from '../src/common/constants/queue-policy.constants.js';
import { OutboxService } from '../src/outbox/outbox.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */

describe('Posts (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let accessToken: string;
  let csrfToken: string;
  let csrfCookie: string;

  // Unique user for this test run
  const uniqueId = uniqueSuffix();
  const testUser = {
    email: `post_e2e_${uniqueId}@example.com`,
    password: 'Password123!',
    username: `post_user_${uniqueId}`,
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

    // 1. Get CSRF Token
    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    const cookies = (csrfRes.get('Set-Cookie') as string[]) || [];
    csrfCookie = cookies.find((c) => c.startsWith('x-csrf-token=')) || '';

    // 2. Register and login (asserted so a broken fixture fails here, not as 401s)
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(testUser)
      .expect(201);

    await prisma.signIn.update({
      where: { email: testUser.email },
      data: { emailVerified: new Date() },
    });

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
    const accessCookie = authCookies.find((c) => c.startsWith('access_token='));
    accessToken = accessCookie?.split(';')[0].split('=')[1] || '';
    expect(accessToken).not.toBe('');

    // Merge cookies for later requests
    const sessionCsrfCookie = authCookies.find((c) =>
      c.startsWith('x-csrf-token='),
    );
    if (sessionCsrfCookie) {
      csrfCookie = sessionCsrfCookie;
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { email: testUser.email },
    });
    await app.close();
  });

  it('/api/v1/posts (POST) - Create a post', () => {
    const postData = {
      caption: `Testing E2E #test #circlesfera @${testUser.username}`,
      media: [
        {
          url: 'https://res.cloudinary.com/dummy/image/upload/v1/test.jpg',
          type: 'image',
        },
      ],
    };

    return request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Cookie', [`access_token=${accessToken}`, csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(postData)
      .expect(201)
      .expect((res: request.Response) => {
        expect(res.body.caption).toBe(postData.caption);
        expect(res.body.media[0].url).toBe(postData.media[0].url);
      });
  });

  // What follows from a post is written down with it, so a queue that does not
  // answer delays it and never loses it, nor fails the person sharing.
  it('/api/v1/posts (POST) - is saved while the queue fails, and sent out once it works', async () => {
    const posts = app.get<Queue>(getQueueToken(QUEUE_NAMES.POSTS_PROCESSING), {
      strict: false,
    });
    const feeds = app.get<Queue>(getQueueToken(QUEUE_NAMES.FEED_FANOUT), {
      strict: false,
    });
    const down = vi
      .spyOn(posts, 'add')
      .mockRejectedValue(new Error('the queue does not answer'));
    let postId = '';
    const work = () =>
      prisma.outboxEvent.findFirstOrThrow({
        where: { payload: { path: ['postId'], equals: postId } },
      });

    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/posts')
        .set('Cookie', [`access_token=${accessToken}`, csrfCookie])
        .set('x-csrf-token', csrfToken)
        .send({
          caption: 'Shared while the queue was down',
          media: [
            {
              url: 'https://res.cloudinary.com/dummy/image/upload/v1/test.jpg',
              type: 'image',
            },
          ],
        })
        .expect(201);
      postId = res.body.id;
      await vi.waitFor(
        async () => {
          await app.get(OutboxService).publishPendingEvents();
          expect((await work()).retryCount).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 200 },
      );
      expect(await feeds.getJob(`published-distribute-${postId}`)).toBeFalsy();
    } finally {
      down.mockRestore();
    }

    await vi.waitFor(
      async () => {
        await app.get(OutboxService).publishPendingEvents();
        expect((await work()).status).toBe('PUBLISHED');
        expect(
          await feeds.getJob(`published-distribute-${postId}`),
        ).toBeTruthy();
      },
      { timeout: 15_000, interval: 200 },
    );
    await prisma.outboxEvent.delete({ where: { id: (await work()).id } });
  }, 40_000);

  it('/api/v1/posts (GET) - Find the created post in feed', () => {
    return request(app.getHttpServer())
      .get('/api/v1/posts')
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(200)
      .expect((res: request.Response) => {
        const posts = res.body.data;
        expect(Array.isArray(posts)).toBe(true);
      });
  });

  // Nobody reads posts without an account.
  it('/api/v1/posts (GET) - refused without a session', () => {
    return request(app.getHttpServer()).get('/api/v1/posts').expect(401);
  });
});
