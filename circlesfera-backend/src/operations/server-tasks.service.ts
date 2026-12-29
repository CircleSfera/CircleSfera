import { Inject, Injectable } from '@nestjs/common';
import { ServerTask, ServerTaskOutcome } from '@prisma/client';
import {
  BACKUP_RETENTION_POLICY,
  isBackupStale,
  RESTORE_DRILL_POLICY,
} from '../common/constants/disaster-recovery.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** How long after its last good run a task counts as late, in hours. */
export const SERVER_TASK_LATE_HOURS: Record<ServerTask, number> = {
  DATABASE_BACKUP: BACKUP_RETENTION_POLICY.MAX_BACKUP_STALENESS_HOURS,
  MEDIA_BACKUP: BACKUP_RETENTION_POLICY.MAX_BACKUP_STALENESS_HOURS,
  RESTORE_DRILL: RESTORE_DRILL_POLICY.MAX_DRILL_STALENESS_HOURS,
};

/**
 * `never`: it has not run yet, or is not expected to, as in an environment
 * without the cron.
 * `failed`: the last run failed, and it is not late.
 * `late`: none has worked for longer than the task may go without, counted
 * from when it was first expected if none ever did.
 */
export type ServerTaskState = 'ok' | 'failed' | 'late' | 'never';

export interface ServerTaskReport {
  task: ServerTask;
  state: ServerTaskState;
  lastGoodAt: string | null;
  // Told even when a later run worked.
  lastFailedAt: string | null;
  // Size of the last good copy; null for the drill, which leaves none.
  sizeBytes: number | null;
  lateAfterHours: number;
}

/**
 * The tasks of the server's cron, the nightly copies and the weekly restore
 * drill, as the server notes them (scripts/record-server-task.sh).
 */
@Injectable()
export class ServerTasksService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async report(now = new Date()): Promise<{ tasks: ServerTaskReport[] }> {
    const tasks = await Promise.all(
      Object.values(ServerTask).map((task) => this.one(task, now)),
    );
    return { tasks };
  }

  private async one(task: ServerTask, now: Date): Promise<ServerTaskReport> {
    const { FAILED, WORKED } = ServerTaskOutcome;
    const [first, good, failed] = await Promise.all([
      this.prisma.serverTaskRun.findFirst({
        where: { task },
        orderBy: { finishedAt: 'asc' },
      }),
      this.prisma.serverTaskRun.findFirst({
        where: { task, outcome: WORKED },
        orderBy: { finishedAt: 'desc' },
      }),
      this.prisma.serverTaskRun.findFirst({
        where: { task, outcome: FAILED },
        orderBy: { finishedAt: 'desc' },
      }),
    ]);
    const since = good ?? first;
    const lateAfterHours = SERVER_TASK_LATE_HOURS[task];
    let state: ServerTaskState = 'ok';
    if (since && isBackupStale(since.finishedAt, lateAfterHours, now))
      state = 'late';
    else if (failed && (!good || failed.finishedAt > good.finishedAt))
      state = 'failed';
    else if (!good) state = 'never';
    return {
      task,
      state,
      lastGoodAt: good?.finishedAt.toISOString() ?? null,
      lastFailedAt: failed?.finishedAt.toISOString() ?? null,
      sizeBytes: good?.sizeBytes == null ? null : Number(good.sizeBytes),
      lateAfterHours,
    };
  }
}
