import { ADS_MIN_AGE } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Prisma, type Promotion, Visibility } from '@prisma/client';
import type { Cache } from 'cache-manager';
import {
  AdDeliveryService,
  type AdToShow,
} from '../ad-delivery/ad-delivery.service.js';
import { byTurns } from '../ad-delivery/ad-turn.js';
import { AIService } from '../ai/ai.service.js';
import { PROMOTION_VIEWS_PER_PERSON_PER_DAY } from '../common/constants/promotion.constants.js';
import {
  loadViewerContent,
  matureWhere,
  shouldBlur,
} from '../common/content/viewer-content.js';
import {
  createPaginatedResult,
  PaginationDto,
} from '../common/dto/pagination.dto.js';
import { getBlockedProfileIds } from '../common/policies/block.policy.js';
import {
  LISTED_POST,
  MODERATION_PASSED_POST,
  SHOWN_COMMENTS_COUNT,
} from '../common/policies/removed-content.policy.js';
import {
  isTestViewerProfile,
  viewerAudienceWhere,
} from '../common/policies/test-account.policy.js';
import {
  adCountryOf,
  promotionReaches,
} from '../common/promotions/promotion-country.js';
import {
  dailyBudgetReached,
  utcDay,
} from '../common/promotions/promotion-pacing.js';
import { inTurn } from '../common/promotions/promotion-turn.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';
import { adAgeFrom } from '../common/utils/ad-age.util.js';
import { resolveMediaFields } from '../common/utils/media-lifecycle.util.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import {
  ACCEPTED_COLLABORATOR_INCLUDE,
  shownCollaborator,
} from '../posts/post-collaborators.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FEED_HOME_FOLLOWING_FIRST } from './feed-experiments.js';
import { FeedInboxService } from './feed-inbox.service.js';
import { FeedPreferencesService } from './feed-preferences.service.js';

// The most promotions looked at to fill the places of a page.
const PROMOTIONS_CONSIDERED = 30;

// The part of a cached feed's key that what its viewer asked for changes.
const viewerCacheKey = ({ allowMature }: { allowMature: boolean }) =>
  `mature_${allowMature}`;

const postIdOf = (one: Promotion | AdToShow): string =>
  'ad' in one ? one.postId : one.targetId;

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
    @Inject(AdDeliveryService) private readonly adDelivery: AdDeliveryService,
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

  private buildRecommendationMeta(
    rawData: {
      social_weight?: number;
      ai_score?: number;
      final_score?: number;
    } | null,
    performanceScore: number,
    fallbackReason?: string,
  ) {
    const signals: string[] = [];
    let recommendationReason = fallbackReason || 'new';

    if (rawData) {
      if (rawData.social_weight === 2.0) {
        recommendationReason = 'close_friend';
        signals.push('close_friend');
      } else if (rawData.social_weight === 1.5) {
        recommendationReason = 'following';
        signals.push('following');
      }

      if (rawData.ai_score && Number(rawData.ai_score) > 0.65) {
        signals.push('interest_match');
        if (recommendationReason === 'new') {
          recommendationReason = 'interest';
        }
      }

      if (performanceScore > 20) {
        signals.push('high_engagement');
        if (recommendationReason === 'new') {
          recommendationReason = 'popular';
        }
      }

      if (rawData.final_score != null) {
        signals.push('ranked_for_you');
      }
    } else if (fallbackReason) {
      signals.push(fallbackReason);
    }

    if (signals.length === 0) {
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
        return this.getFollowingFeed(profileId, pagination);
      }
    }

    const viewerSettings = await this.getViewerContentSettings(profileId);
    // Only fold asOf into the cache key once the client is continuing a
    // specific session (page > 1) -- page 1 keeps a TTL-shared key without
    // it, so unrelated users hitting page 1 around the same time still
    // share a cache entry. The key's version (v4) keeps out any feed cached
    // under an older version, which brings its own promoted posts.
    const viewerKey = viewerCacheKey(viewerSettings);
    const cacheKey = pagination.asOf
      ? `feed:hybrid:v4:user_${profileId}:page_${page}:limit_${limit}:${viewerKey}:asOf_${asOf.toISOString()}`
      : `feed:hybrid:v4:user_${profileId}:page_${page}:limit_${limit}:${viewerKey}`;
    const cachedFeed = await this.cacheManager.get<{ data: any[] }>(cacheKey);
    if (cachedFeed) return this.withPaidPosts(cachedFeed, profileId);

    // Build the hybrid feed
    try {
      // Step A: Calculate the User's Average Vector Preference based on recent likes
      const lastLikes = await this.prisma.like.findMany({
        where: { profileId },
        take: 20,
        orderBy: { createdAt: 'desc' },
        select: { postId: true },
      });

      const likedPostIds = lastLikes.map((l) => l.postId);
      const viewerIsTest = await isTestViewerProfile(this.prisma, profileId);

      // If no likes, we skip vector search to avoid null vectors.
      let targetVectorStr = '';

      if (likedPostIds.length > 0) {
        // Embeddings live in post_embeddings (not on posts).
        const likedEmbeddings = await this.prisma.$queryRaw<
          { vector: string }[]
        >`
          SELECT pe.vector::text AS vector
          FROM "post_embeddings" pe
          WHERE pe."postId" = ANY(${likedPostIds}::text[])
          LIMIT 1
        `;

        if (likedEmbeddings[0]?.vector) {
          targetVectorStr = likedEmbeddings[0].vector;
        }
      }

      // Step B: Execute the Hybrid SQL Query
      // We use $queryRaw to combine vector distance, time decay, and social relationships

      let postsRaw: any[] = [];

      if (targetVectorStr) {
        // Hybrid Query WITH AI Vector
        postsRaw = await this.prisma.$queryRaw`
          WITH relationship_graph_raw AS (
            SELECT "followingId", 1.5 AS weight
            FROM "follows"
            WHERE "followerId" = ${profileId} AND "status" = 'ACCEPTED'
            UNION ALL
            SELECT "friendId" AS "followingId", 2.0 AS weight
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
            EXP(-EXTRACT(EPOCH FROM (${asOf}::timestamptz - p."createdAt")) / 86400.0) AS time_decay,

            -- Relationship Weight
            COALESCE(rel.weight, 1.0) AS social_weight,

            -- Final Hybrid Score Calculation
            (
              ((1 - (pe.vector <=> ${targetVectorStr}::vector)) * 0.4) +
              (COALESCE(rel.weight, 1.0) * 0.3) +
              ((1.0 - EXP(-COALESCE(p."performanceScore", 0) / 100.0)) * 0.3)
            ) * EXP(-EXTRACT(EPOCH FROM (${asOf}::timestamptz - p."createdAt")) / 86400.0) AS final_score
            
          FROM "posts" p
          JOIN "post_embeddings" pe ON p.id = pe."postId"
          LEFT JOIN relationships rel ON p."profileId" = rel."followingId"
          
          WHERE (p.visibility = 'PUBLIC' OR (p.visibility = 'FOLLOWERS' AND rel.weight IS NOT NULL))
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

          ORDER BY final_score DESC
          LIMIT ${limit}
          OFFSET ${skip}
        `;
      } else {
        // Hybrid Query WITHOUT AI Vector (User has no likes yet)
        postsRaw = await this.prisma.$queryRaw`
          WITH relationship_graph_raw AS (
            SELECT "followingId", 1.5 AS weight
            FROM "follows"
            WHERE "followerId" = ${profileId} AND "status" = 'ACCEPTED'
            UNION ALL
            SELECT "friendId" AS "followingId", 2.0 AS weight
            FROM "close_friends"
            WHERE "profileId" = ${profileId}
          ),
          relationships AS (
            SELECT "followingId", MAX(weight) as weight FROM relationship_graph_raw GROUP BY "followingId"
          )
          SELECT 
            p.id,
            -- Time Decay: frozen asOf snapshot, see comment above
            EXP(-EXTRACT(EPOCH FROM (${asOf}::timestamptz - p."createdAt")) / 86400.0) AS time_decay,

            -- Relationship Weight
            COALESCE(rel.weight, 1.0) AS social_weight,

            -- Final Hybrid Score Calculation (Without AI)
            (
              (COALESCE(rel.weight, 1.0) * 0.5) +
              ((1.0 - EXP(-COALESCE(p."performanceScore", 0) / 100.0)) * 0.5)
            ) * EXP(-EXTRACT(EPOCH FROM (${asOf}::timestamptz - p."createdAt")) / 86400.0) AS final_score
            
          FROM "posts" p
          LEFT JOIN relationships rel ON p."profileId" = rel."followingId"
          
          WHERE (p.visibility = 'PUBLIC' OR (p.visibility = 'FOLLOWERS' AND rel.weight IS NOT NULL))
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

          ORDER BY final_score DESC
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
        const recommendationMeta = this.buildRecommendationMeta(
          rawData,
          post.performanceScore || 0,
        );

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

      return await this.withPaidPosts(result, profileId);
    } catch (error) {
      console.error('Error generating Hybrid Feed:', error);
      const fallback = await this.getTrendingFeed(
        page,
        limit,
        skip,
        profileId,
        asOf,
      );
      return { ...fallback, asOf: asOf.toISOString() };
    }
  }

  // Chronological feed from Followed users.
  // Sensitive (`MATURE`) posts are not hidden here: Following is who the
  // Viewer chose. Blur still applies. Discovery feeds filter separately.
  async getFollowingFeed(profileId: string, pagination: PaginationDto) {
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
    const muted = [...mutedIds];
    // A post whose author the viewer muted or hid stays out, even when
    // someone it follows co-authors it.
    const authorFilter =
      muted.length > 0 ? { profileId: { notIn: muted } } : {};
    const preferenceFilter =
      prefs.hiddenPostIds.length > 0
        ? { id: { notIn: prefs.hiddenPostIds } }
        : {};
    const withoutMutedWords = (list: any[]) =>
      prefs.mutedKeywords.length > 0
        ? list.filter((p) => {
            const caption = (p.caption || '').toLowerCase();
            return !prefs.mutedKeywords.some((kw) => caption.includes(kw));
          })
        : list;

    // 1. Try to read from Redis Inbox (Fast Path)
    const inboxPostIds = await this.feedInbox.getInbox(profileId, skip, limit);

    if (inboxPostIds !== null && inboxPostIds.length > 0) {
      this.logger.debug(
        `Fetching ${inboxPostIds.length} posts from Redis inbox for user ${profileId}`,
      );

      const rawPosts = await this.prisma.post.findMany({
        where: {
          id: { in: inboxPostIds },
          profile: await viewerAudienceWhere(this.prisma, profileId),
          moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
          deletedAt: null,
          archivedAt: null,
          scheduledStatus: 'PUBLISHED',
          // Mature posts only for who allows them; their own always.
          AND: [{ OR: [matureWhere(viewerSettings), { profileId }] }],
        },
        include: this.postHydrationInclude(profileId),
      });

      // Maintain Redis order (chronological by push time). The viewer's
      // filters apply here, after the read, so a post kept out only by a
      // mute comes back when the mute ends: it stays in the inbox.
      const hiddenPostIds = new Set(prefs.hiddenPostIds);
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

      // Prune stale or deleted post IDs from Redis inbox
      if (rawPosts.length < inboxPostIds.length) {
        const foundIds = new Set(rawPosts.map((p) => p.id));
        const staleIds = inboxPostIds.filter((id) => !foundIds.has(id));
        if (staleIds.length > 0) {
          this.feedInbox
            .removePostsFromInbox(profileId, staleIds)
            .catch((err) => {
              this.logger.warn(
                `Failed to prune stale posts from inbox for ${profileId}: ${err}`,
              );
            });
        }
      }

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
        if (page === 1) {
          this.feedInbox.rebuildInbox(profileId).catch((err) => {
            this.logger.warn(
              `Background inbox rebuild failed for ${profileId}: ${err}`,
            );
          });
        }
      }

      const following = await this.prisma.follow.findMany({
        where: { followerId: profileId, status: 'ACCEPTED' },
        select: { followingId: true },
      });
      const followingIds = following
        .map((f) => f.followingId)
        .filter((id) => !mutedIds.has(id));

      followingIds.push(profileId); // Include own posts

      // Posts of those it follows, and those they accepted to author too,
      // unless the viewer muted or hid that post's author.
      const followedAuthors = {
        OR: [
          { profileId: { in: followingIds } },
          {
            collaborator: {
              status: 'ACCEPTED' as const,
              profileId: { in: followingIds },
            },
            ...authorFilter,
          },
        ],
      };

      const [fallbackPosts, fallbackTotal] = await Promise.all([
        this.prisma.post.findMany({
          where: {
            profile: await viewerAudienceWhere(this.prisma, profileId),
            type: 'POST',
            moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
            deletedAt: null,
            archivedAt: null,
            scheduledStatus: 'PUBLISHED',
            ...preferenceFilter,
            AND: [
              { OR: [matureWhere(viewerSettings), { profileId }] },
              followedAuthors,
            ],
            OR: [
              { visibility: Visibility.PUBLIC },
              { visibility: Visibility.FOLLOWERS },
              { profileId },
            ],
          },
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: this.postHydrationInclude(profileId),
        }),
        this.prisma.post.count({
          where: {
            type: 'POST',
            moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
            deletedAt: null,
            archivedAt: null,
            scheduledStatus: 'PUBLISHED',
            ...preferenceFilter,
            AND: [
              { OR: [matureWhere(viewerSettings), { profileId }] },
              followedAuthors,
            ],
          },
        }),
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
      AND: [matureWhere(viewerSettings)],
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
        post.performanceScore || 0,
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
    asOf?: Date,
  ) {
    const viewerSettings =
      await this.getViewerContentSettings(currentProfileId);
    const snapshotKey = asOf ? `:asOf_${asOf.toISOString()}` : '';
    // The key's version (v4) keeps out any feed cached under an older
    // version, which brings its own promoted posts.
    const viewerKey = viewerCacheKey(viewerSettings);
    const cacheKey = `feed:trending:v4:user_${currentProfileId}:page_${page}:limit_${limit}:${viewerKey}${snapshotKey}`;
    const cachedFeed = await this.cacheManager.get<{ data: any[] }>(cacheKey);
    if (cachedFeed) return this.withPaidPosts(cachedFeed, currentProfileId);

    const mutes = await this.prisma.mute.findMany({
      where: {
        muterId: currentProfileId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { mutedId: true },
    });
    const mutedIds = mutes.map((m) => m.mutedId);

    // Same exclusions as the ranked feed: muted and blocked authors, and
    // posts from private accounts.
    const excludedIds = [
      ...mutedIds,
      ...(await getBlockedProfileIds(this.prisma, currentProfileId)),
    ];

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
      ...(excludedIds.length > 0 ? { profileId: { notIn: excludedIds } } : {}),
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
      const recommendationMeta = this.buildRecommendationMeta(
        null,
        post.performanceScore || 0,
        'popular',
      );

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

    return this.withPaidPosts(result, currentProfileId);
  }

  // A page of posts with what is paid for in its places. It is chosen each
  // time the page is read, never cached with it: what stopped being shown, was
  // seen often enough or is no longer wanted by the person leaves at once.
  private async withPaidPosts<T extends { data: any[] }>(
    page: T,
    profileId: string,
  ): Promise<T> {
    try {
      const data = await this.injectPromotions(page.data, profileId);
      return { ...page, data };
    } catch (error) {
      // The posts are shown all the same, with nothing paid for among them.
      this.logger.error('Could not add the paid posts to a feed', error);
      return page;
    }
  }

  // Puts what is paid for into a feed: the promotions of posts and the ads of
  // campaigns, which share its places by turns.
  private async injectPromotions(posts: any[], profileId: string) {
    if (posts.length === 0) return posts;

    // One place every 5 posts.
    const neededPromotions = Math.floor(posts.length / 5);
    if (neededPromotions === 0) return posts;

    // No promoted post, nor any other ad, for anyone under ADS_MIN_AGE or
    // whose account has no date of birth.
    const viewer = await this.prisma.profile.findUnique({
      where: { id: profileId },
      include: {
        user: {
          select: {
            dateOfBirth: true,
            signupCountry: true,
            settings: { select: { country: true } },
            adContextObjection: { select: { userId: true } },
            adInterests: { select: { topics: true } },
          },
        },
      },
    });
    if (!adAgeFrom(viewer?.user?.dateOfBirth, ADS_MIN_AGE).ofAge) {
      return posts;
    }
    // A Profile whose plan includes it (Premium, Elite Creator, Business)
    // sees no promoted posts.
    const features = await profilePlanFeatures(this.prisma, profileId);
    if (features.has('no_promoted_content')) {
      return posts;
    }
    const viewerCountry = adCountryOf(viewer?.user);
    const viewerUserId = viewer?.userId;

    const activePromotionsRaw = await this.prisma.promotion.findMany({
      where: {
        status: 'ACTIVE',
        chargedAt: { not: null },
        disputedAt: null,
        targetType: 'POST',
        budgetCents: { gt: 0 },
        endDate: { gt: new Date() },
        ...(viewerUserId ? { userId: { not: viewerUserId } } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });

    // Not one whose budget for today is spent, nor one this person has
    // already seen as often as a day allows.
    const day = utcDay();
    const seenEnough = new Set<string>();
    if (viewerUserId && activePromotionsRaw.length > 0) {
      const seen = await this.prisma.promotionView.findMany({
        where: {
          userId: viewerUserId,
          day: new Date(`${day}T00:00:00.000Z`),
          promotionId: { in: activePromotionsRaw.map((p) => p.id) },
          views: { gte: PROMOTION_VIEWS_PER_PERSON_PER_DAY },
        },
        select: { promotionId: true },
      });
      for (const row of seen) seenEnough.add(row.promotionId);
    }

    // Two promotions of one post are one post to who sees it, and one
    // already on this page needs no promoting to them.
    const taken = new Set(posts.map((post) => post.id));
    const running = activePromotionsRaw
      .filter((promo) => promotionReaches(promo.countries, viewerCountry))
      .filter((promo) => !dailyBudgetReached(promo, day))
      .filter((promo) => !seenEnough.has(promo.id));
    const candidates = inTurn(running, profileId, day, posts[0].id)
      .filter((promo) => {
        if (taken.has(promo.targetId)) return false;
        taken.add(promo.targetId);
        return true;
      })
      .slice(0, PROMOTIONS_CONSIDERED);

    const objects = !!viewer?.user?.adContextObjection;
    const ads = viewerUserId
      ? await this.adDelivery.candidates(
          {
            profileId,
            userId: viewerUserId,
            country: viewerCountry,
            interests: objects ? [] : (viewer?.user?.adInterests?.topics ?? []),
            objects,
          },
          'FEED',
          posts.map((post) => post.id),
        )
      : [];
    if (candidates.length === 0 && ads.length === 0) return posts;

    const [content, hidden, isTestAccount] = await Promise.all([
      this.getViewerContentSettings(profileId),
      this.feedPreferences.getFilterSets(profileId),
      isTestViewerProfile(this.prisma, profileId),
    ]);
    // Its type is written out: a field the posts do not have would make the
    // whole feed fail, and the call alone does not check it.
    const shownToViewer: Prisma.PostWhereInput = {
      id: {
        in: [
          ...candidates.map((p) => p.targetId),
          ...ads.map(({ postId }) => postId),
        ],
        notIn: hidden.hiddenPostIds,
      },
      profileId: { notIn: hidden.hiddenAuthorIds },
      // The same as when it was bought: not one that moderation hid or has
      // yet to check again, nor one its author deleted, archived or keeps
      // from everyone since.
      ...MODERATION_PASSED_POST,
      visibility: 'PUBLIC',
      ...matureWhere(content),
      profile: {
        privacyLevel: 'PUBLIC',
        isAccountBanned: false,
        user: {
          isActive: true,
          isTestAccount,
        },
        blockedBy: { none: { blockerId: profileId } },
        blocking: { none: { blockedId: profileId } },
        // Whoever hides an advertiser is shown nothing it pays for.
        ...(viewerUserId && {
          adsHiddenBy: { none: { userId: viewerUserId } },
        }),
        // A mute that has ended no longer hides the author's promotions.
        mutedBy: {
          none: {
            muterId: profileId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
        },
      },
    };
    const promotedPostsRaw = await this.prisma.post.findMany({
      where: shownToViewer,
      include: this.postHydrationInclude(profileId),
    });

    const saysMutedWord = (caption: string | null) =>
      hidden.mutedKeywords.some((word) =>
        (caption ?? '').toLowerCase().includes(word),
      );
    const promotedPosts = promotedPostsRaw
      .filter((p) => !saysMutedWord(p.caption))
      .map((p) => {
        const { likes, media, ...rest } = p;
        const isLiked = Array.isArray(likes) ? likes.length > 0 : false;
        return {
          ...rest,
          collaborator: shownCollaborator(rest.collaborator),
          media: media.map(resolveMediaFields),
          isLiked,
          shouldBlurSensitive: shouldBlur(p, content, profileId),
          isPromoted: true,
        };
      });
    const promotedPostsDict = new Map(promotedPosts.map((p) => [p.id, p]));
    // One whose post this person is not shown leaves its place to the next,
    // a post both promoted and advertised is shown once, and so is each
    // advertiser.
    const placed = new Set<string>();
    const advertisers = new Set<string>();
    const shown = byTurns<Promotion, AdToShow>(
      candidates,
      ads,
      `${profileId}:${day}:${posts[0].id}`,
    )
      .filter((one) => {
        const postId = postIdOf(one);
        if (placed.has(postId) || !promotedPostsDict.has(postId)) return false;
        if ('ad' in one) {
          if (advertisers.has(one.advertiserId)) return false;
          advertisers.add(one.advertiserId);
        }
        placed.add(postId);
        return true;
      })
      .slice(0, neededPromotions);
    const activePromotions = shown.flatMap((one) => ('ad' in one ? [] : [one]));
    const adIds = shown.flatMap((one) => ('ad' in one ? [one.ad.id] : []));
    if (viewerUserId) {
      await this.adDelivery.keepGiven(adIds, viewerUserId, 'FEED');
    }

    // Kept as shown, not yet seen: a view is only charged to a person the
    // promotion was shown to. Without it they are not charged.
    if (viewerUserId && activePromotions.length > 0) {
      // Always in the same order: two pages of one person written at once
      // would otherwise wait for each other.
      const given = activePromotions.map((promo) => promo.id).sort();
      await this.prisma.promotionView
        .createMany({
          data: given.map((promotionId) => ({
            promotionId,
            userId: viewerUserId,
            day: new Date(`${day}T00:00:00.000Z`),
            views: 0,
          })),
          skipDuplicates: true,
        })
        .catch((error) =>
          this.logger.error('Could not keep the promotions shown', error),
        );
    }

    const finalPosts = [];
    let promoIndex = 0;

    for (let i = 0; i < posts.length; i++) {
      finalPosts.push(posts[i]);
      // Inject after every 5th post (index 4, 9, 14)
      if ((i + 1) % 5 === 0 && promoIndex < shown.length) {
        const one = shown[promoIndex];
        const postToInject = promotedPostsDict.get(postIdOf(one));
        if (postToInject) {
          finalPosts.push({
            ...postToInject,
            ...('ad' in one
              ? { ad: one.ad }
              : {
                  promotionId: one.id,
                  // For "Why am I seeing this?": the countries it is aimed at.
                  promotionCountries: one.countries
                    ? one.countries.split(',')
                    : [],
                }),
          });
        }
        promoIndex++;
      }
    }

    return finalPosts;
  }
}
