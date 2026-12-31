import { type SuggestionReason } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { VerificationLevel } from '@prisma/client';
import { type Cache } from 'cache-manager';
import { ENTITLED_STATUSES } from '../common/constants/plan-features.constants.js';
import { notSetAsideProfileWhere } from '../common/policies/set-aside.policy.js';
import { isTestViewer } from '../common/policies/test-account.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfiles } from '../profiles/profile-cache.js';
import { followTeamPlan } from '../team/team-plan.js';

// The badge levels, lowest first: a Profile shows the highest its plans give.
const BADGE_RANK: readonly VerificationLevel[] = [
  VerificationLevel.BASIC,
  VerificationLevel.VERIFIED,
  VerificationLevel.ELITE,
  VerificationLevel.BUSINESS,
];

// Whom a person may want to follow, and the badge their plans give.
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  // Get follow suggestions for a user. Excludes already-followed, pending,
  // And blocked users, then ranks by follower count.
  // Param userId: The current user's ID
  // Param limit: Maximum suggestions to return (default 10)
  async getSuggestions(userId: string, limit = 10) {
    // 1. Fetch popular profiles using a single optimized query with relational filters (NOT EXISTS in SQL)
    // We get profiles, excluding the current user's profiles
    const userProfiles = await this.prisma.profile.findMany({
      where: { userId },
      select: { id: true },
    });
    const profileIds = userProfiles.map((p) => p.id);
    // A Test Account is suggested only Test Accounts, and a real account
    // only real ones.
    const viewer = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isTestAccount: true },
    });

    const suggestions = await this.prisma.profile.findMany({
      where: {
        userId: { not: userId }, // Exclude self
        // Only people whose account is open, of the viewer's audience.
        user: {
          isActive: true,
          deactivatedAt: null,
          deletedAt: null,
          isRootBanned: false,
          isTestAccount: isTestViewer(viewer),
        },
        // A banned or suspended Profile is suggested to nobody.
        isAccountBanned: false,
        OR: [{ suspendedUntil: null }, { suspendedUntil: { lt: new Date() } }],
        // Exclude profiles already followed or with pending requests by any of the user's profiles
        followers: {
          none: { followerId: { in: profileIds } },
        },
        // Never suggest a Profile in a block relation, either way.
        blocking: { none: { blockedId: { in: profileIds } } },
        blockedBy: { none: { blockerId: { in: profileIds } } },
        // Nor one any of them muted or asked not to see.
        ...notSetAsideProfileWhere(profileIds),
      },
      take: limit,
      orderBy: {
        followers: {
          _count: 'desc',
        },
      },
      include: {
        user: {
          select: { id: true },
        },
        _count: {
          select: {
            followers: true,
          },
        },
      },
    });

    // Remap to cleaner structure
    return suggestions.map((profile) => ({
      id: profile.id,
      profileId: profile.id,
      username: profile.username,
      fullName: profile.fullName,
      avatar: profile.avatar,
      bio: profile.bio,
      verificationLevel: profile.verificationLevel,
      followersCount: profile._count.followers,
      // The one ranking above, said as it is: the app words it.
      reason: 'MOST_FOLLOWED' satisfies SuggestionReason,
    }));
  }

  // Derives each Profile's VerificationLevel from its active platform plans.
  // Plans sell verification and status only: Account Type is chosen by the
  // user and is never written here.
  // Param userId: The user ID
  async syncUserTier(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profiles: {
          include: {
            // The plans that still give what they include: a renewal being
            // tried again included (ENTITLED_STATUSES).
            platformSubscriptions: {
              where: { status: { in: [...ENTITLED_STATUSES] } },
              include: { plan: true },
            },
          },
        },
      },
    });

    if (!user) return;

    for (const profile of user.profiles ?? []) {
      // The highest badge the Profile's plans give, as the plan catalog sets
      // it on each plan, never read from a plan's name. What else a plan
      // includes is read from its features, never from this level.
      const targetVerificationLevel =
        profile.platformSubscriptions.reduce<VerificationLevel>(
          (highest, sub) =>
            BADGE_RANK.indexOf(sub.plan.badge) > BADGE_RANK.indexOf(highest)
              ? sub.plan.badge
              : highest,
          VerificationLevel.BASIC,
        );

      if (profile.verificationLevel !== targetVerificationLevel) {
        await this.prisma.profile.update({
          where: { id: profile.id },
          data: { verificationLevel: targetVerificationLevel },
        });
        this.logger.log(
          `Profile ${profile.id} verification synced: ${targetVerificationLevel}`,
        );
      }
      // The public profile is cached with what the plans gave before: the
      // badge, and the colour, which can change while the badge stays
      // (Plus ending on a Profile that keeps a verified badge).
      await forgetCachedProfiles(this.cacheManager, [profile.username]);
      // The team pauses when the Business plan ends and returns with it.
      await followTeamPlan(this.prisma, profile.id);
    }
  }
}
