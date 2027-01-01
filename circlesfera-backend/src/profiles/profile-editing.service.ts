import { ErrorCode } from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { type AccountType, Visibility } from '@prisma/client';
import type { Queue } from 'bullmq';
import type { Cache } from 'cache-manager';
import {
  BUSINESS_PROFILE_LIMIT,
  canPersonalizeProfile,
  PROFILE_LIMIT,
} from '../common/constants/profile-personalization.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import { setProfilePrivacy } from '../common/policies/profile-privacy.policy.js';
import { buildMediaCreateInput } from '../common/utils/media-lifecycle.util.js';
import { resolvePlaceAttachment } from '../common/utils/place.util.js';
import { followProfileKind } from '../company-verification/company-retention.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { followTeamPlan } from '../team/team-plan.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { CreateProfileDto } from './dto/create-profile.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { forgetCachedProfiles } from './profile-cache.js';
import {
  ProfileNamesService,
  refuseTakenUsername,
} from './profile-names.service.js';
import { BUSINESS_PLACE_SELECT } from './profile-view.js';
import { lockUsername } from './username-lock.js';

// Making a Profile and changing what it says.
@Injectable()
export class ProfileEditingService {
  constructor(
    @Inject(ProfileNamesService) private readonly names: ProfileNamesService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @InjectQueue('ai-processing') private readonly aiQueue: Queue,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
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
      this.names.assertNameMayChange(profile.username, dto.username);
    }

    // There is one /ana, whatever the case: a new name another Profile has
    // in any case is refused before anything is written. Changing only the
    // case of one's own name keeps the same name, so it is allowed.
    const newUsername =
      dto.username !== undefined && dto.username !== profile.username
        ? dto.username
        : undefined;
    if (newUsername !== undefined) {
      await this.names.assertUsernameFree(this.prisma, profileId, newUsername);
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
        this.names.assertNameMayChange(row.username, dto.username);
        // Another write giving a Profile the same name at the same moment
        // waits for this one, or this one for it, and the name is checked
        // again under the lock.
        if (dto.username !== row.username) {
          await lockUsername(tx, dto.username);
          await this.names.assertUsernameFree(tx, profileId, dto.username);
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

    const refusal = await this.names.refusalOfNewUsername(dto.username);
    if (refusal) throw refusal;

    const profile = await this.prisma.$transaction(async (tx) => {
      // A sign-up or a rename to the same name at the same moment waits its
      // turn: the name is checked again under the lock.
      await lockUsername(tx, dto.username);
      await this.names.assertUsernameFree(tx, null, dto.username);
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
}
