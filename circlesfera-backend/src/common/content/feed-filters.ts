import type { Prisma } from '@prisma/client';

type FiltersReader = Pick<
  Prisma.TransactionClient,
  'feedHiddenPost' | 'feedHiddenAuthor' | 'feedMutedKeyword'
>;

/** What a Profile asked not to see in its lists. */
export interface FeedFilters {
  hiddenPostIds: string[];
  hiddenAuthorIds: string[];
  mutedKeywords: string[];
}

export async function loadFeedFilters(
  db: FiltersReader,
  profileId: string,
): Promise<FeedFilters> {
  const [hiddenPosts, hiddenAuthors, mutedKeywords] = await Promise.all([
    db.feedHiddenPost.findMany({
      where: { profileId },
      select: { postId: true },
    }),
    db.feedHiddenAuthor.findMany({
      where: { profileId },
      select: { authorId: true },
    }),
    db.feedMutedKeyword.findMany({
      where: { profileId },
      select: { keyword: true },
    }),
  ]);

  return {
    hiddenPostIds: hiddenPosts.map((p) => p.postId),
    hiddenAuthorIds: hiddenAuthors.map((a) => a.authorId),
    mutedKeywords: mutedKeywords.map((k) => k.keyword),
  };
}
