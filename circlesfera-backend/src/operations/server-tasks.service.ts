import { Inject, Injectable } from '@nestjs/common';
import { ServerTask } from '@prisma/client';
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
 * `never`: no run was ever noted, as in an environment without the cron.
 * `failed`: the last run failed, though one before it is recent enough.
 * `late`: none has worked for longer than the task may go without.
 */
export type ServerTaskState = 'ok' | 'failed' | 'late' | 'never';

export interface ServerTaskReport {
  task: ServerTask;
  state: ServerTaskState;
  lastRunAt: string | null;
  lastGoodAt: string | null;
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
    const newest = { finishedAt: 'desc' } as const;
    const [last, good] = await Promise.all([
      this.prisma.serverTaskRun.findFirst({
        where: { task },
        orderBy: newest,
      }),
      this.prisma.serverTaskRun.findFirst({
        where: { task, succeeded: true },
        orderBy: newest,
      }),
    ]);
    const lateAfterHours = SERVER_TASK_LATE_HOURS[task];
    let state: ServerTaskState = 'ok';
    if (!last) state = 'never';
    else if (!good || isBackupStale(good.finishedAt, lateAfterHours, now))
      state = 'late';
    else if (!last.succeeded) state = 'failed';
    return {
      task,
      state,
      lastRunAt: last?.finishedAt.toISOString() ?? null,
      lastGoodAt: good?.finishedAt.toISOString() ?? null,
      sizeBytes: good?.sizeBytes == null ? null : Number(good.sizeBytes),
      lateAfterHours,
    };
  }
}
