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
// verification, with a passkey held in memory: it works by email and by a
// username in any case, and nothing in the answers tells an identifier that
// names nobody from one with an account.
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
  const nobody = `pk_nobody_${id}@example.com`;
  const passkey = softwarePasskey();
  // The defaults of a server with no WEBAUTHN_* set (passkey.config.ts).
  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };

  const loginOptions = (email: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-options')
      .send({ email });
  const loginVerify = (email: string, authenticationResponse: object) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/passkey/login-verify')
      .send({ email, authenticationResponse });

  // The answer with what changes on every call left out: the moment, the
  // request's correlation id, the challenge, and of the credentials offered,
  // which vary in number, id and transports as real ones do, their fields.
  const shapeOf = (res: request.Response) => {
    const {
      timestamp: _moment,
      correlationId: _request,
      ...body
    } = res.body as Record<string, unknown>;
    return {
      status: res.status,
      body: {
        ...body,
        ...(typeof body.challenge === 'string' && { challenge: 'string' }),
        ...(Array.isArray(body.allowCredentials) && {
          allowCredentials: [
            ...new Set(
              (body.allowCredentials as Record<string, unknown>[]).map(
                (credential) => Object.keys(credential).sort().join(),
              ),
            ),
          ],
        }),
      },
    };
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

  it('offers options of one shape for an identifier with an account and one without', async () => {
    const known = await loginOptions(account.email);
    const unknown = await loginOptions(nobody);

    expect(known.status).toBe(201);
    expect(shapeOf(unknown)).toEqual(shapeOf(known));
    // The account's passkey is offered by id; nobody's decoy is the same
    // every time.
    expect(known.body.allowCredentials).toEqual([
      { id: passkey.id, type: 'public-key', transports: ['internal'] },
    ]);
    expect((await loginOptions(nobody)).body.allowCredentials).toEqual(
      unknown.body.allowCredentials,
    );
  });

  // Everything in the options but the challenge: what tells two answers
  // apart when the same identifier is spelt two ways.
  const offeredTo = async (identifier: string) => {
    const res = await loginOptions(identifier);
    const { challenge, ...rest } = res.body as Record<string, unknown>;
    expect(typeof challenge).toBe('string');
    return { status: res.status, ...rest };
  };

  it('answers every spelling of an account alike, as every spelling of nobody', async () => {
    const account_ = await offeredTo(account.email);
    for (const spelling of [
      account.email.toUpperCase(),
      `  ${account.email} `,
      account.username,
      account.username.toUpperCase(),
      ` ${account.username}`,
    ]) {
      expect(await offeredTo(spelling)).toEqual(account_);
    }

    const nobody_ = await offeredTo(nobody);
    for (const spelling of [nobody.toUpperCase(), `  ${nobody} `]) {
      expect(await offeredTo(spelling)).toEqual(nobody_);
    }
    expect(nobody_).not.toEqual(account_);
  });

  it('signs in with the passkey, by email', async () => {
    const options = await loginOptions(account.email).expect(201);

    const res = await loginVerify(
      account.email,
      passkey.answer(options.body.challenge, rp),
    ).expect(200);

    expect(res.body).toEqual({ message: 'Passkey login successful' });
    const cookies = (res.get('Set-Cookie') as string[]) || [];
    expect(cookies.some((c) => c.startsWith('access_token='))).toBe(true);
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

  it('sends the database the same queries for an account as for nobody', async () => {
    const forAccount = await queriesSentBy(() =>
      loginOptions(account.email).expect(201),
    );
    const forNobody = await queriesSentBy(() =>
      loginOptions(nobody).expect(201),
    );
    expect(forNobody).toEqual(forAccount);

    // Refusals: nobody answering with its decoy, the account with a passkey
    // that is not its own.
    const decoy = await loginOptions(nobody).expect(201);
    const refusedNobody = await queriesSentBy(() =>
      loginVerify(
        nobody,
        softwarePasskey().answer(
          decoy.body.challenge,
          rp,
          decoy.body.allowCredentials[0].id,
        ),
      ).expect(400),
    );
    const issued = await loginOptions(account.email).expect(201);
    const refusedAccount = await queriesSentBy(() =>
      loginVerify(
        account.email,
        softwarePasskey().answer(issued.body.challenge, rp),
      ).expect(400),
    );
    expect(refusedNobody).toEqual(refusedAccount);
    // The email, the username exactly and in any case, then the sign-in and
    // its passkeys by id: one query each, nothing loaded behind them.
    const lookup = ['passkeys', 'profiles', 'profiles', 'sign_ins', 'sign_ins'];
    expect(forAccount).toEqual(lookup);
    expect(refusedAccount).toEqual(lookup);
  });

  it('keeps no challenge in a row, and takes each one once', async () => {
    const options = await loginOptions(account.email).expect(201);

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

    const answer = passkey.answer(options.body.challenge, rp);
    await loginVerify(account.email, answer).expect(200);
    const replayed = await loginVerify(account.email, answer).expect(400);
    expect(replayed.body.message).toBe(PASSKEY_SIGN_IN_REFUSED);
  });

  it('refuses the account an answer to a challenge issued for nobody', async () => {
    const decoy = await loginOptions(nobody).expect(201);

    const res = await loginVerify(
      account.email,
      passkey.answer(decoy.body.challenge, rp),
    ).expect(400);

    expect(res.body.message).toBe(PASSKEY_SIGN_IN_REFUSED);
  });

  it('signs in with the passkey by the username in another case', async () => {
    const shouted = account.username.toUpperCase();
    const options = await loginOptions(shouted).expect(201);
    expect(options.body.allowCredentials).toEqual([
      expect.objectContaining({ id: passkey.id }),
    ]);

    await loginVerify(
      shouted,
      passkey.answer(options.body.challenge, rp),
    ).expect(200);
  });

  it('refuses an identifier that names nobody exactly as a passkey that is not of the account', async () => {
    const decoy = await loginOptions(nobody).expect(201);
    const unknown = await loginVerify(
      nobody,
      passkey.answer(
        decoy.body.challenge,
        rp,
        decoy.body.allowCredentials[0].id,
      ),
    );

    const issued = await loginOptions(account.email).expect(201);
    const foreign = await loginVerify(
      account.email,
      softwarePasskey().answer(issued.body.challenge, rp),
    );

    // Its own credential id, signed by someone without its key.
    const again = await loginOptions(account.email).expect(201);
    const forged = await loginVerify(
      account.email,
      softwarePasskey().answer(again.body.challenge, rp, passkey.id),
    );

    expect(shapeOf(unknown)).toEqual(shapeOf(foreign));
    expect(shapeOf(forged)).toEqual(shapeOf(foreign));
    expect(shapeOf(unknown)).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        path: '/api/v1/auth/passkey/login-verify',
        message: PASSKEY_SIGN_IN_REFUSED,
        errorCode: 'HTTP_EXCEPTION',
        details: null,
      },
    });
  });
});
