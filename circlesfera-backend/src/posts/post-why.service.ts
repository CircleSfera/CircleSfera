import { ErrorCode } from '@circlesfera/shared';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Locale } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { assertCanAccessPost } from '../common/policies/post-access.policy.js';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import {
  CLOSE_FRIEND_WEIGHT,
  FOLLOWED_WEIGHT,
  isNew,
  type RankingReason,
  rankingReasons,
  tasteOf,
} from '../common/ranking/ranking-reasons.js';
import { profilePlanFeatures } from '../payments/plan-features.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Where the post was seen, when that place orders posts in its own way. */
export type WhyPlace = 'FRAMES';

export type WhyReason =
  | { code: 'own' }
  | { code: 'close_friend'; username: string }
  | { code: 'following'; username: string }
  | { code: 'similar_content' }
  | { code: 'popular' }
  | { code: 'new' }
  | { code: 'newest_first' }
  | {
      code: 'promoted';
      username: string;
      countries: string[];
      languages: Locale[];
    };

/**
 * Why one post is shown to one viewer: only what the lists really place it
 * by, as it holds for this viewer, read from what the viewer may know (their
 * own follows, close friends and likes, the author's public handle, a
 * promotion's public aim). Never who else liked it, nor anything of a private account. A post
 * the viewer cannot see answers not found, whatever the reason it is hidden.
 */
@Injectable()
export class PostWhyService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async why(
    postId: string,
    viewerProfileId: string,
    { place, isMember = false }: { place?: WhyPlace; isMember?: boolean } = {},
  ): Promise<{ reasons: WhyReason[] }> {
    try {
      await assertCanAccessPost(this.prisma, postId, viewerProfileId);
    } catch (error: unknown) {
      if (
        error instanceof NotFoundException ||
        error instanceof ForbiddenException
      ) {
        throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
      }
      throw error;
    }

    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        profileId: true,
        createdAt: true,
        performanceScore: true,
        profile: { select: { username: true } },
        collaborator: {
          select: {
            status: true,
            profileId: true,
            profile: { select: { username: true } },
          },
        },
      },
    });
    if (!post) {
      throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
    }
    const author = post.profile?.username ?? '';
    const viewer = viewerProfileId;
    const reasons: WhyReason[] = [];
    if (viewer === post.profileId) reasons.push({ code: 'own' });
    // Frames come by date alone: nothing else placed it there, and what is
    // paid for never does.
    if (place === 'FRAMES') {
      return { reasons: [...reasons, { code: 'newest_first' }] };
    }
    const promoted = await this.promotionReason(post.id, viewer, author);
    if (promoted) reasons.push(promoted);

    reasons.push(...(await this.rankedBy(viewer, post, isMember)));
    if (isNew(post.createdAt)) reasons.push({ code: 'new' });
    return { reasons };
  }

  // What For You ranks the post by, as it holds for this viewer, and the
  // co-author whose follow brings it to Following, which For You does not
  // rank by. A team member is never told whom the Profile has as close
  // friends: they cannot read that list.
  private async rankedBy(
    viewer: string,
    post: {
      id: string;
      profileId: string;
      performanceScore: number | null;
      profile: { username: string } | null;
      collaborator: {
        status: string;
        profileId: string;
        profile: { username: string };
      } | null;
    },
    isMember: boolean,
  ): Promise<WhyReason[]> {
    const isOwn = viewer === post.profileId;
    const coAuthor =
      post.collaborator?.status === 'ACCEPTED' ? post.collaborator : null;
    const [followed, closeFriend, similarity] = await Promise.all([
      this.prisma.follow.findMany({
        where: {
          followerId: viewer,
          followingId: {
            in: [post.profileId, ...(coAuthor ? [coAuthor.profileId] : [])],
          },
          status: 'ACCEPTED',
        },
        select: { followingId: true },
      }),
      isMember
        ? null
        : this.prisma.closeFriend.findUnique({
            where: {
              profileId_friendId: {
                profileId: viewer,
                friendId: post.profileId,
              },
            },
            select: { id: true },
          }),
      isOwn ? null : this.similarity(viewer, post.id),
    ]);
    const follows = (id: string) => followed.some((f) => f.followingId === id);
    const username = post.profile?.username ?? '';

    const said: Record<RankingReason, WhyReason> = {
      close_friend: { code: 'close_friend', username },
      following: { code: 'following', username },
      interest: { code: 'similar_content' },
      popular: { code: 'popular' },
    };
    const reasons = rankingReasons({
      socialWeight: closeFriend
        ? CLOSE_FRIEND_WEIGHT
        : follows(post.profileId)
          ? FOLLOWED_WEIGHT
          : 1,
      similarity,
      performanceScore: post.performanceScore,
    }).map((reason) => said[reason]);
    if (coAuthor && !follows(post.profileId) && follows(coAuthor.profileId)) {
      reasons.push({
        code: 'following',
        username: coAuthor.profile.username,
      });
    }
    return reasons;
  }

  // How close the post is to what the viewer likes, as For You measures it.
  private async similarity(viewer: string, postId: string) {
    const taste = await tasteOf(this.prisma, viewer, postId);
    if (!taste) return null;
    const [row] = await this.prisma.$queryRaw<{ similarity: number }[]>`
      SELECT 1 - (pe.vector <=> ${taste}::vector) AS similarity
      FROM "post_embeddings" pe
      WHERE pe."postId" = ${postId}`;
    return row?.similarity ?? null;
  }

  // The promotion of this post the feed gave this person: who paid and where
  // it is aimed, as the promoted post itself says. Read from what was shown,
  // so it is never said to someone who is shown no promotions.
  private async promotionReason(
    postId: string,
    viewer: string,
    author: string,
  ): Promise<WhyReason | null> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: viewer },
      select: { userId: true },
    });
    if (!profile) return null;
    // Kept by person: their Profile whose plan leaves promoted posts out was
    // not the one shown it.
    const features = await profilePlanFeatures(this.prisma, viewer);
    if (features.has('no_promoted_content')) return null;
    const yesterday = utcDay(new Date(Date.now() - 24 * 60 * 60 * 1000));
    const shown = await this.prisma.promotionView.findFirst({
      where: {
        userId: profile.userId,
        day: { gte: new Date(`${yesterday}T00:00:00.000Z`) },
        promotion: { targetType: 'POST', targetId: postId },
      },
      orderBy: { day: 'desc' },
      select: { promotion: { select: { countries: true, languages: true } } },
    });
    if (!shown) return null;
    return {
      code: 'promoted',
      username: author,
      countries: (shown.promotion.countries ?? '').split(',').filter(Boolean),
      languages: shown.promotion.languages,
    };
  }
}
