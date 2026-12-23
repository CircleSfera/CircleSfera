import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeedService } from '../src/feed/feed.service.js';
import { FeedPreferencesService } from '../src/feed/feed-preferences.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createBlock, createPost, createProfile } from './factories/index.js';
import { createUser, generateTestSuffix } from './factories/user.factory.js';

// A promotion that was paid for reaches the feed, asked of a real database:
// the query names the relations of a post, and a wrong name makes the whole
// feed fail for everyone the promotion is for.
const prisma = new PrismaService(process.env.DATABASE_URL as string);
const feed = new FeedService(
  prisma,
  { get: async () => undefined, set: async () => undefined } as never,
  {} as never,
  { getInbox: async () => null } as never,
  new FeedPreferencesService(prisma),
  {} as never,
);

describe('Promoted posts in the feed (e2e)', () => {
  // A country no one else has, so that only this viewer is reached.
  const country = `zz-${generateTestSuffix()}`;
  const userIds: string[] = [];
  let viewerId: string;
  let advertiser: { userId: string; profileId: string };

  async function person() {
    const user = await createUser(prisma, {
      dateOfBirth: new Date('1990-03-10T00:00:00Z'),
    });
    userIds.push(user.id);
    const profile = await createProfile(prisma, user.id);
    return { userId: user.id, profileId: profile.id };
  }

  async function promote(by: typeof advertiser, contentRating = 'GENERAL') {
    const post = await createPost(prisma, by.profileId, {
      contentRating: contentRating as 'GENERAL' | 'MATURE',
    });
    const promotion = await prisma.promotion.create({
      data: {
        userId: by.userId,
        targetType: 'POST',
        targetId: post.id,
        budgetCents: 1000,
        dailyBudgetCents: 500,
        status: 'ACTIVE',
        countries: country,
        endDate: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    return { postId: post.id, promotionId: promotion.id };
  }

  const promotedIn = async () => {
    const page = await feed.getFollowingFeed(viewerId, { page: 1, limit: 10 });
    return (page.data as { isPromoted?: boolean; promotionId?: string }[])
      .filter((post) => post.isPromoted)
      .map((post) => post.promotionId);
  };

  beforeAll(async () => {
    const viewer = await person();
    viewerId = viewer.profileId;
    await prisma.userSettings.update({
      where: { userId: viewer.userId },
      data: { country },
    });
    // Its own posts fill the page: one promoted post for every five.
    for (let at = 0; at < 5; at += 1) await createPost(prisma, viewerId);
    advertiser = await person();
  });

  afterAll(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('shows the promoted post to someone it is aimed at', async () => {
    const { promotionId } = await promote(advertiser);
    expect(await promotedIn()).toEqual([promotionId]);
  });

  it('gives the place of one this person is not shown to the next', async () => {
    const { promotionId } = await promote(advertiser);

    // Newer ones, each kept from this person for a reason of its own.
    await promote(advertiser, 'MATURE');
    const hidden = await person();
    await promote(hidden);
    await prisma.feedHiddenAuthor.create({
      data: { profileId: viewerId, authorId: hidden.profileId },
    });
    const blocked = await person();
    await promote(blocked);
    await createBlock(prisma, viewerId, blocked.profileId);
    const muted = await person();
    await promote(muted);
    await prisma.mute.create({
      data: { muterId: viewerId, mutedId: muted.profileId },
    });
    const { postId } = await promote(advertiser);
    await prisma.post.update({
      where: { id: postId },
      data: { deletedAt: new Date() },
    });

    expect(await promotedIn()).toEqual([promotionId]);
  });
});
