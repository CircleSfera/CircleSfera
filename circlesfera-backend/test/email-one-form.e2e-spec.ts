import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { emailEquals } from '../src/common/utils/like-filter.util.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// An email has one form: trimmed and in lower case. Sign-up stores it so,
// and every lookup finds it in any case, rows saved with capitals before
// this included. The comparison is an equality, never a LIKE: `_` in an
// email is an underscore. Two rows that hold one email in different cases
// are neither taken for the person who typed it.
describe('One form for every email (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;

  const id = uniqueSuffix();
  const person = (key: string, email: string) => ({
    email,
    password: `Password-${key}-123!`,
    username: `eof_${key}_${id}`,
    dateOfBirth: '1990-01-15',
  });
  // Ana signed up before emails had one form: her rows keep her capitals.
  const ana = person('ana', `ana_${id}@example.com`);
  const anaStored = `Ana_${id}@Example.com`;
  // An email an underscore pattern of another would match.
  const axb = person('axb', `axb${id}@example.com`);
  const aUnderB = person('aub', `a_b${id}@example.com`);
  // Two rows of one email in different cases, from before.
  const twinLower = person('twl', `twin_${id}@example.com`);
  const twinUpper = person('twu', `twinu_${id}@example.com`);
  const twinUpperStored = `Twin_${id}@Example.com`;
  const typedInCaps = person('caps', `  MiXeD_${id}@Example.COM `);
  const nobody = `eof_nobody_${id}@example.com`;
  const racers = [0, 1, 2].map((n) => `race${n}_${id}@example.com`);

  const passkey = softwarePasskey();
  // The defaults of a server with no WEBAUTHN_* set (passkey.config.ts).
  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };

  const everyEmail = [
    ana.email,
    anaStored,
    axb.email,
    aUnderB.email,
    twinLower.email,
    twinUpper.email,
    twinUpperStored,
    `mixed_${id}@example.com`,
    ...racers,
  ];

  const post = (path: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1/auth/${path}`)
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(body);
  const register = (body: object) => post('register', body);
  const login = (identifier: string, password: string) =>
    post('login', { identifier, password });
  const loginOptions = (email: string) =>
    post('passkey/login-options', { email });
  const loginVerify = (email: string, authenticationResponse: object) =>
    post('passkey/login-verify', { email, authenticationResponse });

  // The answer without what changes on every request.
  const answerOf = (res: request.Response) => {
    const {
      timestamp: _moment,
      correlationId: _request,
      ...body
    } = res.body as Record<string, unknown>;
    return { status: res.status, body };
  };

  // Rewrites the email of an account and of its sign-in as an older
  // version stored it: as typed.
  const storeAsTyped = async (email: string, typed: string) => {
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email },
      select: { id: true, userId: true },
    });
    await prisma.signIn.update({
      where: { id: signIn.id },
      data: { email: typed },
    });
    await prisma.user.update({
      where: { id: signIn.userId },
      data: { email: typed },
    });
    return signIn;
  };

  // The SQL sent to the database while a request runs.
  const sqlSentBy = async (run: () => Promise<unknown>) => {
    const sent = vi.spyOn(pg.Pool.prototype, 'query');
    try {
      await run();
      return sent.mock.calls.map(([query]) =>
        typeof query === 'string' ? query : (query as { text: string }).text,
      );
    } finally {
      sent.mockRestore();
    }
  };
  // Of that SQL, the tables each query reads, in order.
  const tablesReadBy = async (run: () => Promise<unknown>) =>
    (await sqlSentBy(run))
      .map((sql) =>
        [...sql.matchAll(/(?:FROM|JOIN)\s+"public"\."(\w+)"/g)]
          .map(([, table]) => table)
          .join(' + '),
      )
      .filter((tables) => /sign_ins|profiles|passkeys|users/.test(tables))
      .sort();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { in: everyEmail } } });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';

    for (const p of [ana, axb, twinLower, twinUpper]) {
      await register(p).expect(201);
    }
    const anasSignIn = await storeAsTyped(ana.email, anaStored);
    await storeAsTyped(twinUpper.email, twinUpperStored);
    // Ana's passkey, as a registration would have stored it.
    await prisma.passkey.create({
      data: {
        userId: anasSignIn.userId,
        signInId: anasSignIn.id,
        credentialID: passkey.id,
        publicKey: passkey.publicKey,
        counter: BigInt(0),
        transports: ['internal'],
      },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { in: everyEmail } } });
    await app.close();
  });

  describe('signing in', () => {
    it('signs Ana in by password whether her email is typed in lower case, upper case or as stored', async () => {
      for (const typed of [ana.email, ana.email.toUpperCase(), anaStored]) {
        await login(typed, ana.password).expect(200);
      }
    });

    it('offers Ana her passkey for her email in any case, and signs her in with it', async () => {
      for (const typed of [ana.email, ana.email.toUpperCase()]) {
        const options = await loginOptions(typed).expect(201);
        expect(options.body.allowCredentials).toEqual([
          { id: passkey.id, type: 'public-key', transports: ['internal'] },
        ]);
      }

      const options = await loginOptions(ana.email.toUpperCase()).expect(201);
      const res = await loginVerify(
        ana.email.toUpperCase(),
        passkey.answer(options.body.challenge, rp),
      ).expect(200);
      expect(res.body).toEqual({ message: 'Passkey login successful' });
    });

    it('reads _ in an email as an underscore: a_b finds nobody while only axb exists', async () => {
      const res = await login(aUnderB.email, axb.password).expect(401);
      expect(res.body.message).toBe('Invalid email, username or password');
      await login(axb.email, axb.password).expect(200);
    });

    it('compares emails by equality, never with LIKE or ILIKE', async () => {
      const lookup = {
        where: emailEquals(aUnderB.email),
        select: { id: true },
      };
      const sql = await sqlSentBy(() => prisma.signIn.findMany(lookup));
      const query = sql.find((text) => text.includes('"sign_ins"'));
      expect(query).toBeDefined();
      expect(query).not.toMatch(/LIKE/i);
      expect(query).toMatch(/LOWER\(.*"email"\)\s+IN\s+\(LOWER\(/i);
      await expect(prisma.signIn.findMany(lookup)).resolves.toEqual([]);
      await expect(
        prisma.user.findMany({
          where: emailEquals(axb.email.toUpperCase()),
          select: { email: true },
        }),
      ).resolves.toEqual([{ email: axb.email }]);
    });

    it.each([
      ['users', 'users_email_lower_idx'],
      ['sign_ins', 'sign_ins_email_lower_idx'],
    ])(
      'looks %s up in any case through an index on lower(email), not by reading every row',
      async (table, index) => {
        // Tables this small are read whole whatever the index: with that
        // way closed, the plan shows the index the lookup can use.
        const plan = await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
          return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
            `EXPLAIN SELECT id FROM "${table}" WHERE LOWER("email") IN (LOWER($1))`,
            axb.email.toUpperCase(),
          );
        });
        const text = plan.map((row) => row['QUERY PLAN']).join('\n');
        expect(text).toContain(index);
        expect(text).not.toMatch(/Seq Scan/);
      },
    );
  });

  describe('two rows of one email in different cases', () => {
    it('signs neither in, with either password, and answers as for nobody', async () => {
      const unknown = await login(nobody, twinLower.password).expect(401);
      for (const [typed, password] of [
        [twinLower.email, twinLower.password],
        [twinUpperStored, twinUpper.password],
        [twinLower.email.toUpperCase(), twinUpper.password],
      ]) {
        const res = await login(typed, password).expect(401);
        expect(answerOf(res)).toEqual(answerOf(unknown));
      }
    });

    it('sends the database the same queries as for an email that names nobody', async () => {
      const forTwins = await tablesReadBy(() =>
        login(twinLower.email, twinLower.password).expect(401),
      );
      const forNobody = await tablesReadBy(() =>
        login(nobody, twinLower.password).expect(401),
      );
      expect(forTwins).toEqual(forNobody);
    });

    it('offers a passkey sign-in for them only the options it offers nobody', async () => {
      const options = await loginOptions(twinLower.email).expect(201);
      const decoy = options.body.allowCredentials[0].id as string;
      const res = await loginVerify(
        twinLower.email,
        softwarePasskey().answer(options.body.challenge, rp, decoy),
      ).expect(400);
      expect(res.body.message).toBe('Passkey authentication failed');
    });

    it('sends neither a reset, and answers as for nobody', async () => {
      const unknown = await post('request-reset', { email: nobody }).expect(
        200,
      );
      const twins = await post('request-reset', {
        email: twinLower.email,
      }).expect(200);
      expect(answerOf(twins)).toEqual(answerOf(unknown));

      // The token is written after the answer: give it the time it takes.
      await new Promise((done) => setTimeout(done, 500));
      const tokens = await prisma.signIn.findMany({
        where: { email: { in: [twinLower.email, twinUpperStored] } },
        select: { resetToken: true },
      });
      expect(tokens).toEqual([{ resetToken: null }, { resetToken: null }]);
    });
  });

  describe('resetting a password', () => {
    it("writes the reset on Ana's sign-in for her email in upper case", async () => {
      await post('request-reset', { email: ana.email.toUpperCase() }).expect(
        200,
      );
      await vi.waitFor(async () => {
        const row = await prisma.signIn.findUniqueOrThrow({
          where: { email: anaStored },
          select: { resetToken: true },
        });
        expect(row.resetToken).toMatch(/^[0-9a-f]{64}$/);
      });
    });
  });

  describe('signing up', () => {
    it('stores a new email trimmed and in lower case', async () => {
      await register(typedInCaps).expect(201);
      const stored = `mixed_${id}@example.com`;
      const account = await prisma.user.findUniqueOrThrow({
        where: { email: stored },
        select: { email: true, signIns: { select: { email: true } } },
      });
      expect(account).toEqual({ email: stored, signIns: [{ email: stored }] });
      await login(stored.toUpperCase(), typedInCaps.password).expect(200);
    });

    it("refuses Ana's email in any case exactly as an exact duplicate", async () => {
      const exact = await register({
        ...axb,
        username: `eof_dup_${id}`,
      }).expect(409);
      expect(exact.body.message).toBe('Email already registered');

      for (const [n, typed] of [
        ana.email,
        ana.email.toUpperCase(),
        anaStored,
      ].entries()) {
        const res = await register({
          ...ana,
          email: typed,
          username: `eof_dup${n}_${id}`,
        }).expect(409);
        expect(answerOf(res)).toEqual(answerOf(exact));
      }
    });

    it('takes a_b while only axb exists: _ is not a wildcard', async () => {
      await register(aUnderB).expect(201);
    });

    it("answers 409 when the database's unique index, not the check before it, refuses the email", async () => {
      // As if another sign-up took the email between the check and the
      // insert: the check finds nobody, the insert meets users_email_key.
      const users = vi.spyOn(prisma.user, 'findFirst').mockResolvedValue(null);
      const signIns = vi
        .spyOn(prisma.signIn, 'findFirst')
        .mockResolvedValue(null);
      try {
        const res = await register({
          ...axb,
          username: `eof_race_${id}`,
        }).expect(409);
        expect(res.body.message).toBe('Email already registered');
        expect(users).toHaveBeenCalled();
      } finally {
        users.mockRestore();
        signIns.mockRestore();
      }
      expect(
        await prisma.profile.count({ where: { username: `eof_race_${id}` } }),
      ).toBe(0);
    });

    it('answers 409, never 500, to two sign-ups with one email at the same moment', async () => {
      for (const [n, email] of racers.entries()) {
        const both = await Promise.all(
          ['a', 'b'].map((side) =>
            register({
              ...person(`r${n}${side}`, email),
              email: side === 'b' ? email.toUpperCase() : email,
            }),
          ),
        );
        expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
        const refused = both.find((res) => res.status === 409);
        expect(refused?.body.message).toBe('Email already registered');
      }
    });
  });
});
