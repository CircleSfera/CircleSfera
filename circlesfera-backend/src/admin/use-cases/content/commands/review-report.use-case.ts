import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AdminAction,
  NotificationType,
  Prisma,
  ReportStatus,
} from '@prisma/client';
import { accessHasExpired } from '../../../../admin-auth/external-reviewer.js';
import { AppException } from '../../../../common/errors/app.exception.js';
import { goneAs } from '../../../../common/errors/gone-row.js';
import { primaryProfileIdForUser } from '../../../../common/utils/user-profile-shape.util.js';
import type { Notice } from '../../../../notifications/notice-copy.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { ProfileStrikesService } from '../../../../strikes/profile-strikes.service.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

const reportNotFound = () =>
  AppException.NotFound(ErrorCode.REPORT_NOT_FOUND, 'Report not found');

// Deleted between being read and being written.
const reportGone = goneAs(ErrorCode.REPORT_NOT_FOUND, 'Report not found');

@Injectable()
export class ReviewReportUseCase {
  private readonly logger = new Logger(ReviewReportUseCase.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(LogAdminActionUseCase)
    private readonly logAdminAction: LogAdminActionUseCase,
    @Inject(ProfileStrikesService)
    private readonly strikesService: ProfileStrikesService,
  ) {}

  // From CircleSfera: no member of staff is shown to the person.
  private async notifyModeration(params: {
    recipientId: string;
    notice: Notice;
    postId?: string;
  }) {
    await this.notificationsService
      .create({
        recipientId: params.recipientId,
        type: NotificationType.MODERATION,
        notice: params.notice,
        postId: params.postId,
      })
      .catch((e) => this.logger.error(e));
  }

  async updateStatus(
    adminId: string,
    reportId: string,
    status: ReportStatus,
    internalNotes?: string,
  ) {
    const existing = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    const data: Prisma.ReportUncheckedUpdateInput = {
      status,
      resolvedAt:
        status === ReportStatus.RESOLVED || status === ReportStatus.REJECTED
          ? new Date()
          : status === ReportStatus.PENDING
            ? null
            : (existing?.resolvedAt ?? undefined),
      assignedAdminId:
        status === ReportStatus.REVIEWING
          ? adminId
          : status === ReportStatus.PENDING
            ? null
            : (existing?.assignedAdminId ?? undefined),
      ...(internalNotes !== undefined ? { internalNotes } : {}),
    };
    const result = await this.prisma.report
      .update({
        where: { id: reportId },
        data,
      })
      .catch(reportGone);

    let action: AdminAction = AdminAction.REPORT_REVIEWED;
    if (status === ReportStatus.RESOLVED) {
      action = AdminAction.REPORT_RESOLVED;
    } else if (status === ReportStatus.REJECTED) {
      action = AdminAction.REPORT_DISMISSED;
    } else if (status === ReportStatus.REVIEWING) {
      action = AdminAction.REPORT_REVIEWED;
    }
    await this.logAdminAction.execute(adminId, action, 'report', reportId);

    // A report CircleSfera filed itself has nobody to tell.
    if (existing && existing.status !== status && existing.reporterId) {
      await this.notifyModeration({
        recipientId: existing.reporterId,
        notice: {
          key: 'report_updated',
          reportType: existing.targetType,
          status,
        },
        postId: existing.targetType === 'POST' ? existing.targetId : undefined,
      });
    }

    return result;
  }

  async claim(adminId: string, reportId: string) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    if (!report) throw reportNotFound();

    if (
      report.status === ReportStatus.REVIEWING &&
      report.assignedAdminId &&
      report.assignedAdminId !== adminId
    ) {
      throw AppException.Conflict(
        ErrorCode.REPORT_ALREADY_CLAIMED,
        'Report is already claimed by another admin',
        { assignedAdminId: report.assignedAdminId },
      );
    }

    const result = await this.prisma.report
      .update({
        where: { id: reportId },
        data: {
          status: ReportStatus.REVIEWING,
          assignedAdminId: adminId,
          resolvedAt: null,
        },
      })
      .catch(reportGone);
    await this.logAdminAction.execute(
      adminId,
      AdminAction.REPORT_REVIEWED,
      'report',
      reportId,
      'Claimed for review',
    );
    return result;
  }

  async unclaim(adminId: string, reportId: string) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    if (!report) throw reportNotFound();

    if (report.assignedAdminId && report.assignedAdminId !== adminId) {
      throw AppException.Forbidden(
        ErrorCode.REPORT_CLAIMED_BY_OTHER,
        'Only the assignee can unclaim this report',
        { assignedAdminId: report.assignedAdminId },
      );
    }

    const result = await this.prisma.report
      .update({
        where: { id: reportId },
        data: {
          status: ReportStatus.PENDING,
          assignedAdminId: null,
          resolvedAt: null,
        },
      })
      .catch(reportGone);
    await this.logAdminAction.execute(
      adminId,
      AdminAction.REPORT_REVIEWED,
      'report',
      reportId,
      'Unclaimed',
    );
    return result;
  }

  async reassign(adminId: string, reportId: string, toAdminId: string) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    if (!report) throw reportNotFound();

    const target = await this.prisma.adminIdentity.findUnique({
      where: { id: toAdminId },
      select: { id: true, status: true, accessExpiresAt: true },
    });
    if (
      target?.status !== 'ACTIVE' ||
      accessHasExpired(target.accessExpiresAt)
    ) {
      throw AppException.BadRequest(
        ErrorCode.REPORT_ASSIGNEE_NOT_ACTIVE,
        'Target admin identity is not active',
      );
    }

    const result = await this.prisma.report
      .update({
        where: { id: reportId },
        data: {
          status: ReportStatus.REVIEWING,
          assignedAdminId: toAdminId,
          resolvedAt: null,
        },
      })
      .catch(reportGone);
    await this.logAdminAction.execute(
      adminId,
      AdminAction.REPORT_REVIEWED,
      'report',
      reportId,
      `Reassigned to ${toAdminId}`,
    );
    return result;
  }

  async resolveWithPenalty(
    adminId: string,
    reportId: string,
    penaltyAction: 'IGNORE' | 'STRIKE' | 'BAN',
  ) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });

    if (!report) throw reportNotFound();

    let targetUserId: string | null = null;
    let targetProfileId: string | null = null;

    if (report.targetType === 'USER') {
      targetUserId = report.targetId;
      targetProfileId =
        (await primaryProfileIdForUser(this.prisma, report.targetId)) ?? null;
    } else if (report.targetType === 'POST') {
      const post = await this.prisma.post.findUnique({
        where: { id: report.targetId },
        select: { profile: { select: { id: true, userId: true } } },
      });
      if (post) {
        targetUserId = post.profile.userId;
        targetProfileId = post.profile.id;
      }
    } else if (report.targetType === 'STORY') {
      const story = await this.prisma.story.findUnique({
        where: { id: report.targetId },
        select: { profile: { select: { id: true, userId: true } } },
      });
      if (story) {
        targetUserId = story.profile.userId;
        targetProfileId = story.profile.id;
      }
    } else if (report.targetType === 'LIVE') {
      const live = await this.prisma.liveStream.findUnique({
        where: { id: report.targetId },
        select: { host: { select: { id: true, userId: true } } },
      });
      if (live) {
        targetUserId = live.host.userId;
        targetProfileId = live.host.id;
      }
    } else if (report.targetType === 'COMMENT') {
      const comment = await this.prisma.comment.findUnique({
        where: { id: report.targetId },
        select: { profile: { select: { id: true, userId: true } } },
      });
      if (comment) {
        targetUserId = comment.profile.userId;
        targetProfileId = comment.profile.id;
      }
    } else if (report.targetType === 'MESSAGE') {
      const message = await this.prisma.message.findUnique({
        where: { id: report.targetId },
        select: { senderId: true },
      });
      // A reported message is kept while its report is open, so one that is
      // gone cannot be judged here: the sanction is refused, not skipped.
      if (!message && penaltyAction !== 'IGNORE') {
        throw AppException.Conflict(
          ErrorCode.REPORTED_MESSAGE_GONE,
          `The reported message no longer exists: ${penaltyAction} cannot be applied to its sender from this report`,
        );
      }
      if (message) {
        targetProfileId = message.senderId;
        const senderProfile = await this.prisma.profile.findUnique({
          where: { id: message.senderId },
          select: { userId: true },
        });
        if (senderProfile) targetUserId = senderProfile.userId;
      }
    }

    // Sanctions apply to the Profile that committed the infraction. STRIKE
    // is an upheld minor violation: the strike policy turns it into a
    // warning, a strike, a suspension or a ban. BAN is for severe cases and
    // skips the ladder.
    if (penaltyAction === 'STRIKE' && targetProfileId) {
      await this.strikesService.applyViolation({
        adminId,
        profileId: targetProfileId,
        userId: targetUserId,
        reportId,
        reason: report.reason,
      });
    } else if (penaltyAction === 'BAN' && targetProfileId) {
      await this.strikesService.banProfile({
        adminId,
        userId: targetUserId,
        profileId: targetProfileId,
        reason: 'Violation of the community guidelines after a report review',
      });
    } else if (penaltyAction !== 'IGNORE') {
      this.logger.warn(
        `Report ${reportId}: ${penaltyAction} not applied, target Profile not found`,
      );
    }

    await this.logAdminAction.execute(
      adminId,
      AdminAction.REPORT_RESOLVED,
      'REPORT',
      reportId,
      `Resolved with penalty action: ${penaltyAction}`,
    );

    const data = {
      status: ReportStatus.RESOLVED,
      resolvedAt: new Date(),
      assignedAdminId: report.assignedAdminId ?? adminId,
    };
    try {
      return await this.prisma.report.update({ where: { id: reportId }, data });
    } catch (error) {
      // The penalty stands: a report deleted meanwhile, with the Profile that
      // made it, has nothing left to close, and that is no failure.
      if ((error as { code?: string } | null)?.code !== 'P2025') throw error;
      return { ...report, ...data };
    }
  }

  async bulkUpdate(adminId: string, ids: string[], status: ReportStatus) {
    const uniqueIds = [...new Set(ids)].slice(0, 50);
    if (uniqueIds.length === 0) {
      throw AppException.BadRequest(ErrorCode.INVALID_INPUT, 'ids required');
    }
    if (!['PENDING', 'RESOLVED', 'REJECTED', 'REVIEWING'].includes(status)) {
      throw AppException.BadRequest(ErrorCode.INVALID_INPUT, 'Invalid status');
    }

    const data: Prisma.ReportUncheckedUpdateManyInput = { status };

    if (status === ReportStatus.RESOLVED || status === ReportStatus.REJECTED) {
      data.resolvedAt = new Date();
    } else if (status === ReportStatus.PENDING) {
      data.resolvedAt = null;
      data.assignedAdminId = null;
    } else if (status === ReportStatus.REVIEWING) {
      data.resolvedAt = null;
      data.assignedAdminId = adminId;
    }

    const result = await this.prisma.report.updateMany({
      where: { id: { in: uniqueIds } },
      data,
    });

    await this.logAdminAction.execute(
      adminId,
      status === ReportStatus.RESOLVED
        ? AdminAction.REPORT_RESOLVED
        : AdminAction.REPORT_DISMISSED,
      'report',
      'bulk',
      `Bulk updated ${result.count} reports → ${status}`,
    );

    return { updated: result.count };
  }
}
