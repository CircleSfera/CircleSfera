import { Inject, Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { linkedAccountsWhere } from '../abuse/linked-accounts.js';
import { computeTrustScore } from '../abuse/trust-score.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { FIRST_SIGN_IN_ORDER } from '../common/auth/sign-in-lookup.js';
import { containsIgnoringCase } from '../common/utils/like-filter.util.js';
import { FIRST_PROFILE_ORDER } from '../common/utils/user-profile-shape.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { activeStrikeWhere } from '../strikes/profile-strikes.constants.js';
import { userNotFound } from './admin-account-record.service.js';
import { userListRoleWhere } from './utils/user-list-role-filter.js';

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

// What staff see of the accounts: the list, one of them, who is linked to it.
@Injectable()
export class AdminUsersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
  ) {}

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
}
