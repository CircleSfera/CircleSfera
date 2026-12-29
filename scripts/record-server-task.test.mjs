/**
 * What the server's cron notes of its tasks: how one ended reaches the
 * database as told (record-server-task.sh), and the copies and the drill that
 * install-backup-cron.sh writes note how they went, good or bad.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const slashes = (path) => path.replaceAll('\\', '/');
const script = (name) =>
  slashes(fileURLToPath(new URL(`./${name}`, import.meta.url)));

let folder;
const at = (...names) => slashes(join(folder, ...names));

const executable = (file, body) => {
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
};

/** A program of the server that this test stands in for. */
const program = (name, body) => executable(at('bin', name), body);

/**
 * Runs a script with those programs first. The settings of the server are not
 * read: what the script needs of them is given here.
 */
const START = `
export PATH="$(cd "$1/bin" && pwd):$PATH"
source() { :; }
export -f source
shift
exec bash "$@"`;
const run = (file, args = [], env = {}) =>
  spawnSync('bash', ['-c', START, 'bash', at(), file, ...args], {
    encoding: 'utf8',
    env: { ...process.env, POSTGRES_USER: 'u', POSTGRES_DB: 'd', ...env },
  });

const noted = () =>
  existsSync(at('noted'))
    ? readFileSync(at('noted'), 'utf8').trim().split(/\r?\n/)
    : [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'server-tasks-'));
  mkdirSync(at('bin'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('record-server-task.sh', () => {
  const record = (...args) => run(script('record-server-task.sh'), args);

  beforeEach(() => {
    // The last thing it is given is the statement.
    program('docker', `echo "\${@: -1}" >> "${at('noted')}"`);
  });

  it('writes the task, how it ended and the size of the copy', () => {
    assert.equal(record('DATABASE_BACKUP', 'ok', '320000').status, 0);
    assert.equal(record('RESTORE_DRILL', 'failed').status, 0);

    const [copy, drill] = noted();
    assert.match(copy, /SELECT 'DATABASE_BACKUP', 'WORKED', 320000;$/);
    assert.match(drill, /SELECT 'RESTORE_DRILL', 'FAILED', NULL;$/);
  });

  it('writes nothing it does not know, nor a size that is no number', () => {
    assert.equal(record("X'); DROP TABLE users; --", 'ok').status, 2);
    assert.equal(record('MEDIA_BACKUP', 'perhaps').status, 2);
    assert.deepEqual(noted(), []);

    assert.equal(record('MEDIA_BACKUP', 'ok', '1); DROP').status, 0);
    assert.match(noted()[0], /SELECT 'MEDIA_BACKUP', 'WORKED', NULL;$/);
  });

  it('writes that a task is expected only when nothing is noted of it', () => {
    assert.equal(record('MEDIA_BACKUP', 'expected').status, 0);
    assert.match(
      noted()[0],
      /'EXPECTED', NULL WHERE NOT EXISTS \(SELECT 1 FROM server_task_runs WHERE task = 'MEDIA_BACKUP'\);$/,
    );
  });

  it('fails when the database does not take it', () => {
    program('docker', 'exit 1');
    assert.notEqual(record('MEDIA_BACKUP', 'ok').status, 0);
  });
});

describe('the tasks install-backup-cron.sh writes', () => {
  const stub = (name, body) => executable(at('server', 'scripts', name), body);
  const task = (name) => run(at('server', 'scripts', name));

  beforeEach(() => {
    mkdirSync(at('server', 'scripts'), { recursive: true });
    copyFileSync(
      script('install-backup-cron.sh'),
      at('server', 'scripts', 'install-backup-cron.sh'),
    );
    program('crontab', 'cat > /dev/null');
    // Nobody else holds the lock here: it runs what comes after it.
    program('flock', 'shift 3; exec "$@"');
    program('docker', 'printf 12345');
    stub('record-server-task.sh', `echo "$*" >> "${at('noted')}"`);
    stub(
      'backup-media.sh',
      'mkdir -p "$BACKUP_DIR/uploads/uploads_1"\necho photo > "$BACKUP_DIR/uploads/uploads_1/a"',
    );
    stub('backup-restore-drill.sh', 'exit 0');
    const installed = run(
      at('server', 'scripts', 'install-backup-cron.sh'),
      [],
      { BACKUP_DIR: at('copies') },
    );
    assert.equal(installed.status, 0, installed.stderr);
    assert.deepEqual(noted(), [
      'DATABASE_BACKUP expected',
      'MEDIA_BACKUP expected',
      'RESTORE_DRILL expected',
    ]);
    rmSync(at('noted'));
  });

  it('are installed even when it cannot be noted, which has a code of its own', () => {
    stub('record-server-task.sh', 'exit 1');
    rmSync(at('server', 'scripts', '.run-daily-backups.sh'));
    const installed = run(
      at('server', 'scripts', 'install-backup-cron.sh'),
      [],
      { BACKUP_DIR: at('copies') },
    );

    assert.equal(installed.status, 3);
    assert.match(installed.stderr, /could not be noted/);
    task('.run-daily-backups.sh');
    assert.match(
      readFileSync(at('copies', 'backup.log'), 'utf8'),
      /Postgres backup OK/,
    );
  });

  it('note the copies and their sizes', () => {
    task('.run-daily-backups.sh');

    const [database, media] = noted();
    assert.equal(database, 'DATABASE_BACKUP ok 5');
    assert.match(media, /^MEDIA_BACKUP ok \d+$/);
  });

  it('note a copy that fails, and still make the other', () => {
    program('docker', 'exit 1');
    task('.run-daily-backups.sh');
    const [database, media] = noted();
    assert.equal(database, 'DATABASE_BACKUP failed');
    assert.match(media, /^MEDIA_BACKUP ok/);

    rmSync(at('noted'));
    program('docker', 'printf 12345');
    stub('backup-media.sh', 'exit 1');
    task('.run-daily-backups.sh');
    assert.deepEqual(noted(), ['DATABASE_BACKUP ok 5', 'MEDIA_BACKUP failed']);
  });

  it('make the copies all the same when nothing can be noted', () => {
    stub('record-server-task.sh', 'exit 1');
    task('.run-daily-backups.sh');

    const log = readFileSync(at('copies', 'backup.log'), 'utf8');
    assert.match(log, /Postgres backup OK/);
    assert.match(log, /Media backup OK/);
    assert.match(log, /could not be noted/);
    assert.doesNotMatch(log, /FAILED/);
  });

  it('note whether the copies could be restored', () => {
    task('.run-restore-drill.sh');
    stub('backup-restore-drill.sh', 'exit 1');
    task('.run-restore-drill.sh');

    assert.deepEqual(noted(), ['RESTORE_DRILL ok', 'RESTORE_DRILL failed']);
  });
});
