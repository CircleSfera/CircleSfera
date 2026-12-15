import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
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
// refuses before changing anything (the username duplicates check, PD-110)
// is never left recorded as failed, the previous image (without it) starts
// on that database, and an index build that failed halfway is dropped and
// built again.
const backend = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const CHECK = '20270113090000_profiles_username_case_duplicates_check';
const INDEX = '20270113090100_profiles_username_lower_index';
const MINUTES = 60_000;

describe('Migrations at start: a failure that changed nothing never stays recorded (e2e)', () => {
  const name = `migrate_recovery_${uniqueSuffix()}`.toLowerCase();
  const serverUrl = new URL(process.env.DATABASE_URL ?? '');
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  let image: string;
  let db: pg.Client;

  // The image's files: its config, schema, migrations and wrapper, with the
  // backend's installed packages. `withNewMigrations: false` is the previous
  // image, which does not have this change's two migrations.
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
          withNewMigrations || ![CHECK, INDEX].includes(path.basename(source)),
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
    cpSync(
      path.join(backend, 'scripts', 'prisma-migrate-deploy.sh'),
      path.join(image, 'scripts', 'prisma-migrate-deploy.sh'),
    );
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
