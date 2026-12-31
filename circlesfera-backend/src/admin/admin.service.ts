import { ErrorCode } from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction, type Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { AppException } from '../common/errors/app.exception.js';
import { containsIgnoringCase } from '../common/utils/like-filter.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  isValidSettingValue,
  SYSTEM_SETTING_DEFAULTS,
} from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import type {
  CreateFirewallRuleDto,
  UpdateFirewallRuleDto,
} from './dto/firewall.dto.js';

const prismaCode = (err: unknown) => (err as { code?: string } | null)?.code;

// A rule that was deleted meanwhile is "not found", not a server error.
function ruleNotFound(err: unknown): never {
  if (prismaCode(err) === 'P2025') {
    throw AppException.NotFound(
      ErrorCode.FIREWALL_RULE_NOT_FOUND,
      'Rule not found',
    );
  }
  throw err;
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @InjectQueue('ai-processing') private readonly aiQueue: Queue,
    @InjectQueue('analytics-processing') private readonly analyticsQueue: Queue,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
  ) {}

  // Log every admin action for accountability.
  async logAction(
    adminId: string,
    action: AdminAction,
    targetType: string,
    targetId: string,
    details?: string,
  ) {
    await this.prisma.adminAuditLog.create({
      data: { adminId, action, targetType, targetId, details },
    });
  }

  // Statistics

  // Basic stats for backwards compatibility.
  async getStats() {
    const [userCount, postCount, storyCount, activeReports] = await Promise.all(
      [
        this.prisma.user.count(),
        this.prisma.post.count(),
        this.prisma.story.count(),
        this.prisma.report.count({ where: { status: 'PENDING' } }),
      ],
    );

    return {
      users: userCount,
      posts: postCount,
      stories: storyCount,
      pendingReports: activeReports,
    };
  }

  // System Health

  async getSystemHealth() {
    // 1. Database Status
    let dbStatus = 'OFFLINE';
    let dbLatency = 0;
    try {
      const start = Date.now();
      await this.prisma.$queryRaw`SELECT 1`;
      dbLatency = Date.now() - start;
      dbStatus = 'ONLINE';
    } catch (e) {
      console.error('Database health check failed:', e);
    }

    // 2. Queue Status
    const [aiCounts, analyticsCounts] = await Promise.all([
      this.aiQueue.getJobCounts('wait', 'active', 'failed', 'completed'),
      this.analyticsQueue.getJobCounts('wait', 'active', 'failed', 'completed'),
    ]);

    // 3. Webhook Health
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [failedWebhooks, processedWebhooks] = await Promise.all([
      this.prisma.webhookEvent.count({
        where: { createdAt: { gte: oneDayAgo }, status: 'FAILED' },
      }),
      this.prisma.webhookEvent.count({
        where: { createdAt: { gte: oneDayAgo }, status: 'PROCESSED' },
      }),
    ]);

    return {
      timestamp: new Date().toISOString(),
      database: {
        status: dbStatus,
        latencyMs: dbLatency,
      },
      queues: {
        ai: aiCounts,
        analytics: analyticsCounts,
      },
      webhooks: {
        failed24h: failedWebhooks,
        processed24h: processedWebhooks,
      },
    };
  }

  // System Settings

  async getSystemSettings() {
    return this.systemSettings.list();
  }

  async updateSystemSettings(
    adminId: string,
    updates: { key: string; value: string; description?: string }[],
  ) {
    if (!updates || !Array.isArray(updates)) return { count: 0 };

    // Every value of the catalog fits its setting before anything is
    // written.
    for (const setting of updates) {
      const known = SYSTEM_SETTING_DEFAULTS.find((s) => s.key === setting?.key);
      if (known && !isValidSettingValue(setting.value)) {
        throw AppException.BadRequest(
          ErrorCode.INVALID_INPUT,
          `${known.key} must be true or false`,
          { key: known.key },
        );
      }
    }

    let count = 0;
    for (const setting of updates) {
      // A setting the app no longer has, sent by a page opened before it was
      // retired, is left out: saving it would bring it back.
      if (!SYSTEM_SETTING_DEFAULTS.some((s) => s.key === setting?.key)) {
        continue;
      }
      await this.prisma.systemSetting.upsert({
        where: { key: setting.key },
        update: { value: setting.value, updatedBy: adminId },
        create: {
          key: setting.key,
          value: setting.value,
          description: setting.description || '',
          updatedBy: adminId,
        },
      });
      count++;
    }

    await this.systemSettings.invalidateAll();

    await this.logAction(
      adminId,
      AdminAction.UPDATE_SETTINGS,
      'system',
      'bulk',
      `Updated ${count} settings`,
    );
    return { count };
  }

  // Firewall Rules

  async getFirewallRules(page = 1, limit = 20, search?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.ModerationRuleWhereInput = {};
    if (search) {
      where.keyword = containsIgnoringCase(search);
    }
    const [data, total] = await Promise.all([
      this.prisma.moderationRule.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.moderationRule.count({ where }),
    ]);
    return { data, meta: { total, page, limit } };
  }

  async createFirewallRule(adminId: string, body: CreateFirewallRuleDto) {
    const rule = await this.prisma.moderationRule
      .create({
        data: {
          keyword: body.keyword,
          action: body.action ?? 'FLAG',
          isActive: body.isActive ?? true,
          createdBy: adminId,
        },
      })
      .catch((err: unknown) => {
        // The phrase of a rule is unique.
        if (prismaCode(err) === 'P2002') {
          throw AppException.Conflict(
            ErrorCode.FIREWALL_RULE_EXISTS,
            'A rule for this phrase already exists',
          );
        }
        throw err;
      });
    await this.logAction(
      adminId,
      AdminAction.UPDATE_SETTINGS,
      'moderation_rule',
      rule.id,
      `Created rule for ${body.keyword}`,
    );
    return rule;
  }

  async updateFirewallRule(
    adminId: string,
    ruleId: string,
    body: UpdateFirewallRuleDto,
  ) {
    if (body.action === undefined && body.isActive === undefined) {
      throw AppException.BadRequest(ErrorCode.BAD_REQUEST, 'Nothing to change');
    }
    const rule = await this.prisma.moderationRule
      .update({
        where: { id: ruleId },
        data: {
          action: body.action,
          isActive: body.isActive,
        },
      })
      .catch(ruleNotFound);
    await this.logAction(
      adminId,
      AdminAction.UPDATE_SETTINGS,
      'moderation_rule',
      ruleId,
      'Updated moderation rule',
    );
    return rule;
  }

  async deleteFirewallRule(adminId: string, ruleId: string) {
    const rule = await this.prisma.moderationRule
      .delete({ where: { id: ruleId } })
      .catch(ruleNotFound);
    await this.logAction(
      adminId,
      AdminAction.UPDATE_SETTINGS,
      'moderation_rule',
      ruleId,
      'Deleted moderation rule',
    );
    return rule;
  }
}
