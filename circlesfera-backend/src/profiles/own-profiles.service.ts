import { ErrorCode } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { accountStanding, lastActiveBucket } from '../abuse/trust-score.js';
import { canPersonalizeProfile } from '../common/constants/profile-personalization.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import { COUNTED_POST } from '../common/policies/removed-content.policy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { isVerifiedCompany } from '../company-verification/company-mark.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { activeStrikeWhere } from '../strikes/profile-strikes.constants.js';
import { AccountErasureService } from '../users/account-erasure.service.js';
import { legalNoticeSeenFields } from '../users/legal-notice-seen.js';
import { forgetCachedProfilesOf } from './profile-cache.js';
import { BUSINESS_PLACE_SELECT } from './profile-view.js';

// What a person sees and does with their own Profiles: the one in use, all of
// them, going to another, and leaving the account.
@Injectable()
export class OwnProfilesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(AccountErasureService)
    private readonly accountErasure: AccountErasureService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  // Param signInId: the sign-in of the session; its email and whether it is
  // verified are what the person reads about how they are signed in
  async getMyProfile(profileId: string, signInId?: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            createdAt: true,
            lastSeenAt: true,
            isActive: true,
            identityVerifiedAt: true,
            dateOfBirthVerified: true,
            signupCountry: true,
            botLabeledAt: true,
            locale: true,
            // Whether the app shows the notice that the legal texts changed.
            legalNoticeSeenVersion: true,
            settings: {
              select: { isOnboarded: true },
            },
          },
        },
        businessPlace: { select: BUSINESS_PLACE_SELECT },
        _count: {
          select: {
            followers: { where: { status: 'ACCEPTED' } },
            following: { where: { status: 'ACCEPTED' } },
            strikes: { where: activeStrikeWhere() },
          },
        },
      },
    });

    if (!profile) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }

    // The badge and the colour come from a plan of this Profile that still
    // gives them.
    const planFeatures = await profilePlanFeatures(this.prisma, profile.id);

    const planVerified =
      planFeatures.has('verified_badge') ||
      profile.verificationLevel === 'VERIFIED' ||
      profile.verificationLevel === 'ELITE' ||
      profile.verificationLevel === 'BUSINESS';

    // The sign-in of the session, inside the account of this Profile; a
    // session that names none reads the Profile's own sign-in.
    const sessionSignIn = await this.prisma.signIn.findFirst({
      where: signInId
        ? { id: signInId, userId: profile.userId }
        : { profiles: { some: { id: profile.id } } },
      select: { email: true, emailVerified: true, isTwoFactorEnabled: true },
    });
    const signedInWith = sessionSignIn;

    // Flatten for UI convenience
    return {
      ...profile,
      accountType: profile.accountType,
      verificationLevel: profile.verificationLevel,
      // Whether a plan of this Profile includes the Profile colour, so the
      // app offers the choice instead of a refusal.
      canChooseColour: canPersonalizeProfile(planFeatures),
      identityVerifiedAt: profile.user?.identityVerifiedAt,
      identityVerified: !!profile.user?.identityVerifiedAt,
      // A verification made before the date of birth was read from the
      // document: the person verifies again before paying or charging.
      dateOfBirthVerified: !!profile.user?.dateOfBirthVerified,
      emailConfirmed: !!signedInWith?.emailVerified,
      emailVerified: signedInWith?.emailVerified,
      joinedAt: profile.createdAt,
      signupCountry: profile.user?.signupCountry ?? null,
      strikeCount: profile._count.strikes,
      botLabeled: !!profile.user?.botLabeledAt,
      lastActiveBucket: lastActiveBucket(profile.user?.lastSeenAt),
      accountStanding: accountStanding({
        isActive: profile.user?.isActive ?? true,
        suspendedUntil: profile.suspendedUntil ?? null,
      }),
      isPrivate: profile.privacyLevel === 'PRIVATE',
      isVerified: planVerified,
      verifiedCompany: await isVerifiedCompany(
        this.prisma,
        this.crypto,
        profile,
      ),
      // The email shown is the one the person is signed in with.
      user: profile.user && {
        ...profile.user,
        email: signedInWith?.email ?? profile.user.email,
        emailVerified: signedInWith?.emailVerified ?? null,
        // The second step of the sign-in in use, for its settings switch.
        isTwoFactorEnabled: signedInWith?.isTwoFactorEnabled ?? false,
        // The notice of the legal texts seen: the version for app bundles
        // that compare it, and the whole recorded value for the current app.
        ...legalNoticeSeenFields(profile.user.legalNoticeSeenVersion),
      },
    };
  }

  // Deactivate the authenticated user's account (soft, reversible: logging in
  // reactivates it). Acts on the owning User, not the Profile id.
  // Every Profile of the account shows it inactive, not only this one.
  async deactivateAccount(userId: string, _profileId: string) {
    const result = await this.prisma.user.update({
      where: { id: userId },
      data: { isActive: false, deactivatedAt: new Date() },
    });
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });
    return result;
  }

  // Schedule account deletion with 30-day grace window (canonical GDPR flow).
  // Delegates to AccountErasureService so BullMQ hard-delete job is always enqueued.
  // Prefer DELETE /users/me from new clients; this keeps DELETE /profiles/me compatible.
  // scheduleDeletion drops the cached view of every Profile of the account.
  async deleteAccount(userId: string, _profileId: string) {
    const scheduledDeletionAt =
      await this.accountErasure.scheduleDeletion(userId);
    return {
      success: true,
      message: 'Account scheduled for deletion',
      scheduled_deletion_at: scheduledDeletionAt.toISOString(),
    };
  }

  // Get all profiles owned by the authenticated User identity.
  async getMyProfiles(userId: string) {
    const profiles = await this.prisma.profile.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        username: true,
        fullName: true,
        bio: true,
        avatar: true,
        thumbnailUrl: true,
        standardUrl: true,
        cover: true,
        website: true,
        location: true,
        verificationLevel: true,
        accountType: true,
        isAccountBanned: true,
        accountBanReason: true,
        suspendedUntil: true,
        createdAt: true,
        _count: {
          select: {
            posts: { where: COUNTED_POST },
            followers: { where: { status: 'ACCEPTED' } },
            following: { where: { status: 'ACCEPTED' } },
          },
        },
      },
    });

    return profiles.map((p) => ({
      ...p,
      isSuspended: !!(p.suspendedUntil && p.suspendedUntil > new Date()),
    }));
  }

  // Validate that a profile belongs to the authenticated user, or is one
  // they work on as an active team member, and is operational for switching.
  async switchProfile(userId: string, targetProfileId: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: targetProfileId },
    });
    const isMember =
      !!profile &&
      profile.userId !== userId &&
      (
        await this.prisma.profileMember.findUnique({
          where: { profileId_userId: { profileId: profile.id, userId } },
          select: { status: true },
        })
      )?.status === 'ACTIVE';

    if (!profile || (profile.userId !== userId && !isMember)) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'Profile not found or does not belong to this account',
      );
    }

    if (profile.isAccountBanned) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        `Target profile is banned: ${profile.accountBanReason || 'violation of community guidelines'}`,
      );
    }

    if (profile.suspendedUntil && profile.suspendedUntil > new Date()) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        `Target profile is suspended until ${profile.suspendedUntil.toISOString()}`,
      );
    }

    return profile;
  }
}
