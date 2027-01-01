import { ErrorCode } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { Visibility } from '@prisma/client';
import type { Cache } from 'cache-manager';
import { accountStanding, lastActiveBucket } from '../abuse/trust-score.js';
import { canPersonalizeProfile } from '../common/constants/profile-personalization.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  isBlockedEitherWay,
  visibleToViewerWhere,
} from '../common/policies/block.policy.js';
import { COUNTED_POST } from '../common/policies/removed-content.policy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  containsIgnoringCase,
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import { isVerifiedCompany } from '../company-verification/company-mark.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { activeStrikeWhere } from '../strikes/profile-strikes.constants.js';
import { profileCacheKey } from './profile-cache.js';
import {
  BUSINESS_PLACE_SELECT,
  businessPresentation,
  publicProfileView,
} from './profile-view.js';

// Profiles as others see them: the page of one, the search, and the one a team
// member works on.
@Injectable()
export class ProfilesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  // Blocked in either direction: treated as not-found, same as a private/nonexistent profile
  // would be, so the response never reveals that a block exists.
  // Blocked pairs and other audiences answer as if the profile did
  // not exist. Applies to anonymous viewers too: they never see Test Accounts.
  private async assertNotBlocked(
    viewerProfileId: string | undefined,
    targetProfileId: string,
  ): Promise<void> {
    if (
      await isBlockedEitherWay(this.prisma, viewerProfileId, targetProfileId)
    ) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }
  }

  // What a Profile has published and who follows whom, as anyone sees it.
  // Read on every visit and never kept in the cache: a follow, a new post or
  // a deletion shows in the counts at the next read, whichever way it came.
  private async currentCounts(profileId: string) {
    const [posts, followers, following] = await Promise.all([
      this.prisma.post.count({ where: { profileId, ...COUNTED_POST } }),
      this.prisma.follow.count({
        where: { followingId: profileId, status: 'ACCEPTED' },
      }),
      this.prisma.follow.count({
        where: { followerId: profileId, status: 'ACCEPTED' },
      }),
    ]);
    return { posts, followers, following };
  }

  // Get a public profile by username. Cached for 10 minutes, except its
  // counts and the company mark, which are read each time.
  // Param username: The profile username
  // Param viewerProfileId: The viewer's Profile; a team member reads as the
  // Profile they work on (getMemberProfile). With none, the reader counts as
  // the real audience.
  // Throws NotFoundException if profile does not exist or either side has blocked the other
  async getProfile(username: string, viewerProfileId?: string) {
    const cacheKey = profileCacheKey(username);
    const cachedProfile = await this.cacheManager.get<{
      id: string;
      accountType?: string;
      verificationLevel?: string;
    }>(cacheKey);
    if (cachedProfile) {
      await this.assertNotBlocked(viewerProfileId, cachedProfile.id);
      // A view cached before the list of fields was closed is cut to it too.
      // The company mark and the counts are read fresh.
      const [verifiedCompany, counts] = await Promise.all([
        this.companyMark(cachedProfile),
        this.currentCounts(cachedProfile.id),
      ]);
      return publicProfileView({
        ...cachedProfile,
        verifiedCompany,
        _count: counts,
      });
    }

    const found = await this.prisma.profile.findFirst({
      where: usernameEquals(username),
      include: {
        user: {
          select: {
            id: true,
            createdAt: true,
            lastSeenAt: true,
            isActive: true,
            identityVerifiedAt: true,
            signupCountry: true,
            botLabeledAt: true,
          },
        },
        // Whether the Profile's email is confirmed is its sign-in's.
        signIn: { select: { emailVerified: true } },
        businessPlace: { select: BUSINESS_PLACE_SELECT },
        _count: {
          select: {
            posts: { where: COUNTED_POST },
            followers: { where: { status: 'ACCEPTED' } },
            following: { where: { status: 'ACCEPTED' } },
            strikes: { where: activeStrikeWhere() },
          },
        },
      },
    });
    const profile = withUsername(found, username);

    if (!profile) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }

    await this.assertNotBlocked(viewerProfileId, profile.id);

    // The badge and the colour come from a plan of this Profile, not of
    // another Profile of the same person, that still gives them.
    const planFeatures = await profilePlanFeatures(this.prisma, profile.id);

    const planVerified =
      planFeatures.has('verified_badge') ||
      profile.verificationLevel === 'VERIFIED' ||
      profile.verificationLevel === 'ELITE' ||
      profile.verificationLevel === 'BUSINESS';

    // The sign-in is read only to say whether the email is confirmed.
    const { user, signIn } = profile;
    const profileWithFields = publicProfileView({
      ...profile,
      verificationLevel: profile.verificationLevel,
      accountType: profile.accountType,
      privacyLevel: profile.privacyLevel,
      isPrivate: profile.privacyLevel === Visibility.PRIVATE,
      isVerified: planVerified,
      // The chosen colour shows only while the plan that includes it is
      // active; the choice itself stays stored.
      accentColor: canPersonalizeProfile(planFeatures)
        ? profile.accentColor
        : null,
      ...businessPresentation(profile),
      identityVerified: !!user?.identityVerifiedAt,
      emailConfirmed: !!signIn?.emailVerified,
      // When this Profile was created: the person's own sign-up date is the
      // same on all their Profiles and would tie them together.
      joinedAt: profile.createdAt?.toISOString?.() ?? profile.createdAt,
      signupCountry: user?.signupCountry ?? null,
      // Active strikes of this Profile; warnings are not shown.
      strikeCount: profile._count.strikes,
      botLabeled: !!user?.botLabeledAt,
      lastActiveBucket: lastActiveBucket(user?.lastSeenAt),
      accountStanding: accountStanding({
        isActive: user?.isActive ?? true,
        suspendedUntil: profile.suspendedUntil ?? null,
      }),
    });

    await this.cacheManager.set(cacheKey, profileWithFields, 600000); // 10 minutes
    return {
      ...profileWithFields,
      verifiedCompany: await this.companyMark(profile),
    };
  }

  // Whether the Profile shows "Verified company", worked out on each read.
  private companyMark(profile: {
    id: string;
    accountType?: string;
    verificationLevel?: string;
  }) {
    return isVerifiedCompany(this.prisma, this.crypto, {
      id: profile.id,
      accountType: profile.accountType ?? '',
      verificationLevel: profile.verificationLevel ?? '',
    });
  }

  // Search profiles by username or full name (case-insensitive).
  // Deactivated or closed accounts and banned or suspended Profiles are
  // never findable, and Profiles in a block
  // relation with the viewer are hidden in both directions.
  // Param query: Search term
  // Param viewerProfileId: The searching Profile
  // Returns Up to 10 matching profiles
  async searchProfiles(query: string, viewerProfileId: string) {
    if (!query) return [];

    return this.prisma.profile.findMany({
      where: {
        OR: [
          { username: containsIgnoringCase(query) },
          { fullName: containsIgnoringCase(query) },
        ],
        // Banned or suspended Profiles and closed accounts are not findable,
        // as in the people search.
        user: { deactivatedAt: null, isActive: true },
        isAccountBanned: false,
        AND: [
          await visibleToViewerWhere(this.prisma, viewerProfileId),
          {
            OR: [
              { suspendedUntil: null },
              { suspendedUntil: { lt: new Date() } },
            ],
          },
        ],
      },
      take: 10,
      select: {
        id: true,
        username: true,
        fullName: true,
        avatar: true,
        privacyLevel: true,
      },
    });
  }

  // The Profile of a session acting as a team member: what anyone
  // may see of it, and the person's role. Nothing of the owner's account,
  // settings or sign-in.
  async getMemberProfile(profileId: string, memberRole: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { username: true },
    });
    if (!profile) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }
    // The member reads as the Profile they work on, so a Profile of a test
    // account is found by its own team.
    const view = (await this.getProfile(profile.username, profileId)) as Record<
      string,
      unknown
    >;
    // As on the owner's own view: whether the Profile's plan includes the
    // colour, so an administrator is offered the choice.
    const canChooseColour = canPersonalizeProfile(
      await profilePlanFeatures(this.prisma, profileId),
    );
    return { ...view, memberRole, canChooseColour };
  }
}
