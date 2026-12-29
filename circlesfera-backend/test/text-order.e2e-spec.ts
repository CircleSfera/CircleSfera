import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueSuffix } from './utils/unique-id.js';

// scripts/follow-text-order.ts, run as a deploy runs it, on a database of its
// own that says it was built with another system library.
const backend = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const MINUTE = 60_000;

describe('The indexes on text follow the library the database runs on (e2e)', () => {
  const name = `text_order_${uniqueSuffix()}`.toLowerCase();
  const serverUrl = new URL(process.env.DATABASE_URL ?? '');
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  let admin: pg.Client;
  let db: pg.Client;

  const follow = (apply: boolean) => {
    const result = spawnSync('node', ['scripts/follow-text-order.ts'], {
      cwd: backend,
      env: {
        ...process.env,
        DATABASE_URL: url.toString(),
        APPLY: apply ? '1' : '',
      },
      encoding: 'utf8',
      timeout: MINUTE,
    });
    return {
      status: result.status,
      output: `${result.stdout}\n${result.stderr}`,
    };
  };
  const setNoted = (database: string, version: string) =>
    admin.query(
      'UPDATE pg_database SET datcollversion = $2 WHERE datname = $1',
      [database, version],
    );
  const followed = async (database: string) =>
    (
      await admin.query<{ same: boolean }>(
        `SELECT datcollversion = pg_database_collation_actual_version(oid) AS same
         FROM pg_database WHERE datname = $1`,
        [database],
      )
    ).rows[0].same;
  // The file of each index: another one once it is built again.
  const files = async () =>
    Object.fromEntries(
      (
        await db.query<{ relname: string; relfilenode: string }>(
          `SELECT relname, relfilenode::text FROM pg_class
           WHERE relkind = 'i' AND relnamespace = 'public'::regnamespace`,
        )
      ).rows.map((row) => [row.relname, row.relfilenode]),
    );

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    await db.query(`
      CREATE TABLE people (id int PRIMARY KEY, name text NOT NULL);
      CREATE UNIQUE INDEX "People_Name" ON people (lower(name));
      INSERT INTO people VALUES (1, 'Ana'), (2, 'Bea');
    `);
  }, MINUTE);

  afterAll(async () => {
    await db?.end();
    await admin.query('ALTER DATABASE template1 REFRESH COLLATION VERSION');
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });

  it(
    'builds again the indexes on text, and only those, and notes the library',
    async () => {
      await setNoted(name, '0.1');
      const before = await files();

      expect(follow(false).status).toBe(0);
      expect(await files()).toEqual(before);
      expect(await followed(name)).toBe(false);

      const run = follow(true);
      expect(run.output).toContain('1 indexes built again');
      expect(run.status).toBe(0);
      const after = await files();
      expect(after.People_Name).not.toBe(before.People_Name);
      expect(after.people_pkey).toBe(before.people_pkey);
      expect(await followed(name)).toBe(true);

      follow(true);
      expect(await files()).toEqual(after);
    },
    MINUTE,
  );

  it(
    'builds again what another library left half done, once back on the one of before',
    async () => {
      await db.query(`COMMENT ON INDEX "People_Name" IS 'text order: another'`);
      expect(await followed(name)).toBe(true);
      const before = await files();

      expect(follow(true).output).toContain('1 indexes built again');

      expect((await files()).People_Name).not.toBe(before.People_Name);
      expect(follow(true).output).not.toContain('built again');
    },
    MINUTE,
  );

  it(
    'lets new databases be made again',
    async () => {
      const copy = `${name}_copy`;
      await setNoted('template1', '0.1');
      await expect(admin.query(`CREATE DATABASE "${copy}"`)).rejects.toThrow(
        /collation version mismatch/,
      );

      expect(follow(true).status).toBe(0);

      await admin.query(`CREATE DATABASE "${copy}"`);
      await admin.query(`DROP DATABASE "${copy}"`);
    },
    MINUTE,
  );

  it(
    'leaves a duplicate as it is, names the index and not the person, and leaves no half-built copy',
    async () => {
      await db.query('COMMENT ON INDEX "People_Name" IS NULL');
      const unique = (is: boolean) =>
        db.query(
          `UPDATE pg_index SET indisunique = $1
           WHERE indexrelid = '"People_Name"'::regclass`,
          [is],
        );
      await unique(false);
      await db.query("INSERT INTO people VALUES (3, 'ANA')");
      await unique(true);
      await setNoted(name, '0.1');
      const before = await files();

      const run = follow(true);

      expect(run.status).toBe(1);
      expect(run.output).toContain(
        'PROBLEM public."People_Name" was not built',
      );
      expect(run.output.toLowerCase()).not.toMatch(/\bana\b/);
      expect(await files()).toEqual(before);
      expect(await followed(name)).toBe(false);
      expect((await db.query('SELECT 1 FROM people')).rows).toHaveLength(3);
    },
    MINUTE,
  );
});
