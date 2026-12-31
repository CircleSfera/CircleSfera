import { AD_RETENTION_FLAG, ErrorCode } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction, type Prisma } from '@prisma/client';
import type { Cache } from 'cache-manager';
import type Stripe from 'stripe';
import { AdRetentionService } from '../ad-delivery/ad-retention.service.js';
import { AIService } from '../ai/ai.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { containsIgnoringCase } from '../common/utils/like-filter.util.js';
import {
  FIRST_PROFILE_ORDER,
  withPrimaryProfile,
} from '../common/utils/user-profile-shape.util.js';
import { PaymentNoticesService } from '../payments/payment-notices.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

// Admin operations that are orthogonal to core user/content moderation:
// AI vector firewall signatures, per-user experiment overrides,
// Support tickets, feature flags, and webhook event ops.
@Injectable()
export class AdminOpsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AIService) private readonly aiService: AIService,
    @Inject(PaymentNoticesService)
    private readonly paymentNotices: PaymentNoticesService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(AdRetentionService)
    private readonly adRetention: AdRetentionService,
  ) {}

  private async logAction(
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

  async getFirewallSignatures(page = 1, limit = 20) {
    const skip = (page - 1) * limit;

    const [signatures, total] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT id, category, "textPreview", "createdAt"
        FROM moderation_signatures
        ORDER BY "createdAt" DESC
        LIMIT ${limit} OFFSET ${skip}
      `,
      this.prisma.moderationSignature.count(),
    ]);

    return {
      data: signatures,
      meta: {
        total: Number(total),
        page,
        limit,
        totalPages: Math.ceil(Number(total) / limit),
      },
    };
  }

  async addFirewallSignature(adminId: string, text: string, category: string) {
    if (!text || text.trim().length === 0) {
      throw AppException.BadRequest(
        ErrorCode.INVALID_INPUT,
        'Text cannot be empty',
      );
    }

    const embedding = await this.aiService.generateEmbedding(text);

    await this.prisma.$executeRaw`
      INSERT INTO moderation_signatures (id, category, vector, "textPreview")
      VALUES (gen_random_uuid(), ${category}, ${JSON.stringify(embedding)}::vector, ${text.substring(0, 500)})
    `;

    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'firewall',
      'new_rule',
      `Added firewall rule for category: ${category}`,
    );

    return { success: true };
  }

  async deleteFirewallSignature(adminId: string, id: string) {
    await this.prisma.moderationSignature.delete({
      where: { id },
    });

    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'firewall',
      id,
      `Deleted firewall rule`,
    );

    return { success: true };
  }

  async getUserExperiments(page = 1, limit = 20, search?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.UserExperimentWhereInput = search
      ? {
          OR: [
            { experimentKey: containsIgnoringCase(search) },
            {
              user: {
                profiles: {
                  some: { username: containsIgnoringCase(search) },
                },
              },
            },
          ],
        }
      : {};

    const [experiments, total] = await Promise.all([
      this.prisma.userExperiment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              profiles: {
                orderBy: FIRST_PROFILE_ORDER,
                select: { avatar: true, fullName: true, username: true },
              },
            },
          },
        },
      }),
      this.prisma.userExperiment.count({ where }),
    ]);

    return {
      data: experiments.map((experiment) => ({
        ...experiment,
        user: experiment.user ? withPrimaryProfile(experiment.user) : null,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async assignUserExperiment(
    adminId: string,
    userId: string,
    experimentKey: string,
    variant: string,
  ) {
    // Its people are taken by chance, or its results say nothing, and they are
    // let go after a time.
    if (experimentKey === AD_RETENTION_FLAG) {
      throw AppException.BadRequest(
        ErrorCode.EXPERIMENT_PEOPLE_BY_CHANCE,
        'Nobody is put in this test by hand',
      );
    }
    const experiment = await this.prisma.userExperiment.upsert({
      where: {
        userId_experimentKey: { userId, experimentKey },
      },
      update: { variant },
      create: { userId, experimentKey, variant },
      include: {
        user: {
          select: {
            profiles: {
              orderBy: FIRST_PROFILE_ORDER,
              select: { username: true },
            },
          },
        },
      },
    });

    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'user_experiment',
      experiment.id,
      `Assigned ${experiment.user?.profiles[0]?.username || userId} to ${experimentKey} (${variant})`,
    );

    return experiment;
  }

  async removeUserExperiment(adminId: string, id: string) {
    const experiment = await this.prisma.userExperiment.delete({
      where: { id },
      include: {
        user: {
          select: {
            profiles: {
              orderBy: FIRST_PROFILE_ORDER,
              select: { username: true },
            },
          },
        },
      },
    });

    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'user_experiment',
      id,
      `Removed ${experiment.user?.profiles[0]?.username || experiment.userId} from ${experiment.experimentKey}`,
    );

    return { success: true };
  }

  // Support tickets

  // Feature flags

  async listFeatureFlags() {
    return this.prisma.featureFlag.findMany({
      orderBy: { key: 'asc' },
    });
  }

  async upsertFeatureFlag(
    adminId: string,
    data: {
      key: string;
      name?: string;
      description?: string;
      isEnabled?: boolean;
      percentage?: number;
    },
  ) {
    if (!data.key?.trim()) {
      throw AppException.BadRequest(
        ErrorCode.FEATURE_FLAG_KEY_INVALID,
        'key is required',
      );
    }
    const key = data.key.trim();
    if (!/^[a-z][a-z0-9_]{1,79}$/.test(key)) {
      throw AppException.BadRequest(
        ErrorCode.FEATURE_FLAG_KEY_INVALID,
        'key must be snake_case (lowercase letters, digits, underscores), 2–80 characters, starting with a letter',
      );
    }
    if (
      data.percentage !== undefined &&
      (data.percentage < 0 || data.percentage > 100)
    ) {
      throw AppException.BadRequest(
        ErrorCode.INVALID_INPUT,
        'percentage must be 0–100',
      );
    }

    const flag = await this.prisma.featureFlag.upsert({
      where: { key },
      update: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined
          ? { description: data.description }
          : {}),
        ...(data.isEnabled !== undefined ? { isEnabled: data.isEnabled } : {}),
        ...(data.percentage !== undefined
          ? { percentage: data.percentage }
          : {}),
      },
      create: {
        key,
        name: data.name || key,
        description: data.description,
        isEnabled: data.isEnabled ?? false,
        percentage: data.percentage ?? 0,
      },
    });

    await this.cacheManager.del(`feature_flag:${key}`);
    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'feature_flag',
      flag.id,
      `Upserted flag ${key} enabled=${flag.isEnabled} pct=${flag.percentage}`,
    );
    if (key === AD_RETENTION_FLAG) await this.adRetention.endOthersThan(flag);

    return flag;
  }

  async deleteFeatureFlag(adminId: string, key: string) {
    const flag = await this.prisma.featureFlag.findUnique({ where: { key } });
    if (!flag) {
      throw AppException.NotFound(
        ErrorCode.FEATURE_FLAG_NOT_FOUND,
        `Feature flag '${key}' not found`,
      );
    }

    await this.prisma.featureFlag.delete({ where: { key } });
    await this.cacheManager.del(`feature_flag:${key}`);
    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'feature_flag',
      flag.id,
      `Deleted flag ${key}`,
    );
    if (key === AD_RETENTION_FLAG) {
      await this.adRetention.endOthersThan({ isEnabled: false, percentage: 0 });
    }

    return { success: true };
  }

  // Webhook events

  async getWebhookEvents(page = 1, limit = 20, status?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.WebhookEventWhereInput = {};
    if (status && ['PENDING', 'PROCESSED', 'FAILED'].includes(status)) {
      where.status = status;
    }

    const [events, total] = await Promise.all([
      this.prisma.webhookEvent.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          provider: true,
          externalId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          processedAt: true,
        },
      }),
      this.prisma.webhookEvent.count({ where }),
    ]);

    return {
      data: events,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getWebhookEvent(id: string) {
    const event = await this.prisma.webhookEvent.findUnique({
      where: { id },
    });
    if (!event) {
      throw AppException.NotFound(
        ErrorCode.WEBHOOK_EVENT_NOT_FOUND,
        'Webhook event not found',
      );
    }
    return event;
  }

  // Reprocess a FAILED or PENDING Stripe webhook from stored payload.
  // PROCESSED events are rejected to avoid double-application.
  async replayWebhookEvent(adminId: string, id: string) {
    const stored = await this.prisma.webhookEvent.findUnique({
      where: { id },
    });
    if (!stored) {
      throw AppException.NotFound(
        ErrorCode.WEBHOOK_EVENT_NOT_FOUND,
        'Webhook event not found',
      );
    }
    if (stored.status === 'PROCESSED') {
      throw AppException.BadRequest(
        ErrorCode.WEBHOOK_EVENT_ALREADY_PROCESSED,
        'Event already processed',
      );
    }
    if (stored.provider !== 'stripe') {
      throw AppException.BadRequest(
        ErrorCode.WEBHOOK_REPLAY_NOT_SUPPORTED,
        `Replay not supported for provider: ${stored.provider}`,
      );
    }

    // Checked before the event is marked: one that cannot be processed again
    // keeps saying what happened to it.
    const payload = stored.payload as unknown as Stripe.Event;
    if (!payload?.id) {
      throw AppException.BadRequest(
        ErrorCode.WEBHOOK_REPLAY_NOT_SUPPORTED,
        'Stored payload missing Stripe event id',
      );
    }

    // Never over a PROCESSED written meanwhile by the provider's own retry.
    await this.prisma.webhookEvent.updateMany({
      where: { id, status: { not: 'PROCESSED' } },
      data: { status: 'PENDING' },
    });

    await this.paymentNotices.processWebhookEvent(payload);

    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'webhook_event',
      id,
      `Replayed ${stored.externalId}`,
    );

    return this.prisma.webhookEvent.findUnique({ where: { id } });
  }
}
