import { randomUUID } from 'node:crypto';
import { ErrorCode, PROFILE_PINS_MAX } from '@circlesfera/shared';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ContentRating,
  type PostType,
  type Prisma,
  Visibility,
} from '@prisma/client';
import { tellAuthorOfRemoval } from '../admin/utils/tell-author-of-removal.js';
import { AIService, type ContentModerationResult } from '../ai/ai.service.js';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { reviewAdsOfPost } from '../common/ads/ad-review.js';
import {
  loadViewerContent,
  matureWhere,
  shouldBlur,
  type ViewerContent,
} from '../common/content/viewer-content.js';
import {
  createPaginatedResult,
  type PaginationDto,
} from '../common/dto/pagination.dto.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  getBlockedProfileIds,
  isBlockedEitherWay,
  visibleToViewerWhere,
} from '../common/policies/block.policy.js';
import { allowedTargets } from '../common/policies/interaction.policy.js';
import { setModerationStatus } from '../common/policies/moderation-decision.js';
import {
  accessiblePostsWhere,
  assertCanAccessPost,
} from '../common/policies/post-access.policy.js';
import {
  LISTED_POST,
  SHOWN_COMMENTS_COUNT,
} from '../common/policies/removed-content.policy.js';
import { notSetAsideWhere } from '../common/policies/set-aside.policy.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';
import { resolveAudioStartMs } from '../common/utils/audio-clip.util.js';
import {
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import {
  assertVideoUrlDuration,
  mediaInputPath,
} from '../common/utils/media-duration.util.js';
import {
  buildMediaCreateInput,
  resolveMediaFields,
} from '../common/utils/media-lifecycle.util.js';
import { resolvePlaceAttachment } from '../common/utils/place.util.js';
import { PaidPostsService } from '../feed/paid-posts.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StudioTemplatesService } from '../studio-templates/studio-templates.service.js';
import {
  TEMPLATE_INCLUDE,
  withTemplateInfo,
} from '../studio-templates/template-info.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import {
  DELETION_TRANSACTION,
  StoredFilesService,
} from '../uploads/services/stored-files.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { CreatePostDto } from './dto/create-post.dto.js';
import { UpdatePostDto } from './dto/update-post.dto.js';
import { withFollowStatus } from './follow-status.js';
import {
  ACCEPTED_COLLABORATOR_INCLUDE,
  shownCollaborator,
} from './post-collaborators.service.js';
import { countProfilePins } from './profile-pins.js';
import { FrameCoverService } from './services/frame-cover.service.js';
import { PostDistributionService } from './services/post-distribution.service.js';

// Core service for post CRUD, feed generation, pagination, and hashtag/mention extraction.
/** The recording of a live, as it becomes a post. */
export interface SharedRecording {
  stream: { standardUrl: string; thumbnailUrl?: string };
  /** Leaves it to the post, or throws, and no post is made. */
  handOver: (tx: Prisma.TransactionClient, postId: string) => Promise<void>;
}

@Injectable()
export class PostsService {
  private readonly logger = new Logger(PostsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AnalyticsService)
    private readonly analyticsService: AnalyticsService,
    @Inject(AIService) private readonly aiService: AIService,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
    @Inject(PostDistributionService)
    private readonly postDistributionService: PostDistributionService,
    @Inject(FrameCoverService)
    private readonly frameCover: FrameCoverService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
    @Inject(StudioTemplatesService)
    private readonly studioTemplates: StudioTemplatesService,
    @Inject(PaidPostsService) private readonly paidPosts: PaidPostsService,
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

  // Retrieve posts filtered by hashtag with pagination.
  // Param tag: The hashtag to filter by (without #)
  // Param pagination: Page and limit parameters
  // Returns Paginated list of posts containing the given hashtag
  async getByTag(
    tag: string,
    pagination: PaginationDto,
    currentProfileId: string,
  ) {
    const { page = 1, limit = 10, cursor } = pagination;
    const skip = cursor ? 1 : (page - 1) * limit;
    const content = await loadViewerContent(this.prisma, currentProfileId);

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where: {
          hashtags: {
            some: {
              hashtag: {
                tag: tag.toLowerCase(),
                // The page of one hidden by staff lists nothing.
                isHidden: false,
              },
            },
          },
          ...(await this.getGlobalVisibilityFilter(currentProfileId)),
        },
        skip,
        take: limit,
        ...(cursor && { cursor: { id: cursor } }),
        orderBy: { createdAt: 'desc' },
        include: {
          profile: { select: PUBLIC_PROFILE_SELECT },
          media: { include: { media: true } },
          _count: {
            select: {
              likes: true,
              comments: SHOWN_COMMENTS_COUNT,
            },
          },
          likes: { where: { profileId: currentProfileId }, take: 1 },
        },
      }),
      this.prisma.post.count({
        where: {
          hashtags: {
            some: {
              hashtag: {
                tag: tag.toLowerCase(),
                // The page of one hidden by staff lists nothing.
                isHidden: false,
              },
            },
          },
          ...(await this.getGlobalVisibilityFilter(currentProfileId)),
        },
      }),
    ]);

    const processedPosts = posts.map((post) =>
      this.injectIsLiked(post, currentProfileId, content),
    );

    return createPaginatedResult(
      processedPosts,
      total,
      page,
      limit,
      posts.length > 0 ? posts[posts.length - 1].id : undefined,
    );
  }

  // List all posts with optional sorting (latest/trending) and pagination.
  // Enriches each post with `isLiked` and `isBookmarked` flags for the current user.
  // Param pagination: Page and limit parameters
  // Param sort: Sort order: 'latest' (default) or 'trending' (by like count)
  // Param currentProfileId: The viewer, for engagement flags
  async findAll(
    pagination: PaginationDto,
    sort: 'latest' | 'trending' = 'latest',
    currentProfileId: string,
  ) {
    const { page = 1, limit = 10, cursor } = pagination;
    const skip = cursor ? 1 : (page - 1) * limit;
    const content = await loadViewerContent(this.prisma, currentProfileId);
    const listed = await this.getGlobalVisibilityFilter(currentProfileId, true);

    const orderBy: Prisma.PostOrderByWithRelationInput =
      sort === 'trending'
        ? { likes: { _count: 'desc' } }
        : { createdAt: 'desc' };

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where: {
          type: 'POST',
          ...listed,
        },
        skip,
        take: limit,
        ...(cursor && { cursor: { id: cursor } }),
        orderBy,
        include: {
          profile: { select: PUBLIC_PROFILE_SELECT },
          media: { include: { media: true } },
          audio: true,
          place: true,
          _count: {
            select: {
              likes: true,
              comments: SHOWN_COMMENTS_COUNT,
            },
          },
          likes: { where: { profileId: currentProfileId }, take: 1 },
        },
      }),
      this.prisma.post.count({
        where: {
          type: 'POST',
          ...listed,
        },
      }),
    ]);

    // A like count the author hid is shown to the author only.
    const formattedPosts = posts.map((post) =>
      this.injectIsLiked(post, currentProfileId, content),
    );

    const processedPosts = formattedPosts;
    return createPaginatedResult(
      processedPosts,
      total,
      page,
      limit,
      processedPosts.length > 0
        ? processedPosts[processedPosts.length - 1].id
        : undefined,
    );
  }

  // Retrieve a video-only feed (Frames/Reels) with pagination.
  // Param pagination: Page and limit parameters
  // Param currentProfileId: The viewer, for engagement flags
  // Param hasPaid: Whether ads go among them
  async getFramesFeed(
    pagination: PaginationDto,
    currentProfileId: string,
    hasPaid = true,
  ) {
    const { page = 1, limit = 10, cursor } = pagination;
    const skip = cursor ? 1 : (page - 1) * limit;
    const content = await loadViewerContent(this.prisma, currentProfileId);
    const listed = await this.getGlobalVisibilityFilter(currentProfileId, true);

    const include = {
      profile: { select: PUBLIC_PROFILE_SELECT },
      media: { include: { media: true } },
      audio: true,
      place: true,
      ...TEMPLATE_INCLUDE,
      _count: { select: { likes: true, comments: SHOWN_COMMENTS_COUNT } },
      likes: { where: { profileId: currentProfileId }, take: 1 },
    } satisfies Prisma.PostInclude;
    type Frame = Prisma.PostGetPayload<{ include: typeof include }>;
    // A like count the author hid is shown to the author only.
    const asShown = async (frames: Frame[]) =>
      (await withTemplateInfo(this.prisma, frames, currentProfileId)).map(
        (frame) => this.injectIsLiked(frame, currentProfileId, content),
      );

    // The recordings of lives are not among them: each is on its host's Profile
    // and in the feed of who follows them.
    // Frames are usually randomized or trending, for now we will just show latest frames globally
    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where: {
          type: 'FRAME',
          fromLive: { is: null },
          ...listed,
        },
        skip,
        take: limit,
        ...(cursor && { cursor: { id: cursor } }),
        orderBy: { createdAt: 'desc' },
        include,
      }),
      this.prisma.post.count({
        where: {
          type: 'FRAME',
          fromLive: { is: null },
          ...listed,
        },
      }),
    ]);
    const own = await asShown(posts);
    const frames = hasPaid
      ? await this.paidPosts.among(
          own,
          currentProfileId,
          'FRAMES',
          async (where) =>
            asShown(await this.prisma.post.findMany({ where, include })),
        )
      : own;

    return createPaginatedResult(
      await withFollowStatus(this.prisma, frames, currentProfileId),
      total,
      page,
      limit,
    );
  }

  // Retrieve a single post by ID with full relations and engagement flags.
  // Param id: The post's unique identifier
  // Param currentProfileId: The viewer, for isLiked/isBookmarked
  // Throws NotFoundException if the post does not exist
  async findOne(id: string, currentProfileId: string) {
    const post = await this.prisma.post.findUnique({
      where: { id },
      include: {
        profile: { select: PUBLIC_PROFILE_SELECT },
        _count: {
          select: {
            likes: true,
            comments: SHOWN_COMMENTS_COUNT,
          },
        },
        likes: { where: { profileId: currentProfileId }, take: 1 },
        media: { include: { media: true } },
        audio: true,
        place: true,
        poll: { select: { id: true } },
        qnaBox: { select: { id: true } },
        collaborator: ACCEPTED_COLLABORATOR_INCLUDE,
        ...TEMPLATE_INCLUDE,
      },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // Shared read-access rule: blocks, privacy, audience and moderation.
    await assertCanAccessPost(this.prisma, post, currentProfileId);

    // Track view asynchronously (don't block the response)
    this.analyticsService
      .trackPostView(post.id, currentProfileId)
      .catch((err) => {
        console.error('Failed to track view in findOne:', err);
      });

    const content = await loadViewerContent(this.prisma, currentProfileId);
    const [withTemplate] = await withTemplateInfo(
      this.prisma,
      [post],
      currentProfileId,
    );
    const [withFollow] = await withFollowStatus(
      this.prisma,
      [this.injectIsLiked(withTemplate, currentProfileId, content)],
      currentProfileId,
    );
    return withFollow as Record<string, unknown>;
  }

  // Retrieve posts by a specific user's username with optional type filter.
  // Param username: The profile username to look up
  // Param pagination: Page and limit parameters
  // Param type: Optional filter by PostType (post, reel, frame)
  // Param currentProfileId: The viewer, for access and engagement flags
  async findByUser(
    username: string,
    pagination: PaginationDto,
    type: PostType | undefined,
    currentProfileId: string,
  ) {
    const { page = 1, limit = 10, cursor } = pagination;

    const profile = withUsername(
      await this.prisma.profile.findFirst({
        where: usernameEquals(username),
        select: { id: true, username: true, privacyLevel: true },
      }),
      username,
    );

    if (
      !profile ||
      (await isBlockedEitherWay(this.prisma, currentProfileId, profile.id))
    ) {
      throw new NotFoundException('User not found');
    }

    // Authorization check for private accounts
    const isProfilePrivate = profile.privacyLevel === Visibility.PRIVATE;
    if (isProfilePrivate && profile.id !== currentProfileId) {
      const follow = await this.prisma.follow.findUnique({
        where: {
          followerId_followingId: {
            followerId: currentProfileId,
            followingId: profile.id,
          },
        },
      });

      if (follow?.status !== 'ACCEPTED') {
        throw new ForbiddenException('This account is private');
      }
    }

    const content = await loadViewerContent(this.prisma, currentProfileId);
    const visibility = await this.getUserProfileVisibilityFilter(
      profile.id,
      currentProfileId,
      content,
    );
    const typeFilter: Prisma.PostWhereInput = type ? { type } : {};
    // Its own posts, and those it accepted to author too.
    const whereClause: Prisma.PostWhereInput = {
      AND: [
        {
          OR: [
            { profileId: profile.id },
            { collaborator: { profileId: profile.id, status: 'ACCEPTED' } },
          ],
        },
        visibility,
        typeFilter,
      ],
    };
    // Its pinned ones come first, the latest pin first: its own posts it
    // pinned, and those it co-authors and pinned as collaborator. The
    // author's pin of a post it only co-authors does not count here.
    const collaboratorPins = await this.prisma.postCollaborator.findMany({
      where: {
        profileId: profile.id,
        status: 'ACCEPTED',
        pinnedAt: { not: null },
      },
      select: { postId: true, pinnedAt: true },
    });
    const collaboratorPinAt = new Map(
      collaboratorPins.map((pin) => [pin.postId, pin.pinnedAt as Date]),
    );
    const pinnedHere: Prisma.PostWhereInput = {
      OR: [
        { profileId: profile.id, pinnedToProfileAt: { not: null } },
        ...(collaboratorPins.length > 0
          ? [
              {
                id: { in: collaboratorPins.map((pin) => pin.postId) },
                collaborator: { profileId: profile.id, status: 'ACCEPTED' },
              } satisfies Prisma.PostWhereInput,
            ]
          : []),
      ],
    };
    const pinnedWhere: Prisma.PostWhereInput = {
      AND: [pinnedHere, visibility, typeFilter],
    };
    // When this profile pinned a post: its own pin of its own post, its pin
    // as collaborator of a post it co-authors.
    const pinnedHereAt = (post: {
      id: string;
      profileId: string;
      pinnedToProfileAt: Date | null;
    }) =>
      post.profileId === profile.id
        ? post.pinnedToProfileAt
        : (collaboratorPinAt.get(post.id) ?? null);
    const include = {
      profile: { select: PUBLIC_PROFILE_SELECT },
      media: { include: { media: true } },
      collaborator: ACCEPTED_COLLABORATOR_INCLUDE,
      _count: {
        select: {
          likes: true,
          comments: SHOWN_COMMENTS_COUNT,
        },
      },
      likes: { where: { profileId: currentProfileId }, take: 1 },
    } satisfies Prisma.PostInclude;

    const [pinnedRows, total] = await Promise.all([
      this.prisma.post.findMany({
        where: pinnedWhere,
        orderBy: [{ pinnedToProfileAt: 'desc' }, { id: 'desc' }],
        include,
      }),
      this.prisma.post.count({ where: whereClause }),
    ]);
    // Its own pins come in pin order from the query; a pin as collaborator
    // takes its place among them by when it was made.
    const pinned = pinnedRows
      .map((post) => ({ post, at: pinnedHereAt(post)?.getTime() ?? 0 }))
      .sort((a, b) => b.at - a.at)
      .slice(0, PROFILE_PINS_MAX)
      .map(({ post }) => post);

    // A pin beyond those shown first is still one of its posts: it goes with
    // the rest.
    const restWhere: Prisma.PostWhereInput = {
      AND: [whereClause, { id: { notIn: pinned.map((post) => post.id) } }],
    };

    // One list: the pins, then the rest newest first. A page, or the cursor
    // of the last one shown, says where in it to start.
    let pinsShown = pinned;
    let restSkip = 0;
    let restCursor: string | undefined;
    if (cursor) {
      const at = pinned.findIndex((post) => post.id === cursor);
      if (at >= 0) {
        pinsShown = pinned.slice(at + 1);
      } else {
        pinsShown = [];
        restCursor = cursor;
        restSkip = 1;
      }
    } else {
      const offset = (page - 1) * limit;
      pinsShown = pinned.slice(offset, offset + limit);
      restSkip = Math.max(0, offset - pinned.length);
    }
    pinsShown = pinsShown.slice(0, limit);
    const restTake = limit - pinsShown.length;
    const rest =
      restTake > 0
        ? await this.prisma.post.findMany({
            where: restWhere,
            skip: restSkip,
            take: restTake,
            ...(restCursor && { cursor: { id: restCursor } }),
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            include,
          })
        : [];
    // Each post says whether it is pinned on this profile, not on its
    // co-author's.
    const posts = [...pinsShown, ...rest].map((post) => ({
      ...post,
      pinnedToProfileAt: pinnedHereAt(post),
    }));

    const postsWithLikes = posts.map((post) =>
      this.injectIsLiked(post, currentProfileId, content),
    );
    const processedPosts = postsWithLikes;

    return createPaginatedResult(
      processedPosts,
      total,
      page,
      limit,
      processedPosts.length > 0
        ? processedPosts[processedPosts.length - 1].id
        : undefined,
    );
  }

  // Retrieve posts where a user has been tagged/mentioned.
  // Param username: The tagged user's username
  // Param pagination: Page and limit parameters
  async getTaggedPosts(
    username: string,
    pagination: PaginationDto,
    currentProfileId: string,
  ) {
    const { page = 1, limit = 10, cursor } = pagination;
    const skip = cursor ? 1 : (page - 1) * limit;
    const content = await loadViewerContent(this.prisma, currentProfileId);

    const profile = withUsername(
      await this.prisma.profile.findFirst({ where: usernameEquals(username) }),
      username,
    );

    if (
      !profile ||
      (await isBlockedEitherWay(this.prisma, currentProfileId, profile.id))
    ) {
      throw new NotFoundException('User not found');
    }

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where: {
          tags: {
            some: {
              profileId: profile.id,
              status: 'SHOWN',
            },
          },
          ...(await this.getGlobalVisibilityFilter(currentProfileId)),
        },
        skip,
        take: limit,
        ...(cursor && { cursor: { id: cursor } }),
        orderBy: { createdAt: 'desc' },
        include: {
          profile: { select: PUBLIC_PROFILE_SELECT },
          media: { include: { media: true } },
          _count: {
            select: {
              likes: true,
              comments: SHOWN_COMMENTS_COUNT,
            },
          },
          likes: { where: { profileId: currentProfileId }, take: 1 },
        },
      }),
      this.prisma.post.count({
        where: {
          tags: {
            some: {
              profileId: profile.id,
              status: 'SHOWN',
            },
          },
          ...(await this.getGlobalVisibilityFilter(currentProfileId)),
        },
      }),
    ]);

    const processedPosts = posts.map((post) =>
      this.injectIsLiked(post, currentProfileId, content),
    );

    return createPaginatedResult(
      processedPosts,
      total,
      page,
      limit,
      posts.length > 0 ? posts[posts.length - 1].id : undefined,
    );
  }

  // GetFeed and getDiscoveryFeed have been migrated to the FeedModule (feed.service.ts)
  // As part of the new Hybrid AI Algorithm architecture.
  // Please use FeedService for feed generation.

  // Update a post's caption and media. Only the author can update.
  // Param id: The post ID
  // Param profileId: The requesting user's ID (must be the author)
  // Param dto: Updated post data
  // Throws NotFoundException if post not found
  // Throws ForbiddenException if user is not the author
  async update(id: string, dto: UpdatePostDto) {
    // The OwnershipGuard ensures the post exists and belongs to the user

    // A post with a collaborator, invited or accepted, stays public: its
    // collaborator's followers were shown it as such.
    if (dto.visibility !== undefined && dto.visibility !== Visibility.PUBLIC) {
      const collaborator = await this.prisma.postCollaborator.findUnique({
        where: { postId: id },
        select: { postId: true },
      });
      if (collaborator) {
        throw AppException.BadRequest(
          ErrorCode.COLLAB_REQUIRES_PUBLIC,
          'A post with a collaborator stays public',
        );
      }
    }

    // A new caption or cover is checked again before the post is sold or
    // tipped again: until then it is off sale.
    const recheck =
      dto.caption !== undefined ||
      dto.coverTimeMs !== undefined ||
      dto.coverImageUrl !== undefined;
    const newCover =
      dto.coverTimeMs !== undefined || dto.coverImageUrl !== undefined;
    const change = {
      where: { id },
      data: {
        caption: dto.caption,
        visibility: dto.visibility as Visibility,
        turnOffComments: dto.turnOffComments,
        hideLikes: dto.hideLikes,
        ...(recheck ? { moderationPassedAt: null } : {}),
      },
      include: {
        profile: { select: PUBLIC_PROFILE_SELECT },
        _count: {
          select: {
            likes: true,
            comments: SHOWN_COMMENTS_COUNT,
          },
        },
        media: { include: { media: true } },
      },
    } satisfies Prisma.PostUpdateArgs;
    // An ad that shows it is reviewed again with its new content, or the
    // post does not change. The cover is chosen first: a post with no cover
    // to choose is refused before its caption changes.
    let makeCover: (() => void) | undefined;
    const { coverTimeMs, coverImageUrl } = dto;
    if (coverImageUrl !== undefined) {
      await this.frameCover.assertImageFor(id, coverImageUrl);
    }
    const post = recheck
      ? await this.prisma.$transaction(async (tx) => {
          // Held, so the caption it is compared with is the one it replaces,
          // also when two changes arrive at once.
          await tx.$queryRaw`SELECT id FROM "posts" WHERE id = ${id} FOR NO KEY UPDATE`;
          if (coverTimeMs !== undefined) {
            makeCover = await this.frameCover.choose(id, coverTimeMs, tx);
          }
          if (coverImageUrl !== undefined) {
            await this.frameCover.chooseImage(id, coverImageUrl, tx);
          }
          const before = await tx.post.findUnique({
            where: { id },
            select: { caption: true },
          });
          // A topic is that of its words: it goes with them, and is given
          // again once the new ones are read.
          const newWords =
            dto.caption !== undefined &&
            (dto.caption ?? '') !== (before?.caption ?? '');
          const changed = await tx.post.update({
            ...change,
            data: { ...change.data, ...(newWords ? { topic: null } : {}) },
          });
          if (newCover || changed.caption !== before?.caption) {
            await reviewAdsOfPost(tx, id);
          }
          return changed;
        })
      : await this.prisma.post.update(change);
    // The change is written: each of these is tried though another fails, and
    // the first failure is told.
    const caption = post.caption ?? '';
    const { postDistributionService } = this;
    const asked = await Promise.allSettled([
      makeCover?.(),
      // A changed caption or cover is checked again, as a new post is.
      recheck && postDistributionService.moderateEditedCaption(id, caption),
      // A new caption is embedded again, and so its topic given again.
      dto.caption !== undefined &&
        postDistributionService.reembedEditedCaption(id, caption),
    ]);
    const failed = asked.find((one) => one.status === 'rejected');
    if (failed) throw failed.reason;
    return { ...post, media: post.media.map(resolveMediaFields) };
  }

  // Pin a post or Frame to the top of its author's profile. Ownership is
  // checked by OwnershipGuard. A Profile pins at most PROFILE_PINS_MAX of the
  // posts it shows, counting those it pinned as collaborator; pinning one
  // already pinned changes nothing.
  async pinToProfile(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const post = await tx.post.findUnique({
        where: { id },
        select: {
          id: true,
          profileId: true,
          pinnedToProfileAt: true,
          deletedAt: true,
          archivedAt: true,
          moderationStatus: true,
        },
      });
      if (!post || post.deletedAt || post.archivedAt) {
        throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
      }
      if (post.pinnedToProfileAt) {
        return { id, pinnedToProfileAt: post.pinnedToProfileAt };
      }
      // The Profile is locked so two pins at once cannot pass the limit.
      await tx.$queryRaw`SELECT id FROM "profiles" WHERE id = ${post.profileId} FOR UPDATE`;
      const pins = await countProfilePins(tx, post.profileId);
      if (pins >= PROFILE_PINS_MAX) {
        throw AppException.Conflict(
          ErrorCode.PROFILE_PINS_FULL,
          `A Profile pins at most ${PROFILE_PINS_MAX} posts`,
        );
      }
      return tx.post.update({
        where: { id },
        data: { pinnedToProfileAt: new Date() },
        select: { id: true, pinnedToProfileAt: true },
      });
    });
  }

  // Unpin a post or Frame from its author's profile.
  async unpinFromProfile(id: string) {
    return this.prisma.post.update({
      where: { id },
      data: { pinnedToProfileAt: null },
      select: { id: true, pinnedToProfileAt: true },
    });
  }

  // Delete a post (a frame too) into its author's Recently deleted: it is
  // shown to nobody else from now on, and its author can restore it for 30
  // days, as it was, with its likes and comments; then it is erased. The
  // author's files of it are marked detached with it, readable by them only:
  // both happen, or neither. Ownership is checked by OwnershipGuard.
  // Throws NotFoundException if the post is not found or already deleted.
  async remove(id: string) {
    await this.prisma.$transaction(async (tx) => {
      // Locked first: a restore or a second delete waits for this one.
      const held = await tx.$queryRaw<
        Array<{ profileId: string; deletedAt: Date | null }>
      >`SELECT "profileId", "deletedAt" FROM "posts" WHERE id = ${id} FOR UPDATE`;
      const post = held[0];
      if (!post || post.deletedAt) {
        throw new NotFoundException('Post not found');
      }
      await tx.post.update({
        where: { id },
        data: { deletedAt: new Date() },
        select: { id: true },
      });
      const media = await tx.postMedia.findMany({
        where: { postId: id },
        select: { url: true, standardUrl: true, thumbnailUrl: true },
      });
      await this.storedFiles.detachDeleted(
        post.profileId,
        media.flatMap((m) => [m.url, m.standardUrl, m.thumbnailUrl]),
        tx,
      );
    }, DELETION_TRANSACTION);
  }

  // Staff removal of a post (bypasses ownership check). The post is not
  // deleted: it is kept with its files, shown to nobody, its author
  // included, for the six months its author has to appeal, and erased after.
  // The author is told in the app, with a way to appeal.
  // Throws NotFoundException if post not found
  async adminRemove(id: string) {
    const post = await this.prisma.post.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    const removed = await setModerationStatus(
      this.prisma,
      'POST',
      id,
      'REMOVED',
    );
    await tellAuthorOfRemoval(
      (notice) => this.eventEmitter.emit('notification.create', notice),
      { kind: 'POST', id, authorProfileId: removed.profileId },
    );
  }

  // Returns a Prisma filter for global/discovery feeds.
  // Shows only PUBLIC posts from non-private profiles, plus user's own posts.
  // Param suggested: Whether the list is offered to the viewer (Explore,
  // Frames), and so leaves out what they set aside; one they look for
  // themselves (a hashtag) does not
  private async getGlobalVisibilityFilter(
    currentProfileId: string,
    suggested = false,
  ): Promise<Prisma.PostWhereInput> {
    // Mature posts only for who allows them; the viewer's own always.
    const content = await loadViewerContent(this.prisma, currentProfileId);
    const baseFilter: Prisma.PostWhereInput = {
      visibility: Visibility.PUBLIC,
      moderationStatus: 'VISIBLE',
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED',
      ...matureWhere(content),
      profile: {
        AND: [
          { privacyLevel: Visibility.PUBLIC },
          await visibleToViewerWhere(this.prisma, currentProfileId),
        ],
      },
      ...(suggested && {
        AND: [await notSetAsideWhere(this.prisma, currentProfileId)],
      }),
    };

    return {
      OR: [baseFilter, { profileId: currentProfileId, ...LISTED_POST }],
    };
  }

  // Returns a Prisma filter for a specific user's profile.
  // Adjusts visibility based on whether the viewer is the author or a follower.
  private async getUserProfileVisibilityFilter(
    authorId: string,
    currentProfileId: string,
    content: ViewerContent,
  ): Promise<Prisma.PostWhereInput> {
    // A post it only co-authors follows its author's audience, on its own
    // Profile too.
    const open = await accessiblePostsWhere(this.prisma, currentProfileId);
    // The author sees all of theirs but what moderation removed and what
    // they deleted or archived.
    if (authorId === currentProfileId) return { ...LISTED_POST, ...open };

    return {
      moderationStatus: { in: ['VISIBLE', 'FLAGGED'] }, // Still show flagged but not hidden
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED',
      ...matureWhere(content),
      ...open,
    };
  }

  private injectIsLiked<T extends Record<string, any>>(
    post: T,
    currentProfileId: string,
    content?: ViewerContent,
  ): T & { isLiked: boolean; shouldBlurSensitive?: boolean } {
    // The template a post was made with shows only as its credit.
    const {
      likes,
      templateId: _templateId,
      ...rest
    } = post as T & {
      likes?: unknown[];
      templateId?: string | null;
      media?: any[];
      _count?: { likes?: number | null; comments?: number };
      hideLikes?: boolean;
      profileId?: string;
    };
    const isLiked = Array.isArray(likes) ? likes.length > 0 : false;

    const isAuthor = currentProfileId === post.profileId;
    const hideLikes = Boolean(post.hideLikes);

    const count = rest._count
      ? {
          ...rest._count,
          likes: hideLikes && !isAuthor ? null : rest._count.likes,
        }
      : undefined;

    return {
      ...(rest as T),
      ...(count ? { _count: count } : {}),
      ...(Array.isArray(rest.media)
        ? { media: rest.media.map(resolveMediaFields) }
        : {}),
      // Its co-author, once it accepted; nothing while only invited.
      ...('collaborator' in rest
        ? {
            collaborator: shownCollaborator(
              rest.collaborator as Parameters<typeof shownCollaborator>[0],
            ),
          }
        : {}),
      isLiked,
      ...(content && {
        shouldBlurSensitive: shouldBlur(post, content, currentProfileId),
      }),
    };
  }
}
