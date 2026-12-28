import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { containsIgnoringCase } from '../utils/like-filter.util.js';

type SetAsideReader = Pick<PrismaService, 'feedMutedKeyword'>;

// The Profiles the viewer did not set aside: those they set aside are the
// ones they muted, while the mute lasts, and the ones whose posts they asked
// not to see.
export function notSetAsideProfileWhere(
  viewerProfileIds: string[],
): Prisma.ProfileWhereInput {
  const viewer = { in: viewerProfileIds };
  return {
    feedHiddenByAuthors: { none: { profileId: viewer } },
    mutedBy: {
      none: {
        muterId: viewer,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    },
  };
}

// The posts a list may suggest to the viewer: their own, and those of others
// without the ones they are not interested in, the ones of the people they
// set aside and the ones with a word they muted. For what is offered to them,
// never for what they look for or open themselves: a Profile, a hashtag, a
// search, a link.
export async function notSetAsideWhere(
  db: SetAsideReader,
  viewerProfileId: string,
): Promise<Prisma.PostWhereInput> {
  const words = await db.feedMutedKeyword.findMany({
    where: { profileId: viewerProfileId },
    select: { keyword: true },
  });
  return {
    OR: [
      { profileId: viewerProfileId },
      {
        hiddenByUsers: { none: { profileId: viewerProfileId } },
        profile: notSetAsideProfileWhere([viewerProfileId]),
        // A post without a caption has no word to mute.
        AND: words.map(({ keyword }) => ({
          OR: [
            { caption: null },
            { NOT: { caption: containsIgnoringCase(keyword) } },
          ],
        })),
      },
    ],
  };
}

// Of these posts, the ones that may still be suggested to the viewer: for a
// list that was kept, and may be older than what they set aside.
export async function stillSuggested(
  db: SetAsideReader & Pick<PrismaService, 'post'>,
  viewerProfileId: string,
  postIds: string[],
): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const posts = await db.post.findMany({
    where: {
      id: { in: postIds },
      AND: [await notSetAsideWhere(db, viewerProfileId)],
    },
    select: { id: true },
  });
  return new Set(posts.map((post) => post.id));
}
