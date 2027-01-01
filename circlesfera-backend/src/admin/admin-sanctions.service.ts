import { ErrorCode, type UserSessionTerminateEvent } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminAction, NotificationType } from '@prisma/client';
import { deleteRefreshTokens } from '../auth/refresh-token-deletion.js';
import { AppException } from '../common/errors/app.exception.js';
import { FIRST_PROFILE_ORDER } from '../common/utils/user-profile-shape.util.js';
import { ModerationEmailsService } from '../email/moderation-emails.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AdminAccountRecordService,
  userNotFound,
} from './admin-account-record.service.js';

// The measures staff take on an account, and taking them back.
@Injectable()
export class AdminSanctionsService {
  private readonly logger = new Logger(AdminSanctionsService.name);

  constructor(
    @Inject(AdminAccountRecordService)
    private readonly record: AdminAccountRecordService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ModerationEmailsService)
    private readonly emailService: ModerationEmailsService,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
  ) {}

  async warnUser(adminId: string, userId: string, reason?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw userNotFound();

    await this.record.logAction(
      adminId,
      AdminAction.ACCOUNT_WARNED,
      'user',
      userId,
      reason || 'Formal warning',
    );
    const recipientProfileId =
      await this.record.resolvePrimaryProfileId(userId);
    if (recipientProfileId) {
      await this.notificationsService
        .create({
          recipientId: recipientProfileId,
          type: NotificationType.MODERATION,
          notice: { key: 'account_warned', reason },
        })
        .catch((e) => this.logger.error(e));
    }
    return { success: true };
  }

  async suspendUser(
    adminId: string,
    userId: string,
    days: number,
    reason?: string,
  ) {
    await this.record.assertUserExists(userId);
    const until = new Date();
    until.setDate(until.getDate() + Math.max(1, days));
    // Both writes or neither, as for a ban.
    await this.prisma.$transaction([
      this.prisma.profile.updateMany({
        where: { userId },
        // A staff suspension has no strike behind it.
        data: {
          suspendedUntil: until,
          suspensionStrikeId: null,
          suspensionCause: null,
          sanctionedAt: new Date(),
        },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: {
          isActive: false,
        },
      }),
    ]);
    await this.record.invalidateProfileCache(userId);
    await this.record.logAction(
      adminId,
      AdminAction.ACCOUNT_SUSPENDED,
      'user',
      userId,
      `Suspended until ${until.toISOString()}: ${reason || ''}`,
    );
    await deleteRefreshTokens(this.prisma, { userId });
    const recipientProfileId =
      await this.record.resolvePrimaryProfileId(userId);
    const suspendEvent: UserSessionTerminateEvent['payload'] = {
      userId,
      profileId: recipientProfileId || undefined,
      reason: `Account suspended until ${until.toISOString()}`,
    };
    this.eventEmitter.emit('user.session.terminate', suspendEvent);
    if (recipientProfileId) {
      await this.notificationsService
        .create({
          recipientId: recipientProfileId,
          type: NotificationType.MODERATION,
          notice: { key: 'account_suspended', until, reason },
        })
        .catch((e) => this.logger.error(e));
    }
    return { success: true, suspendedUntil: until };
  }

  async restoreUser(adminId: string, userId: string) {
    await this.record.assertUserExists(userId);
    // Both writes or neither, as for a ban.
    await this.prisma.$transaction([
      this.prisma.profile.updateMany({
        where: { userId },
        data: {
          suspendedUntil: null,
          suspensionStrikeId: null,
          suspensionCause: null,
        },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: {
          isActive: true,
        },
      }),
    ]);
    await this.record.invalidateProfileCache(userId);
    await this.record.logAction(
      adminId,
      AdminAction.ACCOUNT_RESTORED,
      'user',
      userId,
    );
    return { success: true };
  }

  async banUser(adminId: string, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profiles: true },
    });
    if (!user) {
      throw userNotFound();
    }

    // The six months to appeal the ban count from now, on every Profile.
    // Both writes or neither: a ban without its appeal clock, or a clock
    // without the ban, is a state no one decided.
    const [, result] = await this.prisma.$transaction([
      this.prisma.profile.updateMany({
        where: { userId },
        data: { sanctionedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { isActive: false, isRootBanned: true },
        include: {
          profiles: {
            orderBy: FIRST_PROFILE_ORDER,
            select: { id: true, username: true, fullName: true, avatar: true },
          },
        },
      }),
    ]);
    await deleteRefreshTokens(this.prisma, { userId });
    const banEvent: UserSessionTerminateEvent['payload'] = {
      userId,
      profileId: result.profiles[0]?.id,
      reason: 'Account banned by administration',
    };
    this.eventEmitter.emit('user.session.terminate', banEvent);
    await this.record.logAction(adminId, AdminAction.BAN_USER, 'user', userId);
    await this.record.invalidateProfileCache(userId);

    if (result.email) {
      await this.emailService.sendAccountBannedEmail(
        result.email,
        result.profiles[0]?.fullName || result.profiles[0]?.username,
      );
    }

    return result;
  }

  async unbanUser(adminId: string, userId: string) {
    await this.record.assertUserExists(userId);
    // Both writes or neither: Profiles cleared on an account still banned
    // would show as free while no one can use them.
    const [, result] = await this.prisma.$transaction([
      this.prisma.profile.updateMany({
        where: { userId },
        data: {
          suspendedUntil: null,
          isAccountBanned: false,
          banStrikeId: null,
          suspensionStrikeId: null,
          suspensionCause: null,
        },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { isActive: true, isRootBanned: false },
        include: {
          profiles: true,
        },
      }),
    ]);
    await this.record.logAction(
      adminId,
      AdminAction.UNBAN_USER,
      'user',
      userId,
    );
    await this.record.invalidateProfileCache(userId);
    return result;
  }

  async applyBotLabel(adminId: string, userId: string, reason: string) {
    if (!reason?.trim()) {
      throw AppException.BadRequest(
        ErrorCode.INVALID_INPUT,
        'A reason is required',
      );
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw userNotFound();

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        botLabeledAt: new Date(),
        botLabelReason: reason.trim().slice(0, 500),
      },
    });
    await this.record.logAction(
      adminId,
      AdminAction.ACCOUNT_BOT_LABELED,
      'user',
      userId,
      reason.trim().slice(0, 500),
    );
    const recipientProfileId =
      await this.record.resolvePrimaryProfileId(userId);
    if (recipientProfileId) {
      await this.notificationsService
        .create({
          recipientId: recipientProfileId,
          type: NotificationType.MODERATION,
          notice: { key: 'bot_labeled' },
          targetType: 'account_bot_label',
        })
        .catch((e) => this.logger.error(e));
    }
    await this.record.invalidateProfileCache(userId);
    return { success: true };
  }

  async clearBotLabel(adminId: string, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw userNotFound();

    await this.prisma.user.update({
      where: { id: userId },
      data: { botLabeledAt: null, botLabelReason: null },
    });
    await this.record.logAction(
      adminId,
      AdminAction.ACCOUNT_BOT_LABEL_CLEARED,
      'user',
      userId,
      'Cleared bot label',
    );
    await this.record.invalidateProfileCache(userId);
    return { success: true };
  }
}
