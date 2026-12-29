import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ServerTasksService } from '../src/operations/server-tasks.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const slashes = (path: string) => path.replaceAll('\\', '/');
const SCRIPT = slashes(
  fileURLToPath(
    new URL('../../scripts/record-server-task.sh', import.meta.url),
  ),
);

// What the server's cron notes is written by a script, outside the backend:
// only a real database says that its statements fit the table and that the
// Operations page reads them.
describe('The tasks of the server, from the script to the report (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let folder: string;

  // Runs the script with a container that only says what it was given, and
  // hands that statement to the database.
  const note = async (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        SQL_REACH: `bash ${slashes(join(folder, 'say.sh'))}`,
      },
    });
    expect(status, stderr).toBe(0);
    await prisma.$executeRawUnsafe(stdout.trim());
  };

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'server-tasks-'));
    // The last thing it is given is the statement.
    writeFileSync(
      join(folder, 'say.sh'),
      'for last; do :; done; echo "$last"\n',
    );
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.serverTaskRun.deleteMany();
  });

  afterAll(async () => {
    await prisma.serverTaskRun.deleteMany();
    await app.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it('is expected once, and then says how each run ended', async () => {
    for (const task of ['DATABASE_BACKUP', 'MEDIA_BACKUP', 'RESTORE_DRILL']) {
      await note(task, 'expected');
      await note(task, 'expected');
    }
    expect(await prisma.serverTaskRun.count()).toBe(3);

    await note('DATABASE_BACKUP', 'ok', '320000');
    await note('MEDIA_BACKUP', 'failed');
    await note('DATABASE_BACKUP', 'expected');

    const { tasks } = await app.get(ServerTasksService).report();
    expect(tasks).toMatchObject([
      { task: 'DATABASE_BACKUP', state: 'ok', sizeBytes: 320_000 },
      { task: 'MEDIA_BACKUP', state: 'failed', lastGoodAt: null },
      { task: 'RESTORE_DRILL', state: 'never', lastFailedAt: null },
    ]);
    expect(await prisma.serverTaskRun.count()).toBe(5);
  });
});
