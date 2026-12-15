import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { TRANSACTION_ENDED_MESSAGE } from '../src/prisma/serial-transaction-adapter.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Prisma closes a transaction itself in two cases: its time is up, or the
// client disconnects (the app shutting down). It sends ROLLBACK and hands the
// connection back to the pool, even while one operation of the transaction
// (an update with a nested update, a create that returns relations) is still
// running its queries. The operation's next query must never reach that
// connection: sent after ROLLBACK, it runs outside any transaction and its
// write stays; sent after the hand-back, it runs on a connection the pool may
// have given to another request (the check in setup.e2e.ts). A merge queue
// run failed on the second when a mention's notification was cut by the
// app's shutdown.
describe('A transaction Prisma closes while an operation of it is still running (e2e)', () => {
  const databaseUrl = process.env.DATABASE_URL ?? '';
  const id = uniqueSuffix();
  const email = `midway_${id}@example.com`;
  let userId = '';
  let profileId = '';

  const raw = async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    return client;
  };

  // The profile row locked by another connection, so that the operation's
  // first query waits on it, until `release` lets it go.
  const lockProfile = async () => {
    const other = await raw();
    const {
      rows: [{ pid }],
    } = await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await other.query('BEGIN');
    await other.query('SELECT 1 FROM profiles WHERE id = $1 FOR UPDATE', [
      profileId,
    ]);
    const waitedOn = async () => {
      const watcher = await raw();
      try {
        for (let i = 0; i < 400; i++) {
          const { rows } = await watcher.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
            [pid],
          );
          if (rows.length > 0) return true;
          await new Promise((r) => setTimeout(r, 25));
        }
        return false;
      } finally {
        await watcher.end();
      }
    };
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      await other.query('COMMIT');
      await other.end();
    };
    locks.push(release);
    return { waitedOn, release };
  };
  // A test that fails before letting its lock go must not leave the row
  // locked: afterAll's DELETE would wait on it, a hang instead of a failure.
  const locks: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(locks.splice(0).map((release) => release()));
  });

  // The profile and its account change together, in one operation: Prisma
  // runs it as two UPDATEs in one transaction, the profile's first.
  const updateBoth = (db: PrismaService) =>
    db.profile.update({
      where: { id: profileId },
      data: { bio: 'changed', user: { update: { locale: 'en' } } },
      select: { id: true },
    });

  // The SQL the app sends while `run` runs, with the connection it went to.
  const sentDuring = async (run: () => Promise<void>) => {
    const spy = vi.spyOn(pg.Client.prototype, 'query');
    try {
      await run();
      return spy.mock.calls.map(([query], i) => ({
        connection: spy.mock.contexts[i],
        sql:
          typeof query === 'string'
            ? query
            : ((query as unknown as { text?: string }).text ?? ''),
      }));
    } finally {
      spy.mockRestore();
    }
  };

  // What reached the transaction's connection after its ROLLBACK.
  const afterRollback = (sent: { connection: unknown; sql: string }[]) => {
    const rollback = sent.findIndex((q) => q.sql === 'ROLLBACK');
    expect(rollback, 'Prisma never rolled the transaction back').not.toBe(-1);
    return sent
      .slice(rollback + 1)
      .filter((q) => q.connection === sent[rollback].connection)
      .map((q) => q.sql);
  };

  const stored = async () => {
    const client = await raw();
    try {
      const { rows } = await client.query<{ bio: string; locale: string }>(
        `SELECT p.bio, u.locale::text AS locale
         FROM profiles p JOIN users u ON u.id = p."userId" WHERE p.id = $1`,
        [profileId],
      );
      return rows[0];
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    const client = await raw();
    try {
      const user = await client.query<{ id: string }>(
        `INSERT INTO users (id, email, "updatedAt")
         VALUES (gen_random_uuid()::text, $1, now()) RETURNING id`,
        [email],
      );
      userId = user.rows[0].id;
      const profile = await client.query<{ id: string }>(
        `INSERT INTO profiles (id, "userId", username, "updatedAt")
         VALUES (gen_random_uuid()::text, $1, $2, now()) RETURNING id`,
        [userId, `midway${id}`],
      );
      profileId = profile.rows[0].id;
    } finally {
      await client.end();
    }
  });

  // Each case starts from the rows as they were made.
  beforeEach(async () => {
    const client = await raw();
    try {
      await client.query('UPDATE profiles SET bio = NULL WHERE id = $1', [
        profileId,
      ]);
      await client.query(`UPDATE users SET locale = 'es' WHERE id = $1`, [
        userId,
      ]);
    } finally {
      await client.end();
    }
  });

  afterAll(async () => {
    const client = await raw();
    try {
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
    } finally {
      await client.end();
    }
  });

  it('its time is up: the rest of the operation is not sent, and nothing of it stays', async () => {
    const db = new PrismaService(databaseUrl);
    await db.$connect();
    const lock = await lockProfile();
    let outcome: Promise<unknown> = Promise.resolve();

    const sent = await sentDuring(async () => {
      outcome = db
        .$transaction((tx) => updateBoth(tx as PrismaService), {
          timeout: 300,
        })
        .then(
          () => 'committed',
          (error: Error) => error,
        );
      expect(await lock.waitedOn()).toBe(true);
      // The transaction's time runs out while its first UPDATE waits.
      await new Promise((r) => setTimeout(r, 600));
      await lock.release();
      await outcome;
    });
    await db.$disconnect();

    expect(afterRollback(sent)).toEqual([]);
    expect(await stored()).toEqual({ bio: null, locale: 'es' });
    expect(String(await outcome)).toContain(TRANSACTION_ENDED_MESSAGE);
  });

  it('the app shuts down: the rest of the operation is not sent, and nothing of it stays', async () => {
    const db = new PrismaService(databaseUrl);
    await db.$connect();
    const lock = await lockProfile();
    let outcome: Promise<unknown> = Promise.resolve();

    const sent = await sentDuring(async () => {
      outcome = updateBoth(db).then(
        () => 'committed',
        (error: Error) => error,
      );
      expect(await lock.waitedOn()).toBe(true);
      // Disconnecting rolls back the transaction its first UPDATE waits in.
      const disconnected = db.$disconnect();
      await new Promise((r) => setTimeout(r, 100));
      await lock.release();
      await Promise.all([disconnected, outcome]);
    });

    expect(afterRollback(sent)).toEqual([]);
    expect(await stored()).toEqual({ bio: null, locale: 'es' });
    expect(String(await outcome)).toContain(TRANSACTION_ENDED_MESSAGE);
  });
});
