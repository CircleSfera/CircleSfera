import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PostDistributionService } from '../src/posts/services/post-distribution.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ProfilesService } from '../src/profiles/profiles.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// One /ana, whatever the case (PD-110), kept by the database: a unique index
// on lower(username). Username lookups compare lower(username) with lower()
// of the name asked for, so that index serves them instead of a read of
// every Profile (which sign-in's timing and mentions paid for). A mocked
// database can see neither; a real one sees both.
describe('One username whatever its case, kept and served by an index on lower(username) (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;
  const databaseUrl = process.env.DATABASE_URL ?? '';

  const id = uniqueSuffix();
  const person = (key: string, username: string) => ({
    email: `lower_${key}_${id}@example.com`,
    password: `Password-${key}-123!`,
    username,
    dateOfBirth: '1990-01-15',
  });
  // Ana holds her name; the others sign up, create a Profile and rename
  // while a writer that skips the lock takes the name they ask for.
  const ana = person('ana', `Ana_${id}`);
  const renamer = person('renamer', `ren${id}`);
  const creator = person('creator', `cre${id}`);
  const holder = person('holder', `hol${id}`);
  const late = person('late', `lat${id}`);
  const emails = [ana, renamer, creator, holder, late].map((p) => p.email);
  const userIds: Record<string, string> = {};

  const register = (body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(body);

  const login = (identifier: string, password: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier, password });

  // The session of a Profile, with its email confirmed (creating a Profile
  // asks for it).
  const sessionOf = async (p: typeof ana) => {
    const row = await prisma.profile.findUniqueOrThrow({
      where: { username: p.username },
      select: { signInId: true },
    });
    await prisma.signIn.update({
      where: { id: row.signInId ?? '' },
      data: { emailVerified: new Date() },
    });
    const res = await login(p.username, p.password).expect(200);
    const cookies = (res.get('Set-Cookie') as string[]) || [];
    const access = cookies.find((c) => c.startsWith('access_token='));
    const csrf =
      cookies.find((c) => c.startsWith('x-csrf-token=')) ?? csrfCookie;
    expect(access).toBeDefined();
    return [access?.split(';')[0] ?? '', csrf.split(';')[0]];
  };

  // The SQL and values the app sends to Postgres while `run` runs.
  const sent = async (run: () => Promise<unknown>) => {
    const spy = vi.spyOn(pg.Client.prototype, 'query');
    try {
      await run();
      return spy.mock.calls.map(([query, values]) => {
        const q = query as unknown as { text?: string; values?: unknown[] };
        return typeof query === 'string'
          ? { text: query, values: values as unknown[] | undefined }
          : { text: q.text ?? '', values: q.values ?? (values as unknown[]) };
      });
    } finally {
      spy.mockRestore();
    }
  };

  // The lookups among them of a username in any case, however written:
  // lower(username) compared by value, or an ILIKE.
  const usernameLookups = (queries: { text: string; values?: unknown[] }[]) =>
    queries.filter((q) =>
      /LOWER\("public"\."profiles"\."username"\) IN \(|"public"\."profiles"\."username" ILIKE/.test(
        q.text,
      ),
    );

  // The plan Postgres picks for the query when a read of the whole table is
  // a last resort: on a table this small it reads it all anyway, so only
  // with sequential scans off does the plan tell whether an index can serve
  // the query at all.
  const planOf = async (query: { text: string; values?: unknown[] }) => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const plan = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN ${query.text}`,
        query.values,
      );
      await client.query('ROLLBACK');
      return plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    } finally {
      await client.end();
    }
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
    await prisma.user.deleteMany({ where: { email: { in: emails } } });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken as string;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';

    for (const p of [ana, renamer, creator, holder]) {
      await register(p).expect(201);
      const row = await prisma.profile.findUniqueOrThrow({
        where: { username: p.username },
        select: { userId: true },
      });
      userIds[p.username] = row.userId;
    }
  });

  // The app is closed before the rows are deleted, so that the work the
  // writes above set going (the sign-ups' signals) cannot meet the deletion
  // of its rows. Closing does not wait for that work: the mentions' notices
  // are waited for in their test, and a transaction still open is rolled back
  // without its later queries being sent (serial-transaction-adapter.ts).
  afterAll(async () => {
    await app.close();
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query('DELETE FROM users WHERE email = ANY($1)', [emails]);
    } finally {
      await client.end();
    }
  });

  describe('the database', () => {
    it('refuses ana while Ana exists, whatever code writes the row', async () => {
      const client = new pg.Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        await expect(
          client.query(
            `INSERT INTO profiles (id, "userId", username, "updatedAt")
             VALUES (gen_random_uuid()::text, $1, $2, now())`,
            [userIds[holder.username], ana.username.toLowerCase()],
          ),
        ).rejects.toMatchObject({
          code: '23505',
          constraint: 'profiles_username_lower_key',
        });
      } finally {
        await client.end();
      }
      expect(
        await prisma.profile.count({
          where: { userId: userIds[holder.username] },
        }),
      ).toBe(1);
    });
  });

  // A writer that skipped the lock holds the name, not committed yet, so
  // the app's checks do not see it; the app's own write then waits on that
  // row (the index's uniqueness check waits for it), and is refused by the
  // index once the other commits. The answer must be the one the checks
  // give, never a server error.
  describe('a write the index refuses gets the answer of a name taken', () => {
    const raceFor = async (
      name: string,
      write: () => request.Test,
    ): Promise<request.Response> => {
      const other = new pg.Client({ connectionString: databaseUrl });
      await other.connect();
      try {
        const {
          rows: [{ pid }],
        } = await other.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        await other.query('BEGIN');
        await other.query(
          `INSERT INTO profiles (id, "userId", username, "updatedAt")
           VALUES (gen_random_uuid()::text, $1, $2, now())`,
          [userIds[holder.username], name],
        );
        const answer = write().then((res) => res);
        // The app's write waits on the uncommitted row: only an index on
        // lower(username) makes `name` and the app's name the same key.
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
          `no write waited on ${name}: no index makes it the name asked for`,
        ).toBe(true);
        return res;
      } finally {
        await other.end();
      }
    };

    it('sign-up: 409 Username already taken, and no account is left', async () => {
      const res = await raceFor(late.username.toUpperCase(), () =>
        register(late),
      );
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Username already taken');
      expect(await prisma.user.count({ where: { email: late.email } })).toBe(0);
    });

    it('a new Profile: 400 This username is already taken', async () => {
      const session = await sessionOf(creator);
      const name = `Second_${id}`;
      const res = await raceFor(name.toLowerCase(), () =>
        request(app.getHttpServer())
          .post('/api/v1/profiles')
          .set('Cookie', session)
          .set('x-csrf-token', csrfToken)
          .send({ username: name }),
      );
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('INVALID_INPUT');
      expect(res.body.message).toBe('This username is already taken');
      expect(
        await prisma.profile.count({
          where: { userId: userIds[creator.username] },
        }),
      ).toBe(1);
    });

    it('a rename: 400 This username is already taken, and the name stays', async () => {
      const session = await sessionOf(renamer);
      const name = `Renamed_${id}`;
      const res = await raceFor(name.toUpperCase(), () =>
        request(app.getHttpServer())
          .put('/api/v1/profiles/me')
          .set('Cookie', session)
          .set('x-csrf-token', csrfToken)
          .send({ username: name }),
      );
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('INVALID_INPUT');
      expect(res.body.message).toBe('This username is already taken');
      const row = await prisma.profile.findFirstOrThrow({
        where: { userId: userIds[renamer.username] },
        select: { username: true },
      });
      expect(row.username).toBe(renamer.username);
    });
  });

  describe('username lookups are served by the index', () => {
    it('a single name: the availability check and sign-in by username', async () => {
      const profiles = app.get(ProfilesService);
      const availability = usernameLookups(
        await sent(() =>
          profiles.checkUsernameAvailability(ana.username.toUpperCase()),
        ),
      );
      const signIn = usernameLookups(
        await sent(() =>
          login(ana.username.toLowerCase(), ana.password).expect(200),
        ),
      );

      for (const lookups of [availability, signIn]) {
        expect(lookups).toHaveLength(1);
        const plan = await planOf(lookups[0]);
        expect(plan).toContain('profiles_username_lower_key');
        expect(plan).not.toMatch(/Seq Scan on profiles/);
      }
    });

    it('a list of names: the mentions of a caption', async () => {
      const post = await prisma.post.create({
        data: {
          profileId: (
            await prisma.profile.findUniqueOrThrow({
              where: { username: holder.username },
              select: { id: true },
            })
          ).id,
          caption: `hola @${ana.username.toUpperCase()} y @${renamer.username}`,
        },
        select: { id: true },
      });

      const lookups = usernameLookups(
        await sent(() =>
          app
            .get(PostDistributionService)
            .dispatchScheduledPostPublished(post.id),
        ),
      );

      expect(lookups).toHaveLength(1);
      const plan = await planOf(lookups[0]);
      expect(plan).toContain('profiles_username_lower_key');
      expect(plan).not.toMatch(/Seq Scan on profiles/);
      // Both names in one query, as written: `_` is no pattern to escape.
      expect(lookups[0].values?.slice(0, 2)).toEqual([
        ana.username.toUpperCase(),
        renamer.username,
      ]);
      // Each of them is told, after the dispatch has returned.
      await expect
        .poll(
          () =>
            prisma.notification.count({
              where: { postId: post.id, type: 'MENTION' },
            }),
          // Each notice is several queries, run after the dispatch returned:
          // a slow runner needs more than the default second.
          { timeout: 10_000 },
        )
        .toBe(2);
    });
  });
});
