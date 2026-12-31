import { LEGAL_NOTICES } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ContentRating,
  type Locale,
  type Prisma,
  Visibility,
} from '@prisma/client';
import { type Cache } from 'cache-manager';
import { setProfilePrivacy } from '../common/policies/profile-privacy.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { offersPostsInSearchEngines } from '../seo/search-engine-posts.js';
import { SITEMAP_GENERATION_KEY } from '../seo/sitemap-cache.js';
import { UpdateSettingsDto } from './dto/update-settings.dto.js';
import { legalNoticeSeenFields } from './legal-notice-seen.js';

// The push switches of a Profile: the pause and the five groups.
const PROFILE_PUSH_SELECT = {
  pushNotifications: true,
  pushLikes: true,
  pushComments: true,
  pushFollows: true,
  pushMessages: true,
  pushLive: true,
} as const satisfies Prisma.ProfileSelect;

const PROFILE_PUSH_FIELDS = Object.keys(
  PROFILE_PUSH_SELECT,
) as (keyof typeof PROFILE_PUSH_SELECT)[];

// What says whether a Profile is offered the choice of posts in search
// engines (offersPostsInSearchEngines), and that choice.
const SEARCH_ENGINE_SETTING_SELECT = {
  accountType: true,
  postsInSearchEngines: true,
  user: { select: { dateOfBirth: true } },
} as const satisfies Prisma.ProfileSelect;

// What a person chooses for their account and the Profile in use.
@Injectable()
export class UserSettingsService {
  private readonly logger = new Logger(UserSettingsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  // Get user settings, creating defaults if not exists.
  // Param userId: The user ID
  // The private choice and the push switch are those of the Profile the
  // session acts as; the rest belongs to the person.
  async getSettings(userId: string, profileId: string) {
    let settings = await this.prisma.userSettings.findUnique({
      where: { userId },
    });

    if (!settings) {
      settings = await this.prisma.userSettings.create({
        data: { userId },
      });
    }

    const profile = await this.prisma.profile.findFirst({
      where: { id: profileId, userId },
      select: {
        privacyLevel: true,
        saveStoriesToArchive: true,
        allowStoryShares: true,
        mentionsFrom: true,
        tagsFrom: true,
        manualTagApproval: true,
        messageRequests: true,
        ...PROFILE_PUSH_SELECT,
        ...SEARCH_ENGINE_SETTING_SELECT,
      },
    });
    return {
      ...settings,
      privacyLevel: profile?.privacyLevel ?? Visibility.PUBLIC,
      pushNotifications: profile?.pushNotifications ?? true,
      pushLikes: profile?.pushLikes ?? true,
      pushComments: profile?.pushComments ?? true,
      pushFollows: profile?.pushFollows ?? true,
      pushMessages: profile?.pushMessages ?? true,
      pushLive: profile?.pushLive ?? true,
      saveStoriesToArchive: profile?.saveStoriesToArchive ?? true,
      allowStoryShares: profile?.allowStoryShares ?? true,
      mentionsFrom: profile?.mentionsFrom ?? 'EVERYONE',
      tagsFrom: profile?.tagsFrom ?? 'EVERYONE',
      manualTagApproval: profile?.manualTagApproval ?? false,
      messageRequests: profile?.messageRequests ?? true,
      // Only a Creator or Business Profile of someone 18 or older has it:
      // for any other the field is not there.
      ...(profile &&
        offersPostsInSearchEngines(
          profile.accountType,
          profile.user.dateOfBirth,
        ) && { postsInSearchEngines: profile.postsInSearchEngines }),
    };
  }

  // Update user settings.
  // Param userId: The user ID
  // Param dto: Settings update data
  async updateSettings(
    userId: string,
    profileId: string,
    dto: UpdateSettingsDto,
  ) {
    const owned = await this.prisma.profile.findFirst({
      where: { id: profileId, userId },
      select: { id: true, ...SEARCH_ENGINE_SETTING_SELECT },
    });
    if (!owned) throw new NotFoundException('Profile not found');
    // A Profile that is not offered the setting cannot set it, and nothing
    // else of the request is saved.
    if (
      dto.postsInSearchEngines !== undefined &&
      !offersPostsInSearchEngines(owned.accountType, owned.user.dateOfBirth)
    ) {
      throw new BadRequestException(
        'Only a Creator or Business Profile of someone 18 or older can choose whether its posts appear in search engines',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // What belongs to the person.
      await tx.userSettings.upsert({
        where: { userId },
        update: {
          contentPreference: dto.contentPreference as ContentRating,
          blurSensitiveContent: dto.blurSensitiveContent,
          emailNotifications: dto.emailNotifications,
          newsletter: dto.newsletter,
          ...(dto.country !== undefined && { country: dto.country }),
          ...(dto.isOnboarded !== undefined && {
            isOnboarded: dto.isOnboarded,
          }),
        },
        create: {
          userId,
          contentPreference:
            (dto.contentPreference as ContentRating) || ContentRating.GENERAL,
          blurSensitiveContent: dto.blurSensitiveContent ?? true,
          emailNotifications: dto.emailNotifications ?? true,
          newsletter: dto.newsletter ?? true,
          country: dto.country ?? null,
          isOnboarded: dto.isOnboarded ?? false,
        },
      });
      // What belongs to the Profile the session acts as.
      const push: Prisma.ProfileUpdateInput = {};
      for (const field of PROFILE_PUSH_FIELDS) {
        if (dto[field] !== undefined) push[field] = dto[field];
      }
      if (Object.keys(push).length > 0) {
        await tx.profile.update({ where: { id: profileId }, data: push });
      }
      // Turned off, it keeps when: only the stories that end from then on
      // are erased. Turning it off again keeps the first time.
      if (dto.saveStoriesToArchive === false) {
        await tx.profile.updateMany({
          where: { id: profileId, saveStoriesToArchive: true },
          data: { saveStoriesToArchive: false, storyArchiveOffAt: new Date() },
        });
      } else if (dto.saveStoriesToArchive === true) {
        await tx.profile.update({
          where: { id: profileId },
          data: { saveStoriesToArchive: true, storyArchiveOffAt: null },
        });
      }
      if (dto.allowStoryShares !== undefined) {
        await tx.profile.update({
          where: { id: profileId },
          data: { allowStoryShares: dto.allowStoryShares },
        });
      }
      if (dto.postsInSearchEngines !== undefined) {
        await tx.profile.update({
          where: { id: profileId },
          data: { postsInSearchEngines: dto.postsInSearchEngines },
        });
      }
      // Who may mention, tag or message this Profile.
      const interactions = {
        ...(dto.mentionsFrom !== undefined && {
          mentionsFrom: dto.mentionsFrom,
        }),
        ...(dto.tagsFrom !== undefined && { tagsFrom: dto.tagsFrom }),
        ...(dto.manualTagApproval !== undefined && {
          manualTagApproval: dto.manualTagApproval,
        }),
        ...(dto.messageRequests !== undefined && {
          messageRequests: dto.messageRequests,
        }),
      };
      if (Object.keys(interactions).length > 0) {
        await tx.profile.update({
          where: { id: profileId },
          data: interactions,
        });
      }
      if (dto.privacyLevel !== undefined) {
        await setProfilePrivacy(tx, profileId, dto.privacyLevel as Visibility);
      }
    });
    if (
      dto.privacyLevel !== undefined ||
      dto.postsInSearchEngines !== undefined
    ) {
      // The public view says whether the Profile is private, and the site
      // map lists its Profile and posts by both: its cached parts are
      // retired with it, so posts turned off leave the site map at once.
      await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });
    }
    if (dto.postsInSearchEngines !== undefined) {
      // The site map's parts are retired here too, without reading the
      // Profiles first: a read that fails above must not leave posts turned
      // off in the cached site map. A cache that cannot be reached never
      // fails the write; the post's page says noindex at once anyway.
      try {
        await this.cacheManager.del(SITEMAP_GENERATION_KEY);
      } catch (error) {
        this.logger.warn(
          `Could not retire the cached site map: ${String(error)}`,
        );
      }
    }
    return this.getSettings(userId, profileId);
  }

  async updateLocale(userId: string, locale: Locale) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { locale },
      select: { locale: true },
    });
    return { locale: user.locale };
  }

  // The person has seen the notice that the Privacy Policy and the Terms
  // changed: it is not shown again until the texts change. Saying so twice
  // changes nothing. The column is the record of which notice the person was
  // shown, so only an app that says which one it was changes it. An old app
  // bundle says nothing, and may have shown the notice of earlier texts:
  // nothing is recorded, and it shows its notice again until it is updated.
  // One that names an earlier notice never takes back a later one the person
  // saw in another app: the statement that records it checks that.
  // The answer says what is recorded as legal-notice-seen.ts does.
  // `seen` is one of LEGAL_NOTICES or nothing: MarkLegalNoticeSeenDto refuses
  // anything else.
  async markLegalNoticeSeen(userId: string, seen?: string) {
    if (seen !== undefined) {
      const later = LEGAL_NOTICES.slice(LEGAL_NOTICES.indexOf(seen) + 1);
      await this.prisma.user.updateMany({
        where: {
          id: userId,
          OR: [
            { legalNoticeSeenVersion: null },
            { legalNoticeSeenVersion: { notIn: later } },
          ],
        },
        data: { legalNoticeSeenVersion: seen },
      });
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { legalNoticeSeenVersion: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return legalNoticeSeenFields(user.legalNoticeSeenVersion);
  }
}
