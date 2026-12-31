import {
  ErrorCode,
  isReservedUsername,
  isValidNewUsername,
  NEW_USERNAME_RULE_MESSAGE,
} from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { type AccountType, type Prisma, Visibility } from '@prisma/client';
import type { Queue } from 'bullmq';
import type { Cache } from 'cache-manager';
import { accountStanding, lastActiveBucket } from '../abuse/trust-score.js';
import {
  BUSINESS_PROFILE_LIMIT,
  canPersonalizeProfile,
  PROFILE_LIMIT,
} from '../common/constants/profile-personalization.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  isBlockedEitherWay,
  visibleToViewerWhere,
} from '../common/policies/block.policy.js';
import { setProfilePrivacy } from '../common/policies/profile-privacy.policy.js';
import { COUNTED_POST } from '../common/policies/removed-content.policy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  containsIgnoringCase,
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import { buildMediaCreateInput } from '../common/utils/media-lifecycle.util.js';
import { resolvePlaceAttachment } from '../common/utils/place.util.js';
import { isVerifiedCompany } from '../company-verification/company-mark.js';
import { followProfileKind } from '../company-verification/company-retention.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { activeStrikeWhere } from '../strikes/profile-strikes.constants.js';
import { followTeamPlan } from '../team/team-plan.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { AccountErasureService } from '../users/account-erasure.service.js';
import { legalNoticeSeenFields } from '../users/legal-notice-seen.js';
import { CreateProfileDto } from './dto/create-profile.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import {
  forgetCachedProfiles,
  forgetCachedProfilesOf,
  profileCacheKey,
} from './profile-cache.js';
import { isUsernameTaken, lockUsername } from './username-lock.js';

// What a new Profile or a rename is told when its name is another Profile's,
// in any case.
function usernameTaken(): AppException {
  return AppException.BadRequest(
    ErrorCode.USERNAME_TAKEN,
    'This username is already taken',
  );
}

// Why nobody may take this name, whoever has it: it breaks the rule of a new
// one, or it is the name of an address of the site, which the Profile's page
// (circlesfera.com/<username>) would hide or be hidden by.
function refusalOfName(username: string): AppException | null {
  if (!isValidNewUsername(username)) {
    return AppException.BadRequest(
      ErrorCode.INVALID_INPUT,
      NEW_USERNAME_RULE_MESSAGE,
    );
  }
  if (isReservedUsername(username)) {
    return AppException.BadRequest(
      ErrorCode.USERNAME_RESERVED,
      'This username is reserved',
    );
  }
  return null;
}

// The database refuses the name too, in any case: a writer that
// skipped the lock and took it since gets the same answer as the check under
// the lock gives. Any other error goes on as it is.
function refuseTakenUsername(error: unknown): never {
  if (isUsernameTaken(error)) throw usernameTaken();
  throw error;
}

// Service for profile CRUD, username validation, and account lifecycle (deactivate/delete).
// Uses cache-manager for profile read caching.
// What anyone may read of a Profile, with or without a session. Nothing
// that tells who the person or the sign-in behind it is (so two Profiles of
// one person cannot be linked), how it was sanctioned, or how it is set up.
const PUBLIC_PROFILE_FIELDS = [
  'id',
  'username',
  'fullName',
  'bio',
  'avatar',
  'standardUrl',
  'thumbnailUrl',
  'cover',
  'coverStandardUrl',
  'coverThumbnailUrl',
  'website',
  'location',
  'createdAt',
  'updatedAt',
  'verificationLevel',
  'accountType',
  'accentColor',
  'businessCategory',
  'creatorCategory',
  'contactEmail',
  'contactPhone',
  'businessPlace',
  'privacyLevel',
  'isPrivate',
  'isVerified',
  'verifiedCompany',
  'identityVerified',
  'emailConfirmed',
  'joinedAt',
  'signupCountry',
  'strikeCount',
  'botLabeled',
  'lastActiveBucket',
  'accountStanding',
  '_count',
] as const;

// The place of a Business Profile's address, as a place page shows it; the
// shape lets the place be named in the viewer's language.
export const BUSINESS_PLACE_SELECT = {
  id: true,
  name: true,
  fullName: true,
  latitude: true,
  longitude: true,
} as const;

type BusinessPresentationSource = {
  accountType: AccountType | string;
  businessCategory?: string | null;
  creatorCategory?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  businessPlace?: unknown;
};

// How a Profile presents itself as a business, as others see it: only while
// it is a Business Profile. A Profile of another kind keeps the details
// stored, hidden, and shows them again if it becomes a Business.
export function businessPresentation(profile: BusinessPresentationSource) {
  const isBusiness = profile.accountType === 'BUSINESS';
  return {
    businessCategory: isBusiness ? (profile.businessCategory ?? null) : null,
    contactEmail: isBusiness ? (profile.contactEmail ?? null) : null,
    contactPhone: isBusiness ? (profile.contactPhone ?? null) : null,
    businessPlace: isBusiness ? (profile.businessPlace ?? null) : null,
    // A creator's category, the same way: only while it is a Creator.
    creatorCategory:
      profile.accountType === 'CREATOR'
        ? (profile.creatorCategory ?? null)
        : null,
  };
}

export function publicProfileView<T extends object>(profile: T) {
  const source = profile as Record<string, unknown>;
  const view: Record<string, unknown> = {};
  for (const field of PUBLIC_PROFILE_FIELDS) {
    if (field in source) view[field] = source[field];
  }
  // Counts of what anyone can see; strikes are given as strikeCount.
  const counts = source._count as Record<string, unknown> | undefined;
  if (counts) {
    view._count = {
      posts: counts.posts,
      followers: counts.followers,
      following: counts.following,
    };
  }
  return view as { id: string } & Record<string, unknown>;
}

@Injectable()
export class ProfilesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    @InjectQueue('ai-processing') private readonly aiQueue: Queue,
    @Inject(AccountErasureService)
    private readonly accountErasure: AccountErasureService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  private buildProfileEmbeddingText(profile: {
    username: string;
    fullName?: string | null;
    bio?: string | null;
  }) {
    return [profile.username, profile.fullName, profile.bio]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  private async enqueueProfileEmbedding(
    profileId: string,
    text: string,
  ): Promise<void> {
    if (!text) return;
    await this.aiQueue.add('generate-profile-embedding', {
      profileId,
      text,
    });
  }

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

  // Check whether a username may be taken as a new name: the rule of a new
  // one (isValidNewUsername, shared), not reserved, and nobody's.
  // Param username: The username to validate
  async checkUsernameAvailability(
    username: string,
  ): Promise<{ available: boolean; message: string }> {
    const refusal = await this.refusalOfNewUsername(username);
    return refusal
      ? { available: false, message: refusal.message }
      : { available: true, message: 'Username is available' };
  }

  // Why a new Profile may not have this name, or null when it may.
  private async refusalOfNewUsername(
    username: string,
  ): Promise<AppException | null> {
    const refusal = refusalOfName(username);
    if (refusal) return refusal;

    // Check if username exists, whatever its case
    const existingProfile = await this.prisma.profile.findFirst({
      where: usernameEquals(username),
      select: { id: true },
    });
    return existingProfile ? usernameTaken() : null;
  }

  // Update the authenticated user's profile. Invalidates the profile cache.
  // Param profileId: The user's ID
  // Param dto: Fields to update
  // Throws NotFoundException if profile not found
  async updateProfile(profileId: string, dto: UpdateProfileDto) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
    });

    if (!profile) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }

    // Checked here to refuse early, and again in the transaction against the
    // name the Profile has then.
    if (dto.username !== undefined) {
      this.assertNameMayChange(profile.username, dto.username);
    }

    // There is one /ana, whatever the case: a new name another Profile has
    // in any case is refused before anything is written. Changing only the
    // case of one's own name keeps the same name, so it is allowed.
    const newUsername =
      dto.username !== undefined && dto.username !== profile.username
        ? dto.username
        : undefined;
    if (newUsername !== undefined) {
      await this.assertUsernameFree(this.prisma, profileId, newUsername);
    }

    // A new photo must be the Profile's own stored file; the one it has is
    // sent back as it is.
    if (dto.avatar !== undefined && dto.avatar !== profile.avatar) {
      await this.storedFiles.assertOwnedBy(profileId, [dto.avatar]);
    }

    if (
      dto.accentColor &&
      !canPersonalizeProfile(await profilePlanFeatures(this.prisma, profileId))
    ) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'Choosing a Profile colour needs the Plus, Creator or Business plan',
      );
    }

    const { isPrivate, businessPlace, ...profileData } = dto;

    // Only a Business Profile presents itself as a business; removing a
    // detail is always allowed. A Profile becoming a Business in this same
    // change may set them.
    const becomesBusiness =
      (profileData.accountType ?? profile.accountType) === 'BUSINESS';
    const setsBusinessDetail =
      !!profileData.businessCategory ||
      !!profileData.contactEmail ||
      !!profileData.contactPhone ||
      !!businessPlace;
    if (setsBusinessDetail && !becomesBusiness) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'Only a Business Profile shows a category, contact buttons or a business address',
      );
    }
    // Only a Creator Profile shows a creator category; removing it is
    // always allowed.
    const becomesCreator =
      (profileData.accountType ?? profile.accountType) === 'CREATOR';
    if (profileData.creatorCategory && !becomesCreator) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'Only a Creator Profile shows a creator category',
      );
    }
    if (profileData.contactEmail) {
      profileData.contactEmail = profileData.contactEmail.trim();
    }

    const updateData = {
      ...profileData,
      ...(profileData.accountType
        ? { accountType: profileData.accountType as AccountType }
        : {}),
      ...(profileData.avatar !== undefined
        ? { thumbnailUrl: null, standardUrl: null }
        : {}),
    };

    // Media row created separately (not via a nested `media: { create }`)
    // because mixing a raw FK update (profile.update by id) with a nested
    // relation create isn't a valid Prisma input shape. Wrapped in a
    // transaction with the profile update so a failure partway through
    // can't leave an orphaned Media row, and a refused change writes
    // nothing: not even whether the Profile is private.
    // The name the Profile has when the change is written, if it differs
    // from the one read above.
    const atWrite: { name?: string } = {};
    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.username !== undefined) {
        // The Profile's name is read again, its row held until the end: a
        // rename committed since the read above is seen, and one that comes
        // later waits. A name sent back as it was ("ana.", old and breaking
        // the rule of a new one) is a new name if the Profile is "bea" by
        // now, and is checked as one.
        const [row] = await tx.$queryRaw<{ username: string }[]>`
          SELECT username FROM profiles WHERE id = ${profileId} FOR UPDATE`;
        if (!row) {
          throw AppException.NotFound(
            ErrorCode.PROFILE_NOT_FOUND,
            'Profile not found',
          );
        }
        atWrite.name = row.username;
        this.assertNameMayChange(row.username, dto.username);
        // Another write giving a Profile the same name at the same moment
        // waits for this one, or this one for it, and the name is checked
        // again under the lock.
        if (dto.username !== row.username) {
          await lockUsername(tx, dto.username);
          await this.assertUsernameFree(tx, profileId, dto.username);
        }
      }
      // Private or public is this Profile's own choice.
      if (isPrivate !== undefined) {
        await setProfilePrivacy(
          tx,
          profileId,
          isPrivate ? Visibility.PRIVATE : Visibility.PUBLIC,
        );
      }
      // The address is a place of the map, saved like a post's location so
      // the place page it links to is the same one.
      const businessPlaceId =
        businessPlace === undefined
          ? undefined
          : businessPlace === null
            ? null
            : (await resolvePlaceAttachment(tx, { place: businessPlace }))
                .placeId;
      const avatarMedia =
        profileData.avatar !== undefined && profileData.avatar !== null
          ? await tx.media.create({
              data: buildMediaCreateInput({
                type: 'image',
                url: profileData.avatar,
              }),
            })
          : null;

      return tx.profile
        .update({
          where: { id: profileId },
          data: {
            ...updateData,
            // An explicit null avatar clears the picture, so the Media link
            // must be cleared with it — otherwise avatarMediaId keeps
            // pointing at an image the profile no longer shows. Absent
            // avatar (not part of this update) leaves the existing link
            // untouched.
            ...(avatarMedia
              ? { avatarMediaId: avatarMedia.id }
              : profileData.avatar === null
                ? { avatarMediaId: null }
                : {}),
            ...(businessPlaceId !== undefined ? { businessPlaceId } : {}),
          },
          include: {
            businessPlace: { select: BUSINESS_PLACE_SELECT },
            user: {
              select: {
                id: true,
                email: true,
                role: true,
                createdAt: true,
              },
            },
            _count: {
              select: {
                followers: { where: { status: 'ACCEPTED' } },
                following: { where: { status: 'ACCEPTED' } },
              },
            },
          },
        })
        .catch(refuseTakenUsername);
    });

    // A Profile that stops being a Business Profile pauses its team and ends
    // its company verification; one that returns takes both back.
    if (profileData.accountType !== undefined) {
      await followTeamPlan(this.prisma, profileId);
      await followProfileKind(this.prisma, profileId);
    }

    // Flatten for UI convenience
    const flattened = {
      ...updated,
      accountType: updated.accountType,
      verificationLevel: updated.verificationLevel,
      isPrivate: updated.privacyLevel === 'PRIVATE',
    };

    const embeddingText = this.buildProfileEmbeddingText(updated);
    if (
      dto.username !== undefined ||
      dto.fullName !== undefined ||
      dto.bio !== undefined
    ) {
      await this.enqueueProfileEmbedding(updated.id, embeddingText).catch(
        () => undefined,
      );
    }

    // The old name and the new one: the new name's key can still hold the
    // view of a Profile that had it until moments ago (deleted, or renamed
    // while its view was being cached), which /new-name would show.
    await forgetCachedProfiles(this.cacheManager, [
      profile.username,
      atWrite.name,
      updated.username,
    ]);
    return flattened;
  }

  // A name given to a Profile, read against the name it has. Its own name
  // in any case is not a new one. A new one follows the rule of a new name
  // and may not be an address of the site; a Profile whose name breaks
  // either keeps it, and is refused only when it changes.
  private assertNameMayChange(current: string, wanted: string): void {
    if (wanted.toLowerCase() === current.toLowerCase()) return;
    const refusal = refusalOfName(wanted);
    if (refusal) throw refusal;
  }

  // Refuses a name that another Profile has, whatever the case of either:
  // there is one /ana, and ana, Ana and ANA are that one name.
  // Param profileId: the Profile being renamed, which keeps its own name in
  // any case; null for a Profile not created yet
  private async assertUsernameFree(
    db: Pick<Prisma.TransactionClient, 'profile'>,
    profileId: string | null,
    username: string,
  ): Promise<void> {
    const taken = await db.profile.findFirst({
      where: {
        ...usernameEquals(username),
        ...(profileId ? { id: { not: profileId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw usernameTaken();
    }
  }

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

  // Create an additional profile under the authenticated user identity:
  // up to 5 per identity, 10 when one of its Profiles is on the Business plan.
  async createProfile(userId: string, dto: CreateProfileDto) {
    // The photo of a new Profile is uploaded while acting as another Profile
    // of the same person: any of their Profiles' stored files will do.
    if (dto.avatar) {
      const own = await this.prisma.profile.findMany({
        where: { userId },
        select: { id: true },
      });
      await this.storedFiles.assertOwnedBy(
        own.map((p) => p.id),
        [dto.avatar],
      );
    }
    const profileCount = await this.prisma.profile.count({
      where: { userId },
    });
    // The plan is only looked up when it can change the answer.
    const onBusinessPlan =
      profileCount >= PROFILE_LIMIT &&
      !!(await this.prisma.profile.findFirst({
        where: { userId, verificationLevel: 'BUSINESS' },
        select: { id: true },
      }));
    const limit = onBusinessPlan ? BUSINESS_PROFILE_LIMIT : PROFILE_LIMIT;
    if (profileCount >= limit) {
      throw AppException.BadRequest(
        ErrorCode.INVALID_INPUT,
        `Maximum limit of ${limit} profiles per user identity reached`,
      );
    }

    const refusal = await this.refusalOfNewUsername(dto.username);
    if (refusal) throw refusal;

    const profile = await this.prisma.$transaction(async (tx) => {
      // A sign-up or a rename to the same name at the same moment waits its
      // turn: the name is checked again under the lock.
      await lockUsername(tx, dto.username);
      await this.assertUsernameFree(tx, null, dto.username);
      const created = await tx.profile
        .create({
          data: {
            userId,
            username: dto.username,
            fullName: dto.fullName || null,
            bio: dto.bio || null,
            avatar: dto.avatar || null,
            website: dto.website || null,
            location: dto.location || null,
            accountType: (dto.accountType as AccountType) || 'PERSONAL',
          },
        })
        .catch(refuseTakenUsername);
      // The photo becomes the new Profile's: deleting the Profile it was
      // uploaded from must not take it, and deleting this one must.
      if (dto.avatar) {
        await tx.storedFile.updateMany({
          where: { key: dto.avatar, profileId: { not: null } },
          data: { profileId: created.id },
        });
      }
      return created;
    });

    const embeddingText = this.buildProfileEmbeddingText(profile);
    if (embeddingText) {
      await this.enqueueProfileEmbedding(profile.id, embeddingText);
    }

    return profile;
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
