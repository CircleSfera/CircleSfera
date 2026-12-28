import { describe, expect, it, vi } from 'vitest';
import { ServerTasksService } from './server-tasks.service.js';

const NOW = new Date('2026-11-25T10:00:00.000Z');
const hoursAgo = (hours: number) =>
  new Date(NOW.getTime() - hours * 60 * 60 * 1000);

interface Run {
  task: string;
  succeeded: boolean;
  sizeBytes: bigint | null;
  finishedAt: Date;
}

const run = (
  task: string,
  hours: number,
  succeeded = true,
  sizeBytes: bigint | null = null,
): Run => ({ task, succeeded, sizeBytes, finishedAt: hoursAgo(hours) });

/** The table with these runs, answering what is asked of it. */
async function report(runs: Run[]) {
  const findFirst = vi.fn(
    async ({ where }: { where: { task: string; succeeded?: boolean } }) =>
      runs
        .filter(
          ({ task, succeeded }) =>
            task === where.task &&
            (where.succeeded === undefined || succeeded === where.succeeded),
        )
        .toSorted(
          (a, b) => b.finishedAt.getTime() - a.finishedAt.getTime(),
        )[0] ?? null,
  );
  const service = new ServerTasksService({
    serverTaskRun: { findFirst },
  } as never);
  const { tasks } = await service.report(NOW);
  return Object.fromEntries(tasks.map((task) => [task.task, task]));
}

describe('ServerTasksService', () => {
  it('says when each task last worked, and the size of the copy', async () => {
    const tasks = await report([
      run('DATABASE_BACKUP', 32, true, 100n),
      run('DATABASE_BACKUP', 8, true, 320_000n),
      run('MEDIA_BACKUP', 7, true, 86_000_000n),
      run('RESTORE_DRILL', 78),
    ]);

    expect(tasks.DATABASE_BACKUP).toEqual({
      task: 'DATABASE_BACKUP',
      state: 'ok',
      lastRunAt: hoursAgo(8).toISOString(),
      lastGoodAt: hoursAgo(8).toISOString(),
      sizeBytes: 320_000,
      lateAfterHours: 26,
    });
    expect(tasks.MEDIA_BACKUP).toMatchObject({
      state: 'ok',
      sizeBytes: 86_000_000,
    });
    expect(tasks.RESTORE_DRILL).toMatchObject({ state: 'ok', sizeBytes: null });
  });

  it('is late once the last good one is older than it may be', async () => {
    const tasks = await report([
      run('DATABASE_BACKUP', 27),
      run('MEDIA_BACKUP', 26),
      run('RESTORE_DRILL', 15 * 24 + 1),
    ]);

    expect(tasks.DATABASE_BACKUP.state).toBe('late');
    expect(tasks.MEDIA_BACKUP.state).toBe('ok');
    expect(tasks.RESTORE_DRILL.state).toBe('late');
  });

  it('tells a failed run from one that never worked or never ran', async () => {
    const tasks = await report([
      run('RESTORE_DRILL', 10 * 24),
      run('RESTORE_DRILL', 3 * 24, false),
      run('MEDIA_BACKUP', 8, false),
    ]);

    expect(tasks.RESTORE_DRILL).toMatchObject({
      state: 'failed',
      lastRunAt: hoursAgo(3 * 24).toISOString(),
      lastGoodAt: hoursAgo(10 * 24).toISOString(),
    });
    expect(tasks.MEDIA_BACKUP).toMatchObject({
      state: 'late',
      lastGoodAt: null,
    });
    expect(tasks.DATABASE_BACKUP).toMatchObject({
      state: 'never',
      lastRunAt: null,
    });
  });
});
