import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, Visibility } from '@prisma/client';
import type { Cache } from 'cache-manager';
import { AIService } from '../ai/ai.service.js';
import {
  loadViewerContent,
  matureWhere,
  shouldBlur,
  type ViewerContent,
} from '../common/content/viewer-content.js';
import {
  createPaginatedResult,
  PaginationDto,
} from '../common/dto/pagination.dto.js';
import { getBlockedProfileIds } from '../common/policies/block.policy.js';
import { accessiblePostsWhere } from '../common/policies/post-access.policy.js';
import { withLikeCountAsSeenBy } from '../common/policies/public-post-list.policy.js';
import {
  LISTED_POST,
  SHOWN_COMMENTS_COUNT,
} from '../common/policies/removed-content.policy.js';
import {
  notSetAsideWhere,
  setAsideMark,
} from '../common/policies/set-aside.policy.js';
import {
  isTestViewerProfile,
  viewerAudienceWhere,
} from '../common/policies/test-account.policy.js';
import {
  CLOSE_FRIEND_WEIGHT,
  FOLLOWED_WEIGHT,
  isNew,
  type RankingReason,
  rankingReasons,
  tasteOf,
} from '../common/ranking/ranking-reasons.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';
import { resolveMediaFields } from '../common/utils/media-lifecycle.util.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import {
  ACCEPTED_COLLABORATOR_INCLUDE,
  shownCollaborator,
} from '../posts/post-collaborators.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StoriesService } from '../stories/stories.service.js';
import { FEED_HOME_FOLLOWING_FIRST } from './feed-experiments.js';
import { FeedInboxService } from './feed-inbox.service.js';
import { FeedPreferencesService } from './feed-preferences.service.js';
import { PaidPostsService } from './paid-posts.service.js';

// What the feed calls each reason among its signals.
const SIGNALS: Record<RankingReason, string> = {
  close_friend: 'close_friend',
  following: 'following',
  interest: 'interest_match',
  popular: 'high_engagement',
};

// The part of a cached feed's key that what its viewer asked for changes.
const viewerCacheKey = ({ allowMature }: { allowMature: boolean }) =>
  `mature_${allowMature}`;

// The database refuses a number too small to hold, and with it the whole
// ranking: past this exponent a value counts as good as nothing.
const LARGEST_EXPONENT = 600;

// How recent a post is, from 1 down to almost 0, falling day by day.
const freshness = (asOf: Date) => Prisma.sql`
  EXP(-LEAST(EXTRACT(EPOCH FROM (${asOf}::timestamptz - p."createdAt")) / 86400.0, ${LARGEST_EXPONENT}::int))`;

// How popular a post is, from 0 to almost 1.
const POPULARITY = Prisma.sql`
  (1.0 - EXP(-LEAST(COALESCE(p."performanceScore", 0) / 100.0, ${LARGEST_EXPONENT}::int)))`;

// The posts (as `p`) of others the viewer may be recommended, as SQL: no post
// accessiblePostsWhere leaves out for its audience. Whom the viewer has as close friend says nothing of
// whom they follow: it only moves a post up.
const mayBeSeenBy = (viewerId: string) => Prisma.sql`
  p."scheduledStatus" = 'PUBLISHED'
  AND (
    (
      p.visibility = 'PUBLIC'
      AND EXISTS (
        SELECT 1 FROM "profiles" author
        WHERE author.id = p."profileId" AND author."privacyLevel" = 'PUBLIC'
      )
    )
    OR (
      p.visibility IN ('PUBLIC', 'FOLLOWERS')
      AND EXISTS (
        SELECT 1 FROM "follows" f
        WHERE f."followerId" = ${viewerId}
          AND f."followingId" = p."profileId"
          AND f."status" = 'ACCEPTED'
      )
    )
  )`;

@Injectable()
export class FeedService {
  private readonly logger = new Logger(FeedService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    // biome-ignore lint/correctness/noUnusedPrivateClassMembers: aiService injected for future use
    @Inject(AIService) private readonly aiService: AIService,
    @Inject(FeedInboxService) private readonly feedInbox: FeedInboxService,
    @Inject(FeedPreferencesService)
    private readonly feedPreferences: FeedPreferencesService,
    @Inject(ExperimentsService)
    private readonly experiments: ExperimentsService,
    @Inject(PaidPostsService) private readonly paidPosts: PaidPostsService,
    @Inject(StoriesService) private readonly stories: StoriesService,
  ) {}

  private postHydrationInclude(profileId: string) {
    return {
      profile: { select: PUBLIC_PROFILE_SELECT },
      media: { include: { media: true } },
      poll: { select: { id: true } },
      qnaBox: { select: { id: true } },
      collaborator: ACCEPTED_COLLABORATOR_INCLUDE,
      _count: { select: { likes: true, comments: SHOWN_COMMENTS_COUNT } },
      likes: { where: { profileId }, take: 1 },
    };
  }

  // What the viewer asked to see of sensitive content, read the same way
  // everywhere posts are listed.
  private getViewerContentSettings(profileId: string) {
    return loadViewerContent(this.prisma, profileId);
  }

  // Why the feed placed a post, by the same calculation that answers "Why am I
  // seeing this?". A list that is not ranked says its own reason.
  private buildRecommendationMeta(
    rawData: {
      social_weight?: unknown;
      ai_score?: unknown;
      final_score?: number;
    } | null,
    post: { performanceScore?: number | null; createdAt: Date | string },
    listReason?: string,
  ) {
    const reasons = rankingReasons({
      socialWeight: rawData?.social_weight,
      similarity: rawData?.ai_score,
      performanceScore: post.performanceScore,
    });
    const recommendationReason =
      listReason ?? reasons[0] ?? (isNew(post.createdAt) ? 'new' : undefined);
    const signals = listReason
      ? [listReason]
      : reasons.map((reason) => SIGNALS[reason]);
    if (rawData?.final_score != null) signals.push('ranked_for_you');
    if (signals.length === 0 && recommendationReason) {
      signals.push(recommendationReason);
    }

    return {
      recommendationReason,
      recommendationSignals: signals,
      algScore: rawData?.final_score,
    };
  }

  // Generates a hybrid "For You" feed using an advanced mathematical algorithm.
  // Score = (AI_Similarity * 0.4) + (Relationship_Weight * 0.3) + (Popularity * 0.3) * Time_Decay
  async getHybridFeed(
    profileId: string,
    pagination: PaginationDto,
    accountUserId?: string | null,
    hasPaid = true,
  ) {
    const { page = 1, limit = 10 } = pagination;
    const skip = (page - 1) * limit;
    // Ranking snapshot: frozen at the first page of a scroll
    // session and echoed back by the client on subsequent pages, so
    // time-decay doesn't drift and a post created mid-session can't be
    // inserted into an already-fetched page. See the SQL below for where
    // this replaces NOW().
    const asOf = pagination.asOf ? new Date(pagination.asOf) : new Date();

    if (accountUserId) {
      const followingFirst = await this.experiments.isFeatureEnabled(
        FEED_HOME_FOLLOWING_FIRST,
        accountUserId,
      );
      if (followingFirst) {
        return this.getFollowingFeed(profileId, pagination, hasPaid);
      }
    }

    const viewerSettings = await this.getViewerContentSettings(profileId);
    // Only fold asOf into the cache key once the client is continuing a
    // specific session (page > 1) -- page 1 keeps a TTL-shared key without
    // it, so unrelated users hitting page 1 around the same time still
    // share a cache entry. The key's version (v6) keeps out any feed cached
    // under an older version, which followed other rules.
    // What the viewer set aside is in the key too: every page is made again
    // once they add something or take it back, so none repeats or lacks a post.
    const viewerKey = `${viewerCacheKey(viewerSettings)}:${await setAsideMark(this.prisma, profileId)}`;
    const cacheKey = pagination.asOf
      ? `feed:hybrid:v6:user_${profileId}:page_${page}:limit_${limit}:${viewerKey}:asOf_${asOf.toISOString()}`
      : `feed:hybrid:v6:user_${profileId}:page_${page}:limit_${limit}:${viewerKey}`;
    const cachedFeed = await this.cacheManager.get<{ data: any[] }>(cacheKey);
    if (cachedFeed) return this.withPaidPosts(cachedFeed, profileId, hasPaid);

    // Build the hybrid feed
    try {
      // Step A: What the viewer likes, from the latest posts they liked
      const targetVectorStr = await tasteOf(this.prisma, profileId);
      const viewerIsTest = await isTestViewerProfile(this.prisma, profileId);

      // Step B: Execute the Hybrid SQL Query
      // We use $queryRaw to combine vector distance, time decay, and social relationships

      let postsRaw: any[] = [];

      if (targetVectorStr) {
        // Hybrid Query WITH AI Vector
        postsRaw = await this.prisma.$queryRaw`
          WITH relationship_graph_raw AS (
            SELECT "followingId", ${FOLLOWED_WEIGHT}::float8 AS weight
            FROM "follows"
            WHERE "followerId" = ${profileId} AND "status" = 'ACCEPTED'
            UNION ALL
            SELECT "friendId" AS "followingId", ${CLOSE_FRIEND_WEIGHT}::float8 AS weight
            FROM "close_friends"
            WHERE "profileId" = ${profileId}
          ),
          relationships AS (
            SELECT "followingId", MAX(weight) as weight FROM relationship_graph_raw GROUP BY "followingId"
          )
          SELECT 
            p.id,
            -- AI Similarity (0 to 1)
            (1 - (pe.vector <=> ${targetVectorStr}::vector)) AS ai_score,
            
            -- Time Decay: Exponential decay based on days since creation.
            -- Uses the frozen asOf snapshot, not NOW(), so the
            -- ranking basis doesn't drift between pages of one scroll
            -- session -- a post created after asOf can't be inserted into
            -- an already-fetched page.
            ${freshness(asOf)} AS time_decay,

            -- Relationship Weight
            COALESCE(rel.weight, 1.0) AS social_weight,

            -- Final Hybrid Score Calculation
            (
              ((1 - (pe.vector <=> ${targetVectorStr}::vector)) * 0.4) +
              (COALESCE(rel.weight, 1.0) * 0.3) +
              (${POPULARITY} * 0.3)
            ) * ${freshness(asOf)} AS final_score
            
          FROM "posts" p
          JOIN "post_embeddings" pe ON p.id = pe."postId"
          LEFT JOIN relationships rel ON p."profileId" = rel."followingId"
          
          WHERE ${mayBeSeenBy(profileId)}
            AND p."moderationStatus" = 'VISIBLE'
            AND p."deletedAt" IS NULL
            AND p."archivedAt" IS NULL
            AND p."profileId" != ${profileId}
            AND p.id NOT IN (SELECT "postId" FROM "likes" WHERE "profileId" = ${profileId})
            AND p."profileId" NOT IN (SELECT "mutedId" FROM "mutes" WHERE "muterId" = ${profileId} AND ("expiresAt" IS NULL OR "expiresAt" > NOW()))
            AND p."profileId" NOT IN (SELECT "blockedId" FROM "blocks" WHERE "blockerId" = ${profileId})
            AND p."profileId" NOT IN (SELECT "blockerId" FROM "blocks" WHERE "blockedId" = ${profileId})
            AND (
              SELECT u."isTestAccount" FROM "profiles" pr JOIN "users" u ON u.id = pr."userId" WHERE pr.id = p."profileId"
            ) = ${viewerIsTest}
            AND p.id NOT IN (SELECT "postId" FROM "feed_hidden_posts" WHERE "profileId" = ${profileId})
            AND p."profileId" NOT IN (SELECT "authorId" FROM "feed_hidden_authors" WHERE "profileId" = ${profileId})
            AND NOT EXISTS (
              SELECT 1 FROM "feed_muted_keywords" fmk
              WHERE fmk."profileId" = ${profileId}
                AND p.caption IS NOT NULL
                AND POSITION(fmk.keyword IN LOWER(p.caption)) > 0
            )
            AND (${viewerSettings.allowMature} OR p."contentRating" = 'GENERAL')
            AND p."createdAt" <= ${asOf}::timestamptz

          ORDER BY final_score DESC, p."createdAt" DESC, p.id
          LIMIT ${limit}
          OFFSET ${skip}
        `;
      } else {
        // Hybrid Query WITHOUT AI Vector (User has no likes yet)
        postsRaw = await this.prisma.$queryRaw`
          WITH relationship_graph_raw AS (
            SELECT "followingId", ${FOLLOWED_WEIGHT}::float8 AS weight
            FROM "follows"
            WHERE "followerId" = ${profileId} AND "status" = 'ACCEPTED'
            UNION ALL
            SELECT "friendId" AS "followingId", ${CLOSE_FRIEND_WEIGHT}::float8 AS weight
            FROM "close_friends"
            WHERE "profileId" = ${profileId}
          ),
          relationships AS (
            SELECT "followingId", MAX(weight) as weight FROM relationship_graph_raw GROUP BY "followingId"
          )
          SELECT 
            p.id,
            -- Time Decay: frozen asOf snapshot, see comment above
            ${freshness(asOf)} AS time_decay,

            -- Relationship Weight
            COALESCE(rel.weight, 1.0) AS social_weight,

            -- Final Hybrid Score Calculation (Without AI)
            (
              (COALESCE(rel.weight, 1.0) * 0.5) +
              (${POPULARITY} * 0.5)
            ) * ${freshness(asOf)} AS final_score
            
          FROM "posts" p
          LEFT JOIN relationships rel ON p."profileId" = rel."followingId"
          
          WHERE ${mayBeSeenBy(profileId)}
            AND p."moderationStatus" = 'VISIBLE'
            AND p."deletedAt" IS NULL
            AND p."archivedAt" IS NULL
            AND p."profileId" != ${profileId}
            AND p."profileId" NOT IN (SELECT "mutedId" FROM "mutes" WHERE "muterId" = ${profileId} AND ("expiresAt" IS NULL OR "expiresAt" > NOW()))
            AND p."profileId" NOT IN (SELECT "blockedId" FROM "blocks" WHERE "blockerId" = ${profileId})
            AND p."profileId" NOT IN (SELECT "blockerId" FROM "blocks" WHERE "blockedId" = ${profileId})
            AND (
              SELECT u."isTestAccount" FROM "profiles" pr JOIN "users" u ON u.id = pr."userId" WHERE pr.id = p."profileId"
            ) = ${viewerIsTest}
            AND p.id NOT IN (SELECT "postId" FROM "feed_hidden_posts" WHERE "profileId" = ${profileId})
            AND p."profileId" NOT IN (SELECT "authorId" FROM "feed_hidden_authors" WHERE "profileId" = ${profileId})
            AND NOT EXISTS (
              SELECT 1 FROM "feed_muted_keywords" fmk
              WHERE fmk."profileId" = ${profileId}
                AND p.caption IS NOT NULL
                AND POSITION(fmk.keyword IN LOWER(p.caption)) > 0
            )
            AND (${viewerSettings.allowMature} OR p."contentRating" = 'GENERAL')
            AND p."createdAt" <= ${asOf}::timestamptz

          ORDER BY final_score DESC, p."createdAt" DESC, p.id
          LIMIT ${limit}
          OFFSET ${skip}
        `;
      }

      if (postsRaw.length === 0) {
        const fallback = await this.getTrendingFeed(
          page,
          limit,
          skip,
          profileId,
          asOf,
          hasPaid,
        );
        return { ...fallback, asOf: asOf.toISOString() };
      }

      // Step C: Hydrate Post objects with full relations
      const postIds = postsRaw.map((p) => p.id);
      // A post deleted, archived or removed since it was ranked is left out.
      const hydratedPosts = await this.prisma.post.findMany({
        where: { id: { in: postIds }, ...LISTED_POST },
        include: this.postHydrationInclude(profileId),
      });

      // Sort back to algorithm order
      const sortedPosts = postIds
        .map((id) => hydratedPosts.find((p) => p.id === id))
        .filter(Boolean);

      const formattedPosts = sortedPosts.map((post: any) => {
        const { likes, ...rest } = post;
        rest.media = rest.media?.map(resolveMediaFields);
        rest.collaborator = shownCollaborator(rest.collaborator);
        const isLiked = Array.isArray(likes) ? likes.length > 0 : false;

        // Attach algorithm reasoning score for debugging
        const rawData = postsRaw.find((r) => r.id === post.id);
        const recommendationMeta = this.buildRecommendationMeta(rawData, post);

        const finalPost = {
          ...rest,
          isLiked,
          ...recommendationMeta,
          shouldBlurSensitive: shouldBlur(post, viewerSettings, profileId),
        };

        return finalPost;
      });

      // HasMore-style total: avoid a fake fixed total for algorithmic feeds
      const total =
        formattedPosts.length < limit
          ? (page - 1) * limit + formattedPosts.length
          : page * limit + 1;
      const result = {
        ...createPaginatedResult(formattedPosts, total, page, limit),
        asOf: asOf.toISOString(),
      };

      // Save to cache for 3 minutes (180000 ms)
      const ttl = process.env.NODE_ENV === 'production' ? 180000 : 1000;
      await this.cacheManager.set(cacheKey, result, ttl);

      return await this.withPaidPosts(result, profileId, hasPaid);
    } catch (error) {
      console.error('Error generating Hybrid Feed:', error);
      const fallback = await this.getTrendingFeed(
        page,
        limit,
        skip,
        profileId,
        asOf,
        hasPaid,
      );
      return { ...fallback, asOf: asOf.toISOString() };
    }
  }

  // Chronological feed from Followed users.
  // Sensitive (`MATURE`) posts are not hidden here: Following is who the
  // Viewer chose. Blur still applies. Discovery feeds filter separately.
  async getFollowingFeed(
    profileId: string,
    pagination: PaginationDto,
    hasPaid = true,
  ) {
    const { page = 1, limit = 10 } = pagination;
    const skip = (page - 1) * limit;
    const viewerSettings = await this.getViewerContentSettings(profileId);

    let posts: any[] = [];
    let total = 0;

    // The viewer's own filters, on both paths: Profiles it muted or hid, the
    // posts it said it is not interested in, and its muted words. Its own
    // posts are always shown.
    const [mutes, prefs] = await Promise.all([
      this.prisma.mute.findMany({
        where: {
          muterId: profileId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { mutedId: true },
      }),
      this.feedPreferences.getFilterSets(profileId),
    ]);
    const mutedIds = new Set([
      ...mutes.map((m) => m.mutedId),
      ...prefs.hiddenAuthorIds,
    ]);
    mutedIds.delete(profileId);
    const preferenceFilter =
      prefs.hiddenPostIds.length > 0
        ? { id: { notIn: prefs.hiddenPostIds } }
        : {};
    const withoutMutedWords = (list: any[]) =>
      prefs.mutedKeywords.length > 0
        ? list.filter((p) => {
            const caption = (p.caption || '').toLowerCase();
            return (
              p.profileId === profileId ||
              !prefs.mutedKeywords.some((kw) => caption.includes(kw))
            );
          })
        : list;

    // What the feed may show, read from the inbox or not: the inbox keeps a
    // post after the viewer stops following its author, or its author closes
    // it.
    const shown: Prisma.PostWhereInput = {
      profile: await viewerAudienceWhere(this.prisma, profileId),
      moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED',
    };
    const mayShow: Prisma.PostWhereInput[] = [
      // Mature posts only for who allows them; their own always.
      { OR: [matureWhere(viewerSettings), { profileId }] },
      await accessiblePostsWhere(this.prisma, profileId),
    ];

    // 1. Try to read from Redis Inbox (Fast Path)
    const followedByViewer: Prisma.ProfileWhereInput = {
      followers: { some: { followerId: profileId, status: 'ACCEPTED' } },
    };
    const readInbox = async () => {
      const ids = await this.feedInbox.getInbox(profileId, skip, limit);
      if (!ids?.length) return { ids, posts: [] };
      const found = await this.prisma.post.findMany({
        where: {
          ...shown,
          id: { in: ids },
          AND: [
            ...mayShow,
            {
              OR: [
                { profileId },
                { profile: followedByViewer },
                {
                  collaborator: {
                    status: 'ACCEPTED',
                    OR: [{ profileId }, { profile: followedByViewer }],
                  },
                },
              ],
            },
          ],
        },
        include: this.postHydrationInclude(profileId),
      });
      return { ids, posts: found };
    };
    let { ids: inboxPostIds, posts: rawPosts } = await readInbox();
    // Its own posts, those of the Profiles it follows, and those they accepted
    // to author too; without those of some authors, whoever co-authors them.
    const authoredBy = async (
      without: Set<string>,
    ): Promise<Prisma.PostWhereInput> => {
      const follows = await this.prisma.follow.findMany({
        where: { followerId: profileId, status: 'ACCEPTED' },
        select: { followingId: true },
      });
      const ids = [...follows.map((f) => f.followingId), profileId].filter(
        (id) => !without.has(id),
      );
      return {
        OR: [
          { profileId: { in: ids } },
          {
            collaborator: { status: 'ACCEPTED', profileId: { in: ids } },
            ...(without.size > 0 ? { profileId: { notIn: [...without] } } : {}),
          },
        ],
      };
    };
    const rebuildInbox = () =>
      this.feedInbox.rebuildInbox(profileId, async () => ({
        ...shown,
        AND: [...mayShow, await authoredBy(new Set())],
      }));
    // It holds what may no longer be shown, or was not made for those followed
    // now: it is made again and read once more, so the page comes full and the
    // next ones follow it. Not on a later page, which would start further on
    // in what is left and skip posts: that one comes shorter.
    const isOld =
      page === 1 &&
      inboxPostIds !== null &&
      (rawPosts.length < inboxPostIds.length ||
        !(await this.feedInbox.isOfThoseFollowed(profileId)));
    if (isOld) {
      await rebuildInbox();
      ({ ids: inboxPostIds, posts: rawPosts } = await readInbox());
    }

    if (inboxPostIds !== null && inboxPostIds.length > 0) {
      this.logger.debug(
        `Fetched ${inboxPostIds.length} posts from Redis inbox for user ${profileId}`,
      );

      // Maintain Redis order (chronological by push time). The viewer's
      // filters apply here, after the read, so a post kept out only by a
      // mute comes back when the mute ends: it stays in the inbox.
      const hiddenPostIds = new Set(prefs.hiddenPostIds);
      // One there only for a co-author the viewer muted is kept out too.
      const byMutedCoAuthor = rawPosts.filter(
        ({ collaborator }) =>
          collaborator?.status === 'ACCEPTED' &&
          mutedIds.has(collaborator.profile.id),
      );
      const followedAuthors = new Set([profileId]);
      if (byMutedCoAuthor.length > 0) {
        const follows = await this.prisma.follow.findMany({
          where: {
            followerId: profileId,
            status: 'ACCEPTED',
            followingId: { in: byMutedCoAuthor.map((p) => p.profileId) },
          },
          select: { followingId: true },
        });
        for (const { followingId } of follows) followedAuthors.add(followingId);
      }
      for (const post of byMutedCoAuthor) {
        if (!followedAuthors.has(post.profileId)) hiddenPostIds.add(post.id);
      }
      posts = withoutMutedWords(
        inboxPostIds
          .map((id) => rawPosts.find((p) => p.id === id))
          .filter(
            (p) =>
              p !== undefined &&
              !mutedIds.has(p.profileId) &&
              !hiddenPostIds.has(p.id),
          ),
      );

      total = (await this.feedInbox.getInboxCount(profileId)) ?? posts.length;
    } else {
      // 2. Fallback to Slow SQL JOIN (Legacy Path)
      if (inboxPostIds === null) {
        // Failure is observable; safe fallback without masquerading as empty feed
        this.logger.warn(
          `Redis feed inbox unavailable for ${profileId}; safely falling back to canonical SQL`,
        );
      } else {
        // Genuine empty inbox
        this.logger.debug(
          `Redis inbox empty for ${profileId}, falling back to SQL...`,
        );

        // Trigger background rebuild of Redis inbox if empty on initial page
        if (page === 1 && !isOld) {
          rebuildInbox().catch((err) => {
            this.logger.warn(
              `Background inbox rebuild failed for ${profileId}: ${err}`,
            );
          });
        }
      }

      // Without those the viewer muted or hid, as author or co-author.
      const where: Prisma.PostWhereInput = {
        ...shown,
        type: 'POST',
        ...preferenceFilter,
        AND: [...mayShow, await authoredBy(mutedIds)],
      };

      const [fallbackPosts, fallbackTotal] = await Promise.all([
        this.prisma.post.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: this.postHydrationInclude(profileId),
        }),
        this.prisma.post.count({ where }),
      ]);

      posts = withoutMutedWords(fallbackPosts);
      total = fallbackTotal;

      // Optional: We could trigger a background job to rebuild their inbox here,
      // But for now, they'll just get new posts seamlessly as they are created.
    }

    // 3. Shape the posts (Common Path)
    const formattedPosts = await this.presentFollowedPosts(
      posts,
      profileId,
      viewerSettings,
      'following',
    );

    return this.withPaidPosts(
      createPaginatedResult(formattedPosts, total, page, limit),
      profileId,
      hasPaid,
    );
  }

  // The Favorites feed: posts of the Profiles the viewer chose as Favorites
  // and still follows, and posts they co-author, newest first, with the Following feed's filters
  // (audience, mutes, hidden posts and authors, muted words, mature content,
  // moderation). No promotions, and no ranking: only their posts, in order.
  async getFavoritesFeed(profileId: string, pagination: PaginationDto) {
    const { page = 1, limit = 10 } = pagination;
    const skip = (page - 1) * limit;
    const viewerSettings = await this.getViewerContentSettings(profileId);

    const [favorites, mutes, prefs] = await Promise.all([
      this.prisma.favoriteProfile.findMany({
        where: {
          profileId,
          favorite: {
            followers: { some: { followerId: profileId, status: 'ACCEPTED' } },
          },
        },
        select: { favoriteId: true },
      }),
      this.prisma.mute.findMany({
        where: {
          muterId: profileId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { mutedId: true },
      }),
      this.feedPreferences.getFilterSets(profileId),
    ]);

    const mutedIds = new Set([
      ...mutes.map((m) => m.mutedId),
      ...prefs.hiddenAuthorIds,
    ]);
    const authorIds = favorites
      .map((f) => f.favoriteId)
      .filter((id) => !mutedIds.has(id));
    if (authorIds.length === 0) {
      return createPaginatedResult([], 0, page, limit);
    }

    // Their own posts, and those a Favorite accepted to author too, unless
    // the viewer muted or hid that post's author.
    const muted = [...mutedIds];
    const where = {
      OR: [
        { profileId: { in: authorIds } },
        {
          collaborator: {
            status: 'ACCEPTED' as const,
            profileId: { in: authorIds },
          },
          ...(muted.length > 0 ? { profileId: { notIn: muted } } : {}),
        },
      ],
      profile: await viewerAudienceWhere(this.prisma, profileId),
      type: 'POST' as const,
      moderationStatus: { in: ['VISIBLE' as const, 'FLAGGED' as const] },
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED' as const,
      ...(prefs.hiddenPostIds.length > 0
        ? { id: { notIn: prefs.hiddenPostIds } }
        : {}),
      AND: [
        matureWhere(viewerSettings),
        await accessiblePostsWhere(this.prisma, profileId),
      ],
      visibility: { in: [Visibility.PUBLIC, Visibility.FOLLOWERS] },
    };

    const [rawPosts, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: this.postHydrationInclude(profileId),
      }),
      this.prisma.post.count({ where }),
    ]);

    const posts =
      prefs.mutedKeywords.length > 0
        ? rawPosts.filter((p) => {
            const caption = (p.caption || '').toLowerCase();
            return !prefs.mutedKeywords.some((kw) => caption.includes(kw));
          })
        : rawPosts;

    const formatted = await this.presentFollowedPosts(
      posts,
      profileId,
      viewerSettings,
      'favorite',
    );
    return createPaginatedResult(formatted, total, page, limit);
  }

  // Shapes posts of Profiles the viewer chose to read (Following, Favorites):
  // whether the viewer liked each, why it is shown and the sensitive blur.
  private async presentFollowedPosts(
    posts: any[],
    profileId: string,
    viewerSettings: Awaited<
      ReturnType<FeedService['getViewerContentSettings']>
    >,
    reason: 'following' | 'favorite',
  ) {
    return posts.map((post: any) => {
      const { likes, ...rest } = post;
      rest.media = rest.media?.map(resolveMediaFields);
      rest.collaborator = shownCollaborator(rest.collaborator);
      const isLiked = Array.isArray(likes) ? likes.length > 0 : false;
      const recommendationMeta = this.buildRecommendationMeta(
        null,
        post,
        reason,
      );

      const finalPost = {
        ...rest,
        isLiked,
        ...recommendationMeta,
        shouldBlurSensitive: shouldBlur(post, viewerSettings, profileId),
      };

      return finalPost;
    });
  }

  // Fallback / Trending feed logic
  // Param asOf: ranking snapshot carried over from the hybrid
  // feed when this is used as its fallback — filters out posts created
  // after the snapshot so the asOf guarantee holds across the fallback too,
  // not just the score formula on the primary hybrid path.
  private async getTrendingFeed(
    page: number,
    limit: number,
    skip: number,
    currentProfileId: string,
    asOf: Date | undefined,
    hasPaid: boolean,
  ) {
    const viewerSettings =
      await this.getViewerContentSettings(currentProfileId);
    const snapshotKey = asOf ? `:asOf_${asOf.toISOString()}` : '';
    // The key's version (v5) keeps out any feed cached under an older
    // version, which brings its own promoted posts.
    const viewerKey = `${viewerCacheKey(viewerSettings)}:${await setAsideMark(this.prisma, currentProfileId)}`;
    const cacheKey = `feed:trending:v5:user_${currentProfileId}:page_${page}:limit_${limit}:${viewerKey}${snapshotKey}`;
    const cachedFeed = await this.cacheManager.get<{ data: any[] }>(cacheKey);
    if (cachedFeed) {
      return this.withPaidPosts(cachedFeed, currentProfileId, hasPaid);
    }

    // Same exclusions as the ranked feed: what the viewer set aside, blocked
    // authors, and posts from private accounts.
    const blockedIds = await getBlockedProfileIds(
      this.prisma,
      currentProfileId,
    );

    const where = {
      visibility: Visibility.PUBLIC,
      moderationStatus: 'VISIBLE' as const,
      deletedAt: null,
      archivedAt: null,
      scheduledStatus: 'PUBLISHED' as const,
      profile: {
        privacyLevel: Visibility.PUBLIC,
        user: {
          isTestAccount: await isTestViewerProfile(
            this.prisma,
            currentProfileId,
          ),
        },
      },
      ...(blockedIds.length > 0 ? { profileId: { notIn: blockedIds } } : {}),
      AND: [await notSetAsideWhere(this.prisma, currentProfileId)],
      ...(viewerSettings.allowMature
        ? {}
        : { contentRating: 'GENERAL' as const }),
      ...(asOf ? { createdAt: { lte: asOf } } : {}),
    };

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        orderBy: [{ performanceScore: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
        include: this.postHydrationInclude(currentProfileId),
      }),
      this.prisma.post.count({ where }),
    ]);

    const formattedPosts = posts.map((post: any) => {
      const { likes, ...rest } = post;
      rest.media = rest.media?.map(resolveMediaFields);
      rest.collaborator = shownCollaborator(rest.collaborator);
      const isLiked = Array.isArray(likes) ? likes.length > 0 : false;
      const recommendationMeta = this.buildRecommendationMeta(null, post);

      const finalPost = {
        ...rest,
        isLiked,
        ...recommendationMeta,
        shouldBlurSensitive: shouldBlur(post, viewerSettings, currentProfileId),
      };

      return finalPost;
    });

    const result = createPaginatedResult(formattedPosts, total, page, limit);

    // Save to cache for 5 minutes (300000 ms)
    const ttl = process.env.NODE_ENV === 'production' ? 300000 : 1000;
    await this.cacheManager.set(cacheKey, result, ttl);

    return this.withPaidPosts(result, currentProfileId, hasPaid);
  }

  // A page of posts with what is paid for in its places. It is chosen each
  // time the page is read, never cached with it. A team member who browses as
  // the Profile is given none, and none is chosen for its owner meanwhile.
  private async withPaidPosts<T extends { data: any[] }>(
    page: T,
    profileId: string,
    hasPaid: boolean,
  ): Promise<T> {
    if (!hasPaid) return page;
    const data = await this.paidPosts.among<any>(
      page.data,
      profileId,
      'FEED',
      (where, content) => this.loadPaidPosts(where, content, profileId),
    );
    return { ...page, data };
  }

  // The ads and the promoted stories to show between the stories of one person
  // and the next. Not an ad of sensitive content, nor of words alone: a story
  // is a picture. A promoted story comes as the tray gives it, marked as one,
  // and only to an app that says which are being watched: another would drop
  // it, and lose the place of an ad.
  async betweenStories(profileId: string, places: number, watching?: string[]) {
    return this.paidPosts.choose(
      watching ?? [],
      places,
      profileId,
      'STORIES',
      (where, content) =>
        this.loadPaidPosts(
          {
            AND: [where, { contentRating: 'GENERAL' }, { media: { some: {} } }],
          },
          content,
          profileId,
        ),
      watching &&
        (async (where) =>
          (await this.stories.listFor(where, profileId)).map((story) => ({
            ...story,
            isStory: true,
          }))),
    );
  }

  private async loadPaidPosts(
    where: Prisma.PostWhereInput,
    content: ViewerContent,
    profileId: string,
  ) {
    const posts = await this.prisma.post.findMany({
      where,
      include: { ...this.postHydrationInclude(profileId), audio: true },
    });
    return posts.map(({ likes, media, ...post }) => ({
      ...withLikeCountAsSeenBy(post, profileId),
      collaborator: shownCollaborator(post.collaborator),
      media: media.map(resolveMediaFields),
      isLiked: Array.isArray(likes) && likes.length > 0,
      shouldBlurSensitive: shouldBlur(post, content, profileId),
    }));
  }
}
