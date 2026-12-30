import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PASSKEY_SIGN_IN_REFUSED } from '../src/auth/passkey/passkey.service.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Signing in with a passkey, against the real API and its real WebAuthn
// verification, with a passkey held in memory: nobody is named to sign in,
// the passkey says whose it is, and nothing in the answers tells who has an
// account or a passkey.
describe('Passkey sign-in (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const id = uniqueSuffix();
  const account = {
    email: `pk_signin_${id}@example.com`,
    password: 'Password123!',
    username: `pk_signin_${id}`,
    dateOfBirth: '1990-01-15',
  };
  const passkey = softwarePasskey();
  // The defaults of a server with no WEBAUTHN_* set (passkey.config.ts).
  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };

  const loginOptions = (body: object = {}) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .send(body);
  const loginVerify = (authenticationResponse: object, body: object = {}) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-verify')
      .send({ ...body, authenticationResponse });
  const signInChallenge = async () =>
    (await loginOptions().expect(201)).body.challenge as string;

  // The answer with what changes on every call left out: the moment, the
  // request's correlation id and the challenge.
  const answerOf = (res: request.Response) => {
    const {
      timestamp: _moment,
      correlationId: _request,
      challenge: _challenge,
      ...body
    } = res.body as Record<string, unknown>;
    return { status: res.status, body };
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
    await prisma.user.deleteMany({ where: { email: account.email } });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    const csrfToken = csrfRes.body.csrfToken as string;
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

    // The passkey, as a registration would have stored it.
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    await prisma.passkey.create({
      data: {
        userId: signIn.userId,
        signInId: signIn.id,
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

  // An email is accepted, so an app that sends one can sign in, and not read.
  it('offers the same options whatever email is sent, naming no credential', async () => {
    const options = await loginOptions();

    expect(answerOf(options)).toEqual({
      status: 201,
      body: {
        rpId: rp.rpID,
        timeout: expect.any(Number),
        userVerification: 'required',
      },
    });
    for (const email of [
      account.email,
      account.username,
      `pk_nobody_${id}@example.com`,
    ]) {
      expect(answerOf(await loginOptions({ email }))).toEqual(
        answerOf(options),
      );
    }
  });

  it('signs in with the passkey, naming nobody', async () => {
    const res = await loginVerify(
      passkey.answer(await signInChallenge(), rp),
    ).expect(200);

    expect(res.body).toEqual({ message: 'Passkey login successful' });
    const cookies = (res.get('Set-Cookie') as string[]) || [];
    expect(cookies.some((c) => c.startsWith('access_token='))).toBe(true);
  });

  it('signs in for an app that sends the email too', async () => {
    const email = account.email;
    const options = await loginOptions({ email }).expect(201);

    await loginVerify(passkey.answer(options.body.challenge, rp), {
      email,
    }).expect(200);
  });

  // The queries the database is sent while a request runs, each as the
  // tables it reads, in the order sent: caught where the app hands them to
  // the pg pool, so relation loads Prisma adds are counted too.
  const queriesSentBy = async (run: () => Promise<unknown>) => {
    const sent = vi.spyOn(pg.Pool.prototype, 'query');
    try {
      await run();
      return sent.mock.calls
        .map(([query]) =>
          typeof query === 'string' ? query : (query as { text: string }).text,
        )
        .map((sql) =>
          [...sql.matchAll(/(?:FROM|JOIN)\s+"public"\."(\w+)"/g)]
            .map(([, table]) => table)
            .join(' + '),
        )
        .filter((tables) => /sign_ins|profiles|passkeys|users/.test(tables))
        .sort();
    } finally {
      sent.mockRestore();
    }
  };

  it('reads no account for options, and the same to refuse a forged answer as one of nobody', async () => {
    expect(await queriesSentBy(() => loginOptions().expect(201))).toEqual([]);

    const forNobody = softwarePasskey().answer(await signInChallenge(), rp);
    const refusedNobody = await queriesSentBy(() =>
      loginVerify(forNobody).expect(400),
    );
    // The account's credential id, signed by someone without its key.
    const forged = softwarePasskey().answer(
      await signInChallenge(),
      rp,
      passkey.id,
    );
    const refusedForged = await queriesSentBy(() =>
      loginVerify(forged).expect(400),
    );
    expect(refusedNobody).toEqual(['passkeys']);
    expect(refusedForged).toEqual(refusedNobody);
  });

  it('keeps no challenge in a row, and takes each one once', async () => {
    const challenge = await signInChallenge();

    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { userId: true },
    });
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: signIn.userId },
      omit: { currentChallenge: false },
    });
    expect(user.currentChallenge).toBeNull();
    expect(
      await prisma.passkeyChallenge.count({ where: { userId: signIn.userId } }),
    ).toBe(0);

    const answer = passkey.answer(challenge, rp);
    await loginVerify(answer).expect(200);
    const replayed = await loginVerify(answer).expect(400);
    expect(replayed.body.message).toBe(PASSKEY_SIGN_IN_REFUSED);
  });

  it('refuses a passkey nobody has exactly as a forged answer', async () => {
    const unknown = await loginVerify(
      softwarePasskey().answer(await signInChallenge(), rp),
    );
    const forged = await loginVerify(
      softwarePasskey().answer(await signInChallenge(), rp, passkey.id),
    );

    expect(answerOf(forged)).toEqual(answerOf(unknown));
    expect(answerOf(unknown)).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        path: '/api/v1/auth/passkey/login-verify',
        message: PASSKEY_SIGN_IN_REFUSED,
        errorCode: 'PASSKEY_REFUSED',
        details: null,
      },
    });
  });
});
