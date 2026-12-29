import type { Prisma } from '@prisma/client';
import { type FeedFilters, loadFeedFilters } from '../content/feed-filters.js';
import { loadViewerContent, matureWhere } from '../content/viewer-content.js';
import { MODERATION_PASSED_POST } from '../policies/removed-content.policy.js';
import { OPEN_POST } from '../policies/story-share.policy.js';
import { isTestViewerProfile } from '../policies/test-account.policy.js';
import { paidAuthorFor } from './paid-author.js';

type Viewer = { userId: string; profileId: string };

/**
 * What a person may be shown for money, by what they chose to see: the same
 * when it is chosen for them and when its view is charged.
 */
export async function paidContentFor(
  db: Prisma.TransactionClient,
  viewer: Viewer,
  now: Date,
  filters: Promise<FeedFilters> = loadFeedFilters(db, viewer.profileId),
) {
  const { profileId } = viewer;
  const [content, hidden, isTestAccount] = await Promise.all([
    loadViewerContent(db, profileId),
    filters,
    isTestViewerProfile(db, profileId),
  ]);
  // Their types are written out: a field these do not have would make the
  // whole list fail, and the call alone does not check it.
  const shownFor = paidAuthorFor(viewer, now);
  const author = {
    ...shownFor,
    user: { ...shownFor.user, isTestAccount },
  } satisfies Prisma.ProfileWhereInput;
  // Moderation passed it, its author keeps it for everyone, the person hid
  // neither, and it is not one that would show blurred: it would be paid for
  // unseen.
  const posts = {
    ...MODERATION_PASSED_POST,
    ...matureWhere({
      ...content,
      allowMature: content.allowMature && !content.blurSensitiveContent,
    }),
    id: { notIn: hidden.hiddenPostIds },
    profileId: { notIn: hidden.hiddenAuthorIds },
    visibility: 'PUBLIC',
    profile: author,
  } satisfies Prisma.PostWhereInput;
  const saysMutedWord = (words: string) =>
    hidden.mutedKeywords.some((word) => words.toLowerCase().includes(word));
  return {
    posts,
    author,
    hiddenAuthorIds: hidden.hiddenAuthorIds,
    content,
    saysMutedWord,
  };
}

export type PaidContent = Awaited<ReturnType<typeof paidContentFor>>;

/**
 * Of the posts that stories share, those that keep their story from being
 * shown to a person for money: the post is part of what is paid for, so it has
 * to be one they could be shown for money by itself. One that is open to
 * nobody any more is not among them: its story shows only that it is not
 * available.
 */
export async function sharesNotPaidFor(
  db: Pick<Prisma.TransactionClient, 'post'>,
  postIds: string[],
  { posts, saysMutedWord }: Pick<PaidContent, 'posts' | 'saysMutedWord'>,
): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const [open, allowed] = await Promise.all([
    db.post.findMany({
      where: { ...OPEN_POST, id: { in: postIds } },
      select: { id: true },
    }),
    db.post.findMany({
      where: { ...posts, id: { ...posts.id, in: postIds } },
      select: { id: true, caption: true },
    }),
  ]);
  const fine = new Set(
    allowed
      .filter(({ caption }) => !saysMutedWord(caption ?? ''))
      .map(({ id }) => id),
  );
  return new Set(open.map(({ id }) => id).filter((id) => !fine.has(id)));
}
