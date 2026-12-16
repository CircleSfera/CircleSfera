import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueSuffix } from './utils/unique-id.js';

// scripts/prisma-migrate-deploy.sh runs the migrations when the backend
// starts in production. A migration recorded as failed stops every later
// start, the previous image's too (P3009), so production would stay down.
// Run here as the image runs it, on a database of its own: a migration that
// refuses before changing anything (the username duplicates check;
// the email duplicates check) is never left recorded as failed, the previous
// image (without it) starts on that database, and an index build that failed
// halfway is dropped and built again.
const backend = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const CHECK = '20270113090000_profiles_username_case_duplicates_check';
const INDEX = '20270113090100_profiles_username_lower_index';
const EMAIL_CHECK = '20270115090000_email_case_duplicates_check';
const EMAIL_INDEX = '20270115090100_email_lower_unique_indexes';
const MINUTES = 60_000;

// A database of its own and the image's files, for the tests of one change:
// `newMigrations` are the change's, which the previous image does not have.
// The database is created, and the previous image run on it, before the
// tests; both are removed after them.
const ownDatabaseAndImage = (newMigrations: string[]) => {
  const name = `migrate_recovery_${uniqueSuffix()}`.toLowerCase();
  const serverUrl = new URL(process.env.DATABASE_URL ?? '');
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  let image: string;
  let db: pg.Client;

  // The image's files: its config, schema, migrations and wrapper, with the
  // backend's installed packages. `withNewMigrations: false` is the previous
  // image, which does not have the change's migrations.
  const buildImage = (withNewMigrations: boolean) => {
    rmSync(path.join(image, 'prisma', 'migrations'), {
      recursive: true,
      force: true,
    });
    cpSync(
      path.join(backend, 'prisma', 'migrations'),
      path.join(image, 'prisma', 'migrations'),
      {
        recursive: true,
        filter: (source) =>
          withNewMigrations || !newMigrations.includes(path.basename(source)),
      },
    );
  };

  const run = (command: string) => {
    const result = spawnSync('sh', ['-c', command], {
      cwd: image,
      env: { ...process.env, DATABASE_URL: url.toString() },
      encoding: 'utf8',
      // A command that hangs (a lock waited for without end) fails its test
      // instead of holding the whole run.
      timeout: 2 * MINUTES,
    });
    return {
      status: result.status,
      output: `${result.stdout}\n${result.stderr}`,
    };
  };
  const startNewImage = () => {
    buildImage(true);
    return run('./scripts/prisma-migrate-deploy.sh');
  };
  const startPreviousImage = () => {
    buildImage(false);
    return run('./node_modules/.bin/prisma migrate deploy');
  };

  const rowsOf = async (migration: string) =>
    (
      await db.query<{ finished: boolean; rolledBack: boolean }>(
        `SELECT finished_at IS NOT NULL AS finished,
                rolled_back_at IS NOT NULL AS "rolledBack"
         FROM _prisma_migrations WHERE migration_name = $1
         ORDER BY started_at`,
        [migration],
      )
    ).rows;
  // Recorded as failed: neither finished nor rolled back.
  const failedRows = async () =>
    (
      await db.query(
        `SELECT migration_name FROM _prisma_migrations
         WHERE finished_at IS NULL AND rolled_back_at IS NULL`,
      )
    ).rows;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: serverUrl.toString() });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${name}"`);
    } finally {
      await admin.end();
    }
    image = mkdtempSync(path.join(tmpdir(), 'migrate-recovery-'));
    cpSync(
      path.join(backend, 'prisma.config.ts'),
      path.join(image, 'prisma.config.ts'),
    );
    cpSync(
      path.join(backend, 'prisma', 'schema.prisma'),
      path.join(image, 'prisma', 'schema.prisma'),
    );
    for (const script of [
      'prisma-migrate-deploy.sh',
      'realign-migration-checksums.sql',
    ]) {
      cpSync(
        path.join(backend, 'scripts', script),
        path.join(image, 'scripts', script),
      );
    }
    symlinkSync(
      path.join(backend, 'node_modules'),
      path.join(image, 'node_modules'),
      'junction',
    );

    // The previous image has run on this database.
    const previous = startPreviousImage();
    expect(previous.status, previous.output).toBe(0);
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
  }, 10 * MINUTES);

  afterAll(async () => {
    await db?.end();
    if (image) {
      // The link to the backend's packages goes first, by itself, so that
      // removing the folder can never reach the packages it points to.
      const link = path.join(image, 'node_modules');
      try {
        unlinkSync(link);
      } catch {
        rmdirSync(link);
      }
      // Windows may hold the folder a moment after the last command left it.
      rmSync(image, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
    const admin = new pg.Client({ connectionString: serverUrl.toString() });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  });

  return {
    url,
    // Connected once the previous image has run.
    get db() {
      return db;
    },
    buildImage,
    run,
    startNewImage,
    startPreviousImage,
    rowsOf,
    failedRows,
  };
};

describe('Migrations at start: a failure that changed nothing never stays recorded (e2e)', () => {
  const own = ownDatabaseAndImage([CHECK, INDEX]);
  const {
    url,
    buildImage,
    run,
    startNewImage,
    startPreviousImage,
    rowsOf,
    failedRows,
  } = own;
  let db: pg.Client;

  const usernameIndex = async () =>
    (
      await db.query<{ valid: boolean }>(
        `SELECT indisvalid AS valid FROM pg_index
         WHERE indexrelid = to_regclass('profiles_username_lower_key')`,
      )
    ).rows;
  // Which index it is: a dropped and rebuilt index is valid too, but has
  // another oid.
  const usernameIndexOid = async () =>
    (
      await db.query<{ oid: number | null }>(
        `SELECT to_regclass('profiles_username_lower_key')::oid AS oid`,
      )
    ).rows[0]?.oid;

  beforeAll(async () => {
    db = own.db;
    // Two Profiles hold one username in different case.
    await db.query(
      `INSERT INTO users (id, email, "updatedAt")
       VALUES ('u-dup', 'dup@example.com', now())`,
    );
    await db.query(
      `INSERT INTO profiles (id, "userId", username, "updatedAt")
       VALUES ('p-dup1', 'u-dup', 'DupName', now()),
              ('p-dup2', 'u-dup', 'dupname', now())`,
    );
  });

  it(
    'the duplicates check refuses, exits 1, and is left rolled back, not failed',
    async () => {
      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain(
        'usernames are held by more than one Profile in different case',
      );
      expect(start.output).toContain(`${CHECK} refused to run`);
      expect(await rowsOf(CHECK)).toEqual([
        { finished: false, rolledBack: true },
      ]);
      expect(await failedRows()).toEqual([]);
      expect(await usernameIndex()).toEqual([]);
    },
    2 * MINUTES,
  );

  it(
    'one recorded as failed by an older start is applied once more, refuses, and is left rolled back',
    async () => {
      // What a start before this change left: the refusal recorded as failed.
      await db.query(
        `UPDATE _prisma_migrations SET rolled_back_at = NULL
       WHERE migration_name = $1`,
        [CHECK],
      );

      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain(`${CHECK} was recorded as failed`);
      expect(start.output).toContain(`${CHECK} refused to run`);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(CHECK)).every((row) => row.rolledBack)).toBe(true);
    },
    2 * MINUTES,
  );

  it(
    'the previous image, without the check, starts on that database',
    async () => {
      const start = startPreviousImage();

      expect(start.status, start.output).toBe(0);
    },
    2 * MINUTES,
  );

  it(
    'an index build that failed halfway is dropped and built again',
    async () => {
      // A build cut or refused leaves the index invalid behind it.
      await expect(
        db.query(
          `CREATE UNIQUE INDEX CONCURRENTLY "profiles_username_lower_key"
         ON "profiles"(lower("username"))`,
        ),
      ).rejects.toMatchObject({ code: '23505' });
      expect(await usernameIndex()).toEqual([{ valid: false }]);
      // The duplicate is settled; a start without the wrapper records the
      // index migration as failed, on the invalid index.
      await db.query(`DELETE FROM profiles WHERE id = 'p-dup2'`);
      buildImage(true);
      const plain = run('./node_modules/.bin/prisma migrate deploy');
      expect(plain.status).not.toBe(0);
      expect(await failedRows()).toEqual([{ migration_name: INDEX }]);

      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect(start.output).toContain(
        `${INDEX} failed — any invalid index it left is dropped`,
      );
      expect(await usernameIndex()).toEqual([{ valid: true }]);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(INDEX)).at(-1)).toEqual({
        finished: true,
        rolledBack: false,
      });
      expect((await rowsOf(CHECK)).at(-1)).toEqual({
        finished: true,
        rolledBack: false,
      });
    },
    2 * MINUTES,
  );

  it(
    'an index built whose record was cut off is marked applied, and never dropped',
    async () => {
      // The build finished; the start was stopped before its record was.
      await db.query(
        `UPDATE _prisma_migrations SET finished_at = NULL
       WHERE migration_name = $1`,
        [INDEX],
      );
      const before = await usernameIndexOid();
      expect(before).toBeTruthy();

      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect(start.output).toContain(
        `${INDEX} built its index but was not recorded`,
      );
      expect(await usernameIndex()).toEqual([{ valid: true }]);
      expect(await usernameIndexOid()).toBe(before);
      expect(await failedRows()).toEqual([]);
    },
    2 * MINUTES,
  );

  it(
    'an index build that fails twice leaves no index and no failed record, and the previous image starts',
    async () => {
      // As if the index had never been built, and a duplicate came in after
      // the check passed: every build of the index fails.
      await db.query('DROP INDEX "profiles_username_lower_key"');
      await db.query(
        `UPDATE _prisma_migrations SET rolled_back_at = now()
       WHERE migration_name = $1`,
        [INDEX],
      );
      await db.query(
        `INSERT INTO profiles (id, "userId", username, "updatedAt")
       VALUES ('p-dup3', 'u-dup', 'DUPNAME', now())`,
      );

      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain(`${INDEX} failed again`);
      // The log says why, never the username the duplicates hold.
      expect(start.output).toContain('Key (redacted) is duplicated');
      expect(start.output).not.toMatch(/dupname/i);
      expect(await usernameIndex()).toEqual([]);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(INDEX)).every((row) => row.rolledBack)).toBe(true);

      const previous = startPreviousImage();

      expect(previous.status, previous.output).toBe(0);
    },
    3 * MINUTES,
  );

  // An invalid index left behind, as a build cut off or refused leaves it.
  // The duplicate in the way of the build is removed afterwards.
  const leaveInvalidIndex = async () => {
    await expect(
      db.query(
        `CREATE UNIQUE INDEX CONCURRENTLY "profiles_username_lower_key"
         ON "profiles"(lower("username"))`,
      ),
    ).rejects.toMatchObject({ code: '23505' });
    expect(await usernameIndex()).toEqual([{ valid: false }]);
    await db.query(`DELETE FROM profiles WHERE id = 'p-dup3'`);
  };

  it(
    'a drop that waits on a lock gives up after 5 seconds, leaves the migration rolled back, and exits 1',
    async () => {
      await leaveInvalidIndex();
      // A start without the wrapper records the index migration as failed.
      buildImage(true);
      const plain = run('./node_modules/.bin/prisma migrate deploy');
      expect(plain.status).not.toBe(0);
      expect(await failedRows()).toEqual([{ migration_name: INDEX }]);
      // A transaction of the app that read profiles and is still open: the
      // drop's ACCESS EXCLUSIVE lock waits for it.
      const app = new pg.Client({ connectionString: url.toString() });
      await app.connect();
      try {
        await app.query('BEGIN');
        await app.query('SELECT id FROM profiles LIMIT 1');

        const begun = Date.now();
        const start = startNewImage();

        expect(start.status, start.output).toBe(1);
        expect(start.output).toContain('lock timeout');
        expect(start.output).toContain(
          `${INDEX} failed, and the invalid index it left could not be dropped`,
        );
        expect(Date.now() - begun).toBeLessThan(MINUTES);
        expect(await failedRows()).toEqual([]);
        expect((await rowsOf(INDEX)).every((row) => row.rolledBack)).toBe(true);
        // Still there, still invalid: the next start drops it.
        expect(await usernameIndex()).toEqual([{ valid: false }]);
      } finally {
        await app.query('ROLLBACK');
        await app.end();
      }

      const previous = startPreviousImage();

      expect(previous.status, previous.output).toBe(0);
    },
    3 * MINUTES,
  );

  // The likeliest path in production: the deploy that brings both
  // migrations applies the check, and the build meets an invalid index left
  // by an earlier one (42P07); the same run drops it and builds again.
  it(
    'a check and a build in one run, the build meeting an invalid index, ends with the index built',
    async () => {
      expect(await usernameIndex()).toEqual([{ valid: false }]);
      // The check not applied yet, as on a database that never ran it.
      await db.query(
        `UPDATE _prisma_migrations SET rolled_back_at = now()
       WHERE migration_name = $1 AND rolled_back_at IS NULL`,
        [CHECK],
      );

      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect(start.output).toContain('already exists');
      expect(start.output).toContain(
        `${INDEX} failed — any invalid index it left is dropped`,
      );
      expect(await usernameIndex()).toEqual([{ valid: true }]);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(CHECK)).at(-1)).toEqual({
        finished: true,
        rolledBack: false,
      });
      expect((await rowsOf(INDEX)).at(-1)).toEqual({
        finished: true,
        rolledBack: false,
      });
    },
    3 * MINUTES,
  );
});

// One account and one sign-in per email whatever its case: a check that
// refuses while two rows of users or of sign_ins hold one email in another
// case or spacing, then unique indexes on lower(email) built, and the old
// ones dropped, in one statement of their migration (Prisma runs a
// migration's statements one by one, not in one transaction). Neither
// migration changes a row; a refusal of either is left rolled back, and the
// previous image starts. Run again, the index migration finishes what is
// left and never drops or rebuilds a unique index already built.
describe('Migrations at start: the email checks and unique indexes never leave production down (e2e)', () => {
  const own = ownDatabaseAndImage([EMAIL_CHECK, EMAIL_INDEX]);
  const { startNewImage, startPreviousImage, rowsOf, failedRows } = own;
  let db: pg.Client;

  // The indexes on lower(email) there are: the non-unique ones the previous
  // image built, or the unique ones that replace them.
  const emailIndexes = async () =>
    (
      await db.query<{ name: string; unique: boolean; valid: boolean }>(
        `SELECT c.relname AS name, i.indisunique AS unique,
                i.indisvalid AS valid
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
         WHERE c.relname IN ('users_email_lower_idx', 'sign_ins_email_lower_idx',
                             'users_email_lower_key', 'sign_ins_email_lower_key')
         ORDER BY c.relname`,
      )
    ).rows;
  const previousIndexes = [
    { name: 'sign_ins_email_lower_idx', unique: false, valid: true },
    { name: 'users_email_lower_idx', unique: false, valid: true },
  ];
  const emails = async (table: 'users' | 'sign_ins') =>
    (
      await db.query<{ email: string }>(
        `SELECT email FROM ${table} ORDER BY id`,
      )
    ).rows.map((row) => row.email);

  beforeAll(async () => {
    db = own.db;
    // Two accounts hold one email in different case.
    await db.query(
      `INSERT INTO users (id, email, "updatedAt")
       VALUES ('u-a', 'Dup@Example.com', now()),
              ('u-b', 'dup@example.com', now())`,
    );
  });

  it(
    'refuses two accounts of one email in different case, changes nothing, exits 1, and is left rolled back',
    async () => {
      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain(
        '1 emails in users and 0 in sign_ins are held by more than one row',
      );
      expect(start.output).toContain(`${EMAIL_CHECK} refused to run`);
      expect(await rowsOf(EMAIL_CHECK)).toEqual([
        { finished: false, rolledBack: true },
      ]);
      expect(await rowsOf(EMAIL_INDEX)).toEqual([]);
      expect(await failedRows()).toEqual([]);
      expect(await emailIndexes()).toEqual(previousIndexes);
      expect(await emails('users')).toEqual([
        'Dup@Example.com',
        'dup@example.com',
      ]);
    },
    2 * MINUTES,
  );

  it(
    'the previous image, without the email migrations, starts on that database',
    async () => {
      const start = startPreviousImage();

      expect(start.status, start.output).toBe(0);
    },
    2 * MINUTES,
  );

  it(
    'refuses two sign-ins of one email in different spacing, and is left rolled back',
    async () => {
      // The accounts are settled; two sign-ins of one of them now hold the
      // email, one with a space before it.
      await db.query(`DELETE FROM users WHERE id = 'u-b'`);
      await db.query(
        `INSERT INTO sign_ins (id, "userId", email, password, "updatedAt")
         VALUES ('s-1', 'u-a', 'Dup@Example.com', 'x', now()),
                ('s-2', 'u-a', ' dup@example.com', 'x', now())`,
      );

      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain(
        '0 emails in users and 1 in sign_ins are held by more than one row',
      );
      expect(start.output).toContain(`${EMAIL_CHECK} refused to run`);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(EMAIL_CHECK)).every((row) => row.rolledBack)).toBe(
        true,
      );
      expect(await emailIndexes()).toEqual(previousIndexes);
      expect(await emails('sign_ins')).toEqual([
        'Dup@Example.com',
        ' dup@example.com',
      ]);
    },
    2 * MINUTES,
  );

  it(
    'an index build refused after the check passed leaves no index built, the old ones in place, and the migration rolled back',
    async () => {
      // As if the check had passed and a duplicate in case came in after it:
      // the users index builds, the sign_ins one is refused.
      await db.query(`UPDATE sign_ins SET email = 'dup@example.com'
                      WHERE id = 's-2'`);
      const resolve = own.run(
        `./node_modules/.bin/prisma migrate resolve --applied ${EMAIL_CHECK}`,
      );
      expect(resolve.status, resolve.output).toBe(0);

      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain(
        'could not create unique index "sign_ins_email_lower_key"',
      );
      expect(start.output).toContain(`${EMAIL_INDEX} refused to run`);
      expect(await rowsOf(EMAIL_INDEX)).toEqual([
        { finished: false, rolledBack: true },
      ]);
      expect(await failedRows()).toEqual([]);
      // The users index built before the refusal went with the statement
      // that built it: the DO block failed as a whole.
      expect(await emailIndexes()).toEqual(previousIndexes);
      // The log says why, never the email the duplicate holds.
      expect(start.output).toContain('Key (redacted) is duplicated');
      expect(start.output).not.toMatch(/example\.com/i);

      const previous = startPreviousImage();

      expect(previous.status, previous.output).toBe(0);
    },
    3 * MINUTES,
  );

  it(
    'a check that passes and a build that waits on a lock in one run: the build gives up after 5 seconds, is rolled back, and exits 1',
    async () => {
      // The emails are one each now.
      await db.query(`DELETE FROM sign_ins WHERE id = 's-2'`);
      // The check runs again, as on a database that never ran it.
      await db.query(
        `UPDATE _prisma_migrations SET rolled_back_at = now()
         WHERE migration_name = $1 AND rolled_back_at IS NULL`,
        [EMAIL_CHECK],
      );
      // A transaction of the app that read sign_ins and is still open: the
      // drop of the old index waits for it.
      const app = new pg.Client({ connectionString: own.url.toString() });
      await app.connect();
      try {
        await app.query('BEGIN');
        await app.query('SELECT id FROM sign_ins LIMIT 1');

        const begun = Date.now();
        const start = startNewImage();

        expect(start.status, start.output).toBe(1);
        expect(start.output).toContain('lock timeout');
        expect(start.output).toContain(`${EMAIL_INDEX} refused to run`);
        expect(Date.now() - begun).toBeLessThan(MINUTES);
        // The check passed and stays applied; the build is rolled back, and
        // took nothing with it.
        expect((await rowsOf(EMAIL_CHECK)).at(-1)).toEqual({
          finished: true,
          rolledBack: false,
        });
        expect((await rowsOf(EMAIL_INDEX)).at(-1)).toEqual({
          finished: false,
          rolledBack: true,
        });
        expect(await failedRows()).toEqual([]);
        expect(await emailIndexes()).toEqual(previousIndexes);
      } finally {
        await app.query('ROLLBACK');
        await app.end();
      }
    },
    3 * MINUTES,
  );

  it(
    'once nothing is in the way, the unique indexes replace the old ones',
    async () => {
      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect(await failedRows()).toEqual([]);
      for (const migration of [EMAIL_CHECK, EMAIL_INDEX]) {
        expect((await rowsOf(migration)).at(-1)).toEqual({
          finished: true,
          rolledBack: false,
        });
      }
      expect(await emailIndexes()).toEqual([
        { name: 'sign_ins_email_lower_key', unique: true, valid: true },
        { name: 'users_email_lower_key', unique: true, valid: true },
      ]);
      await expect(
        db.query(
          `INSERT INTO users (id, email, "updatedAt")
           VALUES ('u-c', 'DUP@example.com', now())`,
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'users_email_lower_key',
      });
    },
    3 * MINUTES,
  );

  // Which indexes they are: one dropped and built again has another oid.
  const uniqueIndexOids = async () =>
    (
      await db.query<{ users: number | null; signIns: number | null }>(
        `SELECT to_regclass('users_email_lower_key')::oid AS users,
                to_regclass('sign_ins_email_lower_key')::oid AS "signIns"`,
      )
    ).rows[0];
  // The index migration applied once more, as on a database that never
  // recorded it.
  const forgetIndexMigration = () =>
    db.query(
      `UPDATE _prisma_migrations SET rolled_back_at = now()
       WHERE migration_name = $1 AND rolled_back_at IS NULL`,
      [EMAIL_INDEX],
    );

  it(
    'indexes built whose record was cut off: applied again, kept as they are, and recorded as applied',
    async () => {
      // The block committed; the start was stopped before its record was.
      await db.query(
        `UPDATE _prisma_migrations SET finished_at = NULL
         WHERE migration_name = $1 AND rolled_back_at IS NULL`,
        [EMAIL_INDEX],
      );
      expect(await failedRows()).toEqual([{ migration_name: EMAIL_INDEX }]);
      const before = await uniqueIndexOids();
      expect(before.users).toBeTruthy();
      expect(before.signIns).toBeTruthy();

      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect(start.output).toContain(`${EMAIL_INDEX} was recorded as failed`);
      expect(await uniqueIndexOids()).toEqual(before);
      expect(await emailIndexes()).toEqual([
        { name: 'sign_ins_email_lower_key', unique: true, valid: true },
        { name: 'users_email_lower_key', unique: true, valid: true },
      ]);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(EMAIL_INDEX)).at(-1)).toEqual({
        finished: true,
        rolledBack: false,
      });
    },
    3 * MINUTES,
  );

  it(
    'half done: the unique index there is kept, the missing one built, and the old ones dropped',
    async () => {
      // users has its unique index and still its old one; sign_ins has only
      // its old one.
      await db.query(
        'CREATE INDEX "users_email_lower_idx" ON "users"(lower("email"))',
      );
      await db.query('DROP INDEX "sign_ins_email_lower_key"');
      await db.query(
        'CREATE INDEX "sign_ins_email_lower_idx" ON "sign_ins"(lower("email"))',
      );
      await forgetIndexMigration();
      const { users } = await uniqueIndexOids();

      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect((await uniqueIndexOids()).users).toBe(users);
      expect(await emailIndexes()).toEqual([
        { name: 'sign_ins_email_lower_key', unique: true, valid: true },
        { name: 'users_email_lower_key', unique: true, valid: true },
      ]);
      expect(await failedRows()).toEqual([]);
    },
    3 * MINUTES,
  );

  // A plain index on email; a unique one on lower(email) and another
  // column, which lets one email be held twice; a unique one on
  // lower(email) for some rows only. None makes emails unique in any case:
  // the migration must not take it for its own.
  it.each([
    [
      'a plain index on email',
      'CREATE INDEX "users_email_lower_key" ON "users"("email")',
    ],
    [
      'a unique index on lower(email) and id',
      'CREATE UNIQUE INDEX "users_email_lower_key" ON "users"(lower("email"), "id")',
    ],
    [
      'a unique index on lower(email) for some rows',
      `CREATE UNIQUE INDEX "users_email_lower_key" ON "users"(lower("email")) WHERE "email" LIKE 'a%'`,
    ],
  ])(
    '%s under the name is never dropped, nor taken for the unique one: the migration refuses, and is rolled back',
    async (_case, index) => {
      await db.query('DROP INDEX "users_email_lower_key"');
      await db.query(index);
      await forgetIndexMigration();
      const { users } = await uniqueIndexOids();

      const start = startNewImage();

      expect(start.status, start.output).toBe(1);
      expect(start.output).toContain('already exists');
      expect(start.output).toContain(`${EMAIL_INDEX} refused to run`);
      expect((await uniqueIndexOids()).users).toBe(users);
      expect(await failedRows()).toEqual([]);
      expect((await rowsOf(EMAIL_INDEX)).at(-1)).toEqual({
        finished: false,
        rolledBack: true,
      });
    },
    3 * MINUTES,
  );
});

// Migrations whose comments were rewritten after they were applied: the
// start moves their recorded checksums from the old files to the new ones,
// so that the database's record matches the files.
describe('Migrations at start: rewritten comments keep their checksums in step (e2e)', () => {
  const own = ownDatabaseAndImage([]);
  const { startNewImage } = own;

  const edited = [
    ...readFileSync(
      path.join(backend, 'scripts', 'realign-migration-checksums.sql'),
      'utf8',
    ).matchAll(/\('(\w+)',\s*'([0-9a-f]{64})',\s*'([0-9a-f]{64})'\)/g),
  ].map(([, name, oldChecksum, newChecksum]) => ({
    name,
    oldChecksum,
    newChecksum,
  }));
  const names = edited.map(({ name }) => name);

  const recorded = async () =>
    (
      await own.db.query<{ name: string; checksum: string }>(
        `SELECT migration_name AS name, checksum FROM _prisma_migrations
         WHERE migration_name = ANY($1) ORDER BY migration_name`,
        [names],
      )
    ).rows;
  const byName = (pick: (row: (typeof edited)[number]) => string) =>
    edited
      .map((row) => ({ name: row.name, checksum: pick(row) }))
      .sort((a, b) => a.name.localeCompare(b.name));

  it('lists each migration once, with the checksum of its file now', () => {
    expect(edited.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    for (const { name, newChecksum } of edited) {
      const file = readFileSync(
        path.join(backend, 'prisma', 'migrations', name, 'migration.sql'),
      );
      expect(createHash('sha256').update(file).digest('hex'), name).toBe(
        newChecksum,
      );
    }
  });

  // The previous image applied today's files: Prisma recorded the sha256 of
  // each file, the checksum the start moves the old ones to.
  it('Prisma records the sha256 of the file it applied', async () => {
    expect(await recorded()).toEqual(byName((row) => row.newChecksum));
  });

  it(
    'a database that applied the old files gets the new checksums, and a checksum it does not know stays',
    async () => {
      for (const { name, oldChecksum } of edited) {
        await own.db.query(
          'UPDATE _prisma_migrations SET checksum = $2 WHERE migration_name = $1',
          [name, oldChecksum],
        );
      }
      const [unknown] = names;
      await own.db.query(
        'UPDATE _prisma_migrations SET checksum = $2 WHERE migration_name = $1',
        [unknown, 'f'.repeat(64)],
      );

      const start = startNewImage();

      expect(start.status, start.output).toBe(0);
      expect(await recorded()).toEqual(
        byName((row) =>
          row.name === unknown ? 'f'.repeat(64) : row.newChecksum,
        ),
      );
    },
    3 * MINUTES,
  );

  // A new database has no migrations table until the first deploy: the step
  // runs on it, changes nothing, and leaves the table to `migrate deploy`.
  it(
    'runs on a database without the migrations table, and creates nothing',
    async () => {
      const serverUrl = new URL(process.env.DATABASE_URL ?? '');
      const empty = `migrate_empty_${uniqueSuffix()}`.toLowerCase();
      const emptyUrl = new URL(serverUrl);
      emptyUrl.pathname = `/${empty}`;
      const admin = new pg.Client({ connectionString: serverUrl.toString() });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE "${empty}"`);
        const result = spawnSync(
          process.execPath,
          [
            path.join(backend, 'node_modules', 'prisma', 'build', 'index.js'),
            'db',
            'execute',
            '--file',
            'scripts/realign-migration-checksums.sql',
          ],
          {
            cwd: backend,
            env: { ...process.env, DATABASE_URL: emptyUrl.toString() },
            encoding: 'utf8',
            timeout: 2 * MINUTES,
          },
        );
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);

        const db = new pg.Client({ connectionString: emptyUrl.toString() });
        await db.connect();
        try {
          const { rows } = await db.query<{ table: string | null }>(
            `SELECT to_regclass('_prisma_migrations')::text AS table`,
          );
          expect(rows).toEqual([{ table: null }]);
        } finally {
          await db.end();
        }
      } finally {
        await admin.query(`DROP DATABASE IF EXISTS "${empty}" WITH (FORCE)`);
        await admin.end();
      }
    },
    3 * MINUTES,
  );
});
