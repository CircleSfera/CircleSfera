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
// email is an underscore. The database holds one account and one sign-in
// per email whatever its case: unique indexes on lower(email), which also
// serve the lookups.
describe('One form for every email (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;
  const databaseUrl = process.env.DATABASE_URL ?? '';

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
  const typedInCaps = person('caps', `  MiXeD_${id}@Example.COM `);
  const racers = [0, 1, 2].map((n) => `race${n}_${id}@example.com`);
  // Signing up while a writer that skipped the checks holds the email in
  // another case: as an account, or as a sign-in of another account.
  const lateToAccount = person('lta', `late_acc_${id}@example.com`);
  const lateToSignIn = person('lts', `late_sig_${id}@example.com`);
  const heldAccount = `Late_Acc_${id}@Example.com`;
  const heldSignIn = `Late_Sig_${id}@Example.com`;
  // Gives a second Profile a sign-in of its own while that writer holds the
  // email in another case.
  const owner = person('own', `owner_${id}@example.com`);
  const ownEmail = `own_new_${id}@example.com`;
  const heldOwnEmail = `Own_New_${id}@Example.com`;

  const passkey = softwarePasskey();
  // The defaults of a server with no WEBAUTHN_* set (passkey.config.ts).
  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };

  const everyEmail = [
    ana.email,
    anaStored,
    axb.email,
    aUnderB.email,
    `mixed_${id}@example.com`,
    ...racers,
    lateToAccount.email,
    lateToSignIn.email,
    heldAccount,
    owner.email,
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
  // A connection of its own, as another writer's: the app's checks and
  // Prisma are not in the way of what it writes.
  const withClient = async <T>(run: (client: pg.Client) => Promise<T>) => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  };
  const insertAccount = (client: pg.Client, email: string) =>
    client.query(
      `INSERT INTO users (id, email, "updatedAt")
       VALUES (gen_random_uuid()::text, $1, now())`,
      [email],
    );
  const insertSignIn = (client: pg.Client, userId: string, email: string) =>
    client.query(
      `INSERT INTO sign_ins (id, "userId", email, password, "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, 'not-a-hash', now())`,
      [userId, email],
    );
  const accountIdOf = async (email: string) =>
    (
      await prisma.user.findUniqueOrThrow({
        where: { email },
        select: { id: true },
      })
    ).id;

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

    for (const p of [ana, axb]) {
      await register(p).expect(201);
    }
    const anasSignIn = await storeAsTyped(ana.email, anaStored);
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
      ['users', 'users_email_lower_key'],
      ['sign_ins', 'sign_ins_email_lower_key'],
    ])(
      'looks %s up in any case through the unique index on lower(email), not by reading every row',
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

  // Whatever code writes the row, raw SQL included: a second account or
  // sign-in of one email in another case is refused by the unique index on
  // lower(email), and nothing is written.
  describe('the database holds one row per email whatever its case', () => {
    const axbInCaps = `Axb${id}@Example.com`;

    it('refuses an account of Axb@… while axb@… has one, and of ana@… while Ana@… has one', async () => {
      await withClient(async (client) => {
        for (const email of [axbInCaps, ana.email]) {
          await expect(insertAccount(client, email)).rejects.toMatchObject({
            code: '23505',
            constraint: 'users_email_lower_key',
          });
        }
      });
      expect(
        await prisma.user.count({
          where: { email: { in: [axbInCaps, ana.email] } },
        }),
      ).toBe(0);
    });

    it('refuses a sign-in of Axb@… while axb@… has one, and of ana@… while Ana@… has one', async () => {
      const userId = await accountIdOf(axb.email);
      await withClient(async (client) => {
        for (const email of [axbInCaps, ana.email]) {
          await expect(
            insertSignIn(client, userId, email),
          ).rejects.toMatchObject({
            code: '23505',
            constraint: 'sign_ins_email_lower_key',
          });
        }
      });
      expect(
        await prisma.signIn.count({
          where: { email: { in: [axbInCaps, ana.email] } },
        }),
      ).toBe(0);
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
      // insert: the check finds nobody, the insert meets a unique index on
      // email (users_email_key or users_email_lower_key).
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

    // A writer that skipped the checks holds the email in another case, not
    // committed yet, so the sign-up's checks do not see it; the sign-up's
    // write then waits on that row (the uniqueness check of the index on
    // lower(email) waits for it), and is refused by that index once the
    // other commits. The answer must be the check's, never a server error.
    describe('a write the index on lower(email) refuses gets the answer of a taken email', () => {
      const raceFor = async (
        hold: (client: pg.Client) => Promise<unknown>,
        write: () => request.Test,
      ): Promise<request.Response> =>
        withClient(async (other) => {
          const {
            rows: [{ pid }],
          } = await other.query<{ pid: number }>(
            'SELECT pg_backend_pid() AS pid',
          );
          await other.query('BEGIN');
          await hold(other);
          const answer = write().then((res) => res);
          // Only an index on lower(email) makes the held email and the one
          // signing up the same key, so that the sign-up waits on it.
          let waiting = false;
          for (let i = 0; i < 400 && !waiting; i++) {
            const blocked = await prisma.$queryRaw<unknown[]>`
              SELECT 1 FROM pg_stat_activity
              WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
            waiting = blocked.length > 0;
            if (!waiting) await new Promise((r) => setTimeout(r, 25));
          }
          await other.query(waiting ? 'COMMIT' : 'ROLLBACK');
          const res = await answer;
          expect(
            waiting,
            'the sign-up never waited on the held email: no index on lower(email) makes them one',
          ).toBe(true);
          return res;
        });

      it('held by an account: 409 Email already registered, and nothing is written', async () => {
        const res = await raceFor(
          (other) => insertAccount(other, heldAccount),
          () => register(lateToAccount),
        );
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Email already registered');
        expect(
          await prisma.profile.count({
            where: { username: lateToAccount.username },
          }),
        ).toBe(0);
        expect(
          await prisma.user.count({ where: { email: lateToAccount.email } }),
        ).toBe(0);
      });

      it('held by a sign-in of another account: 409 Email already registered, and nothing is written', async () => {
        const userId = await accountIdOf(axb.email);
        const res = await raceFor(
          (other) => insertSignIn(other, userId, heldSignIn),
          () => register(lateToSignIn),
        );
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Email already registered');
        expect(
          await prisma.profile.count({
            where: { username: lateToSignIn.username },
          }),
        ).toBe(0);
        expect(
          await prisma.user.count({ where: { email: lateToSignIn.email } }),
        ).toBe(0);
      });

      it('a sign-in of its own for a Profile: 409 SIGN_IN_EMAIL_TAKEN, and the Profile keeps its sign-in', async () => {
        await register(owner).expect(201);
        const first = await prisma.profile.findUniqueOrThrow({
          where: { username: owner.username },
          select: { userId: true, signInId: true },
        });
        // A second Profile that shares the first one's sign-in.
        const second = await prisma.profile.create({
          data: {
            userId: first.userId,
            signInId: first.signInId,
            username: `eof_own2_${id}`,
          },
          select: { id: true },
        });
        const signedIn = await login(owner.email, owner.password).expect(200);
        const cookies = (signedIn.get('Set-Cookie') as string[]) || [];
        const access = cookies.find((c) => c.startsWith('access_token='));
        expect(access).toBeDefined();
        const session = [access?.split(';')[0] ?? '', csrfCookie];
        const userId = await accountIdOf(axb.email);

        const res = await raceFor(
          (other) => insertSignIn(other, userId, heldOwnEmail),
          () =>
            request(app.getHttpServer())
              .post('/api/v1/sign-ins')
              .set('Cookie', session)
              .set('x-csrf-token', csrfToken)
              .send({
                profileId: second.id,
                email: ownEmail,
                password: `Password-own2-${id}-123!`,
                currentPassword: owner.password,
              }),
        );
        expect(res.status).toBe(409);
        expect(res.body.errorCode).toBe('SIGN_IN_EMAIL_TAKEN');
        expect(
          await prisma.profile.findUniqueOrThrow({
            where: { id: second.id },
            select: { signInId: true },
          }),
        ).toEqual({ signInId: first.signInId });
        expect(await prisma.signIn.count({ where: { email: ownEmail } })).toBe(
          0,
        );
      });
    });
  });
});
