import { ErrorCode, type UserSessionTerminateEvent } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  type AccountType,
  AdminAction,
  Prisma,
  Role,
  type VerificationLevel,
} from '@prisma/client';
import { deleteRefreshTokens } from '../auth/refresh-token-deletion.js';
import { AppException } from '../common/errors/app.exception.js';
import { goneAs } from '../common/errors/gone-row.js';
import { FIRST_PROFILE_ORDER } from '../common/utils/user-profile-shape.util.js';
import { followProfileKind } from '../company-verification/company-retention.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { followTeamPlan } from '../team/team-plan.js';
import { AccountErasureService } from '../users/account-erasure.service.js';
import { IdentityVerificationService } from '../users/identity-verification.service.js';
import { UsersService } from '../users/users.service.js';
import {
  AdminAccountRecordService,
  userNotFound,
} from './admin-account-record.service.js';

// What staff change of an account: its role, level and kind, its identity check,
// its open sessions, and its end.
@Injectable()
export class AdminAccountStateService {
  constructor(
    @Inject(AdminAccountRecordService)
    private readonly record: AdminAccountRecordService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
    @Inject(IdentityVerificationService)
    private readonly identity: IdentityVerificationService,
    @Inject(AccountErasureService)
    private readonly accountErasure: AccountErasureService,
  ) {}

  // Staff access is given from Operators, to who may manage operators. The
  // role of an account gives none, so the only change left is back to the
  // plain role, and it never creates, enables or disables an operator.
  async updateUserRole(adminId: string, userId: string, role: string) {
    if (role !== Role.USER) {
      throw AppException.BadRequest(
        ErrorCode.STAFF_ACCESS_FROM_OPERATORS,
        'The role of an account gives no staff access. Add the person in Operators.',
      );
    }

    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!existing) throw userNotFound();

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { role: Role.USER },
    });
    await this.record.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      'Role changed to USER',
    );
    await this.record.invalidateProfileCache(userId);
    return user;
  }

  async updateUserStatus(
    adminId: string,
    userId: string,
    data: {
      verificationLevel?: VerificationLevel;
      accountType?: AccountType;
      isActive?: boolean;
    },
  ) {
    if (data.verificationLevel || data.accountType) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        include: { profiles: { orderBy: FIRST_PROFILE_ORDER, take: 1 } },
      });
      if (user?.profiles[0]) {
        const updateData: Prisma.ProfileUpdateInput = {};
        if (data.verificationLevel)
          updateData.verificationLevel = data.verificationLevel;
        if (data.accountType) updateData.accountType = data.accountType;
        await this.prisma.profile.update({
          where: { id: user.profiles[0].id },
          data: updateData,
        });
        // A level or kind set by staff moves the team like a plan change, and
        // a kind ends or resumes the company verification.
        await followTeamPlan(this.prisma, user.profiles[0].id);
        await followProfileKind(this.prisma, user.profiles[0].id);
      }
    }

    const result = await this.prisma.user.update({
      where: { id: userId },
      data: { isActive: data.isActive },
    });
    await this.record.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      `Nivel: ${data.verificationLevel || 'n/a'}, Tipo: ${
        data.accountType || 'n/a'
      }`,
    );
    await this.record.invalidateProfileCache(userId);
    return result;
  }

  async revokeUserKYC(adminId: string, userId: string) {
    const result = await this.prisma.user
      .update({
        where: { id: userId },
        data: {
          identityVerifiedAt: null,
          stripeIdentitySessionId: null,
        },
      })
      .catch(goneAs(ErrorCode.USER_NOT_FOUND, 'User not found'));
    await this.usersService.syncUserTier(userId);
    await this.record.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      'Revoked KYC Verification',
    );
    await this.record.invalidateProfileCache(userId);
    return result;
  }

  async syncUserKYC(adminId: string, userId: string) {
    const result = await this.identity.syncIdentitySession(userId);
    await this.record.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      `Synced KYC from Stripe: ${result.status}`,
    );
    await this.record.invalidateProfileCache(userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        identityVerifiedAt: true,
        stripeIdentitySessionId: true,
      },
    });
    return { ...result, user };
  }

  // How many devices the account is signed in on: sessions that can still be
  // renewed. A session holds more than one live token after a change of
  // Profile or a renewal that was retried; one without a family is its own.
  async countOpenSessions(userId: string) {
    const tokens = await this.prisma.refreshToken.findMany({
      where: { userId, isRevoked: false, expiresAt: { gt: new Date() } },
      select: { id: true, familyId: true },
    });
    return { open: new Set(tokens.map((t) => t.familyId ?? t.id)).size };
  }

  // Signs the account out everywhere without sanctioning it: its holder signs
  // in again with their password. The stored sessions are deleted, so none
  // can be renewed, and the open connections of every Profile end at once;
  // a device that is not connected stops when its short access expires.
  async closeUserSessions(adminId: string, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, profiles: { select: { id: true } } },
    });
    if (!user) throw userNotFound();

    // What is said to be closed is what the record showed as open; rows of
    // sessions already ended are deleted with them and are not counted.
    const { open: count } = await this.countOpenSessions(userId);
    await deleteRefreshTokens(this.prisma, { userId });
    for (const profile of user.profiles) {
      const event: UserSessionTerminateEvent['payload'] = {
        userId,
        profileId: profile.id,
        reason: 'Sessions closed by the CircleSfera team',
      };
      this.eventEmitter.emit('user.session.terminate', event);
    }
    await this.record.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'user',
      userId,
      `Closed ${count} sessions`,
    );
    return { closed: count };
  }

  async deleteUser(adminId: string, userId: string) {
    await this.record.logAction(
      adminId,
      AdminAction.DELETE_USER,
      'user',
      userId,
      'Full account deletion',
    );
    // Through the account erasure, never a direct delete of the row: that
    // left the account's files public, its Stripe subscriptions running and
    // its groups without an admin.
    const scheduledDeletionAt = await this.accountErasure.eraseNow(userId);
    return { success: true, scheduledDeletionAt };
  }
}
