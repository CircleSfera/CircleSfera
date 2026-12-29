import type { PrismaService } from '../../prisma/prisma.service.js';

// What For you ranks a post by, and what "Why am I seeing this?" says of it:
// one calculation for both, so the reason given is always the one used.

// How much closer a post of someone the viewer follows is, and one of
// someone in their close friends.
export const FOLLOWED_WEIGHT = 1.5;
export const CLOSE_FRIEND_WEIGHT = 2;
// Above this performance score a post is popular.
export const POPULAR_SCORE = 20;
// Above this similarity a post is like what the viewer likes.
export const SIMILAR_SCORE = 0.65;
// A post this recent is new.
const NEW_HOURS = 48;
// The latest likes the taste is read from.
const RECENT_LIKES = 20;

export type RankingReason =
  'close_friend' | 'following' | 'interest' | 'popular';

// Which of what a post is ranked by holds for the viewer, the strongest
// first. The database may answer a number as a decimal of its own.
export function rankingReasons(of: {
  socialWeight?: unknown;
  similarity?: unknown;
  performanceScore?: unknown;
}): RankingReason[] {
  const closeness = Number(of.socialWeight ?? 1);
  const reasons: RankingReason[] = [];
  if (closeness >= CLOSE_FRIEND_WEIGHT) reasons.push('close_friend');
  else if (closeness >= FOLLOWED_WEIGHT) reasons.push('following');
  if (Number(of.similarity ?? 0) > SIMILAR_SCORE) reasons.push('interest');
  if (Number(of.performanceScore ?? 0) > POPULAR_SCORE) {
    reasons.push('popular');
  }
  return reasons;
}

// Whether a post is recent enough to be shown for it.
export const isNew = (createdAt: Date | string) =>
  Date.now() - new Date(createdAt).getTime() < NEW_HOURS * 3_600_000;

// What the viewer likes, as a vector to compare posts with: the average of
// the latest posts they liked. Null while nothing they liked has one. For You
// never ranks a post already liked; asked about one, it is left out here.
export async function tasteOf(
  db: Pick<PrismaService, 'like' | '$queryRaw'>,
  viewerProfileId: string,
  exceptPostId?: string,
): Promise<string | null> {
  const likes = await db.like.findMany({
    where: {
      profileId: viewerProfileId,
      ...(exceptPostId ? { postId: { not: exceptPostId } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: RECENT_LIKES,
    select: { postId: true },
  });
  if (likes.length === 0) return null;
  const [row] = await db.$queryRaw<{ taste: string | null }[]>`
    SELECT AVG(pe.vector)::text AS taste
    FROM "post_embeddings" pe
    WHERE pe."postId" = ANY(${likes.map((like) => like.postId)}::text[])`;
  return row?.taste ?? null;
}
