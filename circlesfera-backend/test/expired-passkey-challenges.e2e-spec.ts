import type { INestApplication } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  EXPIRED_CHALLENGES_RUN_MARK,
  ExpiredPasskeyChallengesService,
  RELEASE_RUN_MARK_SCRIPT,
} from '../src/auth/passkey/expired-passkey-challenges.service.js';
import { REDIS_CLIENT } from '../src/common/redis/redis.module.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// The nightly deletion of expired passkey challenges, against the real
// database: what expired goes, in batches; a challenge still running and
// the account's passkeys stay.
describe('Expired passkey challenges (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const id = uniqueSuffix();
  const account = {
    email: `pk_expired_${id}@example.com`,
    password: 'Password123!',
    username: `pk_expired_${id}`,
    dateOfBirth: '1990-01-15',
  };
  const passkey = softwarePasskey();
  let owner: { userId: string; signInId: string };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    const csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfRes.body.csrfToken as string)
      .send(account)
      .expect(201);
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    owner = { userId: signIn.userId, signInId: signIn.id };
    await prisma.passkey.create({
      data: {
        ...owner,
        credentialID: passkey.id,
        publicKey: passkey.publicKey,
        counter: BigInt(0),
        transports: ['internal'],
      },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('is scheduled with the app, every night', () => {
    const jobs = [...app.get(SchedulerRegistry).getCronJobs().values()];

    expect(jobs.map((job) => job.cronTime.source)).toContain('45 3 * * *');
  });

  // The e2e setup keeps every job registered and stopped, so that no job
  // wakes in the middle of a spec.
  it('runs no scheduled job on its own clock in these specs', () => {
    const jobs = [...app.get(SchedulerRegistry).getCronJobs().values()];

    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.filter((job) => job.isActive)).toEqual([]);
  });

  it('deletes every expired challenge, in batches, and nothing else', async () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    const challenge = (name: string, scope: string, expiresAt: Date) => ({
      ...owner,
      scope,
      challenge: `${name}-${id}`,
      expiresAt,
    });
    await prisma.passkeyChallenge.createMany({
      data: [
        challenge('old-sign-in-1', 'AUTHENTICATION', at(-60 * 24 * 30)),
        challenge('old-sign-in-2', 'AUTHENTICATION:SENSITIVE', at(-10)),
        challenge('left-registration', 'REGISTRATION', at(-1)),
        challenge('running-registration', 'REGISTRATION', at(4)),
        challenge('running-sensitive', 'REGISTRATION:SENSITIVE', at(1)),
      ],
    });

    // Batches of 2: more than one statement for these three alone.
    const deleted = await app
      .get(ExpiredPasskeyChallengesService)
      .deleteExpired(2);

    const left = await prisma.passkeyChallenge.findMany({
      where: { userId: owner.userId },
      select: { challenge: true },
      orderBy: { challenge: 'asc' },
    });
    expect(left.map(({ challenge: c }) => c)).toEqual([
      `running-registration-${id}`,
      `running-sensitive-${id}`,
    ]);
    // Others' expired challenges in this database go too.
    expect(deleted).toBeGreaterThanOrEqual(3);
    await expect(
      prisma.passkey.count({ where: { signInId: owner.signInId } }),
    ).resolves.toBe(1);
  });

  it('leaves the mark of a run that took it after its own ran out', async () => {
    const redis = app.get<Redis>(REDIS_CLIENT);
    const service = app.get(ExpiredPasskeyChallengesService);
    const set = redis.set.bind(redis) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    // As the run takes its mark, the mark runs out at once and another run
    // takes it, in Redis itself, before this run goes on deleting.
    const taking = vi.spyOn(redis, 'set').mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      const taken = await set(...args);
      await redis.pexpire(EXPIRED_CHALLENGES_RUN_MARK, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await expect(
        set(EXPIRED_CHALLENGES_RUN_MARK, 'another-run', 'EX', 60, 'NX'),
      ).resolves.toBe('OK');
      return taken;
    }) as never);

    try {
      await service.deleteExpired();

      // The run freed nothing: the other run still holds the mark, and a
      // third waits for it.
      await expect(redis.get(EXPIRED_CHALLENGES_RUN_MARK)).resolves.toBe(
        'another-run',
      );
      await expect(service.deleteExpired()).resolves.toBe(0);
    } finally {
      taking.mockRestore();
      await redis.del(EXPIRED_CHALLENGES_RUN_MARK);
    }
  });

  it('frees its own run mark in Redis, and never the mark of another run', async () => {
    const redis = app.get<Redis>(REDIS_CLIENT);

    await app.get(ExpiredPasskeyChallengesService).deleteExpired();
    await expect(redis.exists(EXPIRED_CHALLENGES_RUN_MARK)).resolves.toBe(0);

    // The release script, as a run whose mark another run now holds.
    await redis.set(EXPIRED_CHALLENGES_RUN_MARK, 'another-run', 'EX', 60);
    await expect(
      redis.eval(
        RELEASE_RUN_MARK_SCRIPT,
        1,
        EXPIRED_CHALLENGES_RUN_MARK,
        'this-run',
      ),
    ).resolves.toBe(0);
    await expect(redis.get(EXPIRED_CHALLENGES_RUN_MARK)).resolves.toBe(
      'another-run',
    );
    await expect(
      redis.eval(
        RELEASE_RUN_MARK_SCRIPT,
        1,
        EXPIRED_CHALLENGES_RUN_MARK,
        'another-run',
      ),
    ).resolves.toBe(1);
    await expect(redis.exists(EXPIRED_CHALLENGES_RUN_MARK)).resolves.toBe(0);
  });
});
