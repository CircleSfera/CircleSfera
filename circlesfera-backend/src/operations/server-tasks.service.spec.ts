import { describe, expect, it, vi } from 'vitest';
import { ServerTasksService } from './server-tasks.service.js';

const NOW = new Date('2026-11-25T10:00:00.000Z');
const hoursAgo = (hours: number) =>
  new Date(NOW.getTime() - hours * 60 * 60 * 1000);

interface Run {
  task: string;
  outcome: string;
  sizeBytes: bigint | null;
  finishedAt: Date;
}

const run = (
  task: string,
  hours: number,
  outcome = 'WORKED',
  sizeBytes: bigint | null = null,
): Run => ({ task, outcome, sizeBytes, finishedAt: hoursAgo(hours) });

/** The table with these runs, answering what is asked of it. */
async function report(runs: Run[]) {
  const findFirst = vi.fn(
    async ({
      where,
      orderBy,
    }: {
      where: { task: string; outcome?: string };
      orderBy: { finishedAt: 'asc' | 'desc' };
    }) => {
      const found = runs
        .filter(
          ({ task, outcome }) =>
            task === where.task &&
            (where.outcome === undefined || outcome === where.outcome),
        )
        .toSorted((a, b) => a.finishedAt.getTime() - b.finishedAt.getTime());
      return found.at(orderBy.finishedAt === 'asc' ? 0 : -1) ?? null;
    },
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
      run('DATABASE_BACKUP', 32, 'WORKED', 100n),
      run('DATABASE_BACKUP', 8, 'WORKED', 320_000n),
      run('MEDIA_BACKUP', 7, 'WORKED', 86_000_000n),
      run('RESTORE_DRILL', 78),
    ]);

    expect(tasks.DATABASE_BACKUP).toEqual({
      task: 'DATABASE_BACKUP',
      state: 'ok',
      lastGoodAt: hoursAgo(8).toISOString(),
      lastFailedAt: null,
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

  it('tells a failed run from one that is late', async () => {
    const tasks = await report([
      run('RESTORE_DRILL', 10 * 24),
      run('RESTORE_DRILL', 3 * 24, 'FAILED'),
      // It never worked: one failure is not yet a delay, and a day of them is.
      run('DATABASE_BACKUP', 9, 'EXPECTED'),
      run('DATABASE_BACKUP', 8, 'FAILED'),
      run('MEDIA_BACKUP', 32, 'FAILED'),
      run('MEDIA_BACKUP', 8, 'FAILED'),
    ]);

    expect(tasks.RESTORE_DRILL).toMatchObject({
      state: 'failed',
      lastGoodAt: hoursAgo(10 * 24).toISOString(),
      lastFailedAt: hoursAgo(3 * 24).toISOString(),
    });
    expect(tasks.DATABASE_BACKUP).toMatchObject({
      state: 'failed',
      lastGoodAt: null,
    });
    expect(tasks.MEDIA_BACKUP).toMatchObject({
      state: 'late',
      lastGoodAt: null,
    });
  });

  it('still tells of the last failure once a later run worked', async () => {
    const tasks = await report([
      run('DATABASE_BACKUP', 32, 'FAILED'),
      run('DATABASE_BACKUP', 8, 'WORKED', 320_000n),
    ]);

    expect(tasks.DATABASE_BACKUP).toMatchObject({
      state: 'ok',
      lastGoodAt: hoursAgo(8).toISOString(),
      lastFailedAt: hoursAgo(32).toISOString(),
    });
  });

  it('is late when it was expected and never ran, and not where it is not expected', async () => {
    const tasks = await report([
      run('DATABASE_BACKUP', 27, 'EXPECTED'),
      run('MEDIA_BACKUP', 5, 'EXPECTED'),
    ]);

    expect(tasks.DATABASE_BACKUP).toMatchObject({
      state: 'late',
      lastFailedAt: null,
    });
    expect(tasks.MEDIA_BACKUP).toMatchObject({
      state: 'never',
      lastFailedAt: null,
    });
    expect(tasks.RESTORE_DRILL.state).toBe('never');
  });
});
