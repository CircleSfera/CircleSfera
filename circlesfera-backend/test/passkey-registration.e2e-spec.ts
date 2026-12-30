import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ExpiredPasskeyChallengesService } from '../src/auth/passkey/expired-passkey-challenges.service.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Registering a passkey against the real server, database and Redis: a
// challenge is answered only while its own row is there. One whose row is
// gone (taken, or expired and deleted by the nightly job) and one held
// only in the account's old single slot (User.currentChallenge) are
// refused, and no passkey is stored for them.
describe('Passkey registration (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let cookies: string[];
  let owner: { userId: string; signInId: string };

  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };
  // The refusal of a challenge with no row: taken, expired, never issued.
  const CHALLENGE_GONE = 'Challenge not found or already consumed';
  const id = uniqueSuffix();
  const account = {
    email: `pk_register_${id}@example.com`,
    password: 'Password123!',
    username: `pk_register_${id}`,
    dateOfBirth: '1990-01-15',
  };

  const post = (path: string) =>
    request(app.getHttpServer())
      .post(`/api/v1/auth/passkey/${path}`)
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken);
  const registerOptions = async (): Promise<string> => {
    const res = await post('register-options')
      .send({ currentPassword: account.password })
      .expect(201);
    return res.body.challenge as string;
  };
  const passkeysOfTheSignIn = () =>
    prisma.passkey.findMany({
      where: { signInId: owner.signInId },
      select: { credentialID: true },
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

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    const csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(account)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: account.email, password: account.password })
      .expect(200);
    cookies = [
      csrfCookie,
      ...((login.get('Set-Cookie') as string[]) || []).map(
        (c) => c.split(';')[0],
      ),
    ];
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    owner = { userId: signIn.userId, signInId: signIn.id };
  });

  // Each test starts with a sign-in that has no passkey, whatever the last
  // one left.
  afterEach(async () => {
    await prisma.passkey.deleteMany({ where: { signInId: owner.signInId } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('registers a passkey that then signs in, and keeps its challenge nowhere else', async () => {
    const passkey = softwarePasskey();
    const challenge = await registerOptions();
    // Its own row, for this sign-in, asking for user verification.
    await expect(
      prisma.passkeyChallenge.findUnique({
        where: { challenge },
        select: { userId: true, signInId: true, scope: true },
      }),
    ).resolves.toEqual({ ...owner, scope: 'REGISTRATION:SENSITIVE' });
    // Not in the account's old slot.
    const slot = await prisma.user.findUniqueOrThrow({
      where: { id: owner.userId },
      select: { currentChallenge: true },
    });
    expect(slot.currentChallenge).toBeNull();

    const res = await post('register-verify')
      .send({ registrationResponse: passkey.register(challenge, rp) })
      .expect(201);

    expect(res.body).toEqual({ verified: true, userVerified: true });
    await expect(passkeysOfTheSignIn()).resolves.toEqual([
      { credentialID: passkey.id },
    ]);
    await expect(
      prisma.passkeyChallenge.count({ where: { challenge } }),
    ).resolves.toBe(0);

    // The passkey stored signs in.
    const options = await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .send({ email: account.email })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-verify')
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .send({
        email: account.email,
        authenticationResponse: passkey.answer(
          options.body.challenge as string,
          rp,
        ),
      })
      .expect(200);
  });

  it('takes a challenge once when several answers to it arrive together', async () => {
    const passkey = softwarePasskey();
    const challenge = await registerOptions();
    const answer = passkey.register(challenge, rp);

    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        post('register-verify').send({ registrationResponse: answer }),
      ),
    );

    // One stores the passkey; the others are refused as late, never a 500.
    expect(answers.map(({ status }) => status).sort()).toEqual([
      201, 400, 400, 400,
    ]);
    for (const refused of answers.filter(({ status }) => status === 400)) {
      expect(refused.body.message).toBe(CHALLENGE_GONE);
    }
    await expect(passkeysOfTheSignIn()).resolves.toEqual([
      { credentialID: passkey.id },
    ]);
  });

  it('refuses a challenge whose row expired and was deleted by the nightly job', async () => {
    const challenge = await registerOptions();
    await prisma.passkeyChallenge.update({
      where: { challenge },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await app.get(ExpiredPasskeyChallengesService).deleteExpired();
    await expect(
      prisma.passkeyChallenge.count({ where: { challenge } }),
    ).resolves.toBe(0);

    // Answered without user verification, which the sensitive
    // registration it was issued for requires.
    const res = await post('register-verify').send({
      registrationResponse: softwarePasskey().register(challenge, rp, {
        userVerified: false,
      }),
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(CHALLENGE_GONE);
    await expect(passkeysOfTheSignIn()).resolves.toEqual([]);
  });

  it("refuses a challenge held only in the account's old single slot", async () => {
    // What an older release left in the slot.
    const challenge = `slot-only-${id}`;
    await prisma.user.update({
      where: { id: owner.userId },
      data: { currentChallenge: challenge },
    });

    const res = await post('register-verify').send({
      registrationResponse: softwarePasskey().register(challenge, rp),
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(CHALLENGE_GONE);
    await expect(passkeysOfTheSignIn()).resolves.toEqual([]);
  });
});
