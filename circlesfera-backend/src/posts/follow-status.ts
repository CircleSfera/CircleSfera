import type { FollowState } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';

type FollowReader = Pick<Prisma.TransactionClient, 'follow'>;

/**
 * Posts with the viewer's own Follow towards each author, read in one query
 * whatever their number. Left out on the viewer's own posts and when there
 * is no viewer. It belongs to one viewer: added to an answer made for that
 * viewer, never to one that is kept or shared.
 */
export async function withFollowStatus<P extends { profileId: string }>(
  db: FollowReader,
  posts: P[],
  viewerProfileId: string | null | undefined,
): Promise<(P & { followStatus?: FollowState })[]> {
  if (!viewerProfileId) return posts;
  const authors = [
    ...new Set(
      posts
        .map((post) => post.profileId)
        .filter((author) => author !== viewerProfileId),
    ),
  ];
  if (authors.length === 0) return posts;
  const follows = await db.follow.findMany({
    where: { followerId: viewerProfileId, followingId: { in: authors } },
    select: { followingId: true, status: true },
  });
  const statusOf = new Map(follows.map((f) => [f.followingId, f.status]));
  return posts.map((post) =>
    post.profileId === viewerProfileId
      ? post
      : { ...post, followStatus: statusOf.get(post.profileId) ?? 'NONE' },
  );
}
