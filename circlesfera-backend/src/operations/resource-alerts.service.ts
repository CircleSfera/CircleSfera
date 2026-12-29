import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import {
  LIVE_ALERT_RATIO,
  LIVE_PEOPLE_SENT_MOST,
  LIVE_TRACKS_RECORDED_MOST,
  REDIS_MEMORY_ALERT_RATIO,
} from '../health/resource-budgets.js';
import {
  LiveCapacityService,
  type LiveLoad,
} from '../live/capacity/live-capacity.service.js';
import { DailyAlertGate, utcDay } from '../observability/daily-alert-gate.js';
import {
  type ServerResources,
  ServerResourcesService,
} from './server-resources.service.js';
import {
  type ServerTaskReport,
  ServerTasksService,
} from './server-tasks.service.js';

/** The resources the health check watches and nothing escalated before. */
export type ResourceAlertKey =
  | 'disk'
  | 'heap'
  | 'rss'
  | 'database_unreachable'
  | 'redis_unreachable'
  | 'redis_memory'
  | 'lives'
  | 'live_recordings'
  | 'database_backup'
  | 'media_backup'
  | 'restore_drill';

export interface ResourceAlert {
  key: ResourceAlertKey;
  message: string;
}

const GIB = 1024 * 1024 * 1024;
const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
const gib = (bytes: number) => `${(bytes / GIB).toFixed(2)} GB`;

/**
 * The ALERT thresholds of the resource budgets crossed in one reading. The
 * health check watches disk, RAM, database and Redis but tells no one;
 * these are its thresholds, the same numbers. Plus Redis
 * near its own maxmemory (REDIS_MEMORY_ALERT_RATIO), which the health
 * check cannot see.
 */
export function crossedThresholds(resources: ServerResources): ResourceAlert[] {
  const alerts: ResourceAlert[] = [];
  const root = resources.disks.root;
  if (root && root.usedRatio >= resources.disks.alertRatio) {
    alerts.push({
      key: 'disk',
      message: `Disk of the server at ${percent(root.usedRatio)} (alert at ${percent(resources.disks.alertRatio)})`,
    });
  }
  const { heapUsedBytes, heapAlertBytes, rssBytes, rssAlertBytes } =
    resources.process;
  if (heapUsedBytes >= heapAlertBytes) {
    alerts.push({
      key: 'heap',
      message: `Backend heap at ${gib(heapUsedBytes)} (alert at ${gib(heapAlertBytes)})`,
    });
  }
  if (rssBytes >= rssAlertBytes) {
    alerts.push({
      key: 'rss',
      message: `Backend memory (RSS) at ${gib(rssBytes)} (alert at ${gib(rssAlertBytes)})`,
    });
  }
  if (!resources.database.reachable) {
    alerts.push({
      key: 'database_unreachable',
      message: 'The database does not answer the backend',
    });
  }
  if (!resources.redis.reachable) {
    alerts.push({
      key: 'redis_unreachable',
      message: 'Redis does not answer the backend',
    });
  }
  const { usedMemoryBytes, maxMemoryBytes } = resources.redis;
  // maxmemory 0 is Redis with no limit of its own: nothing to be near.
  if (
    resources.redis.reachable &&
    usedMemoryBytes !== null &&
    maxMemoryBytes !== null &&
    maxMemoryBytes > 0 &&
    usedMemoryBytes / maxMemoryBytes >= REDIS_MEMORY_ALERT_RATIO
  ) {
    alerts.push({
      key: 'redis_memory',
      message: `Redis memory at ${percent(usedMemoryBytes / maxMemoryBytes)} of its maxmemory (${gib(usedMemoryBytes)} of ${gib(maxMemoryBytes)}; alert at ${percent(REDIS_MEMORY_ALERT_RATIO)}): at 100% it refuses writes`,
    });
  }
  return alerts;
}

/**
 * Whether the lives, or their recordings, are near what was measured that the
 * server takes. Nothing is refused by it.
 */
export function crossedByLives(load: LiveLoad): ResourceAlert[] {
  const alerts: ResourceAlert[] = [];
  const sent = (load.peopleSent ?? 0) / LIVE_PEOPLE_SENT_MOST;
  if (sent >= LIVE_ALERT_RATIO) {
    alerts.push({
      key: 'lives',
      message: `Lives at ${percent(sent)} of what the live service was measured to take (${load.peopleSent} of about ${LIVE_PEOPLE_SENT_MOST} times a person on screen is sent to one watching; alert at ${percent(LIVE_ALERT_RATIO)}): past it every live gets worse`,
    });
  }
  const recorded = (load.tracksRecorded ?? 0) / LIVE_TRACKS_RECORDED_MOST;
  if (recorded >= LIVE_ALERT_RATIO) {
    alerts.push({
      key: 'live_recordings',
      message: `Recordings of lives at ${percent(recorded)} of what the recorder takes (${load.tracksRecorded} of about ${LIVE_TRACKS_RECORDED_MOST} cameras and microphones; alert at ${percent(LIVE_ALERT_RATIO)}): past it lives go on unrecorded`,
    });
  }
  return alerts;
}

const TASK_ALERTS: Record<
  ServerTaskReport['task'],
  { key: ResourceAlertKey; name: string }
> = {
  DATABASE_BACKUP: {
    key: 'database_backup',
    name: 'The nightly copy of the database',
  },
  MEDIA_BACKUP: {
    key: 'media_backup',
    name: 'The nightly copy of the media',
  },
  RESTORE_DRILL: {
    key: 'restore_drill',
    name: 'The check that the copies can be restored',
  },
};

/**
 * The copies, or their check, that have not worked for too long. A run that
 * fails tells of itself from the server; this also covers one that is
 * expected and never ran.
 */
export function lateTasks(tasks: ServerTaskReport[]): ResourceAlert[] {
  return tasks
    .filter(({ state }) => state === 'late')
    .map(({ task, lastGoodAt, lateAfterHours }) => ({
      key: TASK_ALERTS[task].key,
      message: `${TASK_ALERTS[task].name} has not worked for more than ${lateAfterHours} hours (last good one: ${lastGoodAt ?? 'none noted'})`,
    }));
}

/**
 * Tells the team, through the incident channel (Slack, the
 * system.incident event), when a resource crosses its ALERT threshold,
 * at most once per threshold per day (UTC).
 */
@Injectable()
export class ResourceAlertsService {
  private readonly logger = new Logger(ResourceAlertsService.name);
  private readonly gate: DailyAlertGate;

  constructor(
    @Inject(ServerResourcesService)
    private readonly resources: ServerResourcesService,
    @Inject(REDIS_CLIENT) redis: Redis,
    @Inject(EventEmitter2) private readonly events: EventEmitter2,
    @Inject(LiveCapacityService) private readonly lives: LiveCapacityService,
    @Inject(ServerTasksService) private readonly tasks: ServerTasksService,
  ) {
    this.gate = new DailyAlertGate(redis, 'ops:resource-alert');
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async checkThresholds(now = new Date()): Promise<ResourceAlertKey[]> {
    // One that cannot be read does not silence the other.
    const alerts: ResourceAlert[] = [];
    try {
      alerts.push(...crossedThresholds(await this.resources.collect()));
    } catch (error) {
      this.logger.warn('Could not read the server resources', error);
    }
    try {
      alerts.push(...crossedByLives(await this.lives.load()));
    } catch (error) {
      this.logger.warn('Could not read what the lives take', error);
    }
    try {
      alerts.push(...lateTasks((await this.tasks.report(now)).tasks));
    } catch (error) {
      this.logger.warn('Could not read how the copies went', error);
    }
    const day = utcDay(now);
    const sent: ResourceAlertKey[] = [];
    for (const alert of alerts) {
      const claim = await this.gate.claim(alert.key, day, now.getTime());
      if (!claim) continue;
      this.events.emit('system.incident', {
        message: `[Resource alert] ${alert.message}`,
        path: 'operational://resources',
        statusCode: 503,
        timestamp: now.toISOString(),
        // Marked sent for the day only once it reached Slack.
        onDelivered: (delivered: boolean) =>
          delivered ? void claim.delivered() : claim.failed(),
      });
      sent.push(alert.key);
    }
    return sent;
  }
}
