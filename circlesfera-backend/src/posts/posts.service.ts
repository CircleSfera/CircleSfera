import { PROFILE_PINS_MAX } from '@circlesfera/shared';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type PostType, type Prisma, Visibility } from '@prisma/client';
import { AnalyticsService } from '../analytics/analytics.service.js';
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
import {
  isBlockedEitherWay,
  visibleToViewerWhere,
} from '../common/policies/block.policy.js';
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
import {
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import { resolveMediaFields } from '../common/utils/media-lifecycle.util.js';
import { PaidPostsService } from '../feed/paid-posts.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  TEMPLATE_INCLUDE,
  withTemplateInfo,
} from '../studio-templates/template-info.js';
import { withFollowStatus } from './follow-status.js';
import {
  ACCEPTED_COLLABORATOR_INCLUDE,
  shownCollaborator,
} from './post-collaborators.service.js';

// Reading posts: one of them, and the lists of the feed, frames, a hashtag and a
// profile, each with only what the viewer may see.
@Injectable()
export class PostsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AnalyticsService)
    private readonly analyticsService: AnalyticsService,
    @Inject(PaidPostsService) private readonly paidPosts: PaidPostsService,
  ) {}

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
