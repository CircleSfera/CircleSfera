import { ErrorCode } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { type Cache } from 'cache-manager';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfiles } from '../profiles/profile-cache.js';

export const userNotFound = () =>
  AppException.NotFound(ErrorCode.USER_NOT_FOUND, 'User not found');

// What the staff actions on an account share: that it exists, their line in the
// audit log, its first Profile and what is cached of it.
@Injectable()
export class AdminAccountRecordService {
  private readonly logger = new Logger(AdminAccountRecordService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  // Log every admin action for accountability.
  async logAction(
    adminId: string,
    action: AdminAction,
    targetType: string,
    targetId: string,
    details?: string,
    meta?: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action,
        targetType,
        targetId,
        details,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        requestId: meta?.requestId,
      },
    });
  }

  // An account that does not exist is "not found", not a server error from
  // the first write that misses it.
  async assertUserExists(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw userNotFound();
  }

  // Drops the cached view of every Profile of the account.
  async invalidateProfileCache(userId: string) {
    try {
      const profiles = await this.prisma.profile.findMany({
        where: { userId },
        select: { username: true },
      });
      await forgetCachedProfiles(
        this.cacheManager,
        profiles.map((profile) => profile.username),
      );
    } catch (error) {
      this.logger.warn(`Could not drop cached profiles: ${String(error)}`);
    }
  }

  // Notification.recipientId is a Profile.id; resolve from account User.id.
  async resolvePrimaryProfileId(userId: string): Promise<string | null> {
    const profile = await this.prisma.profile.findFirst({
      where: { userId },
      select: { id: true },
    });
    return profile?.id ?? null;
  }
}
