import { randomUUID } from 'node:crypto';
import { ErrorCode } from '@circlesfera/shared';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ContentRating, type Prisma, Visibility } from '@prisma/client';
import { AIService, type ContentModerationResult } from '../ai/ai.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { getBlockedProfileIds } from '../common/policies/block.policy.js';
import { allowedTargets } from '../common/policies/interaction.policy.js';
import { SHOWN_COMMENTS_COUNT } from '../common/policies/removed-content.policy.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';
import { resolveAudioStartMs } from '../common/utils/audio-clip.util.js';
import {
  assertVideoUrlDuration,
  mediaInputPath,
} from '../common/utils/media-duration.util.js';
import {
  buildMediaCreateInput,
  resolveMediaFields,
} from '../common/utils/media-lifecycle.util.js';
import { resolvePlaceAttachment } from '../common/utils/place.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StudioTemplatesService } from '../studio-templates/studio-templates.service.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { CreatePostDto } from './dto/create-post.dto.js';
import { FrameCoverService } from './services/frame-cover.service.js';
import { PostDistributionService } from './services/post-distribution.service.js';

/** The recording of a live, as it becomes a post. */
export interface SharedRecording {
  stream: { standardUrl: string; thumbnailUrl?: string };
  /** Leaves it to the post, or throws, and no post is made. */
  handOver: (tx: Prisma.TransactionClient, postId: string) => Promise<void>;
}

// Publishing a post: its files, cover, place, sound, hashtags and mentions, and
// the check of what it says before others see it.
@Injectable()
export class PostPublishingService {
  private readonly logger = new Logger(PostPublishingService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AIService) private readonly aiService: AIService,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
    @Inject(PostDistributionService)
    private readonly postDistributionService: PostDistributionService,
    @Inject(FrameCoverService) private readonly frameCover: FrameCoverService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
    @Inject(StudioTemplatesService)
    private readonly studioTemplates: StudioTemplatesService,
    @Inject(UploadsService) private readonly uploads: UploadsService,
  ) {}

  // Create a new post with media, caption, hashtags, and mentions.
  // Extracts hashtags/mentions from the caption, creates notification for mentioned users,
  // And enqueues AI embedding generation via BullMQ.
  // Param profileId: The author's user ID
  // Param dto: Post creation data (caption, mediaUrl, mediaType, etc.)
  // Returns The created post with user profile and engagement counts
  async create(
    profileId: string,
    dto: CreatePostDto,
    // Given when the post is the recording of a live. Its length is not
    // limited, and it stops being the live's as the post is written.
    recording?: SharedRecording,
  ) {
    const postingEnabled = await this.systemSettings.isEnabled(
      SYSTEM_SETTING_KEYS.CONTENT_POSTING_ENABLED,
    );
    if (!postingEnabled) {
      throw new ForbiddenException('CONTENT_POSTING_DISABLED');
    }

    // Only a frame has a cover to choose; said before anything is created.
    const choosesCover =
      dto.coverTimeMs !== undefined || dto.coverImageUrl !== undefined;
    if (choosesCover && dto.type !== 'FRAME') {
      throw new BadRequestException('Only a frame has a cover to choose');
    }
    if (dto.coverImageUrl !== undefined) {
      await this.frameCover.assertImage(profileId, dto.coverImageUrl);
    }

    // Only the sending Profile's own stored files can be attached.
    await this.storedFiles.assertOwnedBy(
      profileId,
      (dto.media ?? []).flatMap((m) => [m.url, m.standardUrl, m.thumbnailUrl]),
    );
    // The server reads the videos of a post, so each must be one it may read:
    // of the storage in use, or kept on its own disk, as a recording is.
    const ownsUrl = (url: string) => this.uploads.ownsUrl(url);
    const videos = (dto.media ?? []).filter(
      (m) => m.type?.toLowerCase() === 'video',
    );
    if (videos.some((m) => mediaInputPath(m.url, ownsUrl) === null)) {
      throw new BadRequestException('POST_MEDIA_NOT_OURS');
    }

    // A template credited must be one the author may use.
    const templateId = dto.templateId
      ? (await this.studioTemplates.usable(profileId, dto.templateId)).id
      : null;

    // Extract hashtags with ReDoS-safe, robust patterns
    // Using word boundaries and excluding URLs/emails to avoid false positives
    const hashtags = dto.caption ? dto.caption.match(/(?:^|\s)(#[\w-]+)/g) : [];
    const uniqueTags = hashtags
      ? [...new Set(hashtags.map((tag) => tag.trim().slice(1).toLowerCase()))]
      : [];

    // Profiles in a block relation with the author cannot be tagged.
    const blockedForAuthor = dto.tags?.length
      ? new Set(await getBlockedProfileIds(this.prisma, profileId))
      : new Set<string>();
    const notBlocked = (dto.tags ?? []).filter(
      (t) => !blockedForAuthor.has(t.profileId),
    );
    // A Profile that does not let the author tag it is left out silently;
    // one that approves tags by hand gets the tag waiting for it.
    const tagRules = await allowedTargets(
      this.prisma,
      profileId,
      notBlocked.map((t) => t.profileId),
      'tag',
    );
    const taggable = notBlocked
      .filter((t) => tagRules.has(t.profileId))
      .map((t) => ({
        ...t,
        status: tagRules.get(t.profileId)?.manualTagApproval
          ? ('PENDING' as const)
          : ('SHOWN' as const),
      }));

    // Automatic moderation before the post is saved. When the service does
    // not answer, the post is published all the same and checked in the
    // background once the service is back; reports still reach staff.
    const mediaUrls = dto.media?.map((m) => m.url) || [];
    let moderation: ContentModerationResult | null = null;
    try {
      moderation = await this.aiService.moderateContent(
        dto.caption || '',
        mediaUrls,
      );
    } catch (error) {
      this.logger.warn(
        `Automatic moderation did not answer; the post is published and checked later: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }

    let audioStartMs = 0;
    if (dto.audioId) {
      const audio = await this.prisma.audio.findUnique({
        where: { id: dto.audioId },
        select: { id: true, duration: true },
      });
      if (!audio) {
        throw new BadRequestException('AUDIO_NOT_FOUND');
      }
      audioStartMs = resolveAudioStartMs({
        audioId: dto.audioId,
        audioStartMs: dto.audioStartMs,
        trackDurationSec: audio.duration,
      });
    }

    const postType = dto.type || 'POST';
    const mediaItems = dto.media ?? [];

    if (postType === 'FRAME') {
      if (mediaItems.length === 0) {
        throw new BadRequestException('FRAME_MEDIA_REQUIRED');
      }
      const nonVideo = mediaItems.filter(
        (m) => (m.type || 'image').toLowerCase() !== 'video',
      );
      if (nonVideo.length > 0) {
        throw new BadRequestException('FRAME_VIDEO_ONLY');
      }
      // Single-clip product surface — validate the primary video.
      if (!recording) {
        await assertVideoUrlDuration('FRAME', mediaItems[0].url, ownsUrl);
      }
    } else {
      for (const item of mediaItems) {
        if ((item.type || '').toLowerCase() === 'video') {
          await assertVideoUrlDuration('POST', item.url, ownsUrl);
        }
      }
    }

    if (moderation?.flagged) {
      throw AppException.BadRequest(
        ErrorCode.CONTENT_BLOCKED_BY_MODERATION,
        'The content breaks the community guidelines and was blocked.',
      );
    }

    const scheduledAt =
      dto.scheduledAt && new Date(dto.scheduledAt) > new Date()
        ? new Date(dto.scheduledAt)
        : undefined;

    const createdPost = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        // The place and its names are saved with the post or not at all.
        const placeAttachment = await resolvePlaceAttachment(tx, {
          placeId: dto.placeId,
          place: dto.place,
          location: dto.location,
        });

        const post = await tx.post.create({
          data: {
            profileId,
            caption: dto.caption,
            type: postType,
            // A Frame is always upright: only a post keeps a shape.
            shape: postType === 'POST' ? (dto.shape ?? null) : null,
            location: placeAttachment.location,
            placeId: placeAttachment.placeId,
            hideLikes: dto.hideLikes,
            turnOffComments: dto.turnOffComments,
            audioId: dto.audioId,
            audioStartMs,
            templateId,
            // Only a post with a song and a video can have the song in its
            // video; anything else plays the song over it, as before.
            audioInVideo: Boolean(
              dto.audioId &&
                dto.audioInVideo &&
                dto.media?.some((m) => m.type === 'video'),
            ),
            contentRating: dto.contentRating || ContentRating.GENERAL,
            visibility: dto.visibility || Visibility.PUBLIC,
            scheduledAt: scheduledAt ?? null,
            scheduledStatus: scheduledAt ? 'SCHEDULED' : 'PUBLISHED',
            tags:
              taggable.length > 0
                ? {
                    create: taggable.map((t) => ({
                      profileId: t.profileId,
                      x: t.x,
                      y: t.y,
                      status: t.status,
                    })),
                  }
                : undefined,
          },
        });

        // Media and PostMedia rows are written in two batched inserts. Media
        // ids are generated here so each PostMedia row can reference its
        // Media row without a query per item.
        if (dto.media && dto.media.length > 0) {
          // A video whose stream is already made is published with it.
          const streams = await this.storedFiles.streamsOf(
            tx,
            dto.media.map((item) => item.url),
          );
          const items = dto.media.map((item, index) => ({
            item: { ...item, ...streams.get(item.url), ...recording?.stream },
            index,
            mediaId: randomUUID(),
          }));
          await tx.media.createMany({
            data: items.map(({ item, mediaId }) => ({
              id: mediaId,
              ...buildMediaCreateInput(item),
            })),
          });
          await tx.postMedia.createMany({
            data: items.map(({ item, index, mediaId }) => ({
              postId: post.id,
              mediaId,
              url: item.url,
              standardUrl: item.standardUrl,
              thumbnailUrl: item.thumbnailUrl,
              type: item.type || 'image',
              filter: item.filter,
              altText: item.altText,
              order: index,
            })),
          });
        }

        // Hashtags in four statements whatever their number: create the
        // missing tags, increment every tag's count, read their ids, link
        // them to the post. Tags are sorted so concurrent posts touch rows in
        // the same order.
        if (uniqueTags.length > 0) {
          const sortedTags = [...uniqueTags].sort();
          await tx.hashtag.createMany({
            data: sortedTags.map((tag) => ({ tag, postCount: 0 })),
            skipDuplicates: true,
          });
          await tx.hashtag.updateMany({
            where: { tag: { in: sortedTags } },
            data: { postCount: { increment: 1 } },
          });
          const hashtags = await tx.hashtag.findMany({
            where: { tag: { in: sortedTags } },
            select: { id: true },
          });
          await tx.postHashtag.createMany({
            data: hashtags.map((h) => ({ postId: post.id, hashtagId: h.id })),
            skipDuplicates: true,
          });
        }

        await recording?.handOver(tx, post.id);
        if (dto.coverTimeMs !== undefined) {
          await this.frameCover.choose(post.id, dto.coverTimeMs, tx);
        }
        if (dto.coverImageUrl !== undefined) {
          await this.frameCover.chooseImage(post.id, dto.coverImageUrl, tx);
        }
        // Feeds, notices and checks. A scheduled one waits for its time.
        if (!scheduledAt) {
          await this.postDistributionService.recordPublished(tx, post.id, {
            moderationUnchecked: moderation === null,
          });
        }
        return post;
      },
    );
    this.postDistributionService.sendRecorded();

    // Fetch complete post with relations before returning
    const createdPostWithRelations = await this.prisma.post.findUniqueOrThrow({
      where: { id: createdPost.id },
      include: {
        media: { include: { media: true } },
        hashtags: { include: { hashtag: true } },
        tags: true,
        audio: true,
        place: true,
        profile: { select: PUBLIC_PROFILE_SELECT },
        _count: {
          select: {
            likes: true,
            comments: SHOWN_COMMENTS_COUNT,
          },
        },
      },
    });
    return {
      ...createdPostWithRelations,
      media: createdPostWithRelations.media.map(resolveMediaFields),
    };
  }
}
