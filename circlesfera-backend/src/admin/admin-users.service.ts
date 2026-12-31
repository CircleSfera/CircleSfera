import { ErrorCode, type UserSessionTerminateEvent } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  type AccountType,
  AdminAction,
  NotificationType,
  Prisma,
  Role,
  type VerificationLevel,
} from '@prisma/client';
import type { Cache } from 'cache-manager';
import { linkedAccountsWhere } from '../abuse/linked-accounts.js';
import { computeTrustScore } from '../abuse/trust-score.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { deleteRefreshTokens } from '../auth/refresh-token-deletion.js';
import { FIRST_SIGN_IN_ORDER } from '../common/auth/sign-in-lookup.js';
import { ENTITLED_STATUSES } from '../common/constants/plan-features.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetBeforeDesc,
} from '../common/pagination/keyset.util.js';
import { normalizeEmail } from '../common/utils/email.util.js';
import {
  containsIgnoringCase,
  emailEquals,
} from '../common/utils/like-filter.util.js';
import { FIRST_PROFILE_ORDER } from '../common/utils/user-profile-shape.util.js';
import { followProfileKind } from '../company-verification/company-retention.js';
import { EmailService } from '../email/email.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfiles } from '../profiles/profile-cache.js';
import { activeStrikeWhere } from '../strikes/profile-strikes.constants.js';
import { followTeamPlan } from '../team/team-plan.js';
import { UsersService } from '../users/users.service.js';
import type {
  BroadcastAudienceDto,
  BroadcastEmailDto,
} from './dto/broadcast-email.dto.js';
import type { AdminCreateWaitlistEntryDto } from './dto/create-waitlist-entry.dto.js';
import {
  STAFF_LIST_PAGE_DEFAULT,
  STAFF_LIST_PAGE_MAX,
} from './dto/staff-list-page.dto.js';
import type { UpdateWaitlistEntryDto } from './dto/update-waitlist-entry.dto.js';
import { userListRoleWhere } from './utils/user-list-role-filter.js';

const userNotFound = () =>
  AppException.NotFound(ErrorCode.USER_NOT_FOUND, 'User not found');

const emailOnWaitlist = () =>
  AppException.BadRequest(
    ErrorCode.EMAIL_ALREADY_ON_WAITLIST,
    'Email already on waitlist',
  );

type VLevel = 'BASIC' | 'VERIFIED' | 'BUSINESS' | 'ELITE';
type AType = 'PERSONAL' | 'CREATOR' | 'BUSINESS';

export interface UserWithVerification {
  id: string;
  email: string;
  isActive: boolean;
  isRootBanned: boolean;
  suspendedUntil: Date | null;
  // Set when the account is being deleted (by the person or by staff).
  deletedAt: Date | null;
  createdAt: Date;
  role: string;
  profile: any; // We use any or Prisma.ProfileGetPayload here
  postCount: number;
  identityVerifiedAt: Date | null;
  stripeIdentitySessionId: string | null;
  verificationLevel: VLevel;
  accountType: AType;
  isTestAccount: boolean;
}

// Who a broadcast is sent to: active accounts whose newsletter preference is
// on (an account with no settings row has the default, on).
// The count and the send build it here, so the send goes to exactly who the
// count counted. "With a plan" is a subscription that still gives what it
// includes: active, in trial, or a renewal being tried again.
export function broadcastAudienceWhere(
  audience?: BroadcastAudienceDto,
): Prisma.UserWhereInput {
  const withPlan: Prisma.UserWhereInput = {
    platformSubscriptions: {
      some: { status: { in: [...ENTITLED_STATUSES] } },
    },
  };
  return {
    isActive: true,
    OR: [{ settings: { is: null } }, { settings: { newsletter: true } }],
    ...(audience?.locale && { locale: audience.locale }),
    ...(audience?.plan === 'paying' && withPlan),
    ...(audience?.plan === 'free' && { NOT: withPlan }),
  };
}
const BROADCAST_LOG_TARGET = 'NEWSLETTER';

// What a send writes in its audit log entry, and what the list reads back.
export function broadcastLog(
  subject: string,
  sent: number,
  failed: number,
  audience?: BroadcastAudienceDto,
) {
  const who = [audience?.locale, audience?.plan].filter(Boolean).join(', ');
  return `Subject: ${subject} | Success: ${sent} | Failed: ${failed}${who ? ` | Audience: ${who}` : ''}`;
}

/** The subject, the counts and the audience a send wrote in its log entry. */
export function parseBroadcastLog(details: string | null) {
  const found =
    /^Subject: (.*) \| Success: (\d+) \| Failed: (\d+)(?: \| Audience: (.+))?$/s.exec(
      details ?? '',
    );
  if (!found) {
    return { subject: details ?? '', sent: null, failed: null, audience: [] };
  }
  return {
    subject: found[1],
    sent: Number(found[2]),
    failed: Number(found[3]),
    audience: found[4] ? found[4].split(', ') : [],
  };
}

// What a staff note shows: who wrote it, or null once that staff identity
// is deleted.
const STAFF_NOTE_SELECT = {
  id: true,
  body: true,
  createdAt: true,
  author: { select: { displayName: true } },
} as const;

function toStaffNote(note: {
  id: string;
  body: string;
  createdAt: Date;
  author: { displayName: string } | null;
}) {
  return {
    id: note.id,
    body: note.body,
    createdAt: note.createdAt,
    author: note.author?.displayName ?? null,
  };
}

@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EmailService) private readonly emailService: EmailService,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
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

  // Helper to invalidate a profile cache by userId.
  // An account that does not exist is "not found", not a server error from
  // the first write that misses it.
  private async assertUserExists(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw userNotFound();
  }

  private async invalidateProfileCache(userId: string) {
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
  private async resolvePrimaryProfileId(
    userId: string,
  ): Promise<string | null> {
    const profile = await this.prisma.profile.findFirst({
      where: { userId },
      select: { id: true },
    });
    return profile?.id ?? null;
  }

  // Paginated users with optional search and status filter. Includes role and post count.
  async getUsers(
    page = 1,
    limit = 10,
    search?: string,
    status?: string,
    role?: string,
    kycStatus?: string,
  ) {
    const skip = (page - 1) * limit;
    const where: Prisma.UserWhereInput = {
      ...(search
        ? {
            OR: [
              { email: containsIgnoringCase(search) },
              {
                profiles: {
                  some: { username: containsIgnoringCase(search) },
                },
              },
              {
                profiles: {
                  some: { fullName: containsIgnoringCase(search) },
                },
              },
            ],
          }
        : {}),
    };

    const roleWhere = userListRoleWhere(role);
    if (roleWhere) {
      const existingAnd = where.AND
        ? Array.isArray(where.AND)
          ? where.AND
          : [where.AND]
        : [];
      where.AND = [...existingAnd, roleWhere];
    }

    // Identity check: done, started and not finished, or never started.
    if (kycStatus === 'verified') {
      where.identityVerifiedAt = { not: null };
    } else if (kycStatus === 'pending') {
      where.identityVerifiedAt = null;
      where.stripeIdentitySessionId = { not: null };
    } else if (kycStatus === 'not_started') {
      where.identityVerifiedAt = null;
      where.stripeIdentitySessionId = null;
    }

    if (status === 'active') where.isActive = true;
    // Sanctioned: banned, or with a suspension still running, as the list
    // shows them. An account being deleted or off for another reason is not.
    if (status === 'banned') {
      where.OR = [
        { isRootBanned: true },
        { profiles: { some: { suspendedUntil: { gt: new Date() } } } },
      ];
    }

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          profiles: {
            orderBy: FIRST_PROFILE_ORDER,
            include: { _count: { select: { posts: true } } },
          },
          linkedAdminIdentities: { where: { status: 'ACTIVE' } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data: users.map(
        (u): UserWithVerification => ({
          id: u.id,
          email: u.email,
          isActive: u.isActive,
          isRootBanned: u.isRootBanned,
          suspendedUntil: u.profiles[0]?.suspendedUntil || null,
          deletedAt: u.deletedAt,
          createdAt: u.createdAt,
          role:
            u.linkedAdminIdentities && u.linkedAdminIdentities.length > 0
              ? 'ADMIN'
              : u.role,
          profile: u.profiles[0],
          postCount: u.profiles.reduce(
            (acc, p) => acc + (p._count?.posts || 0),
            0,
          ),
          identityVerifiedAt: u.identityVerifiedAt,
          stripeIdentitySessionId: u.stripeIdentitySessionId,
          verificationLevel:
            (u.profiles[0]?.verificationLevel as VLevel) || 'BASIC',
          accountType: (u.profiles[0]?.accountType as AType) || 'PERSONAL',
          isTestAccount: u.isTestAccount,
        }),
      ),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // How many accounts are in each state of the identity check.
  async getKycStats() {
    const [verified, pending, total] = await Promise.all([
      this.prisma.user.count({
        where: { identityVerifiedAt: { not: null } },
      }),
      this.prisma.user.count({
        where: {
          identityVerifiedAt: null,
          stripeIdentitySessionId: { not: null },
        },
      }),
      this.prisma.user.count(),
    ]);
    return { verified, pending, notStarted: total - verified - pending, total };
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
    await this.logAction(adminId, AdminAction.BAN_USER, 'user', userId);
    await this.invalidateProfileCache(userId);

    if (result.email) {
      await this.emailService.sendAccountBannedEmail(
        result.email,
        result.profiles[0]?.fullName || result.profiles[0]?.username,
      );
    }

    return result;
  }

  async unbanUser(adminId: string, userId: string) {
    await this.assertUserExists(userId);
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
    await this.logAction(adminId, AdminAction.UNBAN_USER, 'user', userId);
    await this.invalidateProfileCache(userId);
    return result;
  }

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
    await this.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      'Role changed to USER',
    );
    await this.invalidateProfileCache(userId);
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
    await this.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      `Nivel: ${data.verificationLevel || 'n/a'}, Tipo: ${
        data.accountType || 'n/a'
      }`,
    );
    await this.invalidateProfileCache(userId);
    return result;
  }

  async revokeUserKYC(adminId: string, userId: string) {
    const result = await this.prisma.user.update({
      where: { id: userId },
      data: {
        identityVerifiedAt: null,
        stripeIdentitySessionId: null,
      },
    });
    await this.usersService.syncUserTier(userId);
    await this.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      'Revoked KYC Verification',
    );
    await this.invalidateProfileCache(userId);
    return result;
  }

  async syncUserKYC(adminId: string, userId: string) {
    const result = await this.usersService.syncIdentitySession(userId);
    await this.logAction(
      adminId,
      AdminAction.UPDATE_USER_STATUS,
      'user',
      userId,
      `Synced KYC from Stripe: ${result.status}`,
    );
    await this.invalidateProfileCache(userId);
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

  async deleteUser(adminId: string, userId: string) {
    await this.logAction(
      adminId,
      AdminAction.DELETE_USER,
      'user',
      userId,
      'Full account deletion',
    );
    // Through the account erasure, never a direct delete of the row: that
    // left the account's files public, its Stripe subscriptions running and
    // its groups without an admin.
    const scheduledDeletionAt = await this.usersService.eraseNow(userId);
    return { success: true, scheduledDeletionAt };
  }

  async suspendUser(
    adminId: string,
    userId: string,
    days: number,
    reason?: string,
  ) {
    await this.assertUserExists(userId);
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
    await this.invalidateProfileCache(userId);
    await this.logAction(
      adminId,
      AdminAction.ACCOUNT_SUSPENDED,
      'user',
      userId,
      `Suspended until ${until.toISOString()}: ${reason || ''}`,
    );
    await deleteRefreshTokens(this.prisma, { userId });
    const recipientProfileId = await this.resolvePrimaryProfileId(userId);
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
    await this.assertUserExists(userId);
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
    await this.invalidateProfileCache(userId);
    await this.logAction(adminId, AdminAction.ACCOUNT_RESTORED, 'user', userId);
    return { success: true };
  }

  async warnUser(adminId: string, userId: string, reason?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw userNotFound();

    await this.logAction(
      adminId,
      AdminAction.ACCOUNT_WARNED,
      'user',
      userId,
      reason || 'Formal warning',
    );
    const recipientProfileId = await this.resolvePrimaryProfileId(userId);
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

  // The notes the staff left on an account, newest first.
  async getStaffNotes(userId: string) {
    const notes = await this.prisma.staffNote.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: STAFF_NOTE_SELECT,
    });
    return notes.map(toStaffNote);
  }

  // One page of the notes, newest first. The cursor names the last note of
  // the page before (its createdAt and id), so the next page starts strictly
  // after it however many notes there are; a malformed cursor starts from
  // the top. nextCursor is null on the last page.
  async getStaffNotesPage(
    userId: string,
    cursor?: string,
    limit: number = STAFF_LIST_PAGE_DEFAULT,
  ) {
    const take = Math.min(Math.max(limit, 1), STAFF_LIST_PAGE_MAX);
    const after = cursor ? decodeKeysetCursor(cursor) : null;
    const rows = await this.prisma.staffNote.findMany({
      where: { userId, ...(after && keysetBeforeDesc(after)) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      select: STAFF_NOTE_SELECT,
    });
    const items = rows.slice(0, take);
    const last = items.at(-1);
    return {
      items: items.map(toStaffNote),
      nextCursor:
        rows.length > take && last
          ? encodeKeysetCursor({ createdAt: last.createdAt, id: last.id })
          : null,
    };
  }

  // A note is added, never edited or deleted. It changes nothing in the
  // account and is never shown to its holder.
  async addStaffNote(adminId: string, userId: string, body: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw userNotFound();
    const note = await this.prisma.staffNote.create({
      data: { userId, authorId: adminId, body },
      select: {
        id: true,
        body: true,
        createdAt: true,
        author: { select: { displayName: true } },
      },
    });
    return {
      id: note.id,
      body: note.body,
      createdAt: note.createdAt,
      author: note.author?.displayName ?? null,
    };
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
    await this.logAction(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'user',
      userId,
      `Closed ${count} sessions`,
    );
    return { closed: count };
  }

  async getUserDetail(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        // What the staff screens show of the account, and nothing else.
        id: true,
        email: true,
        isActive: true,
        role: true,
        createdAt: true,
        identityVerifiedAt: true,
        stripeIdentitySessionId: true,
        botLabeledAt: true,
        signupIp: true,
        lastIp: true,
        profiles: {
          orderBy: FIRST_PROFILE_ORDER,
          include: {
            posts: {
              orderBy: { createdAt: 'desc' },
              take: 3,
              select: { id: true, caption: true, createdAt: true, type: true },
            },
            strikes: {
              orderBy: { createdAt: 'desc' },
              take: 20,
              select: {
                id: true,
                kind: true,
                reason: true,
                consequence: true,
                reportId: true,
                createdAt: true,
                expiresAt: true,
                revokedAt: true,
              },
            },
            _count: {
              select: {
                posts: true,
                comments: true,
                stories: true,
                liveStreams: true,
                followers: true,
                following: true,
              },
            },
          },
        },
        linkedAdminIdentities: {
          where: { status: 'ACTIVE' },
          select: { id: true },
        },
      },
    });

    const [reportsAgainst, reportsAgainstCount] = await Promise.all([
      this.prisma.report.findMany({
        where: { targetType: 'USER', targetId: userId },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, reason: true, status: true, createdAt: true },
      }),
      this.prisma.report.count({
        where: { targetType: 'USER', targetId: userId },
      }),
    ]);

    const primaryProfile = user.profiles[0] ?? null;
    const recentPosts = user.profiles
      .flatMap((p) => p.posts)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 3);

    // Warnings and strikes of every Profile of the account, newest first.
    const now = new Date();
    const strikes = user.profiles
      .flatMap((p) =>
        p.strikes.map((strike) => ({
          ...strike,
          profileId: p.id,
          username: p.username,
          status: strike.revokedAt
            ? ('REVOKED' as const)
            : strike.expiresAt > now
              ? ('ACTIVE' as const)
              : ('EXPIRED' as const),
        })),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const { profiles: _profiles, linkedAdminIdentities, ...userRest } = user;

    return {
      ...userRest,
      // Active strikes across the account's Profiles.
      strikeCount: strikes.filter(
        (s) => s.kind === 'STRIKE' && s.status === 'ACTIVE',
      ).length,
      strikes,
      // Every Profile of the person with its own kind, badge and standing: a
      // suspension or a ban applies to one Profile.
      profiles: user.profiles.map((p) => ({
        id: p.id,
        username: p.username,
        fullName: p.fullName,
        accountType: p.accountType,
        verificationLevel: p.verificationLevel,
        isAccountBanned: p.isAccountBanned,
        suspendedUntil:
          p.suspendedUntil && p.suspendedUntil > now ? p.suspendedUntil : null,
        suspensionCause:
          p.suspendedUntil && p.suspendedUntil > now ? p.suspensionCause : null,
      })),
      role: linkedAdminIdentities.length > 0 ? Role.ADMIN : user.role,
      profile: primaryProfile
        ? {
            username: primaryProfile.username,
            fullName: primaryProfile.fullName,
            avatar: primaryProfile.avatar,
            standardUrl: primaryProfile.standardUrl,
            thumbnailUrl: primaryProfile.thumbnailUrl,
            bio: primaryProfile.bio,
          }
        : null,
      posts: recentPosts,
      reports: reportsAgainst,
      _count: {
        posts: user.profiles.reduce(
          (acc, p) => acc + (p._count?.posts || 0),
          0,
        ),
        comments: user.profiles.reduce(
          (acc, p) => acc + (p._count?.comments || 0),
          0,
        ),
        stories: user.profiles.reduce(
          (acc, p) => acc + (p._count?.stories || 0),
          0,
        ),
        liveStreams: user.profiles.reduce(
          (acc, p) => acc + (p._count?.liveStreams || 0),
          0,
        ),
        followers: user.profiles.reduce(
          (acc, p) => acc + (p._count?.followers || 0),
          0,
        ),
        following: user.profiles.reduce(
          (acc, p) => acc + (p._count?.following || 0),
          0,
        ),
        reportsAgainst: reportsAgainstCount,
      },
    };
  }

  // Accounts sharing device or signup IP hash with this user (hashes never returned).
  async getLinkedAccounts(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        signupIpHash: true,
        lastIpHash: true,
        deviceSignals: { select: { visitorHash: true } },
      },
    });
    if (!user) throw userNotFound();

    // No IP or device signal: nothing to compare, so no linked accounts.
    const where = linkedAccountsWhere(user) ?? { id: { in: [] } };
    // The list shows the newest 50; the size of the cluster counts them all.
    const [linked, linkedCount] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          createdAt: true,
          // The account's email counts as verified when its first sign-in's is.
          signIns: {
            orderBy: FIRST_SIGN_IN_ORDER,
            take: 1,
            select: { emailVerified: true },
          },
          identityVerifiedAt: true,
          botLabeledAt: true,
          isActive: true,
          profiles: {
            orderBy: FIRST_PROFILE_ORDER,
            select: {
              username: true,
              fullName: true,
              avatar: true,
              _count: { select: { strikes: { where: activeStrikeWhere() } } },
            },
          },
        },
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      clusterSize: linkedCount + 1,
      accounts: linked.map((a) => ({
        id: a.id,
        username: a.profiles[0]?.username,
        fullName: a.profiles[0]?.fullName,
        avatar: a.profiles[0]?.avatar,
        createdAt: a.createdAt,
        emailConfirmed: !!a.signIns[0]?.emailVerified,
        identityVerified: !!a.identityVerifiedAt,
        botLabeled: !!a.botLabeledAt,
        // Active strikes across the account's Profiles.
        strikeCount: a.profiles.reduce((sum, p) => sum + p._count.strikes, 0),
        isActive: a.isActive,
      })),
    };
  }

  async getTrustScore(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        // The account's email counts as verified when its first sign-in's is.
        signIns: {
          orderBy: FIRST_SIGN_IN_ORDER,
          take: 1,
          select: { emailVerified: true },
        },
        identityVerifiedAt: true,
        createdAt: true,
        botLabeledAt: true,
        signupIpHash: true,
        profiles: {
          select: {
            _count: { select: { strikes: { where: activeStrikeWhere() } } },
          },
        },
        lastIpHash: true,
        deviceSignals: { select: { visitorHash: true } },
      },
    });
    if (!user) throw userNotFound();

    const linked = await this.getLinkedAccounts(userId);
    return computeTrustScore({
      emailVerified: !!user.signIns[0]?.emailVerified,
      identityVerified: !!user.identityVerifiedAt,
      createdAt: user.createdAt,
      strikeCount: user.profiles.reduce((sum, p) => sum + p._count.strikes, 0),
      botLabeled: !!user.botLabeledAt,
      clusterSize: linked.clusterSize,
    });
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
    await this.logAction(
      adminId,
      AdminAction.ACCOUNT_BOT_LABELED,
      'user',
      userId,
      reason.trim().slice(0, 500),
    );
    const recipientProfileId = await this.resolvePrimaryProfileId(userId);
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
    await this.invalidateProfileCache(userId);
    return { success: true };
  }

  async clearBotLabel(adminId: string, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw userNotFound();

    await this.prisma.user.update({
      where: { id: userId },
      data: { botLabeledAt: null, botLabelReason: null },
    });
    await this.logAction(
      adminId,
      AdminAction.ACCOUNT_BOT_LABEL_CLEARED,
      'user',
      userId,
      'Cleared bot label',
    );
    await this.invalidateProfileCache(userId);
    return { success: true };
  }

  async getSignupFunnelStats() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [signups24h, verified24h, counters] = await Promise.all([
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.user.count({
        where: {
          createdAt: { gte: since },
          signIns: { some: { emailVerified: { not: null } } },
        },
      }),
      this.turnstile.getFunnelCounters(),
    ]);
    return {
      signups24h,
      emailVerifiedAmongSignups24h: verified24h,
      emailVerifiedRate24h:
        signups24h === 0 ? 0 : Math.round((verified24h / signups24h) * 100),
      turnstileFailures: counters.turnstileFailures,
      emailForbidden: counters.emailForbidden,
    };
  }

  async getWaitlist(page = 1, limit = 10, search?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.WaitlistWhereInput = {};

    if (search) {
      where.OR = [
        { email: containsIgnoringCase(search) },
        { name: containsIgnoringCase(search) },
      ];
    }

    const [entries, total] = await Promise.all([
      this.prisma.waitlist.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.waitlist.count({ where }),
    ]);

    return {
      data: entries,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async createWaitlist(adminId: string, data: AdminCreateWaitlistEntryDto) {
    const existing = await this.prisma.waitlist.findFirst({
      where: emailEquals(data.email),
      select: { id: true },
    });
    if (existing) {
      throw emailOnWaitlist();
    }
    const result = await this.prisma.waitlist.create({
      data: {
        email: normalizeEmail(data.email),
        name: data.name,
      },
    });
    await this.logAction(
      adminId,
      AdminAction.UPDATE_WAITLIST,
      'waitlist',
      result.id,
      // Not the email: the log outlives it on the list.
      'Created',
    );
    return result;
  }

  async updateWaitlist(
    adminId: string,
    id: string,
    data: UpdateWaitlistEntryDto,
  ) {
    // Another entry may have the same email in capitals.
    const taken =
      data.email &&
      (await this.prisma.waitlist.findFirst({
        where: { ...emailEquals(data.email), id: { not: id } },
        select: { id: true },
      }));
    if (taken) throw emailOnWaitlist();
    const email = data.email && normalizeEmail(data.email);
    const result = await this.prisma.$transaction(async (tx) => {
      // Held until it is written, so that the address compared is the one
      // replaced, whoever else is changing or telling it.
      const [before] = email
        ? await tx.$queryRaw<{ email: string }[]>`
            SELECT "email" FROM "waitlist" WHERE "id" = ${id} FOR UPDATE`
        : [];
      return tx.waitlist.update({
        where: { id },
        data: {
          ...data,
          ...(email && { email }),
          // Another address has not been told of anything.
          ...(before &&
            normalizeEmail(before.email) !== email && { toldOpenAt: null }),
        },
      });
    });
    await this.logAction(
      adminId,
      AdminAction.UPDATE_WAITLIST,
      'waitlist',
      id,
      `Changed: ${Object.keys(data).join(', ')}`,
    );
    return result;
  }

  async deleteWaitlist(adminId: string, id: string) {
    await this.logAction(adminId, AdminAction.DELETE_WAITLIST, 'waitlist', id);
    return this.prisma.waitlist.delete({ where: { id } });
  }

  async exportUsersCSV() {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        profiles: {
          orderBy: FIRST_PROFILE_ORDER,
          include: {
            _count: { select: { posts: true } },
          },
        },
      },
    });

    const header = 'ID,Username,Email,Full Name,Role,Status,Posts,Joined';
    const rows = users.map((u) =>
      [
        u.id,
        u.profiles[0]?.username || '',
        u.email,
        `"${(u.profiles[0]?.fullName || '').replace(/"/g, '""')}"`,
        u.role,
        u.isActive ? 'Active' : 'Banned',
        u.profiles.reduce((acc, p) => acc + (p._count?.posts || 0), 0),
        u.createdAt.toISOString(),
      ].join(','),
    );

    return [header, ...rows].join('\n');
  }

  // How many people a broadcast reaches: the rule the send itself uses.
  async countBroadcastRecipients(audience?: BroadcastAudienceDto) {
    return {
      count: await this.prisma.user.count({
        where: broadcastAudienceWhere(audience),
      }),
    };
  }

  // The message as written, only to the staff member who is signed in.
  async sendBroadcastTest(adminId: string, dto: BroadcastEmailDto) {
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: adminId },
      select: { email: true },
    });
    if (!admin) {
      throw AppException.NotFound(
        ErrorCode.OPERATOR_NOT_FOUND,
        'Staff member not found',
      );
    }
    await this.emailService.sendBroadcastEmail(
      admin.email,
      dto.subject,
      dto.title,
      dto.content,
      dto.buttonText,
      dto.buttonUrl,
    );
    return { sentTo: admin.email };
  }

  // The broadcasts sent so far, newest first, read from the audit log entry
  // each send writes.
  async getBroadcastHistory(page: number, limit: number) {
    const where = { targetType: BROADCAST_LOG_TARGET };
    const [rows, total] = await Promise.all([
      this.prisma.adminAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          details: true,
          createdAt: true,
          admin: { select: { displayName: true } },
        },
      }),
      this.prisma.adminAuditLog.count({ where }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        ...parseBroadcastLog(row.details),
        sentBy: row.admin?.displayName ?? null,
        createdAt: row.createdAt,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  // Resolved OOM vulnerability by processing active users in chunks using keyset (cursor) pagination.
  async sendBroadcastEmail(adminId: string, dto: BroadcastEmailDto) {
    let cursor: string | undefined;
    const batchSize = 100;

    let successfulSent = 0;
    let failedSent = 0;
    let totalRecipients = 0;

    let hasMore = true;

    while (hasMore) {
      const queryArgs: Prisma.UserFindManyArgs = {
        where: broadcastAudienceWhere(dto),
        select: { email: true, id: true },
        take: batchSize,
        skip: cursor ? 1 : 0,
        orderBy: { id: 'asc' },
      };
      if (cursor) {
        queryArgs.cursor = { id: cursor };
      }

      const activeUsers = (await this.prisma.user.findMany(queryArgs)) as {
        email: string;
        id: string;
      }[];

      if (activeUsers.length === 0) {
        hasMore = false;
        break;
      }

      totalRecipients += activeUsers.length;
      cursor = activeUsers[activeUsers.length - 1].id;

      // Brevo sending within batch
      const innerBatchSize = 25;
      for (let i = 0; i < activeUsers.length; i += innerBatchSize) {
        const batch = activeUsers.slice(i, i + innerBatchSize);

        const results = await Promise.allSettled(
          batch.map((user) =>
            this.emailService.sendBroadcastEmail(
              user.email,
              dto.subject,
              dto.title,
              dto.content,
              dto.buttonText,
              dto.buttonUrl,
              user.id,
            ),
          ),
        );

        for (const result of results) {
          if (result.status === 'fulfilled') {
            successfulSent++;
          } else {
            failedSent++;
          }
        }
      }
    }

    await this.logAction(
      adminId,
      AdminAction.NEWSLETTER_SENT,
      BROADCAST_LOG_TARGET,
      'GLOBAL',
      broadcastLog(dto.subject, successfulSent, failedSent, dto),
    );

    return {
      success: true,
      recipients: totalRecipients,
      sent: successfulSent,
      failed: failedSent,
    };
  }
}
