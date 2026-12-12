import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { REDIS_MEMORY_ALERT_RATIO } from '../health/resource-budgets.js';
import { DailyAlertGate, utcDay } from '../observability/daily-alert-gate.js';
import {
  type ServerResources,
  ServerResourcesService,
} from './server-resources.service.js';

/** The resources the health check watches and nothing escalated before. */
export type ResourceAlertKey =
  | 'disk'
  | 'heap'
  | 'rss'
  | 'database_unreachable'
  | 'redis_unreachable'
  | 'redis_memory';

export interface ResourceAlert {
  key: ResourceAlertKey;
  message: string;
}

const GIB = 1024 * 1024 * 1024;
const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
const gib = (bytes: number) => `${(bytes / GIB).toFixed(2)} GB`;

/**
 * The ALERT thresholds of ADR-0024 crossed in one reading. Disk, RAM,
 * database and Redis had recurring detection (the health check) but no
 * escalation; these are those thresholds, the same numbers. Plus Redis
 * near its own maxmemory (REDIS_MEMORY_ALERT_RATIO), which the health
 * check cannot see.
 */
export function crossedThresholds(resources: ServerResources): ResourceAlert[] {
  const alerts: ResourceAlert[] = [];
  const root = resources.disks.root;
  if (root && root.usedRatio >= resources.disks.alertRatio) {
    alerts.push({
      key: 'disk',
      message: `Disk of the server at ${percent(root.usedRatio)} (ADR-0024 alert at ${percent(resources.disks.alertRatio)})`,
    });
  }
  const { heapUsedBytes, heapAlertBytes, rssBytes, rssAlertBytes } =
    resources.process;
  if (heapUsedBytes >= heapAlertBytes) {
    alerts.push({
      key: 'heap',
      message: `Backend heap at ${gib(heapUsedBytes)} (ADR-0024 alert at ${gib(heapAlertBytes)})`,
    });
  }
  if (rssBytes >= rssAlertBytes) {
    alerts.push({
      key: 'rss',
      message: `Backend memory (RSS) at ${gib(rssBytes)} (ADR-0024 alert at ${gib(rssAlertBytes)})`,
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
 * Tells the team, through the incident channel (Slack, ADR-0019's
 * system.incident), when a resource crosses its ADR-0024 ALERT threshold,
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
  ) {
    this.gate = new DailyAlertGate(redis, 'ops:resource-alert');
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async checkThresholds(now = new Date()): Promise<ResourceAlertKey[]> {
    let alerts: ResourceAlert[];
    try {
      alerts = crossedThresholds(await this.resources.collect());
    } catch (error) {
      this.logger.warn('Could not read the server resources', error);
      return [];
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
