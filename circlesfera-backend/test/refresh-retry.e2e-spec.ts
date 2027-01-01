import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  AuthSessionsService,
  REFRESH_RETRY_GRACE_MS,
} from '../src/auth/auth-sessions.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// The renewal of a session, against the real database: it locks the
// session's tokens (SELECT ... FOR UPDATE), forgives only the retry of a lost
// answer, and ends the session for anything else.
describe('Refresh retried after a lost answer (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthSessionsService;
  let userId = '';

  const id = uniqueSuffix();
  const account = {
    email: `refresh_${id}@example.com`,
    password: 'Password123!',
    username: `refresh_${id}`,
    dateOfBirth: '1990-01-15',
  };

  // A new session: its first refresh token and its family.
  async function openSession() {
    const { refreshToken } = await auth.generateTokens(userId, account.email);
    const family = await prisma.refreshToken.findFirstOrThrow({
      where: { userId, isRevoked: false },
      orderBy: { createdAt: 'desc' },
      select: { familyId: true },
    });
    return { token: refreshToken, familyId: family.familyId as string };
  }

  const renew = (refreshToken: string, renewalId?: string) =>
    auth.refreshToken({ refreshToken }, {}, renewalId);

  // The session's renewals so far, done long before now.
  const longAgo = (familyId: string) =>
    prisma.refreshToken.updateMany({
      where: { userId, familyId, isRevoked: true },
      data: {
        revokedAt: new Date(Date.now() - REFRESH_RETRY_GRACE_MS - 60_000),
      },
    });

  const change = async (refreshToken: string, sessionId: string) => {
    const { id: profileId } = await prisma.profile.findFirstOrThrow({
      where: { userId },
      select: { id: true },
    });
    return auth.switchSessionProfile(
      { userId, email: account.email, sessionId },
      refreshToken,
      profileId,
    );
  };

  const liveTokens = (familyId: string) =>
    prisma.refreshToken.count({
      where: { userId, familyId, isRevoked: false },
    });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    auth = app.get(AuthSessionsService);
    await prisma.user.deleteMany({ where: { email: account.email } });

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
      .set('x-csrf-token', csrfRes.body.csrfToken)
      .send(account)
      .expect(201);
    userId = (
      await prisma.user.findUniqueOrThrow({
        where: { email: account.email },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('renews as often as answers are lost, until one of them is used', async () => {
    const { token: first, familyId } = await openSession();
    await renew(first); // its answer is "lost": the person still holds `first`
    await renew(first); // and so is this one
    const { refreshToken: arrived } = await renew(first);
    expect(await liveTokens(familyId)).toBe(3);

    // The one that arrived is used: the others are withdrawn with it.
    await renew(arrived);
    expect(await liveTokens(familyId)).toBe(1);

    // From here `first` is plain replay.
    await expect(renew(first)).rejects.toThrow('Refresh token reuse detected');
    expect(
      await prisma.refreshToken.count({ where: { userId, familyId } }),
    ).toBe(0);
  });

  // A renewal the app gave up on may reach the server after its retry, whose
  // answer is the one the app holds.
  it('goes on with the token that arrived when a late renewal comes after it', async () => {
    const { token: first, familyId } = await openSession();
    const { refreshToken: arrived } = await renew(first);
    await renew(first); // the late one: nobody waits for its answer
    // The app renews again minutes later.
    await prisma.refreshToken.updateMany({
      where: { userId, familyId, isRevoked: true },
      data: {
        revokedAt: new Date(Date.now() - REFRESH_RETRY_GRACE_MS - 60_000),
      },
    });

    const next = await renew(arrived);
    expect(next.refreshToken).toBeTruthy();
    expect(await liveTokens(familyId)).toBe(1);
  });

  it('renews again however late when the app says it is the same renewal', async () => {
    const { token: first, familyId } = await openSession();
    const id = randomUUID();
    await renew(first, id); // its answer is lost
    await longAgo(familyId);

    const { refreshToken: arrived } = await renew(first, id);
    expect(await liveTokens(familyId)).toBe(2);
    await renew(arrived, randomUUID());
    expect(await liveTokens(familyId)).toBe(1);
  });

  // The first try waited in a stalled connection and reaches the server once
  // the session went on with the answer to the second.
  it('leaves the session as it is when a renewal arrives late', async () => {
    const { token: first, familyId } = await openSession();
    const id = randomUUID();
    const { refreshToken: second } = await renew(first, id);
    const { refreshToken: third } = await change(second, familyId);
    await longAgo(familyId);
    await expect(renew(first, id)).rejects.toThrow(
      'The session was already renewed',
    );
    const { refreshToken: last } = await renew(third, randomUUID());
    await longAgo(familyId);
    await expect(renew(first, id)).rejects.toThrow(
      'The session was already renewed',
    );

    expect(await liveTokens(familyId)).toBe(1);
    await expect(renew(last, randomUUID())).resolves.toHaveProperty(
      'refreshToken',
    );
  });

  // Whoever copied the token went on with the session while the answer was
  // lost. The person's renewal is refused, and their next one has a new id.
  it('ends a session that someone else went on with at the next renewal', async () => {
    const { token: first, familyId } = await openSession();
    const id = randomUUID();
    await renew(first, id);
    const { refreshToken: stolen } = await renew(first);
    await renew(stolen);

    await expect(renew(first, id)).rejects.toThrow(
      'The session was already renewed',
    );
    await expect(renew(first, randomUUID())).rejects.toThrow(
      'Refresh token reuse detected',
    );
    expect(await liveTokens(familyId)).toBe(0);
  });

  it('ends the session for a replaced token that comes with another id', async () => {
    const { token: first, familyId } = await openSession();
    await renew(first, randomUUID());
    await longAgo(familyId);

    await expect(renew(first, randomUUID())).rejects.toThrow(
      'Refresh token reuse detected',
    );
    expect(await liveTokens(familyId)).toBe(0);
  });

  // The person and a thief both got a token in place of the same one: the
  // second of the two to be used ends the session for both.
  it('ends the session when a second of the tokens issued together is used', async () => {
    const { token: first, familyId } = await openSession();
    const { refreshToken: one } = await renew(first);
    const { refreshToken: other } = await renew(first);
    await renew(other);

    await expect(renew(one)).rejects.toThrow('Refresh token reuse detected');
    expect(
      await prisma.refreshToken.count({ where: { userId, familyId } }),
    ).toBe(0);
  });

  it('ends the session for a replaced token once it changed Profile', async () => {
    const { token: first, familyId } = await openSession();
    const { refreshToken: held } = await renew(first);
    await change(held, familyId);

    await expect(renew(first)).rejects.toThrow('Refresh token reuse detected');
  });

  // Its answer may be lost like any other: until one of the two is used the
  // session goes on with either.
  it.each(['new', 'held'] as const)(
    'withdraws the other token of a change of Profile when the %s one is used',
    async (used) => {
      const { token: held, familyId } = await openSession();
      const { refreshToken: other } = await change(held, familyId);
      expect(await liveTokens(familyId)).toBe(2);

      const [mine, left] = used === 'new' ? [other, held] : [held, other];
      await renew(mine); // its answer is lost
      await renew(mine);
      expect(await liveTokens(familyId)).toBe(2);

      await expect(change(left, familyId)).rejects.toThrow(
        'The session must be renewed first',
      );
      await expect(renew(left)).rejects.toThrow('Refresh token reuse detected');
      expect(await liveTokens(familyId)).toBe(0);
    },
  );

  // A stolen token cannot leave the count of the session by changing Profile.
  it('withdraws what a thief got by changing Profile once the person renews', async () => {
    const { token: first, familyId } = await openSession();
    const { refreshToken: mine } = await renew(first);
    const { refreshToken: stolen } = await renew(first);
    const { refreshToken: hidden } = await change(stolen, familyId);

    await renew(mine);
    await expect(change(hidden, familyId)).rejects.toThrow(
      'The session must be renewed first',
    );
    await expect(renew(hidden)).rejects.toThrow('Refresh token reuse detected');
    expect(await liveTokens(familyId)).toBe(0);
  });

  it('does not open a closed session again by changing Profile', async () => {
    const { token: held, familyId } = await openSession();
    await auth.logout(userId, held);
    await expect(change(held, familyId)).rejects.toThrow(
      'The session must be renewed first',
    );
    expect(await liveTokens(familyId)).toBe(0);
  });

  // Two requests of the same page renewing at once: the second waits for the
  // first and is its retry. Whichever cookie is kept, the session goes on.
  it('goes on with either token of two renewals sent at once', async () => {
    const { token: first, familyId } = await openSession();

    const results = await Promise.allSettled([renew(first), renew(first)]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await liveTokens(familyId)).toBe(2);
    const [kept] = results;
    if (kept.status !== 'fulfilled') throw kept.reason;
    await renew(kept.value.refreshToken);
    expect(await liveTokens(familyId)).toBe(1);
  });

  // Signing out waits for a renewal in progress and deletes the token it
  // wrote. The renewal is held open here, as a slow one would be, while the
  // sign-out starts: before deleteRefreshTokens, the sign-out deleted only
  // the rows it could see when it started, and the new token stayed live.
  it('leaves no token of a session signed out while a renewal holds it', async () => {
    const { token: first, familyId } = await openSession();
    const sent = await prisma.refreshToken.findFirstOrThrow({
      where: { userId, familyId, isRevoked: false },
      select: { id: true, signInId: true },
    });

    let signingOut: Promise<void> | undefined;
    // What a renewal does: lock the token, revoke it, write the next one.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${sent.id} FOR UPDATE`;
      await tx.refreshToken.update({
        where: { id: sent.id },
        data: { isRevoked: true, revokedAt: new Date() },
      });
      await tx.refreshToken.create({
        data: {
          token: `next-${id}-${Date.now()}`,
          userId,
          signInId: sent.signInId,
          familyId,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      signingOut = auth.logout(userId, first);
      // Long enough for the sign-out to reach the lock and wait on it.
      await new Promise((done) => setTimeout(done, 500));
    });
    await signingOut;

    expect(
      await prisma.refreshToken.count({ where: { userId, familyId } }),
    ).toBe(0);
  });

  it('ends the session for a replaced token once the window has passed', async () => {
    const { token: first, familyId } = await openSession();
    await renew(first);
    await prisma.refreshToken.updateMany({
      where: { userId, familyId, isRevoked: true },
      data: {
        revokedAt: new Date(Date.now() - REFRESH_RETRY_GRACE_MS - 60_000),
      },
    });

    await expect(renew(first)).rejects.toThrow('Refresh token reuse detected');
    expect(
      await prisma.refreshToken.count({ where: { userId, familyId } }),
    ).toBe(0);
  });
});
